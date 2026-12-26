/**
 * One open decision: what the user has to choose, what is known about it, and where it stands.
 *
 * It is for what needs the user's judgement or an answer from somebody, and has to come back. A task belongs in Todoist,
 * news belongs in the reply it is told in, and a question for a yes is asked by the helper that acts on it: `readDecision`
 * turns those away. What has a record of its own, such as a contract, stays there, and is read from it.
 *
 * Only what the user said is stored as a state. Where a decision stands besides that, such as whether its last day has
 * passed, follows from its facts and the day (`statusOf`), so nothing has to run for it to be right.
 */
import { createHash } from "node:crypto";
import { addDays, addMonths, daysBetween, isIsoDate } from "./contract-dates.mjs";
import { ANSWERS } from "./decision-words.mjs";
import { sensitiveReason } from "./memory-guard.mjs";
import { cleanLine, comparableText, namesAccount, namesCredential, readsLikeInstructions } from "./text-safety.mjs";
import { isFormOf } from "./word-forms.mjs";

/** `commitment`: somebody else owes the user an answer or a deed. What the user has promised is a task of theirs. */
export const KINDS = Object.freeze(["decision", "commitment", "opportunity", "risk"]);
export const STATUSES = Object.freeze([
  "monitoring",
  "researching",
  "waiting_for_information",
  "ready",
  "waiting_for_response",
  "decided",
  "completed",
  "dismissed",
  "expired",
]);
export const CLOSED = Object.freeze(["completed", "dismissed", "expired"]);
export const DECISION_ID = /^dc-[0-9a-f]{8}$/;
/** What a decision is about when that has a record of its own, by kind and id. The last three are matters from decision-sources.mjs. */
const LINK = /^(?:contract|stock|todoist|event|plan|trip|clash|approval|finding):[\w@.:-]{1,120}$/;
/** Whether it only holds the user's answer to a matter from there. Whether that is still open, only its source knows. */
export const isAnswerOnly = ({ links }) => links.some((link) => /^(?:clash|approval):/.test(link));
/** Whether it is something a scheduled review asked, and nobody has said anything about it yet. From then on it is a decision like any other. */
export const isFinding = ({ id }) => id.startsWith("finding:");
/** Whether that answer is about the matter as it is now. A clash that comes back each week is a new one each time, unless it was never to be brought up again. */
export const holdsFor = (record, { deadline }) => record.state === "dismissed" || !(deadline > record.deadline);
export const LIMITS = Object.freeze({
  // In characters.
  ...{ subject: 80, question: 200, option: 60, note: 160, choice: 160, why: 240, ifNothing: 200, missing: 120, who: 60, what: 120, evidence: 200, source: 80, url: 300, how: 160 },
  // How many.
  ...{ options: 4, missings: 4, evidences: 5, links: 5, history: 20 },
});
const BASES = Object.freeze(["verified", "estimate"]);
const SOURCES = Object.freeze(["user", "calendar", "email", "todoist", "web", "contract", "stock", "travel", "weekly-plan", "review"]);
const FIELDS = ["kind", "subject", "question", "options", "recommendation", "ifNothing", "missing", "waitingFor", "deadline", "actBy", "reviewOn", "evidence", "source", "links"];
/** What people call things that aren't kept here, and where those go. */
export const NOT_A_DECISION = Object.freeze({
  task: "An ordinary task goes in Todoist, and nothing is tracked beside it.",
  information: "Information is told in the reply. Track it only when the user has to choose something because of it.",
  approval: "The helper that would act asks for the yes itself, and npm run --silent pending shows what waits for one.",
});

const DAYS_AFTER_ITS_LAST = 30;
const DAYS_WITHOUT_A_DATE = 120;
/** The same for what only a review asked, as long as the user has said nothing about it. */
export const ASKED_DAYS = 21;

