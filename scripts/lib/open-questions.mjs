/**
 * Which question a "yes" answers.
 *
 * A question that waits for a yes has an id, so a yes can't carry out
 * anything but what that id stands for (shown-proposal.mjs). But "OK" doesn't
 * say which question it is for. The assistant passes it on, and could do that
 * for the wrong question, for two at once, or before the user has seen the
 * question at all. So it is noted here when a question is asked and answered,
 * and a yes counts only for one the user has seen and not said no to, with
 * nothing else asked in a later message. The questions of one message are
 * answered together.
 *
 * One message can have two turns. When a model fails halfway, OpenClaw gives
 * the message to the spare model, which starts anew and is told nothing of the
 * first try, and a restart in the middle has the like. So the message counts
 * as much as the turn: what the first try asked is no more seen by the reply,
 * and the same yes answers nothing else. What was done outside is noted as
 * well, so the second try can be told.
 *
 * The assistant may answer a "no" and pass it on to nobody. So before a yes
 * counts, what the user wrote in the chat since the question is read as well.
 *
 * Kept for a day: a hash of each question, whether it is about saving,
 * removing or something else, and when it was asked and answered, never what
 * it says; the same for what was done, with the id it has there. A question
 * the assistant asks only in its own words isn't here. A file that can't be
 * read or written stops nothing: a yes is then held to its id alone.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createApprovalLog, withDecisions } from "./approval-log.mjs";
import { conversationsOf, goesOnWith, messageOf, textOf, written } from "./chat-record.mjs";
import { resolveOpenClawStateDir } from "./commands.mjs";
import { turnsDown } from "./refusal-language.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";

const KEPT_MS = 24 * 3_600_000;
// A terminal or a scheduled job has no turn to go by: what happens within these seconds belongs together.
const TOGETHER_MS = 20_000;
// No turn takes this long. So should two turns ever look like one, a question still can't stay unanswerable.
const LONGEST_TURN_MS = 10 * 60_000;
/** What happens to something that is done in another service. */
const OUTSIDE = new Set(["begins", "did", "didnt"]);

/** For a caller that keeps no log. */
export const NO_LOG = Object.freeze({ asked() {}, agreed() {}, refused() {}, begins: () => true, did() {}, didnt() {}, doneBefore: () => [], problemWith: ({ yes }) => (yes.count > 1 ? "which" : null) });

/** The log of this checkout, for the commands the agents run, together with what was decided (approval-log.mjs). */
export function liveQuestions({ root, env = process.env, stateDir }) {
  let turn;
  const questions = createQuestionLog({
    file: () => fileOf("questions.json", { root, env, stateDir }),
    turn: () => (turn ??= { is: currentTurn({ root, env, stateDir }) }).is,
    said: (since) => saidSince(since, stateDir ?? resolveOpenClawStateDir(env, root)),
  });
  return withDecisions(questions, liveDecisions({ root, env, stateDir }));
}

export const liveDecisions = (place) => createApprovalLog({ file: () => fileOf("decisions.jsonl", place) });

/** A memory kept elsewhere, as in a test, has its own logs. */
function fileOf(name, { root, env = process.env, stateDir }) {
  const { ASSISTANT_MEMORY_PATH: elsewhere } = env;
  return elsewhere ? join(dirname(elsewhere), name) : join(stateDir ?? resolveOpenClawStateDir(env, root), "approvals", name);
}

/**
 * A question is known by its `key`, whatever tells it from every other one,
 * and by what it asks to do in one word, `does` (`YES_TO`).
 * @param file where the log is, as a function
 * @param turn the turn a command runs in (`currentTurn`), as a function
 * @param said what the user has written in the chat since a time (`saidSince`), as a function
 */
