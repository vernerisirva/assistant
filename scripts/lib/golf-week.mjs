/**
 * The golf part of the weekly plan: one week of training toward consistently
 * good competitive golf, built around what the user said about that week.
 *
 * Week-specific facts come only from the user's own words: which days they
 * play and roughly how many holes, competitions and lessons, the one or two
 * things to work on, and how much time a day has. applyGolfChanges checks each
 * such value against the words it came with and refuses one it cannot find
 * there, so a model mapping the reply cannot fill a gap from memory or habit.
 * Saved playbooks only shape the wording: the user's cue word and the names of
 * their own routines.
 *
 * Answers are optional. Without them the week is still complete and labelled
 * as defaults: no playing days means practice days, never invented rounds, and
 * no focus means a balanced mix for competitive play.
 *
 * Everything after that is plain code. Rounds, lessons, the practice days the
 * user names and golf tasks already in Todoist are anchors; practice fills the
 * other days up to six golf days with one golf-free day. That is a default,
 * not a rule: when the user wants golf every day (seven days, every day, no
 * rest day) or names golf on all seven days, the week has seven. Golf days are
 * not hard days: a practice day is full, moderate or light depending on what
 * surrounds it, several full rounds shrink the practice around them, a week
 * without a golf-free day keeps practice moderate and light next to a full
 * round, and the day before a competition is light preparation. A round the
 * user only might play is noted on its day, never planned as a round. The plan
 * says what to practise, never how to swing: a technical priority appears only
 * in the user's (or their coach's) words.
 */
import { memoriesOn } from "./memory.mjs";
import { memoryDay } from "./memory-time.mjs";
import {
  BALANCE,
  NORMAL,
  SAME,
  countMentioned,
  dayMentioned,
  hedgedDates,
  holesMentioned,
  minutesMentioned,
  readGolf,
  sharesWords,
} from "./golf-words.mjs";
import { clausesOf, says, saysNo } from "./plan-words.mjs";
import { listPlaybooks } from "./playbooks.mjs";
import {
  addDays,
  formatWeekLabel,
  resolvePlanDay,
  shortWeekday,
  weekDates,
  weekdayIndex,
  weekdayName,
} from "./weekly-plan-dates.mjs";
import { capital, listed, retell, retellIfOurs, t } from "./wording.mjs";

/** Golf days in a week the user said nothing about: six, and one golf-free day. */
export const DEFAULT_GOLF_DAYS = 6;
/** Golf every day, when the user wants it. */
export const MAX_GOLF_DAYS = 7;
export const GOLF_AVOIDABLE = Object.freeze(["range", "on-course"]);
export const GOLF_ROLES_WITH_TASKS = Object.freeze(["practice", "round", "competition", "lesson"]);

// What a change says, the notes and the questions are made and stored in English; a message words them in the user's language (wording.mjs).
export const GOLF_QUESTIONS = Object.freeze({
  rounds: t`Which days are you playing next week, and roughly 9 or 18 holes?`,
  focus: t`What 1–2 things do you want to focus on?`,
  events: "Any competition, lesson or other important golf event?",
});

/** The plan's optional questions, asked once with the first version shown. */
export const GOLF_REFINEMENTS = Object.freeze({
  rounds: t`Which days will you play golf, if any? Roughly 9 or 18 holes, and is any of it a competition or a lesson?`,
  focus: t`What would you like to focus on in your golf practice?`,
});

const MAX_FOCUS_AREAS = 2;
const INTENSITY_RANK = Object.freeze({ light: 0, moderate: 1, full: 2 });
/** The least a session needs from its day to be worth doing in full. */
const KIND_DEMAND = Object.freeze({
  range: "full",
  "on-course": "moderate",
  wedges: "moderate",
  "short-game": "moderate",
  scoring: "moderate",
  general: "moderate",
  putting: "light",
  process: "light",
});
const MAINTENANCE_ORDER = Object.freeze(["scoring", "on-course", "short-game", "putting", "wedges", "range"]);
const BALANCE_ORDER = Object.freeze(["wedges", "putting", "short-game", "range", "scoring", "on-course"]);
/** Practice days → [sessions on the main focus, sessions on the second focus]; the rest is upkeep. */
const FOCUS_SHARE = Object.freeze([[0, 0], [1, 0], [1, 1], [2, 1], [2, 1], [2, 2], [3, 2]]);
const SELF_CONTAINED = new Set(["scoring", "comp-prep", "process"]);
const OFF_REASONS = Object.freeze({ unavailable: t`unavailable`, skipped: t`skipped`, past: t`passed` });
/** Existing task kinds that can stand in for the user's round that day. */
const ROUND_LIKE = new Set(["round", "competition", "golf"]);

// ---------------------------------------------------------------------------
// What a focus area trains. The user's words stay the label; this only picks
// which kind of session fits them. The first match wins, so "putting under
// pressure" is a putting session.

const FOCUS_KIND_PATTERNS = Object.freeze([
  ["putting", /\b(putt\p{L}*|green ?reading|lag ?putt\p{L}*|(3|three)[- ]?putt\p{L}*)/iu],
  ["wedges", /\b(wedg\p{L}*|inspel\p{L}*|lähestym\p{L}*)|\b\d{2,3}\s*(-|–|to)\s*\d{2,3}\s*(m|metres?|meters?|yards?|yds)\b|\b(inside|under|within)\s+\d{2,3}\s*(m|metres?|meters?|yards?|yds)\b/iu],
  ["short-game", /\b(short ?game|chip\p{L}*|pitch\p{L}*|bunker\p{L}*|bunkk\p{L}*|sand ?shots?|up[- ]and[- ]downs?|around the greens?|närspel\p{L}*|lähipel\p{L}*|lyhy\p{L}*\s+pel\p{L}*)/iu],
  ["scoring", /\b(scoring|pressure|score\p{L}*|paine\p{L}*)/iu],
  ["on-course", /\b(course management|strategy|strategi\p{L}*|decision\p{L}*|päätök\p{L}*|club selection|mailavalin\p{L}*|target selection|game ?plan|on[- ]course|banspel\p{L}*|kenttäpel\p{L}*)/iu],
  ["process", /\b(mental\p{L}*|mentaal\p{L}*|henkinen|henkis\p{L}*|routine\p{L}*|rutin\p{L}*|rutiin\p{L}*|pre-?shot|commit\p{L}*|confidence|självförtroende|itseluottam\p{L}*|nerves|patience|reset)/iu],
  ["range", /\b(driv\p{L}*|draiv\p{L}*|tee ?shots?|avauslyön\p{L}*|irons?|raut\p{L}*|raud\p{L}*|long ?game|pitk\p{L}*\s+pel\p{L}*|ball[- ]?striking|full swing|swing\p{L}*|sving\p{L}*|club ?face|strike|contact|osum\p{L}*|hybrids?|woods?|fairway\p{L}*|järn\p{L}*|utslag\p{L}*)/iu],
]);

export function golfFocusKind(text) {
  return FOCUS_KIND_PATTERNS.find(([, pattern]) => pattern.test(String(text ?? "")))?.[0] ?? "general";
}

/** How many golf days a week asks for: every day leaves out the days the user can't. */
const golfDayCount = ({ activeDays, skippedDays = [] }, daysOut) => (activeDays >= MAX_GOLF_DAYS ? MAX_GOLF_DAYS - daysOut.length : activeDays - skippedDays.length);

/** The days in short, three or more in a row as "Mon–Fri", in the language of now. */
function dayRanges(dates) {
  const sorted = [...dates].sort();
  const parts = [];
  for (let start = 0; start < sorted.length; ) {
    let end = start;
    while (end + 1 < sorted.length && sorted[end + 1] === addDays(sorted[end], 1)) end += 1;
    if (end - start >= 2) parts.push(`${shortWeekday(sorted[start])}–${shortWeekday(sorted[end])}`);
    else for (let index = start; index <= end; index += 1) parts.push(shortWeekday(sorted[index]));
    start = end + 1;
  }
  return parts;
}

/** "Mon–Wed, Fri" */
const dayList = (dates) => dayRanges(dates).join(", ");
/** "Mon–Wed and Fri" */
const daysAnd = (dates) => listed(dayRanges(dates));

const golfDays = (count) => (count === 1 ? t`${count} golf day` : t`${count} golf days`);
const EVERY_DAY = `Golf: ${t`every day, no golf-free day`}`;

// ---------------------------------------------------------------------------
// Inputs.

/** The golf part before the user has said anything about the week: the planner's defaults. */
export function emptyGolfInputs(config) {
  const activeDays = config?.golf?.activeDays ?? DEFAULT_GOLF_DAYS;
  if (!Number.isInteger(activeDays) || activeDays < 0 || activeDays > MAX_GOLF_DAYS) {
    throw new Error(`config golf.activeDays must be a whole number from 0 to ${MAX_GOLF_DAYS}.`);
  }
  return {
    roundsKnown: false,
    rounds: [],
    focus: null,
    lessons: [],
    technicalPriority: null,
    restDays: [],
    unavailableDays: [],
    minutes: {},
    avoid: [],
    activeDays,
    activeDaysExplicit: false,
    pins: [],
    previousRestDays: [],
    saved: null,
  };
}

/**
 * Which of the week's two optional answers are still defaults: the playing
 * days (`rounds`) and the focus. Complete when both are known, or the user
 * said no golf at all. A plan never waits for them; plans stored before the
 * answers became optional (`awaiting_input`) still report what they asked.
 */
export function golfInputStatus(golf) {
  if (golf.activeDaysExplicit && golf.activeDays === 0) return { complete: true, missing: [] };
  const missing = [];
  if (!golf.roundsKnown) missing.push("rounds");
  if (!golf.focus) missing.push("focus");
  return { complete: missing.length === 0, missing };
}

/**
 * A golf answer or change with values that cannot be traced to the user's
 * words. Each problem says what to leave out (`drop`, see
 * withoutRefusedGolfChanges) and the question to ask instead.
 */
export class GolfInputError extends Error {
  constructor(problems) {
    super(problems.map((problem) => problem.reason).join(" "));
    this.name = "GolfInputError";
    this.problems = problems;
  }
}

const GOLF_CHANGE_KEYS = Object.freeze([
  "replyText",
  "from",
  "rounds",
  "addRounds",
  "removeRounds",
  "lessons",
  "addLessons",
  "removeLessons",
  "focus",
  "technicalPriority",
  "restDay",
  "unavailableDays",
  "availableDays",
  "skip",
  "practiceDays",
  "minutes",
  "avoid",
  "allow",
  "activeDays",
  "moves",
]);

