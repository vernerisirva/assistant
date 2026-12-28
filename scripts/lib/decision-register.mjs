/**
 * The register of open decisions: one private file, and what may be done with it.
 *
 * It holds only what has no record of its own elsewhere. Everything here is local and undone in a word, so tracking what the
 * user raised needs no yes; only a private matter, such as their health or their money, does, as it would in memory. Nothing
 * here creates a task, writes to anybody, or acts on what was decided.
 *
 * A register that can't be read is never written over: it is reported, and stays as it is.
 */
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, isIsoDate } from "./contract-dates.mjs";
import { assertPlainDir, ensurePrivateDir, isLink } from "./contracts.mjs";
import {
  CLOSED,
  LIMITS,
  applyAnswer,
  applyOutcome,
  backOn,
  changedFacts,
  holdsFor,
  isAnswerOnly,
  isDecision,
  isFinding,
  isOpen,
  isSameMatter,
  LOOKS_DONE,
  lastDayOf,
  likeness,
  newDecision,
  overSince,
  privateReason,
  readDecision,
  readText,
  statusOf,
  textsOf,
  withTold,
} from "./decision-record.mjs";
import { ANSWERS, readAnswer } from "./decision-words.mjs";
import { deadlineText } from "./date-words.mjs";
import { checkApproval } from "./shown-proposal.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";
import { t } from "./wording.mjs";

const VERSION = 1;
export const MOST_KEPT = 300;
/**
 * How long one that is over is kept, to tell what was settled. "Don't bring this up again" holds longer than a year, and
 * anything else until its own last day when that is later, but no longer than that.
 */
export const KEPT_DAYS = Object.freeze({ completed: 90, expired: 90, dismissed: 400 });
export const DECISION_ACTIONS = Object.freeze(["add", "update", "answer", "outcome"]);

/** @param stateDir OpenClaw's state folder */
export function createDecisionStore({ stateDir, lockTimeoutMs }) {
  const dir = join(stateDir, "decisions");
  const path = join(dir, "register.json");

  /** What was written, as it is. @throws with the code REGISTER_UNREADABLE when there is something and it can't be used */
  function written() {
    if (!existsSync(path) && !isLink(path)) return { version: VERSION, decisions: [] };
    try {
      assertPlainDir(dir, { base: stateDir });
      if (!lstatSync(path).isFile()) throw new Error("not a file");
      const document = JSON.parse(readFileSync(path, "utf8"));
      if (document?.version !== VERSION || !Array.isArray(document.decisions) || !document.decisions.every(isDecision)) throw new Error("not a register");
      return document;
    } catch {
      throw Object.assign(new Error("The register of open decisions can't be read, so nothing in it was changed. docs/setup/decisions.md says where it is and what to do."), { code: "REGISTER_UNREADABLE" });
    }
  }

  return {
    dir,
    path,
    /** What there is on that day. What was settled too long ago is gone, also while it still stands in the file. */
    read: ({ today }) => kept(written().decisions, today),
    /** Hands `work` what there is, and writes what it returns as `records`, if any, in one go. @returns what `work` returned */
    change(work, { today }) {
      ensurePrivateDir(dir, { base: stateDir });
      return withFileLockSync(
        path,
        () => {
          const result = work(kept(written().decisions, today));
          if (result.records) writeFileAtomicSync(path, `${JSON.stringify({ version: VERSION, decisions: kept(result.records, today) }, null, 2)}\n`);
          return result;
        },
        lockTimeoutMs === undefined ? {} : { timeoutMs: lockTimeoutMs },
      );
    },
    /** What someone else on this computer could read. */
    permissionProblems() {
      const check = (each, expected) => (existsSync(each) && lstatSync(each).mode & 0o077 ? [{ path: each.slice(stateDir.length + 1), expected }] : []);
      return [...check(dir, "0700"), ...check(path, "0600")];
    },
  };
}

