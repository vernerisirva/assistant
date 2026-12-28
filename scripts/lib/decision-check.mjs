/**
 * Once a day, by fixed rules: is there a decision the user should hear of now, although they didn't ask?
 *
 * There is when they wanted to be told on this day, when a last day is near and nothing is settled, when the advice they were
 * given no longer holds, when somebody's answer is late, when something they approved failed, and when two events clash. That
 * something is open is no reason by itself. What has a watch of its own, such as a contract, is left to that watch; what comes
 * up in Todoist in time is left there; and nobody is told of the same matter more than twice without having answered.
 *
 * What there is to say goes through the gate of every scheduled message (routine-notice.mjs), and at most one message a day
 * holds all of it. When one of these matters lacks advice, a turn of the assistant prepares it first (decision-preparation.mjs).
 *
 * Until the user has allowed such messages (`decisionReminders` in config/approval-policy.json), the check runs in the shadow.
 * It writes down what it would have sent, and goes on as if that had arrived and nobody had answered. It prints NO_REPLY, and
 * its job in the scheduler has no delivery either, so nothing can get out by mistake.
 */
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { projectPath, readJson } from "./config.mjs";
import { addDays, daysBetween, isIsoDate } from "./contract-dates.mjs";
import { ensurePrivateDir } from "./contracts.mjs";
import { deadlineText } from "./date-words.mjs";
import { isNamedIn } from "./decision-match.mjs";
import { factsOf, holdsFor, isFinding, isText, lastDayOf, likeness, listOf, looksDone, orNull, shaped, usualReview } from "./decision-record.mjs";
import { sentence } from "./decision-view.mjs";
import { maskCredentialShapes } from "./redact.mjs";
import { NOTICE_LIMITS, buildRoutineNotice } from "./routine-notice.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";
import { dueOn } from "./todoist-due.mjs";
import { isOpenTask } from "./todoist-duplicates.mjs";
import { standingPermission } from "./watch-messages.mjs";
import { inLanguage, t } from "./wording.mjs";

export const DECISION_CHECK = "decision-check";
export const DECISION_CHECK_JOB = "Assistant decisions: daily check";

/** What the user has allowed, as the approval policy has it. One that can't be read allows nothing. */
export function readPolicy(root) {
  try {
    return readJson(projectPath(root, "config/approval-policy.json"));
  } catch {
    return {};
  }
}
/** Whether Hilla may write to the user about a decision unasked. Until then it only notes what it would have written. */
export const mayRemind = (policy, { today }) => standingPermission(policy?.decisionReminders, { today, name: "reminding of decisions" }).authorized;
/** Whether it does: only a check that runs brings anything back, so nothing is promised while its job is switched off. */
export const isReminding = (policy, { stateDir, today }) => mayRemind(policy, { today }) && createCheckMemory({ stateDir, mode: "live" }).read().days.at(-1)?.on >= addDays(today, -2);

/** How many days before the last one it is brought up once more. Whoever holds a share has to reach their bank in time. */
const LAST_CALL_DAYS = 2;
const OFFER_CALL_DAYS = 5;
/** How long a matter is left alone after the user has heard of it, unless its last day comes first. */
const REST_DAYS = 4;
/**
 * How often they have heard of it unasked, at most, since they last said something about it, for it to be brought up once
 * more. That it is still open is worth a word only when nothing was said yet; the last call may be the second one.
 */
const HEARD_BEFORE = { open: 0, last_day: 1, undone: 1, late: 1 };
const SAME_NAME = 0.75;

const UNREADABLE = "register:unreadable";
/** What there is to say when the register can't be read: a matter like the others. */
export const unreadableRegister = () => ({ id: UNREADABLE, kind: "risk", status: "ready", subject: t`Your open decisions`, line: t`I can't read what I keep track of for you, so I may miss a last day. docs/setup/decisions.md says what to do.`, links: [], deadline: null });

// --- Whether to say something ---------------------------------------------------------