/**
 * Applies one golf answer or change. `replyText` is the user's exact message,
 * and every new playing day, hole count, competition, lesson, practice day,
 * focus area, technical priority and time limit must be found in it (or, for
 * "use my normal golf week", in the saved normal week). Ungrounded values come
 * back as problems, each with the question to ask and what to leave out
 * (`drop`, see withoutRefusedGolfChanges), so the clear part of an answer can
 * still be planned while the rest is asked.
 *
 * In a plan that was already built (`context.plan`), today's practice sessions
 * and rest day are kept where they are first, so a change moves only what it
 * names, as the rest of the weekly plan does. The first playing days or focus
 * the user gives replace defaults that nobody chose, so the practice around
 * them is planned afresh; only sessions the user moved stay put.
 *
 * Six golf days are the default, not a limit: seven come from the user, said
 * outright (seven days, every day, no rest day) or by naming golf on every
 * day, and "golf only on weekdays" leaves the other days golf-free. What the
 * words rule out never gets golf from the mapping ("every day except Sunday").
 * A round on a day the user hedges ("Maybe 9 holes on Friday") is only a
 * possibility, whatever the mapping says. A reply to the question the plan
 * asked about this change (`context.question`) is read together with it, so
 * "Yes" or "18" can answer it, unless the reply says no.
 *
 * @returns {{ golf, summary: string[], problems: { field, reason, question, drop }[], leftOut: string[] }}
 *   `leftOut`: the days this change makes golf-free by naming the only ones for golf
 */