function kept(records, today) {
  const isStillKept = (record) => {
    const status = statusOf(record, { today });
    if (!CLOSED.includes(status)) return true;
    const isWithin = (days) => addDays(overSince(record), days) >= today;
    // Until its last day a review may come upon it again, and has to know that it is settled.
    return isWithin(KEPT_DAYS[status]) || (isWithin(KEPT_DAYS.dismissed) && lastDayOf(record) >= today);
  };
  const stay = records.filter(isStillKept);
  // Should something ever add them in a loop. What is open goes last.
  return stay.length <= MOST_KEPT ? stay : stay.toSorted((a, b) => isOpen(b, { today }) - isOpen(a, { today }) || b.updatedOn.localeCompare(a.updatedOn)).slice(0, MOST_KEPT);
}

// --- What may be done with it -------------------------------------------------------

/**
 * What a scheduled turn may hand in about a matter. What it is called, its deadline and what the user said aren't its to change,
 * and the last day to act (`actBy`) may only come forward: moved back, a call would come later than the user expects.
 */
const PREPARED = Object.freeze(["options", "recommendation", "ifNothing", "missing", "actBy", "evidence"]);

/**
 * @param action one of `DECISION_ACTIONS`, or `prepare` for what a scheduled turn found (decision-preparation.mjs)
 * @param input what the assistant handed in
 * @param elsewhere the matters that have a record of their own (decision-sources.mjs), for what is said about one of them
 * @param contractAbout tells which contract in the register a name means, if any
 * @param questions where a question for a yes is noted (open-questions.mjs)
 * @param reminds whether Hilla brings a decision up by itself. While it doesn't, no reply promises that
 * @returns `{ ok, status, … }`, with a `telegramText` for the user, in the language of now, where there is one
 */
export function runDecisionAction(action, input, { store, now, today, language, questions, elsewhere = [], contractAbout = () => null, reminds = false }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("a JSON object is needed");
  const context = { now, today, language, questions, elsewhere, contractAbout, reminds };
  return withoutRecords(store.change((records) => ACTIONS[action](input, records, context), { today }));
}
const withoutRecords = ({ records, ...result }) => result;
const invalid = (...problems) => ({ ok: false, status: "invalid", problems });