/**
 * @param views what is open (`together` in decision-sources.mjs)
 * @param records the register
 * @param memory when this check has brought a matter up, by its id (`createCheckMemory`)
 * @param sent what the user was sent by other scheduled messages, as `{ day, whatChanged, deadline }`
 * @param tasks their open Todoist tasks, or null when those can't be read
 * @param contractAbout the contract that a name means, if any: the renewal watch writes about one that is watched
 * @returns `told`, what there is reason to say today, the most pressing first, each `{ view, record, reason, was }`; and
 *   `held`, what there would be reason for and is left out, each `{ id, why }`
 */
export function decisionsToTell(views, { records, memory, sent, tasks, contractAbout, today, timezone }) {
  const told = [];
  const held = [];
  for (const view of views) {
    const record = records.find((each) => each.id === view.id || (each.links.includes(view.id) && holdsFor(each, view))) ?? null;
    // What was noted before it had a record counts for the record too.
    const noted = [...new Set([view.id, ...(record?.links ?? [])])].flatMap((id) => memory[id] ?? []);
    const heard = lastHeard(view, record, { noted, sent });
    const unanswered = noted.flatMap(({ on }) => on).filter((day) => day > (record?.answer?.on ?? ""));
    const reason = reasonToSpeak(view, record ?? (isFinding(view) ? view : null), { today, heard, unanswered });
    if (!reason) continue;
    const why = whyNot(view, record, { reason, unanswered, tasks, contractAbout, today, timezone });
    if (why) held.push({ id: view.id, why });
    else told.push({ view, record, reason, was: record?.told ?? null });
  }
  return { told: told.toSorted((a, b) => URGENCY[a.reason] - URGENCY[b.reason] || (lastDayOf(a.view) ?? "9999").localeCompare(lastDayOf(b.view) ?? "9999")), held };
}
const URGENCY = { last_day: 0, undone: 0, late: 0, changed: 1, new: 1, resumed: 2, open: 2 };

/**
 * When the user last heard of it, from anybody here (`on`), and what they know (`facts`), to see what is news to them. What
 * another message told them isn't known in detail, so it is taken to have held everything that had changed by its day.
 */
function lastHeard(view, record, { noted, sent }) {
  const isIn = ({ whatChanged, deadline }) => isNamedIn({ names: [view.subject], days: [lastDayOf(view)] }, { text: whatChanged, day: deadline });
  const byOthers = sent.filter(isIn).map(({ day }) => ({ on: day }));
  const here = noted.map(({ on, facts }) => ({ on: on.at(-1), facts }));
  const asked = view.toldOn ? [{ on: view.toldOn }] : [];
  const times = [...(record?.told ? [record.told] : []), ...here, ...asked, ...byOthers].toSorted((a, b) => b.on.localeCompare(a.on));
  const on = times[0]?.on ?? null;
  const known = times.find(({ facts }) => facts);
  return { on, facts: known && (known.on === on || record?.updatedOn > on) ? known.facts : null };
}

/**
 * @param record what the register has on it. What a review asked has none yet, and is followed up like the rest all the same
 * @param unanswered the days this check has brought it up on since they last said something about it
 */
function reasonToSpeak(view, record, { today, heard, unanswered }) {
  const last = lastDayOf(view);
  const left = last ? daysBetween(today, last) : null;
  const since = heard.on ? daysBetween(heard.on, today) : Infinity;
  /** Once in the last days, and at some distance from when they last heard of it: if need be on the last day itself. */
  const isLastCall = (days) => {
    if (left === null || left < 0 || left > days) return false;
    // The day they had picked themselves is no call.
    if (unanswered.some((day) => day >= addDays(last, -days) && day !== record?.restsUntil)) return false;
    return since >= REST_DAYS || (left === 0 && since >= (unanswered.length > 0 ? 2 : 1));
  };
  /** The day the user or the assistant had set has come, and nobody has spoken of it since. */
  const hasCome = (day) => Boolean(day) && day <= today && heard.on < day;

  // Reminders the user relies on don't come while it lasts.
  if (view.id === UNREADABLE) return since >= 7 ? "new" : null;
  if (view.keptBy === "stock-watch") return isLastCall(OFFER_CALL_DAYS) ? "last_day" : null;
  if (view.keptBy || view.status === "monitoring") return null;
  if (!heard.on && view.status === "ready") return "new";
  if (!record) return null;
  const isNews = heard.facts && heard.facts !== factsOf(record);
  if (view.status === "decided") {
    // What they chose stands, unless Hilla would advise something else now.
    if (isNews && record.recommendation && record.told?.advice && record.recommendation.choice !== record.told.advice) return "changed";
    return hasCome(record.restsUntil) || hasCome(record.reviewOn) || isLastCall(LAST_CALL_DAYS) ? "undone" : null;
  }
  if (hasCome(record.restsUntil)) return "resumed";
  if (isNews) return "changed";
  if (left < 0) return record.waitingFor && !(heard.on > last) && since >= REST_DAYS ? "late" : null;
  if (isLastCall(LAST_CALL_DAYS)) return "last_day";
  if (left !== null && left <= LAST_CALL_DAYS) return null;
  // What was noted without a word to them, because it isn't ready for a decision, waits like the rest.
  const day = heard.on ?? record.identifiedOn;
  return (record.reviewOn > day ? record.reviewOn : usualReview(record, { today: day })) <= today ? "open" : null;
}