export function applyGolfChanges(previous, rawChanges, context) {
  const changes = requireObject(rawChanges, "golf");
  rejectUnknownKeys(changes, GOLF_CHANGE_KEYS, "golf");
  const replyText = requireReplyText(changes.replyText);
  const { weekStart, today = null, previousWeek = null, normalWeekText = null, unreadable = false, plan = null, saved, question = null, daysOff = [] } = context;
  const golf = structuredClone(previous);
  const before = { roundsKnown: golf.roundsKnown, focusMode: golf.focus?.mode ?? null };
  if (plan) keepCurrentWeek(golf, plan);
  const summary = [];
  const problems = [];
  // A reply that starts with a no never borrows the question it answers, unless
  // it picks one of the numbers asked about ("not 9, 18"). The question itself
  // gives neither of them, and once answered it is no question any more.
  const choices = String(question ?? "").match(/\d+(?= or \d)|(?<=\d or )\d+/g) ?? [];
  const picks = choices.some((choice) => holesMentioned(Number(choice), [replyText]));
  const answered = question && (picks || !saysNo(clausesOf(replyText)[0] ?? "")) ? [String(question).replace(/\d+ or \d+/g, " ").replaceAll("?", ".")] : [];
  const said = [replyText, ...answered].join("\n");
  const sources = [replyText, ...answered];
  const words = readGolf(said);
  // The saved normal week can name a lesson or a competition too.
  const names = (what) => sources.some((source) => readGolf(source)[what]);
  const resolve = (ref) => resolvePlanDay(ref, weekStart);
  const flag = (field, reason, question, drop) => problems.push({ field, reason, question, drop });
  const mentioned = (date) => dayMentioned(date, sources, { today });
  const isRefused = (date, kinds) => words.isRefused(weekdayIndex(date), [...kinds, "day", "weekdays", "away", "busy", "except"]);
  // "Golf only on weekdays" says that the weekend is golf-free.
  const isLeftOut = (date) => words.limitedTo.size > 0 && !words.limitedTo.has(weekdayIndex(date));
  const name = (date) => weekdayName(date);
  const hedged = hedgedDates(weekStart, replyText, { today });

  if (changes.from !== undefined) {
    if (changes.from !== "normal-week") throw new Error(`Unknown golf answer source: ${changes.from}. Use "normal-week".`);
    if (!says(said, NORMAL)) {
      flag("from", "The user did not refer to their normal golf week.", GOLF_QUESTIONS.rounds, { key: "from" });
    } else if (!normalWeekText) {
      const [reason, question] = unreadable
        ? ["The saved memories can't be read.", t`I can't read what I've saved about your golf right now. ${GOLF_QUESTIONS.rounds}`]
        : ["No normal golf week is saved.", t`I don't have your normal golf week saved. ${GOLF_QUESTIONS.rounds}`];
      flag("from", reason, question, { key: "from" });
    } else {
      sources.push(normalWeekText);
    }
  }

  // How many golf days needs the user's say-so: a number, no golf or no rest
  // day; or the days themselves ("every day but Sunday", golf named on three
  // days), which is checked once all of this answer's days are in.
  let activeDaysSet = false;
  let countFromDays = null;
  // One line says how the number of golf days changes, however many of the
  // answer's parts change it ("every day except Sunday").
  // The days a week of golf every day leaves out: those they can't play on or skip altogether, unless they put golf there.
  const daysOut = () => {
    const isNamed = (date) => [...golf.rounds, ...golf.lessons].some((entry) => entry.date === date) || (golf.practiceDays ?? []).includes(date);
    return [...new Set([...golf.unavailableDays, ...daysOff])].filter((date) => !isNamed(date)).sort();
  };
  const daysBefore = golfDayCount(golf, daysOut());
  let daysLine = null;
  const setActiveDays = (count) => {
    golf.activeDays = count;
    if (daysLine === null && count > 0) daysLine = summary.push(null) - 1;
  };
  if (changes.activeDays !== undefined) {
    const count = Number(changes.activeDays);
    if (!Number.isInteger(count) || count < 0 || count > MAX_GOLF_DAYS) throw new Error(`activeDays must be a whole number from 0 to ${MAX_GOLF_DAYS}.`);
    if (count === 0 && !words.noGolf) {
      flag("activeDays", "The user did not say no golf.", t`No golf at all next week?`, { key: "activeDays" });
    } else {
      if (count === MAX_GOLF_DAYS || (count > 0 && !countMentioned(count, sources))) countFromDays = count;
      if (count === 0) {
        golf.rounds = [];
        golf.lessons = [];
        delete golf.calledOff;
        golf.pins = [];
        setOptional(golf, "tentativeRounds", []);
        setOptional(golf, "practiceDays", []);
        golf.roundsKnown = true;
        summary.push(t`No golf this week`);
      }
      if (count === MAX_GOLF_DAYS) golf.restDays = [];
      delete golf.skippedDays;
      setActiveDays(count);
      golf.activeDaysExplicit = true;
      activeDaysSet = true;
    }
  }

  // Only what the answer adds needs the user's words: "Saturday is now a
  // competition" keeps Saturday's known hole count without repeating it.
  const groundRound = (round, before, where) => {
    if (!mentioned(round.date) || isRefused(round.date, ["golf", "play", "round"])) flag("rounds", `${name(round.date)} is not in the user's words.`, GOLF_QUESTIONS.rounds, where);
    if (round.holes !== null && round.holes !== before?.holes && !holesMentioned(round.holes, sources)) {
      flag("holes", `${round.holes} holes is not in the user's words.`, t`Roughly 9 or 18 holes on ${name(round.date)}?`, { ...where, field: "holes" });
    }
    if (round.competition && !before?.competition && !names("hasCompetition")) {
      flag("competition", `A competition on ${name(round.date)} is not in the user's words.`, t`Is ${name(round.date)}'s round a competition?`, { ...where, field: "competition" });
    }
  };
  const merged = (raw, before) => ({
    date: raw.date,
    holes: raw.holes === undefined ? before?.holes ?? null : raw.holes,
    competition: raw.competition === undefined ? before?.competition ?? false : raw.competition,
  });
  const isTentative = (given) => given.tentative === true || hedged.has(given.date);
  const tentativeOn = (date) => (golf.tentativeRounds ?? []).find((round) => round.date === date) ?? null;
  // A possible round is noted on its day; only a round the user will play is a round.
  const placeRound = (round, tentative) => {
    forgetCalledOff(golf, ROUND_LISTS, (entry) => entry.date === round.date);
    golf.rounds = golf.rounds.filter((existing) => existing.date !== round.date);
    const possible = (golf.tentativeRounds ?? []).filter((existing) => existing.date !== round.date);
    if (tentative) {
      setOptional(golf, "tentativeRounds", sortByDate([...possible, round]));
      return;
    }
    setOptional(golf, "tentativeRounds", possible);
    golf.rounds = sortByDate([...golf.rounds, round]);
    golf.restDays = golf.restDays.filter((date) => date !== round.date);
  };

  if (changes.rounds !== undefined) {
    if (changes.rounds === "same-as-last-week") {
      if (!says(said, SAME)) {
        flag("rounds", "The user did not ask for last week's playing days.", GOLF_QUESTIONS.rounds, { key: "rounds" });
      } else if (!previousWeek?.golf?.roundsKnown) {
        flag("rounds", "Last week's playing days are not saved.", t`I don't have last week's playing days. ${GOLF_QUESTIONS.rounds}`, { key: "rounds" });
      } else {
        // Same days and holes; a competition belongs to its own week.
        golf.rounds = previousWeek.golf.rounds.map((round) => ({
          date: addDays(weekStart, weekdayIndex(round.date)),
          holes: round.holes,
          competition: false,
        }));
        setOptional(golf, "tentativeRounds", []);
        forgetCalledOff(golf, ROUND_LISTS);
        golf.roundsKnown = true;
        summary.push(`Golf: ${t`same playing days as last week`}`);
      }
    } else {
      const given = requireList(changes.rounds, "rounds", 7).map((raw) => normalizeRound(raw, resolve));
      const rounds = given.map((round) => merged(round, null));
      if (rounds.length === 0 && !words.noRounds) {
        flag("rounds", "The user did not say they are not playing.", GOLF_QUESTIONS.rounds, { key: "rounds" });
      }
      rounds.forEach((round, index) => groundRound(round, null, { key: "rounds", index }));
      golf.rounds = [];
      setOptional(golf, "tentativeRounds", []);
      forgetCalledOff(golf, ROUND_LISTS);
      const latest = new Map(given.map((round, index) => [round.date, index]));
      for (const index of latest.values()) placeRound(rounds[index], isTentative(given[index]));
      golf.roundsKnown = true;
      summary.push(rounds.length === 0 ? `Golf: ${t`no rounds`}` : `Golf: ${rounds.map((round, index) => describeRound(round, isTentative(given[index]))).join(", ")}`);
    }
  }
  for (const [index, raw] of requireList(changes.addRounds ?? [], "addRounds", 7).entries()) {
    const given = normalizeRound(raw, resolve);
    const before = golf.rounds.find((existing) => existing.date === given.date) ?? tentativeOn(given.date);
    const round = merged(given, before);
    groundRound(round, before, { key: "addRounds", index });
    placeRound(round, isTentative(given));
    golf.roundsKnown = true;
    summary.push(`Golf: + ${describeRound(round, isTentative(given))}`);
  }
  for (const ref of requireList(changes.removeRounds ?? [], "removeRounds", 7)) {
    const date = resolve(ref);
    const isOff = (golf.calledOff ?? []).some(({ list, entry }) => ROUND_LISTS.includes(list) && entry.date === date);
    if (!golf.rounds.some((round) => round.date === date) && !tentativeOn(date) && !isOff) throw new Error(`There is no round on ${name(date)} to remove.`);
    forgetCalledOff(golf, ROUND_LISTS, (entry) => entry.date === date);
    golf.rounds = golf.rounds.filter((round) => round.date !== date);
    setOptional(golf, "tentativeRounds", (golf.tentativeRounds ?? []).filter((round) => round.date !== date));
    golf.roundsKnown = true;
    summary.push(`Golf: ${t`no round ${shortWeekday(date)}`}`);
  }

  const groundLesson = (lesson, where) => {
    if (!mentioned(lesson.date) || isRefused(lesson.date, ["golf", "lesson"])) flag("lessons", `${name(lesson.date)} is not in the user's words.`, t`Which day is the lesson?`, where);
    if (!names("hasLesson")) flag("lessons", "A lesson is not in the user's words.", t`Do you have a lesson on ${name(lesson.date)}?`, where);
  };
  if (changes.lessons !== undefined) {
    const lessons = requireList(changes.lessons, "lessons", 7).map((raw) => normalizeLesson(raw, resolve));
    lessons.forEach((lesson, index) => groundLesson(lesson, { key: "lessons", index }));
    golf.lessons = sortByDate(uniqueByDate(lessons));
    forgetCalledOff(golf, ["lessons"]);
    summary.push(lessons.length === 0 ? `Golf: ${t`no lessons`}` : `Golf: ${t`lesson`} ${lessons.map((lesson) => shortWeekday(lesson.date)).join(", ")}`);
  }
  for (const [index, raw] of requireList(changes.addLessons ?? [], "addLessons", 7).entries()) {
    const lesson = normalizeLesson(raw, resolve);
    groundLesson(lesson, { key: "addLessons", index });
    golf.lessons = sortByDate([...golf.lessons.filter((existing) => existing.date !== lesson.date), lesson]);
    forgetCalledOff(golf, ["lessons"], (entry) => entry.date === lesson.date);
    golf.restDays = golf.restDays.filter((date) => date !== lesson.date);
    summary.push(`Golf: + ${t`lesson`} ${shortWeekday(lesson.date)}`);
  }
  for (const ref of requireList(changes.removeLessons ?? [], "removeLessons", 7)) {
    const date = resolve(ref);
    golf.lessons = golf.lessons.filter((lesson) => lesson.date !== date);
    forgetCalledOff(golf, ["lessons"], (entry) => entry.date === date);
    summary.push(`Golf: ${t`no lesson ${shortWeekday(date)}`}`);
  }

  // The days the user names for practice are golf days, never the golf-free
  // one; a golf-free or unavailable day named in the same answer still wins.
  if (changes.practiceDays !== undefined) {
    const named = [];
    for (const [index, ref] of requireList(changes.practiceDays, "practiceDays", 7).entries()) {
      const date = resolve(ref);
      if (mentioned(date) && !isRefused(date, ["golf", "practice"])) named.push(date);
      else flag("practiceDays", `${name(date)} is not in the user's words.`, t`Which days do you want to practise?`, { key: "practiceDays", index });
    }
    const days = [...new Set(named)].sort();
    setOptional(golf, "practiceDays", days);
    golf.restDays = golf.restDays.filter((date) => !days.includes(date));
    golf.unavailableDays = golf.unavailableDays.filter((date) => !days.includes(date));
    setOptional(golf, "skippedDays", (golf.skippedDays ?? []).filter((date) => !days.includes(date)));
    summary.push(days.length > 0 ? `Golf: ${t`practice`} ${dayList(days)}` : `Golf: ${t`no set practice days`}`);
  }

  if (changes.focus !== undefined) {
    if (changes.focus === "balance") {
      if (!says(said, BALANCE)) flag("focus", "The user did not ask you to choose the practice balance.", GOLF_QUESTIONS.focus, { key: "focus" });
      golf.focus = { mode: "balance", areas: [] };
      summary.push(`Golf: ${t`balanced practice`}`);
    } else if (changes.focus === "same-as-last-week") {
      if (!says(said, SAME)) {
        flag("focus", "The user did not ask for last week's focus.", GOLF_QUESTIONS.focus, { key: "focus" });
      } else if (!previousWeek?.golf?.focus) {
        flag("focus", "Last week's focus is not saved.", t`I don't have last week's focus. ${GOLF_QUESTIONS.focus}`, { key: "focus" });
      } else {
        golf.focus = structuredClone(previousWeek.golf.focus);
        summary.push(`Golf: ${t`same focus as last week`}`);
      }
    } else {
      const areas = requireList(changes.focus, "focus", MAX_FOCUS_AREAS).map((area) => normalizeShortText(area, "focus area", 60));
      if (areas.length === 0) throw new Error("focus needs one or two areas, \"balance\" or \"same-as-last-week\".");
      const known = new Set((golf.focus?.areas ?? []).map((area) => area.toLowerCase()));
      for (const area of areas) {
        if (!known.has(area.toLowerCase()) && !sharesWords(area, sources)) {
          flag("focus", `"${area}" is not in the user's words.`, GOLF_QUESTIONS.focus, { key: "focus" });
        }
      }
      golf.focus = { mode: "areas", areas: uniqueText(areas) };
      summary.push(`Golf: ${t`focus ${golf.focus.areas.map(lowerFirst).join(", ")}`}`);
    }
    // The sessions follow the new focus. After an earlier focus its upkeep
    // sessions stay where they are; a balanced or default week chose every
    // session for that mix, so only the ones the user moved stay.
    golf.pins = golf.pins.filter((pin) => pin.focusIndex === null && (pin.explicit || before.focusMode === "areas"));
  }

  if (changes.technicalPriority !== undefined) {
    if (changes.technicalPriority === null) {
      golf.technicalPriority = null;
    } else {
      const priority = normalizeShortText(changes.technicalPriority, "technicalPriority", 80);
      if (priority.toLowerCase() !== String(golf.technicalPriority ?? "").toLowerCase() && !sharesWords(priority, sources)) {
        flag("technicalPriority", `"${priority}" is not in the user's words.`, t`What does your coach want you to work on?`, { key: "technicalPriority" });
      }
      golf.technicalPriority = priority;
      summary.push(`Golf: ${t`technical priority ${lowerFirst(priority)}`}`);
    }
  }

  // The newest word wins: a round or lesson from before is off on a day without golf, one named or moved together with it isn't.
  const daysIn = (...keys) => keys.flatMap((key) => (Array.isArray(changes[key]) ? changes[key] : [])).map((entry) => resolve(entry?.day ?? entry?.from ?? entry));
  const namedNow = daysIn("rounds", "addRounds", "lessons", "addLessons");
  const comingNow = [...namedNow, ...daysIn("moves")];

  if (changes.restDay !== undefined) {
    const date = resolve(changes.restDay);
    if (!isLeftOut(date) && (!mentioned(date) || words.isOtherRest(weekdayIndex(date)))) flag("restDay", `${name(date)} is not in the user's words.`, t`Which day should be golf-free?`, { key: "restDay" });
    if (namedNow.includes(date) && [...golf.rounds, ...golf.lessons].some((entry) => entry.date === date)) {
      flag("restDay", `The user plays or has a lesson on ${name(date)}.`, t`You're playing on ${name(date)}. Which day should be golf-free?`, { key: "restDay" });
    }
    golf.restDays = [date];
    const off = callOffGolf(golf, date, { except: comingNow });
    // Naming a golf-free day ends a week of golf every day.
    if (golf.activeDays >= MAX_GOLF_DAYS) setActiveDays(DEFAULT_GOLF_DAYS);
    summary.push(withOff(`Golf: ${t`rest day`} ${shortWeekday(date)}`, off));
  }

  const noGolfOn = (date) => {
    if (!golf.unavailableDays.includes(date)) golf.unavailableDays = [...golf.unavailableDays, date].sort();
    return callOffGolf(golf, date, { except: comingNow });
  };
  for (const [index, ref] of requireList(changes.unavailableDays ?? [], "unavailableDays", 7).entries()) {
    const date = resolve(ref);
    if (!isLeftOut(date) && !mentioned(date)) flag("unavailableDays", `${name(date)} is not in the user's words.`, t`Which days can't you play golf?`, { key: "unavailableDays", index });
    // "Olen matkoilla keskiviikosta perjantaihin" isn't only about golf.
    if (readGolf(replyText).isAway(weekdayIndex(date)) && !daysOff.includes(date)) {
      throw new Error(`The user is away on ${name(date)}, so the whole day is off, not only its golf: instead of golf's "unavailableDays", put it in "skipDays" (with propose: "days": {"${name(date).toLowerCase()}": "unavailable"}).`);
    }
    summary.push(withOff(`Golf: ${t`no golf ${shortWeekday(date)}`}`, noGolfOn(date)));
  }
  for (const ref of requireList(changes.availableDays ?? [], "availableDays", 7)) {
    const date = resolve(ref);
    allowGolf(golf, date);
    giveBackGolf(golf, date);
    summary.push(`Golf: ${t`${shortWeekday(date)} available`}`);
  }
  // Skipping a day's golf takes that one session out of the week. (A day they can't play is planned around.)
  for (const [index, ref] of requireList(changes.skip ?? [], "skip", 7).entries()) {
    const date = resolve(ref);
    const role = plan?.days.find((day) => day.date === date)?.role;
    if (role === "existing") throw new Error(`${name(date)}'s golf is an existing Todoist task; the weekly plan does not remove existing tasks.`);
    if (!mentioned(date)) flag("skip", `${name(date)} is not in the user's words.`, t`Which day's golf should I skip?`, { key: "skip", index });
    const isPlanned = GOLF_ROLES_WITH_TASKS.includes(role);
    if (isPlanned && !activeDaysSet) golf.skippedDays = [...new Set([...(golf.skippedDays ?? []), date])].sort();
    const off = noGolfOn(date);
    summary.push(isPlanned ? withOff(`Golf: ${t`${shortWeekday(date)} skipped`}`, off) : `Golf: ${t`no golf ${shortWeekday(date)}`}`);
  }

  if (changes.minutes !== undefined) {
    for (const [ref, value] of Object.entries(requireObject(changes.minutes, "minutes"))) {
      const date = resolve(ref);
      if (value === null) {
        delete golf.minutes[date];
        summary.push(`Golf: ${t`${shortWeekday(date)} no time limit`}`);
        continue;
      }
      const minutes = Number(value);
      if (!Number.isInteger(minutes) || minutes < 10 || minutes > 240) throw new Error("minutes must be whole minutes from 10 to 240.");
      const question = t`How much time do you have for golf on ${name(date)}?`;
      if (!mentioned(date)) flag("minutes", `${name(date)} is not in the user's words.`, question, { key: "minutes", day: ref });
      if (!minutesMentioned(minutes, sources)) flag("minutes", `${minutes} minutes is not in the user's words.`, question, { key: "minutes", day: ref });
      golf.minutes = { ...golf.minutes, [date]: minutes };
      summary.push(`Golf: ${shortWeekday(date)} ${t`${minutes} min`}`);
    }
  }

  for (const kind of requireList(changes.avoid ?? [], "avoid", GOLF_AVOIDABLE.length)) {
    if (!GOLF_AVOIDABLE.includes(kind)) throw new Error(`avoid accepts ${GOLF_AVOIDABLE.join(" or ")}.`);
    if (!golf.avoid.includes(kind)) golf.avoid = [...golf.avoid, kind];
    golf.pins = golf.pins.filter((pin) => pin.kind !== kind);
    summary.push(`Golf: ${kind === "range" ? t`no range sessions` : t`no on-course practice`}`);
  }
  for (const kind of requireList(changes.allow ?? [], "allow", GOLF_AVOIDABLE.length)) {
    if (!GOLF_AVOIDABLE.includes(kind)) throw new Error(`allow accepts ${GOLF_AVOIDABLE.join(" or ")}.`);
    golf.avoid = golf.avoid.filter((candidate) => candidate !== kind);
    summary.push(`Golf: ${kind === "range" ? t`range sessions allowed` : t`on-course practice allowed`}`);
  }

  // The first playing days or focus replace defaults nobody chose: the
  // practice and the golf-free day are planned around them afresh, worded
  // with the saved routines the chat reply may read (`context.saved`).
  if (plan && ((!before.roundsKnown && golf.roundsKnown) || (!before.focusMode && golf.focus))) {
    golf.pins = golf.pins.filter((pin) => pin.explicit);
    golf.previousRestDays = [];
    if (saved !== undefined) golf.saved = saved;
  }

  for (const [index, raw] of requireList(changes.moves ?? [], "moves", 7).entries()) {
    if (!plan) throw new Error("Golf sessions can be moved once the plan has been built and shown.");
    requireObject(raw, "golf move");
    rejectUnknownKeys(raw, ["from", "to"], "golf move");
    const from = resolve(raw.from);
    const to = resolve(raw.to);
    if (from === to) continue;
    if (!mentioned(to)) flag("moves", `${name(to)} is not in the user's words.`, t`Which day should it move to?`, { key: "moves", index });
    summary.push(moveGolfDay(golf, plan, from, to));
  }

  // Golf named on every day of the week is the user's own seven-day week, and
  // more named days than the week had raise its count: the newer words win.
  const named = new Set([...golf.rounds, ...golf.lessons].map((entry) => entry.date).concat(golf.practiceDays ?? []));
  // Whether the days in the user's words come to this many. A day they leave out must be out of the change as well.
  const isAskedFor = (count) => {
    const inWeek = (days) => weekDates(weekStart).filter((date) => days.has(weekdayIndex(date)));
    const taken = new Set([...daysOff, ...[changes.restDay, ...(changes.unavailableDays ?? [])].filter((ref) => ref !== undefined).map(resolve)]);
    const { asked, out, covers, noRest } = readGolf(replyText);
    if (count < MAX_GOLF_DAYS) return covers && inWeek(asked).filter((date) => !taken.has(date)).length === count;
    const settled = new Set([...named, ...taken]);
    if (inWeek(out).some((date) => !settled.has(date))) return false;
    return countMentioned(count, sources, { certain: true }) || noRest || words.noRest || new Set([...inWeek(asked), ...settled]).size === count;
  };
  if (golf.activeDays > 0 && named.size > golf.activeDays) {
    if (activeDaysSet && Number(changes.activeDays) < MAX_GOLF_DAYS) {
      flag("activeDays", `The user named golf on ${named.size} days but asked for ${golf.activeDays}.`, t`You've named golf on ${named.size} days. How many golf days do you want?`, { key: "activeDays" });
    } else {
      if (named.size >= MAX_GOLF_DAYS) summary.push(EVERY_DAY);
      setActiveDays(named.size);
      golf.activeDaysExplicit = true;
      if (named.size >= MAX_GOLF_DAYS) golf.restDays = [];
    }
  }
  // "Golf only on weekdays" leaves the other days golf-free, whatever the default number of golf days is, once the change
  // agrees: it gives their number, names them or rules out the others.
  let leftOut = [];
  if (words.limitedTo.size > 0 && golf.activeDays > 0) {
    const isGolfDay = (date) => !isLeftOut(date) || named.has(date);
    const golfDays = weekDates(weekStart).filter(isGolfDay);
    const others = weekDates(weekStart).filter((date) => !isGolfDay(date));
    const isOff = (date) => golf.restDays.includes(date) || golf.unavailableDays.includes(date);
    if (changes.activeDays <= golfDays.length || golfDays.every((date) => named.has(date)) || others.every(isOff)) {
      golf.restDays = others.filter((date) => !golf.unavailableDays.includes(date));
      leftOut = golf.restDays;
      golf.pins = golf.pins.filter((pin) => !others.includes(pin.date));
      setActiveDays(changes.activeDays ?? golfDays.length);
      golf.activeDaysExplicit = true;
    }
  }
  if (countFromDays !== null && !isAskedFor(countFromDays)) {
    if (countFromDays === MAX_GOLF_DAYS) flag("activeDays", "The user did not ask for golf every day.", t`Golf on all seven days next week, with no golf-free day?`, { key: "activeDays" });
    else flag("activeDays", `The user did not ask for ${countFromDays} golf days.`, t`How many golf days do you want next week?`, { key: "activeDays" });
  }

  if (daysLine !== null) {
    const count = golfDayCount(golf, daysOut());
    const isSaid = count === daysBefore || summary.includes(EVERY_DAY);
    summary.splice(daysLine, 1, ...(isSaid ? [] : [t`Golf days ${daysBefore} → ${count}`]));
  }
  // Said also when it changes nothing: a day ruled out earlier stays out.
  if (changes.activeDays !== undefined && golf.activeDays >= MAX_GOLF_DAYS && daysOut().length > 0) {
    return { golf, summary: [`Golf: ${t`every day except ${dayList(daysOut())}`}`, ...summary.filter((line) => !/^Golf(?: days|: no golf) /.test(line))], problems, leftOut };
  }
  return { golf, summary, problems, leftOut };
}

