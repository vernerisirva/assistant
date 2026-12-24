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
 * Kept for a day: a hash of each question, whether it is about saving,
 * removing or something else, and when it was asked and answered, never what
 * it says. A question the assistant asks only in its own words isn't here. A
 * file that can't be read or written stops nothing: a yes is then held to its
 * id alone.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createApprovalLog, withDecisions } from "./approval-log.mjs";
import { resolveOpenClawStateDir } from "./commands.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";

const KEPT_MS = 24 * 3_600_000;
// A terminal or a scheduled job has no turn to go by: what happens within these seconds belongs together.
const TOGETHER_MS = 20_000;
// No turn takes this long. So should two turns ever look like one, a question still can't stay unanswerable.
const LONGEST_TURN_MS = 10 * 60_000;

/** For a caller that keeps no log. */
export const NO_LOG = Object.freeze({ asked() {}, agreed() {}, refused() {}, problemWith: ({ yes }) => (yes.count > 1 ? "which" : null) });

/** The log of this checkout, for the commands the agents run, together with what was decided (approval-log.mjs). */
export function liveQuestions({ root, env = process.env, stateDir }) {
  let turn;
  const questions = createQuestionLog({ file: () => fileOf("questions.json", { root, env, stateDir }), turn: () => (turn ??= { id: currentTurn({ root, env }) }).id });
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
 * @param turn the id of the turn a command runs in (`currentTurn`), as a function
 */
export function createQuestionLog({ file, turn = () => null }) {
  /** What happened in the last day, the newest last. */
  const read = (at) => {
    try {
      const { log } = JSON.parse(readFileSync(file(), "utf8"));
      return log.filter((entry) => at - entry.at < KEPT_MS).sort((a, b) => a.at - b.at);
    } catch {
      return [];
    }
  };
  const note = (event) => ({ key, does, now }) => {
    try {
      const at = time(now);
      withFileLockSync(file(), () => writeFileAtomicSync(file(), `${JSON.stringify({ log: [...read(at), { event, key, does, at, turn: turn() }] }, null, 2)}\n`));
    } catch {
      // See above: the id still holds a yes to its question.
    }
  };

  return {
    /** It is about to be shown to the user. */
    asked: note("asked"),
    /** The user's yes to it was taken. */
    agreed: note("yes"),
    /** The user said no to it. */
    refused: note("no"),
    /**
     * Why a yes can't be taken as the answer to this question.
     * @param askedAt when it was asked, should that not be in the log
     * @param yes what the reply says it is for (`readYes`); one that says what to do, such as "delete it", answers only
     *   questions about that
     * @returns `"unseen"`: it was first asked in this very turn, so the reply is older; `"refused"`: the user has said no
     *   to it; `"other"`: they were asked something else since, which the reply could be for; `"which"`: "both" or "all of
     *   them", and it isn't clear that this is one of those; or null
     */
    problemWith({ key, does, askedAt, yes, now }) {
      const at = time(now);
      const here = turn();
      const log = read(at);
      const own = log.filter((entry) => entry.key === key);
      const isAsk = ({ event }) => event === "asked";
      const seen = own.findLastIndex((entry) => isAsk(entry) && !(here && entry.turn === here && at - entry.at < LONGEST_TURN_MS));
      if (seen === -1 && own.some(isAsk)) return "unseen";
      if (own.slice(seen + 1).some(({ event }) => event === "no")) return "refused";
      const it = own[seen] ?? { at: time(askedAt), turn: null };

      // What else waited for an answer when they wrote this one.
      const waiting = new Map();
      for (const entry of log) {
        if (entry.key === key || (yes.named && entry.does !== does) || isTogether(entry, { at, turn: here })) continue;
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
const isTogether = (a, b) => (a.turn || b.turn ? a.turn === b.turn : Math.abs(a.at - b.at) < TOGETHER_MS);

/**
 * The turn the running command belongs to, as an id that tells one from
 * another. Each message the user sends starts one. Codex names the
 * conversation in CODEX_THREAD_ID and writes every step of it to a log with
 * the id of its turn, so the newest line is the one of the running command.
 * @returns null where there is no such log, as in a terminal or a scheduled job
 */
export function currentTurn({ root, env = process.env }) {
  const thread = env.CODEX_THREAD_ID;
  if (!/^[\w-]{8,64}$/.test(thread ?? "")) return null;
  const agents = join(root, ".openclaw/agents");
  for (const agent of listOf(agents)) {
    const sessions = join(agents, agent, "agent/codex-home/sessions");
    const name = listOf(sessions, { recursive: true }).find((entry) => entry.endsWith(`-${thread}.jsonl`));
    if (!name) continue;
    try {
      return /.*"turn_id":"([^"]+)"/s.exec(readFileSync(join(sessions, name), "utf8"))?.[1] ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

function listOf(dir, options) {
  try {
    return readdirSync(dir, options);
  } catch {
    return [];
  }
}