function whyNot(view, record, { reason, unanswered, tasks, contractAbout, today, timezone }) {
  // They see that when they answer the invitation.
  if (view.isCertain === false && reason === "new") return "uncertain";
  if (record?.id === view.id && contractAbout(view.subject)?.isWatched) return "covered";
  // When it is done, as they were told it looks, there is nothing for them to answer.
  const isLeftAtThat = Object.hasOwn(HEARD_BEFORE, reason) && looksDone(view) && unanswered.some((day) => day >= view.outcome.on);
  if (isLeftAtThat || unanswered.length > HEARD_BEFORE[reason]) return "told_enough";
  return (record?.id === view.id || isFinding(view)) && isInTodoist(view, { reason, tasks, today, timezone }) ? "in_todoist" : null;
}

/**
 * Whether the user meets it in Todoist in time, so that nobody has to say it twice. A task that is linked stands for the
 * decision itself. One that only has a like name may be about something beside it, so it isn't trusted with the last call,
 * except for what a review asked: that has no links, and a task is how they may have taken it up.
 */
function isInTodoist(view, { reason, tasks, today, timezone }) {
  if (reason === "changed") return false;
  const linked = view.links.filter((link) => link.startsWith("todoist:")).map((link) => link.slice("todoist:".length));
  // It may have been done there. Tomorrow that can be seen.
  if (tasks === null) return linked.length > 0 && reason === "open";
  const inTime = reason === "resumed" ? today : lastDayOf(view);
  const isNamed = ({ content }) =>
    isFinding(view)
      ? isNamedIn({ names: [content], days: [view.deadline] }, { text: `${view.name} ${view.question}`, day: view.deadline })
      : reason === "open" && likeness(view.subject, content) >= SAME_NAME;
  return tasks.some((task) => {
    const day = isOpenTask(task) && task.due?.date ? dueOn(task.due, timezone).date : null;
    return day && !(day > inTime) && (linked.includes(String(task.id)) || isNamed(task));
  });
}

/**
 * What there is to tell once one of them was prepared: as it stands by then, in case the user has settled something in the
 * meantime. That there is advice now is no news by itself, so the matter comes for the reason there was before.
 * @param prepared the entry that was handed to a turn (decision-preparation.mjs)
 */
export function toldAfterPreparing({ told, held }, { view, record, reason }) {
  const isIt = (entry) => (record ? entry.record?.id === record.id : entry.record?.links.includes(view.id));
  return { told: told.map((entry) => (entry.reason === "changed" && isIt(entry) ? { ...entry, reason } : entry)), held };
}

// --- What to say ----------------------------------------------------------------------

const KIND = { changed: "change", late: "risk", undone: "risk" };

/**
 * The message for what there is to tell, after the gate.
 * @param language the one to write to the user in
 * @param languageFor the one for a record: what it says was written in the language they spoke of it in
 * @returns `text`, or null when there is nothing; `told`, what is in it; `held`, what the gate left out; and `notice`, the
 *   gate's own account for the log
 */
