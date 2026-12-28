/**
 * The weekdays the user never wants gym, stretching or cooking on: "no
 * stretching on Mondays". They are part of the usual week, beside its numbers
 * (`usual.daysOff`, weekdays by activity), so every plan starts from them,
 * whatever the Saturday job makes of a memory.
 *
 * Mobility can also go with the gym instead of having days or a number of its
 * own (`usual.stretchOnGymDays`): on every gym day, and on no other.
 *
 * What the user asks for in one week still comes first: a session on that day,
 * or a number that needs it.
 */
import { dayMentioned } from "./golf-words.mjs";
import { canBeAbout, saysDaysOffLast } from "./lasting-words.mjs";
import { resolvePlanDay } from "./weekly-plan-dates.mjs";
import { listed, retell, t } from "./wording.mjs";

const WEEKDAYS = Object.freeze(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
const NAMES = Object.freeze({ gym: "gym", stretch: "stretching", mealPrep: "cooking" });
const HELP = 'daysOff names the weekdays they never want an activity on: {"replyText": "EXACT USER WORDS", "daysOff": {"stretch": ["monday"]}}, and an empty list when any day is fine again.';
/** What `usual` and `targets` have for `stretch` instead of a number when it goes with the gym. */
export const ON_GYM_DAYS = "gym-days";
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
 * Whether the user's words can put mobility on the gym days: they name both, or neither, as an answer does.
 * @throws when they name only one, so nothing is made up
 */
export function requireOnGymDays(replyText) {
  if (!["gym", "stretch"].every((activity) => canBeAbout(replyText, activity))) throw new Error("The user's words don't put stretching on the gym days. Pass the number or the days they said.");
  return ON_GYM_DAYS;
}

/**
 * The usual week with what the user says should hold from now on. A number
 * needs that many days: one that a day off leaves no room for ends it, unless
 * the same message says both.
 *
 * Mobility on the gym days (`stretchOnGymDays`) replaces the days it was off
 * before. It holds until they want another number of it than of the gym, or it
 * on any day; until then its number is the gym's.
 * @param counts the new numbers, by activity; ON_GYM_DAYS for mobility that goes with the gym
 * @param daysOff the new days off, by activity; an empty list ends them
 */
export function changeUsual(known, { counts = {}, daysOff = {}, since }) {
  const { daysOff: before = {}, stretchOnGymDays: was = false } = known ?? {};
  const targets = { ...known?.targets, ...counts };
  const starts = counts.stretch === ON_GYM_DAYS;
  const asOften = counts.stretch === undefined || counts.stretch === targets.gym;
  const onGymDays = starts || (was && asOften && daysOff.stretch?.length !== 0);
  const off = { ...before, ...(starts ? { stretch: [] } : {}), ...daysOff };
  for (const activity of Object.keys(off)) {
    if (counts[activity] > roomIn(off, activity) && daysOff[activity] === undefined) delete off[activity];
    if (off[activity]?.length === 0) delete off[activity];
    targets[activity] = Math.min(targets[activity], roomIn(off, activity));
  }
  if (onGymDays) targets.stretch = Math.min(targets.gym, roomIn(off, "stretch"));
  return { targets, ...(Object.keys(off).length > 0 ? { daysOff: off } : {}), ...(onGymDays ? { stretchOnGymDays: true } : {}), since };
}

/** How many days a week an activity can have. */
export const roomIn = (daysOff, activity) => WEEKDAYS.length - (daysOff?.[activity]?.length ?? 0);

/** The dates of a week that an activity stays off. */
export const datesOff = (daysOff, activity, weekStart) => (daysOff?.[activity] ?? []).map((day) => resolvePlanDay(day, weekStart));

const ONE_DAY = Object.freeze([t`Monday`, t`Tuesday`, t`Wednesday`, t`Thursday`, t`Friday`, t`Saturday`, t`Sunday`]);
const EVERY_WEEK = Object.freeze([t`Mondays`, t`Tuesdays`, t`Wednesdays`, t`Thursdays`, t`Fridays`, t`Saturdays`, t`Sundays`]);
const named = (days, names) => listed(days.map((day) => retell(names[WEEKDAYS.indexOf(day)])));
const NONE_ON = Object.freeze({ gym: (days) => t`no gym on ${days}`, stretch: (days) => t`no stretching on ${days}`, mealPrep: (days) => t`no cooking on ${days}` });
const ON_ANY_DAY = Object.freeze({ gym: t`gym on any day`, stretch: t`stretching on any day`, mealPrep: t`cooking on any day` });

/** "no stretching on Mondays, stretching on any day"; `once` for one week: "no stretching on Monday". In the language of now. */
export const nameDaysOff = (daysOff, { once = false } = {}) =>
  Object.entries(daysOff ?? {})
    .map(([activity, days]) => (days.length > 0 ? NONE_ON[activity](named(days, once ? ONE_DAY : EVERY_WEEK)) : retell(ON_ANY_DAY[activity])))
    .join(", ");

/** The days off that a new number ended, "Mondays and Fridays", or "". */
export const daysBack = (before, after, activity) => named((before?.daysOff?.[activity] ?? []).filter((day) => !after?.daysOff?.[activity]?.includes(day)), EVERY_WEEK);