/**
 * The golf change without the values its problems refused (each problem's
 * `drop`), so what the user did say can be planned while the rest is asked.
 * A list that names all playing days or lessons is left out whole when one
 * entry is refused, since what is left would say there are no others. Null
 * when nothing is left.
 */
export function withoutRefusedGolfChanges(rawChanges, problems) {
  const changes = structuredClone(rawChanges);
  const entries = new Map();
  for (const { drop } of problems) {
    if (!drop || changes[drop.key] === undefined) continue;
    const { key, index, field, day } = drop;
    if (day !== undefined) {
      delete changes[key][day];
    } else if (index === undefined) {
      delete changes[key];
    } else if (field) {
      if (changes[key][index] && typeof changes[key][index] === "object") delete changes[key][index][field];
    } else {
      if (!entries.has(key)) entries.set(key, new Set());
      entries.get(key).add(index);
    }
  }
  for (const [key, indexes] of entries) {
    if (!Array.isArray(changes[key])) continue;
    if (key === "rounds" || key === "lessons") delete changes[key];
    else changes[key] = changes[key].filter((_, index) => !indexes.has(index));
  }
  for (const [key, value] of Object.entries(changes)) {
    const emptied = Array.isArray(value) ? value.length === 0 && rawChanges[key]?.length > 0 : key === "minutes" && Object.keys(value).length === 0 && Object.keys(rawChanges.minutes).length > 0;
    if (emptied) delete changes[key];
  }
  return Object.keys(changes).some((key) => key !== "replyText") ? changes : null;
}

/**
 * A shown week keeps its practice sessions and its golf-free day unless a
 * change names them, whatever else in the weekly plan changes.
 */
export function keepCurrentGolfWeek(previous, plan) {
  const golf = structuredClone(previous);
  if (plan) keepCurrentWeek(golf, plan);
  return golf;
}

function keepCurrentWeek(golf, plan) {
  const pinned = new Set(golf.pins.map((pin) => pin.date));
  for (const day of plan.days ?? []) {
    if (day.role === "practice" && day.kind !== "comp-prep" && !pinned.has(day.date)) {
      golf.pins.push({ date: day.date, kind: day.kind, focusIndex: day.focusIndex ?? null });
    }
  }
  golf.pins.sort((a, b) => a.date.localeCompare(b.date));
  golf.previousRestDays = (plan.days ?? []).filter((day) => day.role === "rest").map((day) => day.date);
}