export function writeMessage(told, { today, now, timezone, language, languageFor = () => language }) {
  return inLanguage(language, () => {
    const spoken = told.map((entry) => ({ ...entry, parts: entry.view.line ? partsOf(entry, { today }) : inLanguage(languageFor(entry.record), () => partsOf(entry, { today })) }));
    const items = spoken.map(({ view, reason, parts }) => ({
      kind: KIND[reason] ?? (view.id.startsWith("clash:") ? "conflict" : view.id.startsWith("approval:") ? "failure" : view.kind === "commitment" ? "decision" : view.kind),
      whatChanged: parts.join(" "),
      whyItMatters: view.ifNothing ?? parts[0],
      decision: parts.at(-1),
      deadline: lastDayOf(view) >= today ? lastDayOf(view) : null,
      source: "the register of open decisions",
    }));
    // What was said before is known by matter here (`memory`), which says more than the same words do.
    const notice = buildRoutineNotice(DECISION_CHECK, { items }, { timezone, now, final: true, language });
    const leftOut = new Map(notice.dropped.map(({ index, reasons }) => [index, reasons[0]]));
    const included = spoken.filter((_, index) => !leftOut.has(index));
    const inFull = included.slice(0, NOTICE_LIMITS.items).map(({ parts }) => parts.join(included.length === 1 ? "\n\n" : " "));
    const rest = included.slice(NOTICE_LIMITS.items).map(({ view }) => (lastDayOf(view) ? `${view.subject} (${dayOf(lastDayOf(view))})` : view.subject));
    const text = [...inFull, ...(rest.length > 0 ? [t`Also open: ${rest.join("; ")}.`] : [])].join("\n\n");
    const held = spoken.flatMap(({ view }, index) => (leftOut.has(index) ? [{ id: view.id, why: leftOut.get(index) }] : []));
    // What it asks has its record already, so the log of what was sent keeps no question of it.
    const findings = notice.findings.map(({ decision, ...finding }) => finding);
    return { text: text ? maskCredentialShapes(text) : null, told: included, held, notice: { ...notice, findings } };
  });
}

const dayOf = (day) => deadlineText({ day }, { withYear: false });

/** One matter in up to three parts: what matters and by when, what Hilla found and recommends, and what the user has to say. */
function partsOf({ view, record, reason, was }, { today }) {
  const last = lastDayOf(view);
  const byWhen = last && (last < today ? t`The last day was ${dayOf(last)}.` : last === today ? t`Today is the last day.` : last === addDays(today, 1) ? t`Tomorrow is the last day.` : t`The last day is ${dayOf(last)}.`);
  const all = (...sentences) => sentences.filter(Boolean).join(" ");
  const parts = (...found) => found.filter(Boolean);

  if (reason === "undone") return [all(record.answer.choice ? t`You decided on “${record.subject}”: ${record.answer.choice}.` : t`You were going to take care of “${record.subject}”.`, byWhen), t`Is it done?`];
  if (looksDone(view)) return [all(t`“${view.subject}” looks done.`, sentence(view.outcome.how), byWhen), t`Is that right?`];
  if (isFinding(view)) return [all(reason === "open" && t`This is still open.`, byWhen, sentence(view.name)), sentence(view.question)];
  // What else comes from elsewhere has its own words, with the question in them.
  if (view.line) return [all(reason === "resumed" && t`You wanted to come back to this.`, view.line, view.keptBy && t`Is that settled?`)];
  const comesBack = record?.answer?.kind === "watch" ? t`You asked me to keep an eye on “${view.subject}”.` : t`You wanted to come back to “${view.subject}”.`;
  if (view.waitingFor) {
    const { who, what } = view.waitingFor;
    if (reason === "late") return [t`You needed this from ${who} by ${dayOf(last)}, and I haven't seen it: ${what}.`, t`Shall I draft a reminder?`];
    const needed = last && (last === today ? t`You need it today.` : last === addDays(today, 1) ? t`You need it by tomorrow.` : last > today && t`You need it by ${dayOf(last)}.`);
    return [all(reason === "resumed" && comesBack, t`You're still waiting for ${who}, as far as I know: ${what}.`, needed), t`Shall I draft a reminder?`];
  }

  const opening = {
    last_day: () => (last === today ? t`Today is the last day for “${view.subject}”.` : last === addDays(today, 1) ? t`Tomorrow is the last day for “${view.subject}”.` : t`The last day for “${view.subject}” is ${dayOf(last)}.`),
    resumed: () => all(comesBack, byWhen),
    changed: () => all(t`There is news about “${view.subject}”.`, last && was?.lastDay && was.lastDay !== last ? t`The last day is now ${dayOf(last)}.` : byWhen),
    new: () => all(t`“${view.subject}” needs a decision from you.`, byWhen),
    open: () => all(t`“${view.subject}” is still open.`, byWhen),
  }[reason]();
  const { recommendation, options, missing, ifNothing } = view;
  const isNewAdvice = recommendation && was?.advice && was.advice !== recommendation.choice;
  return parts(
    all(opening, ifNothing && t`If you do nothing: ${ifNothing}.`, view.outcome?.result === "failed" && t`It was tried and failed.`),
    all(
      recommendation && (isNewAdvice ? t`I now recommend: ${recommendation.choice}. Before, it was: ${was.advice}.` : t`I recommend: ${recommendation.choice}.`),
      recommendation?.why && sentence(recommendation.why),
      missing.length > 0 && t`Not known yet: ${missing.join(", ")}.`,
    ),
    all(sentence(view.question), !recommendation && options.length > 0 && t`The choices: ${options.map(({ name }) => name).join(", ")}.`),
  );
}