const ACTIONS = {
  add({ approval, told = true, ...input }, records, { now, today, language, questions, contractAbout }) {
    const { value, problems } = readDecision(input, { today });
    if (problems) return invalid(...problems);
    const contract = contractAbout(value.subject);
    if (contract) return { ok: false, status: "kept_elsewhere", keptBy: "contract-renewals", message: `${contract.name} (${contract.id}) is in the contract register, which has its deadlines: follow the contract-renewals skill.${contract.isWatched ? "" : " It isn't watched, so nothing is said before its deadline: offer to watch it."} If this is about something else, name it so that the two can be told apart.` };
    const record = newDecision(value, { id: newId(records), today, language, told: told !== false });
    const same = alike(records, record, { today });
    if (same && isOpen(same, { today })) return { ok: false, status: "already_tracked", decision: viewOf(same, { today }), message: "This is tracked already. Use update with its id for what is new, and don't raise it as a new matter. If it is another one, name it so that the two can be told apart." };
    if (same) return { ok: false, status: "settled", decision: viewOf(same, { today }), message: `${same.state === "dismissed" ? "The user said not to bring this up again" : "This was settled"} on ${same.closedOn}, so leave it. Only when they ask for it themselves now, run answer with its id and "answer": "reopen".` };
    const refusal = privateMatter(value, { input, id: null, action: "decision.add", subject: record.subject, approval, now, questions });
    if (refusal) return refusal;
    return { ok: true, status: "tracked", records: [...records, record], decision: viewOf(record, { today }), ...(record.told ? { telegramText: trackedText(record) } : {}) };
  },

  update({ id, target, approval, told = true, ...input }, records, { now, today, questions }) {
    if (typeof id === "string" && isFinding({ id })) return { ok: false, status: "not_tracked", message: `It is only what a review asked. To note more about it, add it under a short name, with "links": ["${id}"].` };
    const { record, refusal } = findDecision(records, { id, target }, { today });
    if (refusal) return refusal;
    if (!isOpen(record, { today })) return { ok: false, status: "closed", decision: viewOf(record, { today }), message: 'It is closed. Only when the user wants it back, run answer with "answer": "reopen" first.' };
    if (Object.keys(input).length === 0) return invalid("give at least one field to change");
    const { value, problems } = readDecision(input, { today, known: record });
    if (problems) return invalid(...problems);
    const notYet = privateMatter(value, { input, id: record.id, action: "decision.update", subject: record.subject, approval, now, questions });
    if (notYet) return notYet;
    const next = { ...record, ...value, updatedOn: today };
    // What was put off can't rest past a last day that has come closer.
    if (next.restsUntil > lastDayOf(next) && next.kind !== "commitment") next.restsUntil = null;
    const saved = told === false ? next : withTold(next, today);
    const changed = record.told ? changedFacts(record, saved) : [];
    return { ok: true, status: "updated", records: replaced(records, saved), changed, decision: viewOf(saved, { today }), ...(changed.length > 0 ? { message: WHEN_CHANGED[record.state] } : {}) };
  },

  answer({ id, target, replyText, answer: given, until, choice, subject, ...extra }, records, { today, language, elsewhere, reminds }) {
    if (Object.keys(extra).length > 0) return invalid(`unknown: ${Object.keys(extra).join(", ")}. It takes id or target, replyText, and where their words don't say it answer, until and choice; and a subject for what a review asked`);
    if (typeof replyText !== "string" || !replyText.trim()) return invalid("replyText: the user's exact words");
    if (given !== undefined && !ANSWERS.includes(given)) return invalid(`answer: ${ANSWERS.join(", ")}`);
    if (until !== undefined && !(isIsoDate(until) && until > today)) return invalid("until: a day after today, YYYY-MM-DD");
    const { record, refusal } = findMatter(records, { id, target, subject }, { today, language, elsewhere });
    if (refusal) return refusal;
    const chosen = choice === undefined ? { text: null } : noteOn(record, choice, LIMITS.choice);
    if (chosen.problem) return invalid(`choice: ${chosen.problem}`);

    const said = readAnswer(replyText, { today });
    const answer = answerOf(said.answer, given);
    if (answer === null) return { ok: false, status: "says_something_else", message: `Their words read as ${said.answer}, not ${given}. Ask which of the two they mean.` };
    if (!answer) return { ok: false, status: "unclear", message: `Their words don't say one thing. When it is clear from the conversation, add "answer": one of ${ANSWERS.join(", ")}, with "until": YYYY-MM-DD for a day or "choice" for what they chose. Otherwise ask one short question.` };

    const { record: next, note, problem } = applyAnswer(record, { answer, until: until ?? said.until, choice: chosen.text }, { today });
    if (problem) return { ok: false, status: problem, decision: viewOf(record, { today }), ...PROBLEMS[problem](record) };
    return { ok: true, status: statusOf(next, { today }), answer, records: replaced(records, next), decision: viewOf(next, { today }), telegramText: answerText(answer, next, { today, note, reminds, before: record }) };
  },

  outcome({ id, target, result, how, subject, ...extra }, records, { today, language, elsewhere }) {
    if (Object.keys(extra).length > 0) return invalid(`unknown: ${Object.keys(extra).join(", ")}. It takes id or target, result and how, and a subject for what a review asked`);
    if (!["done", "failed", "unknown"].includes(result)) return invalid("result: done, failed or unknown");
    const { record, refusal } = findMatter(records, { id, target, subject }, { today, language, elsewhere });
    if (refusal) return refusal;
    if (!isOpen(record, { today })) return { ok: false, status: "closed", decision: viewOf(record, { today }), message: "It is closed already, so there is nothing to record." };
    const { text, problem } = noteOn(record, how, LIMITS.how);
    if (problem) return invalid(`how: what shows it, in a few words, such as "read back from Todoist". It ${problem}`);
    const { record: next, problem: notNow } = applyOutcome(record, { result, how: text }, { today });
    if (notNow) return { ok: false, status: notNow, decision: viewOf(record, { today }), message: "Only what the user has decided can fail. Record their decision with answer first." };
    // Whoever notes that it failed tells the user in the same reply.
    const saved = result === "done" ? next : withTold(next, today);
    return { ok: true, status: result, records: replaced(records, saved), decision: viewOf(saved, { today }), message: result === "done" ? "Say in a few words that it is done and how you know, unless they told you." : "It isn't done. Say so plainly, with what you know about why, and what they can do now." };
  },

  /** The user hears of it only when the daily check tells them, and nobody is there to ask for a yes. */
  prepare({ id, subject, looksDone, ...input }, records, { today, language, elsewhere }) {
    const unknown = Object.keys(input).filter((field) => !PREPARED.includes(field));
    if (unknown.length > 0) return invalid(`unknown: ${unknown.join(", ")}. It takes ${PREPARED.join(", ")}, and a subject for what a review asked; or looksDone in place of all these`);
    const { record, refusal } = findMatter(records, { id, subject }, { today, language, elsewhere });
    if (refusal) return refusal;
    if (!isOpen(record, { today }) || record.state === "decided") return { ok: false, status: "closed", message: "The user has settled it in the meantime, so there is nothing to prepare. Reply exactly NO_REPLY." };
    if (isFinding({ id }) && subject === undefined) return invalid('subject: what it is about, in at most five words, such as "Club championship"');
    if (looksDone !== undefined) {
      const { text, problem } = Object.keys(input).length > 0 ? { problem: "goes alone" } : noteOn(record, looksDone, LIMITS.how);
      if (problem) return invalid(`looksDone: ${problem}. It takes what shows it, in a few words, such as "the confirmation came by mail on Monday"`);
      return { ok: true, status: LOOKS_DONE, records: replaced(records, applyOutcome(record, { result: LOOKS_DONE, how: text }, { today }).record) };
    }
    const { value, problems } = readDecision({ missing: [], ...input }, { today, known: record });
    if (problems) return invalid(...problems);
    const last = lastDayOf(record);
    if (last && value.actBy !== undefined && !(value.actBy <= last)) return invalid(`actBy: ${last} is the last day to act as it is noted, and only an earlier one can take its place; leave it out otherwise`);
    if (value.recommendation && !value.evidence?.some(({ basis }) => basis === "verified")) return invalid("evidence: advice has to rest on something you read at its source, so at least one that is verified: the calendar, a mail, a task or a page. Look there first; when there is nothing to read about it, hand in only what is missing");
    if (!value.recommendation && value.missing.length === 0) return invalid("recommendation: the choice you advise, and why; or, when you can't advise, missing: what one would have to know");
    if (privateReason(...textsOf(value))) return invalid("it tells something private, which isn't kept without the user's yes; say it without that");
    return { ok: true, status: "prepared", records: replaced(records, { ...record, ...value, updatedOn: today }) };
  },
};