function moveGolfDay(golf, plan, from, to) {
  const planned = plan.days.find((day) => day.date === from);
  const target = plan.days.find((day) => day.date === to);
  // "Skip Friday", then "play that round on Saturday instead": a round or lesson that is off with its day can still go to another one.
  const off = planned?.role === "practice" ? null : (golf.calledOff ?? []).find(({ list, entry }) => list !== "tentativeRounds" && entry.date === from);
  if (off) giveBackGolf(golf, from);
  const source = off ? { role: off.list === "lessons" ? "lesson" : off.entry.competition ? "competition" : "round" } : planned;
  if (source?.role === "existing") {
    throw new Error(`${weekdayName(from)}'s golf is an existing Todoist task; the weekly plan does not move existing tasks.`);
  }
  if (!source || !GOLF_ROLES_WITH_TASKS.includes(source.role)) throw new Error(`There is no planned golf on ${weekdayName(from)} to move.`);
  if (source.kind === "comp-prep") {
    throw new Error("Competition preparation stays on the day before the competition; move the competition instead.");
  }
  if (target && ["round", "competition", "lesson", "existing"].includes(target.role)) {
    throw new Error(`${weekdayName(to)} already has ${target.role === "existing" ? "a golf task in Todoist" : `a ${target.role}`}. Say which session should go there instead.`);
  }
  if (target?.kind === "comp-prep") {
    throw new Error(`${weekdayName(to)} is competition preparation, the day before the competition. Pick another day.`);
  }
  if (target?.role === "off" && target.reason === "past") throw new Error(`${weekdayName(to)} is not available for golf this week.`);

  // On a golf-free day, what comes makes the day it leaves the golf-free one. A competition's days are the planner's, for its preparation.
  golf.restDays = golf.restDays.filter((date) => date !== to);
  if (["rest", "off"].includes(target?.role) && source.role !== "competition") golf.restDays = [...new Set([...golf.restDays, from])].sort();
  if (source.role === "round" || source.role === "competition") {
    golf.rounds = sortByDate(golf.rounds.map((round) => (round.date === from ? { ...round, date: to } : round)));
    golf.pins = golf.pins.filter((pin) => pin.date !== to);
    return movedLine(source.role, from, to);
  }
  if (source.role === "lesson") {
    golf.lessons = sortByDate(golf.lessons.map((lesson) => (lesson.date === from ? { ...lesson, date: to } : lesson)));
    golf.pins = golf.pins.filter((pin) => pin.date !== to);
    return movedLine("lesson", from, to);
  }

  // A practice session swaps with the one on the target day. On a day without golf, one they had skipped or couldn't play on
  // included, it stands where the user put it.
  golf.pins = golf.pins.filter((pin) => pin.date !== from && pin.date !== to);
  golf.pins.push({ date: to, kind: source.kind, focusIndex: source.focusIndex ?? null, explicit: true });
  if (target?.role === "practice") golf.pins.push({ date: from, kind: target.kind, focusIndex: target.focusIndex ?? null, explicit: true });
  if (["rest", "off"].includes(target?.role)) {
    golf.unavailableDays = golf.unavailableDays.filter((date) => date !== to);
    setOptional(golf, "skippedDays", (golf.skippedDays ?? []).map((date) => (date === to ? from : date)));
    golf.practiceDays = [...(golf.practiceDays ?? []).filter((date) => date !== from), to].sort();
  }
  golf.pins.sort((a, b) => a.date.localeCompare(b.date));
  return movedLine(lowerFirst(source.label), from, to);
}

const movedLine = (what, from, to) => t`Golf: ${what} ${shortWeekday(from)} → ${shortWeekday(to)}`;

/** `holes`, `competition` and `tentative` stay undefined when the answer does not mention them. */
function normalizeRound(raw, resolve) {
  const value = requireObject(raw, "round");
  rejectUnknownKeys(value, ["day", "holes", "competition", "tentative"], "round");
  let holes;
  if (value.holes !== undefined && value.holes !== null) {
    holes = Number(value.holes);
    if (!Number.isInteger(holes) || holes < 1 || holes > 36) throw new Error("Round holes must be a whole number from 1 to 36.");
  }
  if (value.competition !== undefined && typeof value.competition !== "boolean") throw new Error("Round competition must be true or false.");
  if (value.tentative !== undefined && typeof value.tentative !== "boolean") throw new Error("Round tentative must be true or false.");
  return { date: resolve(value.day), holes, competition: value.competition, tentative: value.tentative };
}

function normalizeLesson(raw, resolve) {
  const value = typeof raw === "string" ? { day: raw } : requireObject(raw, "lesson");
  rejectUnknownKeys(value, ["day", "note"], "lesson");
  return { date: resolve(value.day), note: value.note ? normalizeShortText(value.note, "lesson note", 80) : null };
}

/** In English, for what a change says (`describeGolfInput` is the older plans'). */
function describeRound(round, tentative = false) {
  const day = shortWeekday(round.date);
  const holes = round.holes ? t`${round.holes} holes` : null;
  const text = round.competition ? (holes ? t`${day} competition (${holes})` : t`${day} competition`) : `${holes ?? t`round`} ${day}`;
  return tentative ? t`maybe ${text}` : text;
}

const ROUND_LISTS = Object.freeze(["rounds", "tentativeRounds"]);

/**
 * Takes everything golf has on a day off it, when the user skips the day or
 * can't play on it. A round or lesson is kept aside for when the day is back
 * (giveBackGolf); what they put on the day after this stands.
 *
 * @param except days whose round or lesson the same change names
 * @returns the rounds and lessons that are off, in words: "18 holes", "lesson"
 */
export function callOffGolf(golf, date, { except = [] } = {}) {
  golf.pins = golf.pins.filter((pin) => pin.date !== date);
  setOptional(golf, "practiceDays", (golf.practiceDays ?? []).filter((day) => day !== date));
  if (except.includes(date)) return [];
  const off = [...ROUND_LISTS, "lessons"].flatMap((list) => (golf[list] ?? []).filter((entry) => entry.date === date).map((entry) => ({ list, entry })));
  for (const { list, entry } of off) {
    const left = golf[list].filter((candidate) => candidate !== entry);
    if (list === "tentativeRounds") setOptional(golf, list, left);
    else golf[list] = left;
  }
  if (off.length > 0) golf.calledOff = [...(golf.calledOff ?? []), ...off];
  return off.map(({ list, entry }) => (list === "lessons" ? t`lesson` : entry.competition ? "competition" : list === "tentativeRounds" ? t`possible ${"round"}` : entry.holes ? t`${entry.holes} holes` : t`round`));
}

/** Golf can be on the day again. */
export function allowGolf(golf, date) {
  golf.unavailableDays = golf.unavailableDays.filter((candidate) => candidate !== date);
  setOptional(golf, "skippedDays", (golf.skippedDays ?? []).filter((candidate) => candidate !== date));
}

/** The day is back, and its round or lesson with it, unless it has another one by now. */
export function giveBackGolf(golf, date) {
  const back = (golf.calledOff ?? []).filter(({ entry }) => entry.date === date);
  forgetCalledOff(golf, [...ROUND_LISTS, "lessons"], (entry) => entry.date === date);
  for (const { list, entry } of back) {
    const taken = (list === "lessons" ? ["lessons"] : ROUND_LISTS).some((key) => (golf[key] ?? []).some((other) => other.date === date));
    if (!taken) golf[list] = sortByDate([...(golf[list] ?? []), entry]);
  }
}

function forgetCalledOff(golf, lists, isGone = () => true) {
  setOptional(golf, "calledOff", (golf.calledOff ?? []).filter(({ list, entry }) => !(lists.includes(list) && isGone(entry))));
}

/** "Nothing planned on Fri (18 holes off)", for what a change takes off a day besides practice. */
export const withOff = (line, off) => (off.length > 0 ? t`${line} (${off.join(" and ")} off)` : line);

/** Optional golf lists stay out of the stored inputs while empty, so plans that never used them keep their shape. */
export function setOptional(inputs, key, list) {
  if (list.length > 0) inputs[key] = list;
  else delete inputs[key];
}

// ---------------------------------------------------------------------------
// The week.

/**
 * Derives the golf week from the golf inputs and the rest of the weekly plan's
 * facts. Deterministic: the same inputs always give the same week.
 *
 * @param existing open golf tasks already in Todoist for the week, `{ date, title, golfKind }`
 * @param dayLoads the weekly plan's Calendar-based loads (`heavy`, `unavailable`, ...)
 * @param skipDays days the user skips: nothing goes there but what they put there afterwards
 * @param today the local date when the plan is built; earlier days get nothing new
 */