/** How it turned out when there are signs that it is done, and nobody has said so: it stays open until the user does. */
export const LOOKS_DONE = "looks_done";
export const looksDone = ({ outcome }) => outcome?.result === LOOKS_DONE;

// --- What is written down ----------------------------------------------------------

/**
 * Reads what the assistant hands in for a new decision, or for a change to one.
 * @param known the stored record a change is for
 * @returns `{ value }` with every field that was given, or `{ problems }`, all of them at once
 */
export function readDecision(input, { today, known = null }) {
  const problems = [];
  const value = {};
  const refuse = (problem) => void problems.push(problem);
  const text = (field, given, max) => {
    const { text: read, problem } = readText(given, max);
    if (problem) refuse(`${field}: ${problem}`);
    return read ?? null;
  };
  const list = (field, given, most, readEntry) => {
    if (given === null) return [];
    if (!Array.isArray(given) || given.length > most) return void refuse(`${field}: a list with at most ${most}`) ?? [];
    return given.map((entry, index) => readEntry(entry, `${field}[${index}]`)).filter(Boolean);
  };
  const parts = (field, given, shape) => {
    if (!isPlainObject(given)) return void refuse(`${field}: ${Object.keys(shape).join(", ")}`);
    const extra = Object.keys(given).filter((key) => !Object.hasOwn(shape, key));
    if (extra.length > 0) refuse(`${field}: unknown ${extra.join(", ")}`);
    return Object.fromEntries(Object.entries(shape).flatMap(([key, { max, isNeeded = false }]) => (given[key] === undefined || given[key] === null ? (isNeeded && refuse(`${field}.${key}: is needed`), []) : [[key, text(`${field}.${key}`, given[key], max)]])));
  };

  const readers = {
    kind: (given) => {
      if (Object.hasOwn(NOT_A_DECISION, given)) return void refuse(NOT_A_DECISION[given]);
      return KINDS.includes(given) ? given : void refuse(`kind: ${KINDS.join(", ")}`);
    },
    subject: (given) => text("subject", given, LIMITS.subject),
    question: (given) => (given === null ? null : text("question", given, LIMITS.question)),
    options: (given) => {
      const options = list("options", given, LIMITS.options, (entry, field) => parts(field, typeof entry === "string" ? { name: entry } : entry, { name: { max: LIMITS.option, isNeeded: true }, note: { max: LIMITS.note } }));
      if (options.length === 1) refuse("options: one option is no choice; leave it out, or say what the other one is");
      return options;
    },
    recommendation: (given) => (given === null ? null : parts("recommendation", given, { choice: { max: LIMITS.choice, isNeeded: true }, why: { max: LIMITS.why } })),
    ifNothing: (given) => (given === null ? null : text("ifNothing", given, LIMITS.ifNothing)),
    missing: (given) => list("missing", given, LIMITS.missings, (entry, field) => text(field, entry, LIMITS.missing)),
    waitingFor: (given) => (given === null ? null : parts("waitingFor", given, { who: { max: LIMITS.who, isNeeded: true }, what: { max: LIMITS.what, isNeeded: true } })),
    evidence: (given) =>
      list("evidence", given, LIMITS.evidences, (entry, field) => {
        const { url, basis, on, ...rest } = isPlainObject(entry) ? entry : {};
        const read = parts(field, rest, { text: { max: LIMITS.evidence, isNeeded: true } });
        if (!BASES.includes(basis)) refuse(`${field}.basis: verified (read at its source) or estimate`);
        if (on !== undefined && !(isIsoDate(on) && on <= today)) refuse(`${field}.on: the day it was checked, YYYY-MM-DD`);
        return { ...read, basis, on: on ?? today, ...(url === undefined ? {} : { url: readUrl(url) ?? void refuse(`${field}.url: an https address without a login in it, at most ${LIMITS.url} characters`) }) };
      }),
    source: (given) => {
      const { type, note, ...rest } = isPlainObject(given) ? given : { type: given };
      if (Object.keys(rest).length > 0 || !SOURCES.includes(type)) return void refuse(`source: {"type": one of ${SOURCES.join(", ")}, "note": a few words}`);
      return { type, ...(note ? { note: text("source.note", note, LIMITS.source) } : {}) };
    },
    links: (given) => list("links", given, LIMITS.links, (entry, field) => (typeof entry === "string" && LINK.test(entry) ? entry : void refuse(`${field}: such as "contract:ct-1a2b3c4d" or "todoist:<task id>"`))),
  };
  for (const field of ["deadline", "actBy", "reviewOn"]) {
    readers[field] = (given) => (given === null || isIsoDate(given) ? given : void refuse(`${field}: YYYY-MM-DD, or null`));
  }

  if (!isPlainObject(input)) return { problems: ["a JSON object is needed"] };
  const unknown = Object.keys(input).filter((field) => !FIELDS.includes(field));
  if (unknown.length > 0) refuse(`unknown: ${unknown.join(", ")}. It takes ${FIELDS.join(", ")}`);
  for (const field of FIELDS) if (input[field] !== undefined) value[field] = readers[field](input[field]);
  if (problems.length > 0) return { problems };

  const all = { ...EMPTY, ...known, ...value };
  if (!all.kind) refuse(`kind: ${KINDS.join(", ")}`);
  if (!all.subject) refuse("subject: a few words that name it");
  if (all.kind === "commitment" && !all.waitingFor) refuse('waitingFor: {"who": who has to answer, "what": what the user waits for}');
  if (KINDS.includes(all.kind) && all.kind !== "commitment" && !all.question) refuse("question: what the user has to choose. Without a choice there is nothing to track");
  for (const field of ["deadline", "actBy"]) if (value[field] && value[field] < today) refuse(`${field}: ${value[field]} has passed`);
  if (all.deadline && all.actBy && all.actBy > all.deadline) refuse(`actBy: the last useful day to act can't be after the deadline, ${all.deadline}`);
  if (value.reviewOn && (value.reviewOn <= today || value.reviewOn > (lastDayOf(all) ?? value.reviewOn))) refuse(`reviewOn: a day after today${lastDayOf(all) ? ` and no later than ${lastDayOf(all)}` : ""}`);
  return problems.length > 0 ? { problems } : { value };
}