const WHEN_CHANGED = Object.freeze({
  open: "Say what is different from what you told them before, and why.",
  decided: "The user has decided this. Raise it again only when what is new would change their choice, and say what is new.",
});

/** The one that is about the same, an open one before one that is over. What only ran out of time can come back. */
function alike(records, record, { today }) {
  const same = records.filter((other) => isSameMatter(other, record) && statusOf(other, { today }) !== "expired");
  return same.find((other) => isOpen(other, { today })) ?? same.toSorted((a, b) => b.closedOn.localeCompare(a.closedOn))[0];
}

/**
 * Their words decide, and the assistant adds what words alone don't tell: which choice it is, and that something over is
 * open again. @returns the answer, undefined when there is none, or null when the two say different things
 */
function answerOf(said, given) {
  if (!said || !given || said === given) return said ?? given;
  const goesAlong = { chosen: ["handled", "mine", "dismiss"], reopen: ["postpone", "watch"] }[given] ?? [];
  return goesAlong.includes(said) ? said : null;
}

/** Removes one for good, on the user's word: "delete that". */
export const forgetDecision = (id, { store, today }) =>
  withoutRecords(
    store.change((records) => {
      const { record, refusal } = findDecision(records, { id }, { today });
      return refusal ?? { ok: true, status: "forgotten", records: records.filter((other) => other !== record), telegramText: t`Deleted: I no longer keep track of “${record.subject}”.` };
    }, { today }),
  );