export function deriveGolfWeek({ golf, weekStart, existing = [], dayLoads = {}, skipDays = [], today = null, config }) {
  const settings = config.golf;
  const dates = weekDates(weekStart);
  const notes = [];
  const days = new Map(dates.map((date) => [date, { date, role: null }]));
  const skip = new Set(skipDays);
  const passed = (date) => Boolean(today) && date < today;
  const noGolf = golf.activeDaysExplicit && golf.activeDays === 0;

  for (const task of existing) {
    const day = days.get(task.date);
    if (!day || day.role) continue;
    Object.assign(day, { role: "existing", existingKind: task.golfKind ?? "golf", title: task.title });
  }
  // An existing golf task stands in for the user's round only when its title
  // reliably names a round (or just "golf"). A practice or lesson task that
  // day stays as it is, and the round gets its own task.
  for (const round of golf.rounds) {
    const day = days.get(round.date);
    if (!day) continue;
    if (passed(round.date)) {
      notes.push(t`${weekdayName(round.date)} is already past, so its round isn't in the plan.`);
      continue;
    }
    if (day.role === "existing" && ROUND_LIKE.has(day.existingKind)) {
      day.round = round;
      continue;
    }
    const alongside = day.role === "existing" ? day.title : null;
    Object.assign(day, { role: round.competition ? "competition" : "round", round, ...(alongside ? { alongside } : {}) });
  }
  for (const lesson of golf.lessons) {
    const day = days.get(lesson.date);
    if (!day) continue;
    if (passed(lesson.date)) {
      notes.push(t`${weekdayName(lesson.date)} is already past, so its lesson isn't in the plan.`);
      continue;
    }
    if (day.role && !(day.role === "existing" && !["lesson", "golf"].includes(day.existingKind))) {
      day.lesson = lesson;
      continue;
    }
    const alongside = day.role === "existing" ? day.title : null;
    Object.assign(day, { role: "lesson", lesson, ...(alongside ? { alongside } : {}) });
  }
  for (const date of golf.restDays) {
    if (days.get(date)?.role === "existing") notes.push(t`${weekdayName(date)} already has a golf task in Todoist, so it isn't golf-free.`);
  }

  const isNamed = (date) => (golf.practiceDays ?? []).includes(date);
  const offReason = (date) => {
    if (passed(date)) return "past";
    if (skip.has(date) && !isNamed(date)) return "skipped";
    if (golf.restDays.includes(date)) return "rest";
    if (golf.unavailableDays.includes(date) || (dayLoads[date]?.load === "unavailable" && !isNamed(date))) return "unavailable";
    return null;
  };
  const anchors = dates.filter((date) => days.get(date).role);
  const candidates = dates.filter((date) => !days.get(date).role && !offReason(date));
  // Practice days the user named are golf days, never the golf-free one.
  const namedPractice = candidates.filter(isNamed);
  // Days that have passed are not caught up: what is left of the week keeps a
  // golf-free day instead of packing the missed golf days into it, unless the
  // user wants golf every day.
  const remaining = dates.filter((date) => !passed(date)).length;
  const wanted = noGolf ? 0 : golf.activeDays;
  const everyDayWanted = wanted >= MAX_GOLF_DAYS;
  const target = remaining < dates.length ? Math.min(wanted, Math.max(0, remaining - (everyDayWanted ? 0 : 1))) : wanted;
  if (target < wanted) {
    notes.push(
      everyDayWanted
        ? t`The week has already started, so golf is planned on the ${remaining} days left; missed golf days aren't caught up.`
        : t`The week has already started, so the ${remaining} days left get ${golfDays(target)} and keep a golf-free day; missed golf days aren't caught up.`,
    );
  }
  // A day whose golf the user skipped takes one golf day off the week, unless they put golf there again.
  const skippedGolf = everyDayWanted ? [] : (golf.skippedDays ?? []).filter((date) => !passed(date) && !days.get(date).role && !isNamed(date));
  let need = Math.max(0, target - skippedGolf.length - anchors.length, namedPractice.length);
  if (need > candidates.length) {
    // Golf every day leaves out the days the user skips or said they can't.
    const isRuledOut = (date) => offReason(date) === "skipped" || (offReason(date) === "unavailable" && golf.unavailableDays.includes(date));
    const ruledOut = everyDayWanted ? dates.filter((date) => !days.get(date).role && isRuledOut(date)) : [];
    notes.push(
      ruledOut.length === need - candidates.length
        ? t`Golf every day except ${daysAnd(ruledOut)}, as you said.`
        : t`Only room for ${anchors.length + candidates.length} golf days this week.`,
    );
    need = candidates.length;
  }
  if (anchors.length >= 7 && !everyDayWanted) notes.push(t`There's no golf-free day this week.`);

  const isHigh = (day) => {
    if (!day) return false;
    const round = day.round;
    if (round) return round.competition || (round.holes ?? 18) >= 18;
    return day.role === "existing" && ["round", "competition"].includes(day.existingKind);
  };
  const isCompetition = (day) =>
    Boolean(day) && (day.role === "competition" || Boolean(day.round?.competition) || (day.role === "existing" && day.existingKind === "competition"));
  const at = (date, offset) => days.get(addDays(date, offset));

  // The golf-free day: after a competition or a full round, or on a heavy
  // work day; never the day before a competition when avoidable. Later days
  // win ties, and the week's previous golf-free day stays when it still fits.
  const restScore = (date) => {
    let score = 0;
    const load = dayLoads[date]?.load;
    if (load === "heavy") score -= 4;
    if (load === "light") score += 1;
    const previous = at(date, -1);
    if (isCompetition(previous)) score -= 3;
    else if (isHigh(previous)) score -= 2;
    else if (previous?.round) score -= 1;
    if (isCompetition(at(date, 1))) score += 3;
    if ((golf.previousRestDays ?? []).includes(date)) score -= 5;
    return score;
  };
  const restCount = candidates.length - need;
  const chosenRest = new Set(
    candidates
      .filter((date) => !namedPractice.includes(date))
      .sort((a, b) => restScore(a) - restScore(b) || b.localeCompare(a))
      .slice(0, restCount),
  );
  for (const date of dates) {
    const day = days.get(date);
    if (day.role) continue;
    const reason = offReason(date);
    if (reason === "rest" || chosenRest.has(date)) day.role = "rest";
    else if (reason) Object.assign(day, { role: "off", reason });
    else day.role = "practice";
  }

  // How much each practice day can take. Without a golf-free day left in the
  // week, practice stays moderate, and light next to a full round.
  const fullRounds = dates.filter((date) => isHigh(days.get(date))).length;
  const practiceDates = dates.filter((date) => days.get(date).role === "practice");
  const everyDay = practiceDates.length > 0 && dates.every((date) => passed(date) || !["rest", "off"].includes(days.get(date).role));
  for (const date of practiceDates) {
    const day = days.get(date);
    if (isCompetition(at(date, 1))) {
      Object.assign(day, { intensity: "prep", kind: "comp-prep", focusIndex: null });
      continue;
    }
    let cap = "full";
    const lower = (to) => {
      if (INTENSITY_RANK[to] < INTENSITY_RANK[cap]) cap = to;
    };
    if (isCompetition(at(date, -1))) lower("light");
    if (dayLoads[date]?.load === "heavy") lower("light");
    const minutes = golf.minutes[date];
    if (minutes !== undefined) lower(minutes < 45 ? "light" : minutes < 60 ? "moderate" : "full");
    if (isHigh(at(date, -1)) || isHigh(at(date, 1))) lower("moderate");
    if (isCompetition(at(date, 2))) lower("moderate");
    if (fullRounds >= 3) lower("light");
    else if (fullRounds === 2) lower("moderate");
    if (everyDay) lower(isHigh(at(date, -1)) || isHigh(at(date, 1)) ? "light" : "moderate");
    day.intensity = cap;
  }
  // ...and at least every third golf day in a row is a light one.
  if (everyDay) {
    let streak = 0;
    for (const date of dates.filter((candidate) => !passed(candidate))) {
      const day = days.get(date);
      if (day.role === "practice" && ["light", "prep"].includes(day.intensity)) {
        streak = 0;
      } else if (++streak >= 3 && day.role === "practice") {
        day.intensity = "light";
        streak = 0;
      }
    }
  }
  if (everyDay && everyDayWanted) {
    const light = practiceDates.filter((date) => days.get(date).intensity === "light");
    if (light.length === 0) notes.push(t`Golf every day, as you asked: practice stays moderate.`);
    else notes.push(light.length === 1 ? t`Golf every day, as you asked: practice stays moderate, and ${daysAnd(light)} is light.` : t`Golf every day, as you asked: practice stays moderate, and ${daysAnd(light)} are light.`);
  }

  // Which session goes where: the user's moves first, then the pool.
  const free = practiceDates.filter((date) => days.get(date).kind !== "comp-prep");
  const playing = dates.filter((date) => {
    const day = days.get(date);
    return day.round || (day.role === "existing" && ["round", "competition"].includes(day.existingKind));
  }).length;
  const pool = sessionPool(free.length, golf, { playing });
  const assignment = new Map();
  for (const pin of golf.pins) {
    if (!free.includes(pin.date) || assignment.has(pin.date)) continue;
    if (golf.avoid.includes(pin.kind)) continue;
    if (pin.focusIndex !== null && !golf.focus?.areas?.[pin.focusIndex]) continue;
    const index = pool.findIndex((session) => session.kind === pin.kind && session.focusIndex === pin.focusIndex);
    pool.splice(index >= 0 ? index : pool.length - 1, 1);
    assignment.set(pin.date, { kind: pin.kind, focusIndex: pin.focusIndex });
  }
  const open = free.filter((date) => !assignment.has(date));
  const sessionCost = (date, session, chosen) => {
    const day = days.get(date);
    const demand = INTENSITY_RANK[KIND_DEMAND[session.kind]];
    const capacity = INTENSITY_RANK[day.intensity];
    let cost = demand > capacity ? (session.kind === "range" ? 12 : 5) * (demand - capacity) : 0.5 * (capacity - demand);
    const position = weekdayIndex(date);
    // Development work early in the week, transfer and testing later.
    if (session.focusIndex === 0) cost += 0.3 * position;
    if (session.focusIndex === 1) cost += 0.1 * position;
    if (session.kind === "range" && isCompetition(at(date, 2))) cost += 8;
    if (session.kind === "range" && (isHigh(at(date, -1)) || isHigh(at(date, 1)))) cost += 3;
    if (chosen.get(addDays(date, 1))?.kind === session.kind) cost += 2;
    return cost;
  };
  let best = null;
  let bestCost = Infinity;
  for (const order of permutations(pool)) {
    const chosen = new Map(assignment);
    open.forEach((date, index) => chosen.set(date, order[index]));
    let cost = 0;
    for (const [date, session] of chosen) cost += sessionCost(date, session, chosen);
    if (cost < bestCost - 1e-9) {
      best = chosen;
      bestCost = cost;
    }
  }
  for (const [date, session] of best ?? assignment) Object.assign(days.get(date), session);

  // Test what was trained: the last session of a focus that has several, and
  // every second session of a balanced week. Learning sessions end with a
  // routine finish instead, so not every session is a test.
  const sessions = practiceDates.map((date) => days.get(date)).filter((day) => !SELF_CONTAINED.has(day.kind));
  if (golf.focus?.mode === "areas") {
    for (const index of [0, 1]) {
      const ofFocus = sessions.filter((day) => day.focusIndex === index);
      if (ofFocus.length >= 2) ofFocus.at(-1).pressure = true;
    }
  } else {
    sessions.forEach((day, index) => {
      if (index % 2 === 1) day.pressure = true;
    });
  }

  // Labels, minutes and the rounds' process objectives.
  for (const date of practiceDates) {
    const day = days.get(date);
    const kindSettings = settings.sessions[day.kind];
    day.pressure = Boolean(day.pressure) || day.kind === "scoring";
    day.label = day.focusIndex !== null && day.focusIndex !== undefined ? golf.focus.areas[day.focusIndex] : kindSettings.label;
    if (day.kind === "on-course") {
      day.holes = kindSettings.holes;
    } else {
      day.minutes = sessionBlocks(day, kindSettings).reduce((total, [, minutes]) => total + minutes, 0);
      if (golf.minutes[date] !== undefined && golf.minutes[date] < day.minutes) day.limitMinutes = golf.minutes[date];
    }
  }
  const objectives = settings.roundObjectives;
  let normalRounds = 0;
  for (const date of dates) {
    const day = days.get(date);
    if (day.role === "competition") {
      Object.assign(day, { holes: day.round.holes, objective: objectives[settings.competitionObjective ?? 0] });
    } else if (day.role === "round") {
      Object.assign(day, { holes: day.round.holes, objective: objectives[normalRounds % objectives.length] });
      normalRounds += 1;
    }
  }

  // A round the user only might play is noted on its day, which keeps what the
  // plan has there: one golf task at most, and never an invented booking.
  for (const round of golf.tentativeRounds ?? []) {
    const day = days.get(round.date);
    if (!day || !["practice", "rest"].includes(day.role)) continue;
    day.possibleRound = { holes: round.holes ?? null, ...(round.competition ? { competition: true } : {}) };
    const weekday = weekdayName(round.date);
    const what = round.competition ? "competition" : round.holes ? t`${round.holes}-hole round` : t`round`;
    notes.push(
      day.role === "practice"
        ? t`${weekday}'s ${what} is only a possibility, so ${weekday} keeps its practice. If it's on, tell me and I'll make ${weekday} the round.`
        : t`${weekday}'s ${what} is only a possibility, so ${weekday} stays golf-free. If it's on, tell me and I'll add it.`,
    );
  }

  const list = dates.map((date) => publicDay(days.get(date)));
  // What the week assumed because the user hasn't said it; absent when they
  // have, so a plan built from complete answers keeps its earlier shape.
  const assumed = noGolf ? [] : golfInputStatus(golf).missing;
  return {
    direction: settings.direction ?? null,
    targetDays: target,
    activeDays: list.filter((day) => GOLF_ROLES_WITH_TASKS.includes(day.role) || day.role === "existing").length,
    restDays: list.filter((day) => day.role === "rest").length,
    focus: golf.focus ? structuredClone(golf.focus) : null,
    technicalPriority: golf.technicalPriority ?? null,
    saved: golf.saved ?? null,
    ...(assumed.length > 0 ? { assumed } : {}),
    days: list,
    notes,
  };
}