// --- What was said, and what would have been ----------------------------------------------

/** How long a text is kept, like that of every scheduled message, and how long it is known that a matter was brought up. */
const TEXT_DAYS = 35;
const MATTER_DAYS = 400;

/**
 * The check's own notes: which matter it brought up on which days, and each day's message with what was held back. The shadow
 * has notes of its own, so what was never sent isn't taken for said once the real messages begin.
 */
export function createCheckMemory({ stateDir, mode }) {
  const dir = join(stateDir, "decisions");
  const path = join(dir, "check.json");
  const written = () => {
    const document = JSON.parse(readFileSync(path, "utf8"));
    if (document?.version !== 1 || !["shadow", "live"].every((each) => isNotes(document[each]))) throw new Error("not the check's notes");
    return document;
  };
  return {
    mode,
    /** `{ matters, days }`. Notes that can't be read count as none: a matter may then be told once too often. */
    read() {
      try {
        return written()[mode];
      } catch {
        return emptyNotes();
      }
    },
    note({ today, told, held, text, unread }) {
      ensurePrivateDir(dir, { base: stateDir });
      withFileLockSync(path, () => {
        let document = { version: 1, shadow: emptyNotes(), live: emptyNotes() };
        try {
          document = written();
        } catch (error) {
          if (error.code !== "ENOENT") renameSync(path, `${path}.damaged`);
        }
        const { matters, days } = document[mode];
        for (const { view, record } of told) matters[view.id] = { on: [...(matters[view.id]?.on ?? []), today].slice(-20), ...(record ? { facts: factsOf(record) } : {}) };
        const entry = { on: today, text, told: told.map(({ view, reason }) => ({ id: view.id, reason })), held, unread };
        document[mode] = {
          matters: Object.fromEntries(Object.entries(matters).filter(([, { on }]) => addDays(on.at(-1), MATTER_DAYS) >= today)),
          // A second check on a day adds to the first one.
          days: [...days, entry].filter(({ on }) => addDays(on, TEXT_DAYS) >= today),
        };
        writeFileAtomicSync(path, `${JSON.stringify(document, null, 2)}\n`);
      });
    },
    /** What was noted about one matter goes with it, in both kinds of notes, and so do the messages it was in. @param ids its own, and what it is linked to */
    forget(ids) {
      try {
        written();
      } catch {
        return;
      }
      withFileLockSync(path, () => {
        const without = ({ matters, days }) => ({
          matters: Object.fromEntries(Object.entries(matters).filter(([id]) => !ids.includes(id))),
          days: days.filter(({ told, held }) => ![...told, ...held].some(({ id }) => ids.includes(id))),
        });
        const document = written();
        writeFileAtomicSync(path, `${JSON.stringify({ version: 1, shadow: without(document.shadow), live: without(document.live) }, null, 2)}\n`);
      });
    },
  };
}
const emptyNotes = () => ({ matters: {}, days: [] });
const isTold = shaped({ on: (days) => days?.length > 0 && listOf(isIsoDate)(days) }, { facts: isText });
const isNotes = shaped({
  matters: (matters) => shaped({})(matters) && Object.values(matters).every(isTold),
  days: listOf(shaped({ on: isIsoDate, text: orNull(isText), told: listOf(shaped({ id: isText, reason: isText })), held: listOf(shaped({ id: isText, why: isText })) })),
});