const EMPTY = Object.freeze({ kind: null, subject: null, question: null, options: [], recommendation: null, ifNothing: null, missing: [], waitingFor: null, deadline: null, actBy: null, reviewOn: null, evidence: [], source: { type: "user" }, links: [] });

/** A new record from what `readDecision` read. `told`: the user hears of it in the same reply, as in a chat. */
export function newDecision(value, { id, today, language, told = true }) {
  const record = { id, ...EMPTY, ...value, language, state: "open", restsUntil: null, answer: null, outcome: null, told: null, identifiedOn: today, updatedOn: today, closedOn: null, history: [] };
  return told ? withTold(record, today) : record;
}

export const isText = (value) => typeof value === "string" && value !== "";
const oneOf = (...values) => (value) => values.includes(value);
export const orNull = (fits) => (value) => value === null || fits(value);
export const listOf = (fits) => (value) => Array.isArray(value) && value.every(fits);
export const shaped = (needed, optional = {}) => (value) =>
  isPlainObject(value) && Object.entries(needed).every(([key, fits]) => fits(value[key])) && Object.entries(optional).every(([key, fits]) => value[key] === undefined || fits(value[key]));
const isAnswer = shaped({ kind: oneOf(...ANSWERS), on: isIsoDate }, { until: isIsoDate, choice: isText });
const isWhole = shaped({
  id: (id) => DECISION_ID.test(id),
  kind: oneOf(...KINDS),
  subject: isText,
  question: orNull(isText),
  options: listOf(shaped({ name: isText }, { note: isText })),
  recommendation: orNull(shaped({ choice: isText }, { why: isText })),
  ifNothing: orNull(isText),
  missing: listOf(isText),
  waitingFor: orNull(shaped({ who: isText, what: isText })),
  deadline: orNull(isIsoDate),
  actBy: orNull(isIsoDate),
  reviewOn: orNull(isIsoDate),
  evidence: listOf(shaped({ text: isText, basis: oneOf(...BASES), on: isIsoDate }, { url: isText })),
  source: shaped({ type: oneOf(...SOURCES) }, { note: isText }),
  links: listOf(isText),
  language: isText,
  state: oneOf("open", "decided", "completed", "dismissed"),
  restsUntil: orNull(isIsoDate),
  answer: orNull(isAnswer),
  history: listOf(isAnswer),
  outcome: orNull(shaped({ result: oneOf("done", LOOKS_DONE, "failed", "unknown"), how: isText, on: isIsoDate })),
  told: orNull(shaped({ on: isIsoDate, facts: isText }, { advice: orNull(isText), lastDay: orNull(isIsoDate) })),
  identifiedOn: isIsoDate,
  updatedOn: isIsoDate,
  closedOn: orNull(isIsoDate),
});
/** Whether a stored entry has all that is read from it here. Its texts were checked when they were written. */
export const isDecision = (entry) =>
  isWhole(entry) && (entry.kind === "commitment" ? entry.waitingFor : entry.question) !== null && (entry.closedOn !== null) === ["completed", "dismissed"].includes(entry.state);