function publicDay(day) {
  const base = { date: day.date, role: day.role };
  switch (day.role) {
    case "practice":
      return {
        ...base,
        kind: day.kind,
        focusIndex: day.focusIndex ?? null,
        label: day.label,
        intensity: day.intensity,
        ...(day.minutes !== undefined ? { minutes: day.minutes } : {}),
        ...(day.holes !== undefined ? { holes: day.holes } : {}),
        ...(day.limitMinutes !== undefined ? { limitMinutes: day.limitMinutes } : {}),
        pressure: day.pressure,
        ...(day.possibleRound ? { possibleRound: day.possibleRound } : {}),
      };
    case "round":
    case "competition":
      return {
        ...base,
        holes: day.holes ?? null,
        objective: day.objective,
        ...(day.lesson ? { lesson: day.lesson } : {}),
        ...(day.alongside ? { alongside: day.alongside } : {}),
      };
    case "lesson":
      return { ...base, note: day.lesson.note ?? null, ...(day.alongside ? { alongside: day.alongside } : {}) };
    case "existing":
      return {
        ...base,
        title: day.title,
        existingKind: day.existingKind,
        ...(day.round ? { round: { holes: day.round.holes, competition: day.round.competition } } : {}),
      };
    case "off":
      return { ...base, reason: day.reason };
    default:
      return day.possibleRound ? { ...base, possibleRound: day.possibleRound } : base;
  }
}

function sessionPool(count, golf, { playing }) {
  if (count === 0) return [];
  const avoid = new Set(golf.avoid);
  const allowed = (kind) => !avoid.has(kind) && (kind !== "on-course" || playing <= 1);
  const kindFor = (area) => {
    const kind = golfFocusKind(area);
    if (!avoid.has(kind)) return kind;
    return kind === "range" && !avoid.has("on-course") ? "on-course" : "general";
  };
  const pool = [];
  if (golf.focus?.mode === "areas") {
    const [first, second] = golf.focus.areas;
    const [main, other] = FOCUS_SHARE[Math.min(count, 6)];
    for (let index = 0; index < main; index += 1) pool.push({ kind: kindFor(first), focusIndex: 0 });
    for (let index = 0; second && index < other; index += 1) pool.push({ kind: kindFor(second), focusIndex: 1 });
    const covered = new Set(pool.map((session) => session.kind));
    const upkeep = MAINTENANCE_ORDER.filter((kind) => allowed(kind) && !covered.has(kind));
    for (let index = 0; pool.length < count; index += 1) pool.push({ kind: upkeep[index % upkeep.length] ?? "scoring", focusIndex: null });
  } else {
    const order = BALANCE_ORDER.filter(allowed);
    for (let index = 0; pool.length < count; index += 1) pool.push({ kind: order[index % order.length], focusIndex: null });
  }
  return pool;
}

/** Every distinct ordering, in a fixed order; identical sessions are not repeated. */
function* permutations(items) {
  if (items.length <= 1) {
    yield [...items];
    return;
  }
  const seen = new Set();
  for (let index = 0; index < items.length; index += 1) {
    const key = `${items[index].kind}|${items[index].focusIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) yield [items[index], ...tail];
  }
}

const finishCount = (intensity) => (intensity === "light" ? 5 : 10);

/** The session's blocks as `[text, minutes]`: the day's variant, then a finish that tests or rehearses. */
function sessionBlocks(day, kindSettings) {
  const variants = kindSettings.variants;
  const blocks = [...(variants[day.intensity] ?? variants.moderate ?? variants.prep ?? [])];
  if (kindSettings.selfContained) return blocks;
  const count = finishCount(day.intensity);
  const finish = (day.pressure ? kindSettings.pressure : kindSettings.routine).replaceAll("{n}", String(count));
  if (day.intensity === "light") return [...blocks, [finish, 5]];
  if (day.intensity === "moderate") return [...blocks, [finish, 10]];
  return [...blocks, [finish, 10], [day.pressure ? "Record the result" : "Note one thing that improved", 5]];
}

// ---------------------------------------------------------------------------
// Todoist tasks: one per golf day, with the whole plan in the description.

export function golfTask(day, week, settings) {
  const saved = week.saved ?? {};
  const mental = `${settings.mentalFocus}${saved.cueWord ? ` Cue: ${saved.cueWord}.` : ""}`;
  const badShot = saved.badShotReset ? `Use your ${lowerFirst(saved.badShotReset)}, then make the next decision.` : settings.badShot;
  const golfTitle = settings.titles.golf;

  if (day.role === "practice") {
    const kindSettings = settings.sessions[day.kind];
    const lines = ["Focus", focusLine(day, week)];
    if (day.kind === "on-course") {
      lines.push("", `Session · ${day.holes} holes`, ...kindSettings.steps.map((step) => `- ${step}`));
      if (day.pressure) lines.push(`- ${kindSettings.pressure}`);
    } else {
      lines.push("", `Session · ${day.minutes} min`, ...sessionBlocks(day, kindSettings).map(([text, minutes]) => `- ${text}: ${minutes} min`));
      if (day.limitMinutes) lines.push(`Only ${day.limitMinutes} min that day: do the blocks in order and stop there.`);
    }
    if (day.possibleRound) lines.push("", "Possible round", `If the ${possibleRoundName(day.possibleRound)} is on, play it instead of this session.`);
    if (day.kind === "range") lines.push("", "Technical priority", week.technicalPriority ?? "Your current one from your lesson or coach.");
    lines.push("", "Mental focus", mental);
    if (day.kind === "comp-prep") {
      const routine = saved.competitionRoutine ?? saved.preRoundRoutine;
      if (routine) lines.push(`Rehearse your ${lowerFirst(routine)}.`);
    }
    lines.push("", "Success", successLine(day, kindSettings));
    return { content: `${settings.titles.practice} — ${day.label}`, description: lines.join("\n") };
  }

  if (day.role === "round" || day.role === "competition") {
    const competition = day.role === "competition";
    const lines = [];
    if (competition && day.holes) lines.push(`${day.holes} holes.`, "");
    lines.push("Process objective", day.objective.text);
    const routine = competition ? saved.competitionRoutine ?? saved.preRoundRoutine : saved.preRoundRoutine;
    if (routine) lines.push("", "Before the round", `Your ${lowerFirst(routine)}.`);
    else if (competition) lines.push("", "Before the round", settings.competitionWarmUp);
    lines.push("", "Mental focus", mental, "", "After a bad shot", badShot);
    if (day.lesson) lines.push("", "Lesson", day.lesson.note ?? "Lesson that day as well.");
    lines.push(
      "",
      "Afterwards",
      competition
        ? "Judge the day on the process objective, not only the score. Say “Debrief my round” to go through it."
        : "Note two decisions to keep and one to change. Say “Debrief my round” to go through it.",
    );
    const title = competition ? "Competition" : day.holes ? `${day.holes}-hole round` : "Round";
    return { content: `${golfTitle} — ${title}`, description: lines.join("\n") };
  }

  if (day.role === "lesson") {
    const lines = [];
    if (day.note) lines.push(day.note, "");
    lines.push(
      "Before",
      "Bring your current technical priority and one question for your coach.",
      "",
      "Afterwards",
      "Write down the one or two things your coach wants you to work on, and tell me if this week's practice should change.",
    );
    return { content: `${golfTitle} — Lesson`, description: lines.join("\n") };
  }

  throw new Error(`A ${day.role} day has no golf task.`);
}

function possibleRoundName(round) {
  if (round.competition) return "competition";
  return round.holes ? `${round.holes}-hole round` : "round";
}

function focusLine(day, week) {
  if (day.kind === "comp-prep") return "Feel and routine before the competition.";
  if (day.focusIndex !== null && day.focusIndex !== undefined) return day.label;
  if (day.kind === "scoring") return "Scoring under pressure.";
  return week.focus?.mode === "areas" ? `${day.label}, to keep it sharp.` : `${day.label}, as part of a balanced week.`;
}

function successLine(day, kindSettings) {
  if (kindSettings.success) return kindSettings.success;
  if (day.kind === "on-course") return "The full routine on every shot; judge it on commitment, not the score.";
  if (day.pressure) return `All ${finishCount(day.intensity)} test shots with the full routine; write down the score.`;
  return "Every ball has a clear target; note one thing that improved.";
}

// ---------------------------------------------------------------------------
// Messages.

/** The questions a plan stored before the answers became optional (`awaiting_input`) asked. */
export function formatGolfQuestion({ weekStart, previousWeek = null }) {
  const lines = [
    `Next week's plan · ${formatWeekLabel(weekStart)}`,
    "",
    "Before I build next week's golf plan:",
    "",
    `1. ${GOLF_QUESTIONS.rounds}`,
    `2. ${GOLF_QUESTIONS.focus}`,
    `3. ${GOLF_QUESTIONS.events}`,
    "",
    "You can answer naturally, e.g.",
    "\"18 holes Wednesday and Saturday. Focus on wedges 50–100 m and putting inside 2 m. Saturday is a competition.\"",
  ];
  const last = previousWeek?.golf ? describeGolfInput(previousWeek.golf) : null;
  if (last) lines.push("", `Last week: ${last}.`);
  lines.push("", "Then you'll get the full plan to review. Nothing goes into Todoist before you've seen it.");
  return lines.join("\n");
}

