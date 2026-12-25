/**
 * The weekdays the user never wants gym, stretching or cooking on: "no
 * stretching on Mondays". They are part of the usual week, beside its numbers
 * (`usual.daysOff`, weekdays by activity), so every plan starts from them,
 * whatever the Saturday job makes of a memory.
 *
 * What the user asks for in one week still comes first: a session on that day,
 * or a number that needs it.
 */
import { dayMentioned } from "./golf-words.mjs";
import { canBeAbout, saysDaysOffLast } from "./lasting-words.mjs";
import { resolvePlanDay } from "./weekly-plan-dates.mjs";

const WEEKDAYS = Object.freeze(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
const NAMES = Object.freeze({ gym: "gym", stretch: "stretching", mealPrep: "cooking" });
const HELP = 'daysOff names the weekdays they never want an activity on: {"replyText": "EXACT USER WORDS", "daysOff": {"stretch": ["monday"]}}, and an empty list when any day is fine again.';
// Any Monday-based week will do to see which weekdays the user's words name.
const SOME_WEEK = "2026-10-26";

/**
 * The days off in the user's message: `lasting` when it says so (lasting-words.mjs), else `unclear`.
 * @throws for a day the message doesn't name, or an activity when it names another, so nothing is made up
 */
export function readDaysOff(raw, replyText) {
  if (raw === undefined) return { lasting: {}, unclear: {} };
  const entries = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw) : [];
  if (entries.length === 0) throw new Error(HELP);
  const said = entries.map(([activity, days]) => {
    if (!Object.hasOwn(NAMES, activity)) throw new Error(`No days off for "${activity}": they are for gym, stretch and mealPrep. Golf that should last is the normal golf week, saved in memory (golf/normal-week).`);
    if (!Array.isArray(days) || days.some((day) => !WEEKDAYS.includes(day))) throw new Error(HELP);
    const unnamed = days.filter((day) => !dayMentioned(resolvePlanDay(day, SOME_WEEK), [replyText]));
    if (unnamed.length > 0) throw new Error(`The user's words don't name ${unnamed.join(" or ")}. Pass only the days they said. ${HELP}`);
    if (!canBeAbout(replyText, activity)) throw new Error(`The user's words are not about ${NAMES[activity]}. Pass only the activity they said. ${HELP}`);
    return [activity, WEEKDAYS.filter((day) => days.includes(day))];
  });
  const lasts = ([activity]) => saysDaysOffLast(replyText, activity);
  return { lasting: Object.fromEntries(said.filter(lasts)), unclear: Object.fromEntries(said.filter((entry) => !lasts(entry))) };
}

/**
 * The usual week with what the user says should hold from now on. A number
 * needs that many days: one that a day off leaves no room for ends it, unless
 * the same message says both.
 * @param counts the new numbers, by activity
 * @param daysOff the new days off, by activity; an empty list ends them
 */
export function changeUsual(known, { counts = {}, daysOff = {}, since }) {
  const off = { ...known?.daysOff, ...daysOff };
  const targets = { ...known?.targets, ...counts };
  for (const activity of Object.keys(off)) {
    if (counts[activity] > roomIn(off, activity) && daysOff[activity] === undefined) delete off[activity];
    if (off[activity]?.length === 0) delete off[activity];
    targets[activity] = Math.min(targets[activity], roomIn(off, activity));
  }
  return { targets, ...(Object.keys(off).length > 0 ? { daysOff: off } : {}), since };
}

/** How many days a week an activity can have. */
export const roomIn = (daysOff, activity) => WEEKDAYS.length - (daysOff?.[activity]?.length ?? 0);

/** The dates of a week that an activity stays off. */
export const datesOff = (daysOff, activity, weekStart) => (daysOff?.[activity] ?? []).map((day) => resolvePlanDay(day, weekStart));

const capitalized = (text) => `${text[0].toUpperCase()}${text.slice(1)}`;
const joined = (words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words.join(""));
const named = (days, ending) => joined(days.map((day) => `${capitalized(day)}${ending}`));

/** "no stretching on Mondays, stretching on any day"; `once` for one week: "no stretching on Monday". */
export const nameDaysOff = (daysOff, { once = false } = {}) =>
  Object.entries(daysOff ?? {})
    .map(([activity, days]) => (days.length > 0 ? `no ${NAMES[activity]} on ${named(days, once ? "" : "s")}` : `${NAMES[activity]} on any day`))
    .join(", ");

/** The days off that a new number ended: ", Mondays too". */
export const daysBack = (before, after, activity) => {
  const back = (before?.daysOff?.[activity] ?? []).filter((day) => !after?.daysOff?.[activity]?.includes(day));
  return back.length > 0 ? `, ${named(back, "s")} too` : "";
};