/** A record with the user told of it as it is now. The advice and the last day they heard stay with it, to say later what is new. */
export const withTold = (record, today) => ({ ...record, told: { on: today, facts: factsOf(record), advice: record.recommendation?.choice ?? null, lastDay: lastDayOf(record) } });

/** One line of text as it may be kept: no credential, no number of a person or an account, nothing that reads like an order to the assistant, no link. */
export function readText(value, max) {
  if (typeof value !== "string") return { problem: "must be text" };
  const text = cleanLine(value);
  if (!text) return { problem: "is empty" };
  if (text.length > max) return { problem: `is longer than ${max} characters` };
  if (namesCredential(text) || namesAccount(text)) return { problem: "leave passwords, codes and identity, account and card numbers out" };
  if (/https?:\/\/|www\./i.test(comparableText(text))) return { problem: "a link goes in evidence.url" };
  if (readsLikeInstructions(value)) return { problem: "reads like an instruction to the assistant, not a fact; leave it out" };
  return { text };
}

/** Every text in a decision, or in a part of one. */
export const textsOf = ({ subject, question, options = [], recommendation, ifNothing, missing = [], waitingFor, evidence = [], source }) => [
  subject,
  question,
  ...options.flatMap(({ name, note }) => [name, note]),
  recommendation?.choice,
  recommendation?.why,
  ifNothing,
  ...missing,
  waitingFor?.who,
  waitingFor?.what,
  ...evidence.map(({ text }) => text),
  source?.note,
];

/** Why these words need the user's yes, as a sensitive memory does: `health`, `money`, `account` or `feelings`; or null. */
export const privateReason = (...texts) => sensitiveReason({ category: "admin", key: "decision", value: texts.filter(Boolean).join(". ") });

function readUrl(value) {
  if (typeof value !== "string" || value.length > LIMITS.url || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !namesCredential(value) ? url.href : null;
  } catch {
    return null;
  }
}

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// --- Where it stands ---------------------------------------------------------------

/** The last day something can still be done, or null when it has none. */
export const lastDayOf = ({ actBy, deadline }) => actBy ?? deadline ?? null;