/** The last message of the past week, `{ on, text }`, or null: the chat doesn't see what a scheduled job sends. */
export const lastMessage = ({ days }, { today }) => days.findLast(({ on, text }) => text && addDays(on, 7) >= today) ?? null;

/** The last weeks of the check in the language of now: what it sent, or in the shadow would have sent, and what it held back. */
export function formatCheckLog({ days }, { mode }) {
  const first = days[0]?.on;
  const messages = days.filter(({ text }) => text);
  const opening = mode === "live" ? t`I bring decisions up by myself when there is a reason to.` : t`I don't bring decisions up by myself yet. I only note what I would have said.`;
  if (!first) return [opening, t`There has been no check so far.`].join(" ");
  const checked = new Set(days.map(({ on }) => on)).size;
  const counted = messages.length === 0 ? t`Days checked since ${dayOf(first)}: ${checked}. There was nothing to say.` : t`Days checked since ${dayOf(first)}: ${checked}. Messages: ${messages.length}.`;
  const mattersBy = Map.groupBy(new Set(days.flatMap(({ held }) => held.map(({ id, why }) => `${why} ${id}`))), (key) => key.split(" ")[0]);
  const heldBack = [...mattersBy].map(([why, matters]) => `• ${(WHY_HELD[why] ?? WHY_HELD.gate)()}: ${matters.length}`);
  return [`${opening} ${counted}`, ...messages.toReversed().map(({ on, text }) => `${dayOf(on)}:\n${text}`), ...(heldBack.length > 0 ? [[t`Held back:`, ...heldBack].join("\n")] : [])].join("\n\n");
}
const WHY_HELD = {
  covered: () => t`the contract watch writes about it`,
  in_todoist: () => t`it comes up in Todoist in time`,
  told_enough: () => t`you had heard of it often enough`,
  uncertain: () => t`you haven't accepted the invitation`,
  gate: () => t`it asked nothing of you or was too late`,
};

// --- The job ----------------------------------------------------------------------------

/**
 * The job in the scheduler. In the shadow it has no delivery at all.
 * @param isLive whether the user has allowed the messages
 */
export function buildDecisionCheckJob({ decisionCheck, timezone }, { isLive, telegramUserId, projectRoot, nodePath }) {
  const [, hour, minute] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(decisionCheck?.time) ?? [];
  if (!hour) throw new Error("config/schedules.json: decisionCheck needs a time as HH:mm.");
  if (isLive && !/^\d{5,}$/.test(String(telegramUserId))) throw new Error("TELEGRAM_USER_ID is required for a check that sends messages.");
  return {
    name: DECISION_CHECK_JOB,
    description: isLive
      ? "Daily: brings up an open decision when there is a reason to. A model runs only to prepare one first that lacks advice."
      : "Daily: notes which open decisions it would have brought up, and sends nothing. A model runs only to prepare one first that lacks advice.",
    argv: [nodePath, "scripts/decisions.mjs", "check", "--scheduled"],
    cwd: projectRoot,
    schedule: { expr: `${Number(minute)} ${Number(hour)} * * *`, tz: timezone },
    timeoutSeconds: decisionCheck.jobTimeoutSeconds,
    delivery: isLive ? { channel: "telegram", to: `telegram:${telegramUserId}`, accountId: "main" } : null,
  };
}