export function createQuestionLog({ file, turn = () => null, said = () => [] }) {
  const here = () => {
    const { id = null, message = null } = turn() ?? {};
    return { turn: id, message };
  };
  /** What happened in the last day, the newest last. */
  const read = (at) => {
    try {
      const { log } = JSON.parse(readFileSync(file(), "utf8"));
      return log.filter((entry) => at - entry.at < KEPT_MS).sort((a, b) => a.at - b.at);
    } catch {
      return [];
    }
  };
  /** Notes it, unless `isFree` says no to what is in the log. @returns whether it did or, where there is no log, may be taken to have */
  const write = (event, { key, does, id, now }, isFree = () => true) => {
    let isNoted = true;
    try {
      const at = time(now);
      withFileLockSync(file(), () => {
        const log = read(at);
        isNoted = isFree(log);
        if (isNoted) writeFileAtomicSync(file(), `${JSON.stringify({ log: [...log, { event, key, does, id, at, ...here() }] }, null, 2)}\n`);
      });
    } catch {
      // See above: the id still holds a yes to its question.
    }
    return isNoted;
  };
  const note = (event) => (entry) => void write(event, entry);
  /** What earlier tries at the message of the running command have done outside, or begun without a word on how it ended. */
  const byEarlierTries = (log) => {
    const { turn: own, message } = here();
    const done = new Map();
    for (const entry of log) {
      if (!OUTSIDE.has(entry.event) || message === null || entry.message !== message || entry.turn === own) continue;
      if (entry.event === "didnt") done.delete(entry.key);
      else done.set(entry.key, { ...entry, isSure: entry.event === "did" });
    }
    return [...done.values()];
  };

  return {
    /** It is about to be shown to the user. */
    asked: note("asked"),
    /** The user's yes to it was taken. */
    agreed: note("yes"),
    /** The user said no to it. */
    refused: note("no"),
    /**
     * Something is about to be done in another service. `key` tells it from anything else, and `id` is what it is done to there.
     * @returns false when an earlier try at this message has done it or begun it, and then it must not be done
     */
    begins: (entry) => write("begins", entry, (log) => !byEarlierTries(log).some(({ key }) => key === entry.key)),
    /** It is done. */
    did: note("did"),
    /** It was refused, and nothing has happened. */
    didnt: note("didnt"),
    /**
     * What earlier tries at the message of the running command have done outside, the oldest first. Each with `key`, `does` and
     * `id`, and `isSure` where it is known that it got through.
     */
    doneBefore: ({ now } = {}) => byEarlierTries(read(time(now))),
    /**
     * Why a yes can't be taken as the answer to this question.
     * @param askedAt when it was asked, should that not be in the log
     * @param isOneOfMore whether the message that asks it asks other things too, so that a "no" in the chat may be for those
     * @param yes what the reply says it is for (`readYes`); one that says what to do, such as "delete it", answers only
     *   questions about that
     * @returns `"unseen"`: it was first asked in answer to this very message, so the reply is older; `"refused"`: the user has said no
     *   to it; `"other"`: they were asked something else since, which the reply could be for; `"which"`: "both" or "all of
     *   them", and it isn't clear that this is one of those; or null
     */
    problemWith({ key, does, askedAt, isOneOfMore = false, yes, now }) {
      const at = time(now);
      const reply = { at, ...here() };
      const log = read(at);
      const own = log.filter((entry) => entry.key === key);
      const isAsk = ({ event }) => event === "asked";
      const isOfThisReply = (entry) => isSameMessage(entry, reply) || (isSameTurn(entry, reply) && at - entry.at < LONGEST_TURN_MS);
      const seen = own.findLastIndex((entry) => isAsk(entry) && !isOfThisReply(entry));
      if (seen === -1 && own.some(isAsk)) return "unseen";
      if (own.slice(seen + 1).some(({ event }) => event === "no")) return "refused";
      const it = own[seen] ?? { at: time(askedAt), turn: null, message: null };
      if (!isOneOfMore && said(it.at).some((message, index) => turnsDown(message, does, { isNext: index === 0 }))) return "refused";

      // What else waited for an answer when they wrote this one.
      const waiting = new Map();
      for (const entry of log) {
        if (entry.key === key || (yes.named && entry.does !== does) || isTogether(entry, reply)) continue;
        waiting.delete(entry.key);
        if (isAsk(entry)) waiting.set(entry.key, entry);
      }
      const others = [...waiting.values()];
      const alongside = others.filter((entry) => isTogether(entry, it));
      const later = others.filter((entry) => entry.at > it.at && !alongside.includes(entry));
      if (yes.count === 1) return later.length === 0 ? null : "other";
      // "Both" is for the last two questions, "all of them" for those of the last message.
      const isAll = yes.count === Infinity;
      const isMeant = isAll ? later.length === 0 : 1 + alongside.length + later.length <= yes.count;
      return isMeant && 1 + others.length >= (isAll ? 2 : yes.count) ? null : "which";
    },
  };
}