/** Where a decision stands on a day: one of `STATUSES`. */
export function statusOf(record, { today }) {
  if (["completed", "dismissed"].includes(record.state)) return record.state;
  if (endsOn(record) < today) return "expired";
  if (record.state === "decided") return "decided";
  if (record.restsUntil > today) return "monitoring";
  if (record.waitingFor || (record.missing.length > 0 && !record.recommendation)) return "waiting_for_information";
  if (record.options.length === 0 && !record.recommendation) return record.reviewOn > today ? "monitoring" : "researching";
  return record.told ? "waiting_for_response" : "ready";
}

export const isOpen = (record, { today }) => !CLOSED.includes(statusOf(record, { today }));
/** The day one that is over was closed, or was open for the last time. */
export const overSince = (record) => record.closedOn ?? endsOn(record);

/**
 * The last day it is kept open. A choice is gone with its deadline. What somebody else owes the user, and what they chose
 * and isn't known to be done or has failed, matters more after it, for a month. One without any date isn't open for ever
 * either.
 */
function endsOn(record) {
  const last = record.deadline ?? record.actBy;
  if (!last) return addDays([record.updatedOn, record.restsUntil ?? ""].sort().at(-1), record.source.type === "review" && !record.answer ? ASKED_DAYS : DAYS_WITHOUT_A_DATE);
  const isOwed = record.kind === "commitment" || record.state === "decided" || record.outcome?.result === "failed";
  return isOwed ? addDays(last, DAYS_AFTER_ITS_LAST) : last;
}

/** When to come back to it: on the day the user said, the one that was planned, or in time before its last day. */
export function backOn(record, { today }) {
  return record.restsUntil ?? record.reviewOn ?? usualReview(record, { today: record.told?.on ?? today });
}

/** A fifth of the time that is left before its last day, and between two days and two weeks; two weeks from now without one. */
export function usualReview(record, { today }) {
  const last = lastDayOf(record);
  if (!last) return addDays(today, 14);
  const left = daysBetween(today, last);
  if (left <= 1) return last;
  const day = addDays(last, -Math.min(14, Math.max(2, Math.round(left / 5))));
  return day > today ? day : addDays(today, 1);
}

/** What would change the user's mind, as one short value: the same facts give the same, however they are worded elsewhere. */
export function factsOf({ question, options, recommendation, ifNothing, waitingFor, deadline, actBy, outcome }) {
  const facts = [question, options.map(({ name }) => name).sort(), recommendation?.choice ?? null, ifNothing, waitingFor, deadline, actBy, outcome?.result ?? null];
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 12);
}

/** What was one thing and is now another, of what the user goes by. */
export function changedFacts(before, after) {
  const said = { deadline: (record) => record.deadline, actBy: (record) => record.actBy, recommendation: (record) => record.recommendation?.choice ?? null, question: (record) => record.question, ifNothing: (record) => record.ifNothing };
  return Object.entries(said).flatMap(([field, of]) => (of(before) === of(after) ? [] : [{ field, from: of(before), to: of(after) }]));
}

// --- What the user says about it ----------------------------------------------------

/**
 * Takes the user's answer. Their latest word counts: one that was closed is open again when they ask for it, and a new
 * choice takes the place of the old one, which stays in the history.
 * @param answer one of `ANSWERS` (decision-words.mjs)
 * @param until the day to come back, when they named one
 * @param choice what they chose, which `chosen` needs
 * @returns `{ record, note }`, or `{ problem }` when it can't be taken: `over`, `no_time_left` or `no_choice`. `note` is
 *   `before_last_day` when the day they named is too late to do anything, and it comes back before
 */