/** Asks only for what is still missing, after saying what was understood. */
export function formatGolfFollowUp({ golf, missing }) {
  const known = describeGolfInput(golf);
  const lines = known ? [`Got it: ${known}.`, ""] : [];
  if (missing.includes("rounds")) lines.push(`${GOLF_QUESTIONS.rounds} If you're not playing a round, say "No rounds next week".`);
  if (missing.includes("focus")) {
    lines.push(`${missing.includes("rounds") ? "And what" : "What"} 1–2 things do you want to focus on? Or say "Choose the balance for me".`);
  }
  return lines.join("\n");
}

/** The question to ask when an answer could not be traced to the user's words. In English, as the plan keeps it; `retell` words it for the user. */
export function formatGolfClarification(problems) {
  return problems.find((problem) => problem.question)?.question ?? GOLF_QUESTIONS.rounds;
}

/** "18 holes Wed · competition Sat · focus: wedges, putting" */
export function describeGolfInput(golf) {
  if (golf.activeDaysExplicit && golf.activeDays === 0) return "no golf";
  const parts = [];
  if (golf.roundsKnown && golf.rounds.length === 0) parts.push("no rounds");
  for (const round of golf.rounds) {
    const day = shortWeekday(round.date);
    if (round.competition) parts.push(`competition ${day}${round.holes ? ` (${round.holes} holes)` : ""}`);
    else parts.push(round.holes ? `${round.holes} holes ${day}` : `round ${day}`);
  }
  for (const round of golf.tentativeRounds ?? []) parts.push(describeRound(round, true));
  for (const lesson of golf.lessons) parts.push(`lesson ${shortWeekday(lesson.date)}`);
  if (golf.practiceDays?.length > 0) parts.push(`practice ${dayList(golf.practiceDays)}`);
  if (golf.focus?.mode === "areas") parts.push(`focus: ${golf.focus.areas.map(lowerFirst).join(", ")}`);
  if (golf.focus?.mode === "balance") parts.push("balanced practice");
  if (golf.technicalPriority) parts.push(`technical priority: ${lowerFirst(golf.technicalPriority)}`);
  if (golf.restDays.length > 0) parts.push(`rest day${golf.restDays.length > 1 ? "s" : ""} ${dayList(golf.restDays)}`);
  for (const date of golf.unavailableDays) parts.push(`no golf ${shortWeekday(date)}`);
  for (const [date, minutes] of Object.entries(golf.minutes).sort()) parts.push(`${shortWeekday(date)} ${minutes} min`);
  if (golf.avoid.includes("range")) parts.push("no range");
  if (golf.avoid.includes("on-course")) parts.push("no on-course practice");
  if (golf.activeDaysExplicit && golf.activeDays !== DEFAULT_GOLF_DAYS) parts.push(`${golf.activeDays} golf days`);
  return parts.join(" · ");
}

/** The proposal's golf section. Defaults are labelled as defaults. */
export function formatGolfSection(week) {
  const anchors = week.days.filter((day) => day.role !== "rest" && day.role !== "off" && day.role !== "practice");
  if (week.targetDays === 0 && anchors.length === 0) return [t`Golf`, `${t`No golf this week`}.`];
  const assumed = week.assumed ?? [];
  const restDays = week.restDays === 1 ? t`${week.restDays} rest day` : t`${week.restDays} rest days`;
  const lines = [`${t`Golf`} · ${golfDays(week.activeDays)}${week.restDays > 0 ? `, ${restDays}` : ""}`];
  if (week.direction) lines.push(t`Long-term direction: ${lowerFirst(retell(week.direction))}`);
  if (week.focus?.mode === "areas") lines.push(t`This week's focus: ${week.focus.areas.map((area, index) => `${index + 1}. ${retellIfOurs(area)}`).join(" · ")}`);
  if (week.focus?.mode === "balance") lines.push(t`This week's focus: a balanced mix`);
  if (assumed.includes("focus")) lines.push(t`This week's focus: a balanced mix for competitive play (default: you haven't named a focus)`);
  if (assumed.includes("rounds")) lines.push(t`Playing days: not given yet, so every golf day is practice, not a round (default)`);
  for (const day of week.days) lines.push(golfDayLine(day));
  for (const note of week.notes) lines.push(t`Note: ${retell(note)}`);
  return lines;
}

/**
 * The plan's optional golf questions, for the answers it assumed. Asked once,
 * with the first version shown; the plan applies as shown without them.
 */
export function formatGolfRefinements(assumed = []) {
  const questions = ["rounds", "focus"].filter((key) => assumed.includes(key)).map((key) => retell(GOLF_REFINEMENTS[key]));
  if (questions.length === 0) return [];
  if (questions.length === 1) return [t`One thing you can help me improve:`, questions[0]];
  return [t`Two things you can help me improve:`, ...questions.map((question, index) => `${index + 1}. ${question}`)];
}

function golfDayLine(day) {
  const line = `${capital(shortWeekday(day.date))} — ${golfDayText(day)}`;
  return day.alongside ? t`${line} · also in Todoist: ${day.alongside}` : line;
}

function golfDayText(day) {
  const holes = (count) => t`${count} holes`;
  const process = () => t`process: ${retell(day.objective.short)}`;
  const possible = day.possibleRound ? [t`possible ${day.possibleRound.holes && !day.possibleRound.competition ? holes(day.possibleRound.holes) : retell(day.possibleRound.competition ? "competition" : "round")}`] : [];
  const parts = {
    practice: () => [
      retellIfOurs(day.label),
      day.holes ? holes(day.holes) : t`${day.limitMinutes ?? day.minutes} min`,
      ...(day.pressure && day.kind !== "scoring" ? [t`pressure test`] : []),
      ...possible,
    ],
    round: () => [day.holes ? holes(day.holes) : capital(t`round`), process(), ...(day.lesson ? [t`lesson`] : [])],
    competition: () => [t`Competition`, ...(day.holes ? [holes(day.holes)] : []), process()],
    lesson: () => [capital(t`lesson`)],
    existing: () => [t`${day.title} (in Todoist)`],
    off: () => [`${capital(t`no golf`)}${OFF_REASONS[day.reason] ? ` (${retell(OFF_REASONS[day.reason])})` : ""}`],
  }[day.role];
  return (parts?.() ?? [t`Rest`, ...possible]).join(" · ");
}

// ---------------------------------------------------------------------------
// Existing tasks and saved routines.

/** What an existing golf task in Todoist is, from its title alone. */
export function classifyGolfTitle(title) {
  const text = String(title ?? "").toLowerCase();
  if (/\b(competition|tournament|qualifier|championship|club champs|medal)\b|tävling/.test(text)) return "competition";
  if (/\blesson\b|lektion/.test(text)) return "lesson";
  if (/\b(round|holes?|\d+[- ]hole|play golf)\b/.test(text)) return "round";
  if (/\b(practice|practise|training|range|short game|putting|chipping|wedges?|bunker)\b/.test(text)) return "practice";
  return "golf";
}

/**
 * Read-only snapshot of the user's saved golf cue word and routines, and a
 * saved normal golf week. Only names and the cue word are used, and only in
 * the wording of golf tasks; nothing here is ever written.
 * @param day the day they have to hold on: the first one of the plan
 */
export function readSavedGolfRoutines(memoryPath, { day = memoryDay() } = {}) {
  const saved = { cueWord: null, preRoundRoutine: null, badShotReset: null, competitionRoutine: null };
  if (!memoryPath) return { saved, normalWeek: null, unreadable: false };
  try {
    const entries = memoriesOn(memoryPath, day, { category: "golf" }).filter((entry) => entry.sensitivity === "low");
    saved.cueWord = clip(entries.find((entry) => entry.key === "cue-word")?.value, 40);
    const normalWeek = clip(entries.find((entry) => entry.key === "normal-week")?.value, 300);
    for (const playbook of listPlaybooks(memoryPath, { domain: "golf" })) {
      const label = clip(playbook.name ?? String(playbook.key).replace(/-/g, " "), 60);
      const text = `${playbook.key} ${label}`.toLowerCase();
      if (/competition|tournament|tävling/.test(text)) saved.competitionRoutine ??= label;
      else if (/pre-?round/.test(text)) saved.preRoundRoutine ??= label;
      else if (/bad-?shot|reset/.test(text)) saved.badShotReset ??= label;
    }
    return { saved, normalWeek, unreadable: false };
  } catch {
    return { saved, normalWeek: null, unreadable: true };
  }
}

// ---------------------------------------------------------------------------
// Small helpers.

function requireReplyText(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("A golf answer needs replyText: the user's exact message.");
  }
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length > 4000) throw new Error("replyText must be at most 4000 characters.");
  return text;
}

function normalizeShortText(value, label, maxLength) {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new Error(`${label} must not be empty.`);
  if (text.length > maxLength) throw new Error(`${label} must be at most ${maxLength} characters.`);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function clip(value, maxLength) {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
  return text ? text.slice(0, maxLength) : null;
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be a JSON object.`);
  return value;
}

function requireList(value, label, max) {
  if (!Array.isArray(value)) throw new Error(`${label} must be a list.`);
  if (value.length > max) throw new Error(`${label} accepts at most ${max} entries.`);
  return value;
}

function rejectUnknownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unknown field in ${label}: ${key}. Allowed: ${allowed.join(", ")}.`);
  }
}

function sortByDate(list) {
  return [...list].sort((a, b) => a.date.localeCompare(b.date));
}

function uniqueByDate(list) {
  return [...new Map(list.map((entry) => [entry.date, entry])).values()];
}

function uniqueText(list) {
  return [...new Map(list.map((entry) => [entry.toLowerCase(), entry])).values()];
}

function lowerFirst(text) {
  return /^\p{Lu}\p{Ll}/u.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
}