const time = (value) => new Date(value ?? Date.now()).getTime();
const isSameTurn = (a, b) => Boolean(a.turn) && a.turn === b.turn;
const isSameMessage = (a, b) => Boolean(a.message) && a.message === b.message;
const isTogether = (a, b) => (a.turn || b.turn ? isSameTurn(a, b) || isSameMessage(a, b) : Math.abs(a.at - b.at) < TOGETHER_MS);

/**
 * The turn the running command belongs to, and the chat message it answers.
 * Each message the user sends starts a turn, and another one when the first
 * broke off. Codex names the conversation in CODEX_THREAD_ID and writes every
 * step of it to a log with the id of its turn, so the newest line is the one of
 * the running command.
 * @returns `{ id, message }`, each telling one from another; `message` is null for a turn that no message started. Null
 *   where there is no such log, as in a terminal or a scheduled job
 */
export function currentTurn({ root, env = process.env, stateDir }) {
  const thread = env.CODEX_THREAD_ID;
  if (!/^[\w-]{8,64}$/.test(thread ?? "")) return null;
  const agents = join(root, ".openclaw/agents");
  for (const agent of listOf(agents)) {
    const sessions = join(agents, agent, "agent/codex-home/sessions");
    const name = listOf(sessions, { recursive: true }).find((entry) => entry.endsWith(`-${thread}.jsonl`));
    if (!name) continue;
    try {
      const text = readFileSync(join(sessions, name), "utf8");
      const id = /.*"turn_id":"([^"]+)"/s.exec(text)?.[1];
      return id ? { id, message: markOf(messageIn(text) ?? messageBefore(id, { root, env, stateDir, agent })) } : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * What the user has written in the chat since a time, the oldest first, from OpenClaw's record of it. That goes on when another
 * model answers, and in a new conversation. They write in one chat only, so whatever has the owner's mark is from there; what a
 * scheduled turn or a check from the terminal is told has none. Nothing of it is kept here, and without it a question is held to
 * its log.
 */
export function saidSince(since, stateDir) {
  const found = [];
  for (const agent of listOf(join(stateDir, "agents"))) {
    try {
      const database = conversationsOf(stateDir, agent);
      if (database) found.push(...written(database, since));
    } catch {
      // See above. npm run doctor says so (message-language).
    }
    const sessions = join(stateDir, "agents", agent, "sessions");
    for (const name of listOf(sessions).filter((entry) => /\.jsonl(?:\.reset\.|$)/.test(entry) && !entry.includes(".trajectory."))) {
      try {
        if (statSync(join(sessions, name)).mtimeMs < since) continue;
        for (const line of readFileSync(join(sessions, name), "utf8").split("\n")) {
          if (!line.includes('"senderIsOwner":true')) continue;
          const { role, content, timestamp } = JSON.parse(line).message;
          if (role === "user" && typeof content === "string" && timestamp > since) found.push({ at: timestamp, text: content });
        }
      } catch {
        // A file that is just being written, or of another kind.
      }
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ text }) => text);
}

/** The message the last turn in a log answers. In JSON a quote inside a text has a backslash, so no text looks like the start of a line's kind. */
function messageIn(text) {
  const turn = text.slice(text.lastIndexOf('"type":"task_started"')).split("\n");
  for (const line of turn.filter((entry) => entry.includes('"role":"user"'))) {
    try {
      const { type, payload } = JSON.parse(line);
      const message = type === "response_item" && payload.role === "user" && messageOf(textOf(payload.content));
      if (message?.number) return message;
    } catch {
      // The last line may still be on its way.
    }
  }
  return null;
}

/** The one a turn goes on with after a restart. From August 2026 on OpenClaw doesn't bring the message again. */
function messageBefore(turn, { root, env, stateDir, agent }) {
  try {
    const database = conversationsOf(stateDir ?? resolveOpenClawStateDir(env, root), agent);
    return database && goesOnWith(database, turn, Date.now() - KEPT_MS);
  } catch {
    return null;
  }
}

/** Tells one message from another, and nobody which it is. */
const markOf = (message) => message && createHash("sha256").update(`${message.chat}/${message.number}`).digest("hex").slice(0, 16);

function listOf(dir, options) {
  try {
    return readdirSync(dir, options);
  } catch {
    return [];
  }
}