const replaced = (records, next) => (records.some(({ id }) => id === next.id) ? records.map((record) => (record.id === next.id ? next : record)) : [...records, next]);

/** The one they mean, also when it is a matter from elsewhere. One that another skill keeps is refused, with its name. */
function findMatter(records, { id, target, subject }, { today, language, elsewhere }) {
  const matter = elsewhere.find((each) => each.id === id);
  if (subject !== undefined && !(matter && isFinding(matter))) return { refusal: invalid("subject: only for what a review asked (finding:…). Anything else has its name already") };
  if (matter?.keptBy) return { refusal: { ok: false, status: "kept_elsewhere", keptBy: matter.keptBy, message: `${matter.subject} has its record there: follow ${matter.keptBy} for this.` } };
  return matter ? recordFor(matter, records, { subject, today, language }) : findDecision(records, { id, target }, { today });
}

/** @returns `{ record }` that holds what is said about a matter from elsewhere: the one there is, or a new one; or `{ refusal }` */
function recordFor({ id, deadline, toldOn = null, asRecord }, records, { subject = asRecord.subject, today, language }) {
  const known = records.find(({ links }) => links.includes(id));
  if (known) return { record: isAnswerOnly(known) ? { ...known, deadline, ...(holdsFor(known, { deadline }) ? {} : { state: "open", restsUntil: null, closedOn: null, outcome: null }) } : known };
  if (privateReason(subject)) return { refusal: invalid("subject: tells something private; name it without that") };
  const { value, problems } = readDecision({ kind: "decision", ...asRecord, subject, deadline, links: [id] }, { today });
  // They know of it since it was asked.
  return problems ? { refusal: invalid(...problems) } : { record: withTold(newDecision(value, { id: newId(records), today, language, told: false }), toldOn ?? today) };
}

function newId(records) {
  for (;;) {
    const id = `dc-${randomBytes(4).toString("hex")}`;
    if (!records.some((record) => record.id === id)) return id;
  }
}

/** The one they mean, by its id or by their own words for it. The open ones go first. */
export function findDecision(records, { id, target }, { today }) {
  if ((id === undefined) === (target === undefined)) return { refusal: invalid("id or target: give exactly one") };
  if (id !== undefined) {
    const record = records.find((each) => each.id === id);
    return record ? { record } : { refusal: { ok: false, status: "not_found", message: "There is no such decision. Run list for what there is." } };
  }
  const scored = records.map((record) => ({ record, score: likeness(String(target).slice(0, 120), [record.subject, record.waitingFor?.who, record.waitingFor?.what].filter(Boolean).join(" ")) })).filter(({ score }) => score >= 0.5);
  const open = scored.filter(({ record }) => isOpen(record, { today }));
  const among = open.length > 0 ? open : scored;
  const best = Math.max(0, ...among.map(({ score }) => score));
  const matches = among.filter(({ score }) => score === best).map(({ record }) => record);
  if (matches.length === 1) return { record: matches[0] };
  return {
    refusal:
      matches.length === 0
        ? { ok: false, status: "not_found", message: "None fits those words. Run list, and ask which one they mean if it isn't clear." }
        : { ok: false, status: "ambiguous", candidates: matches.map(({ id: each, subject }) => ({ id: each, subject })), message: "More than one fits. Ask which one they mean." },
  };
}