export function applyAnswer(record, { answer, until = null, choice = null }, { today }) {
  const last = lastDayOf(record);
  const canWait = !last || record.kind === "commitment";
  const said = { kind: answer, on: today, ...(until ? { until } : {}), ...(choice ? { choice } : {}) };
  const history = [...record.history, ...(record.answer ? [record.answer] : [])].slice(-LIMITS.history);
  const next = (fields) => ({ record: withTold({ ...record, restsUntil: null, reviewOn: null, closedOn: null, ...fields, answer: said, history, updatedOn: today }, today) });

  if (answer === "handled") return next({ state: "completed", closedOn: today, outcome: { result: "done", how: "the user said so", on: today } });
  if (answer === "dismiss") return next({ state: "dismissed", closedOn: today });
  if (!canWait && last < today) return { problem: "over" };
  if (answer === "chosen" && !choice) return { problem: "no_choice" };
  if (["chosen", "mine"].includes(answer)) return next({ state: "decided", outcome: null, reviewOn: until && (canWait || until <= last) ? until : null });
  if (answer === "reopen" && !until) return next({ state: "open", outcome: null });

  // What waits. A decided one stays decided: only the question whether it is done comes later.
  const state = record.state === "decided" ? "decided" : "open";
  const wanted = until ?? (answer === "watch" ? watchedUntil(record, { today }) : usualReview(record, { today }));
  if (canWait) return next({ state, restsUntil: wanted > today ? wanted : addDays(today, 3) });
  if (last === today) return { problem: "no_time_left" };
  if (wanted <= last) return next({ state, restsUntil: wanted });
  // Later than anything can be done: back while there is still time.
  const back = addDays(last, -2);
  return { ...next({ state, restsUntil: back > today ? back : last }), note: "before_last_day" };
}

/** What is only watched comes back late: shortly before its last day, or in a month. */
function watchedUntil(record, { today }) {
  const last = lastDayOf(record);
  if (!last) return addMonths(today, 1);
  const day = addDays(last, -3);
  return day > today ? day : last;
}

/**
 * How it turned out, as far as that was checked. Only what was seen to be done is done, and that may be before the user
 * said anything: somebody answered, or the appointment was moved. What the user chose and failed is open again.
 * @param result `done`, `failed`, `unknown`, or `LOOKS_DONE`, which changes nothing about where it stands
 * @returns `{ record }`, or `{ problem: "not_decided" }`
 */
export function applyOutcome(record, { result, how }, { today }) {
  const outcome = { result, how, on: today };
  if (result === "done") return { record: { ...record, state: "completed", closedOn: today, outcome, updatedOn: today } };
  if (result === LOOKS_DONE) return { record: { ...record, outcome, updatedOn: today } };
  if (record.state !== "decided") return { problem: "not_decided" };
  return { record: { ...record, state: result === "failed" ? "open" : "decided", restsUntil: null, reviewOn: null, outcome, updatedOn: today } };
}

// --- Whether two are about the same thing -------------------------------------------

const SMALL_WORDS = new Set("the and for from with that this your our about before after until och att den det som för från med till efter före innan om sekä että joka tämä ennen jälkeen kanssa".split(" ").map(comparableText));
/** The words of a text in plain letters, each once, without the smallest ones. */
export const wordsOf = (text) => [...new Set((comparableText(text).match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !SMALL_WORDS.has(word)))];

/** How much two subjects say the same: 1 when every word of the shorter one is in the other, in any form of it. */
export function likeness(one, other) {
  const [short, long] = [wordsOf(one), wordsOf(other)].sort((a, b) => a.length - b.length);
  if (short.length === 0) return 0;
  const shared = short.filter((word) => long.some((candidate) => isFormOf(candidate, word) || isFormOf(word, candidate))).length;
  return (shared / short.length) * (short.length === 1 && long.length > 2 ? 0.5 : 1);
}

/**
 * Whether two are one matter: about the same record, or named the same, and ending within days of each other. The renewal of
 * next year is another matter than the one of this year.
 */
export function isSameMatter(one, other) {
  const [first, second] = [lastDayOf(one), lastDayOf(other)];
  const apart = first && second ? Math.abs(daysBetween(first, second)) : 0;
  if (one.links.some((link) => other.links.includes(link))) return apart <= 60;
  return apart <= 7 && likeness(one.subject, other.subject) >= 0.75;
}