/** What is written beside a decision later. What is private may go only with one the user agreed to as private. */
function noteOn(record, value, max) {
  const { text, problem } = readText(value, max);
  if (problem) return { problem };
  return privateReason(text) && !privateReason(...textsOf(record)) ? { problem: "tells something private; say it without that" } : { text };
}

function privateMatter(given, { input, id, action, subject, approval, now, questions }) {
  const reason = privateReason(...textsOf(given));
  if (!reason) return null;
  const { digest, refusal } = checkApproval({ approval, scope: action, payload: { id, input }, does: "save", now, questions });
  if (!digest) return refusal ?? null;
  return {
    ok: false,
    status: "needs_yes",
    reason,
    digest,
    telegramText: t`This is private, so I ask first: shall I keep track of “${subject}” until it's settled?`,
    message: 'Nothing is saved yet. After a plain yes, run it again unchanged with "approval": {"digest": the digest, "replyText": their exact words}. After a no, leave it.',
  };
}

/** What the assistant sees of one. */
export function viewOf(record, { today }) {
  const { id, kind, subject, question, options, recommendation, ifNothing, missing, waitingFor, deadline, actBy, evidence, source, links, answer, outcome, identifiedOn } = record;
  const status = statusOf(record, { today });
  const comesBack = CLOSED.includes(status) ? null : backOn(record, { today });
  return { id, kind, status, subject, question, options, recommendation, ifNothing, missing, waitingFor, deadline, actBy, backOn: comesBack, evidence, source, links, answer, outcome, identifiedOn };
}

// --- What the user is told ----------------------------------------------------------

const dayOf = (day) => deadlineText({ day }, { withYear: false });

function trackedText(record) {
  const last = lastDayOf(record);
  return last ? t`I'm keeping track of “${record.subject}”. The last day is ${dayOf(last)}.` : t`I'm keeping track of “${record.subject}”.`;
}

const PROBLEMS = {
  no_choice: () => ({ message: '"choice" is needed: what they chose, in a few words.' }),
  over: (record) => ({ telegramText: t`The last day for “${record.subject}” was ${dayOf(lastDayOf(record))}, so there is nothing left to decide.` }),
  no_time_left: (record) => ({ telegramText: t`“${record.subject}” can't wait: today is the last day.` }),
};

function answerText(answer, record, { today, note, reminds, before }) {
  const { subject } = record;
  const last = lastDayOf(record);
  if (answer === "handled") return t`Good, “${subject}” is done. I won't bring it up again.`;
  if (answer === "dismiss") return t`OK, I won't bring up “${subject}” again.`;
  if (answer === "mine") return last ? t`OK, you take care of “${subject}”. The last day is ${dayOf(last)}.` : t`OK, you take care of “${subject}”.`;
  if (answer === "chosen") {
    const was = before.state === "decided" ? before.answer?.choice : null;
    return [t`Noted for “${subject}”: ${record.answer.choice}.`, was && t`Before, it was: ${was}.`].filter(Boolean).join(" ");
  }
  if (!record.restsUntil) return t`“${subject}” is open again.`;
  const back = dayOf(record.restsUntil);
  const lines = note === "before_last_day" ? [t`The last day to act is ${dayOf(last)}, before the day you named.`] : [];
  if (reminds) lines.push(answer === "watch" ? t`I'll watch “${subject}” and come back when something changes, or on ${back}.` : t`OK, I'll bring up “${subject}” again on ${back}.`);
  else lines.push(t`OK, “${subject}” rests until ${back}.`, t`I don't bring decisions up by myself yet. Do you want a task in Todoist for that day?`);
  return lines.join(" ");
}
