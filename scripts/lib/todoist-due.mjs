/**
 * The day a due text means, to tell whether a task on the list is the one being asked for.
 *
 * Todoist keeps the day and a short text of its own ("22 Dec"), not the words it was given ("tomorrow"). So the plain
 * forms are read here in English, Swedish and Finnish: today, tomorrow, the day after, a weekday, a date, and a time with
 * any of them. Anything else ("in 3 days", "every Friday", "next week") is `null`, and so is what can be read two ways:
 * "friday" on a Friday, "3/5". It is never guessed, and it is never what Todoist is sent.
 */
import { monthOf, weekdayOf } from "./date-words.mjs";
import { addDays, weekdayIndex } from "./weekly-plan-dates.mjs";

const DAYS_AHEAD = [
  ["today", "idag", "i dag", "tänään"],
  ["tomorrow", "imorgon", "i morgon", "huomenna"],
  ["day after tomorrow", "the day after tomorrow", "övermorgon", "i övermorgon", "ylihuomenna"],
];
/** What may stand before a weekday or a date without changing it. */
const LEAD = /^(?:on|this|på|den|tänä) /u;
/** The day, then "15:00", "at 15", "kl. 15.00", "klo 15" or "3 pm". A bare "15" could be anything. */
const WITH_TIME = /^(.*?\S)(?: |(?<=\d)t)(?:(at|@|kl\.?|klockan|klo) ?)?(\d{1,2})(?:[:.](\d\d))? ?(am|pm)?$/u;
const ORDINAL = "(?:st|nd|rd|th|\\.|:e)?";
const DAY_MONTH = new RegExp(`^(\\d{1,2})${ORDINAL} (?:of )?(\\p{L}+)\\.?,?(?: (20\\d\\d))?$`, "u");
const MONTH_DAY = new RegExp(`^(\\p{L}+)\\.? (\\d{1,2})${ORDINAL},?(?: (20\\d\\d))?$`, "u");

/** @returns `{ date, time }`, the time `null` without one, or `null` */
export function readDue(text, today) {
  const said = String(text ?? "").normalize("NFC").toLowerCase().trim().replace(/\s+/g, " ");
  const day = readDay(said, today);
  if (day) return { date: day, time: null };
  const [, before, sign, hour, minute, half] = WITH_TIME.exec(said) ?? [];
  if (!before || !(sign || minute || half)) return null;
  const [date, time] = [readDay(before, today), clock(Number(hour), Number(minute ?? 0), half)];
  return date && time ? { date, time } : null;
}

/** The day and time a task on the list is due, on the user's clock. */
export function dueOn({ date }, timeZone) {
  const local = date.endsWith("Z") ? new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(date)) : date;
  return { date: local.slice(0, 10), time: local.slice(11, 16) || null };
}

function readDay(said, today) {
  const ahead = DAYS_AHEAD.findIndex((words) => words.includes(said));
  if (ahead >= 0) return addDays(today, ahead);
  const text = said.replace(LEAD, "");
  const weekday = weekdayOf(text);
  // On its own day a weekday can mean today or a week from now.
  if (weekday !== null) return weekday === weekdayIndex(today) ? null : addDays(today, (weekday - weekdayIndex(today) + 7) % 7);
  const [, first, rest] = /^(\p{L}+),? (.+)$/u.exec(text) ?? [];
  const named = first ? weekdayOf(first) : null;
  const date = readDate(named === null ? text : rest.replace(LEAD, ""), today);
  return date && (named === null || named === weekdayIndex(date)) ? date : null;
}

function readDate(text, today) {
  const [, isoYear, isoMonth, isoDay] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text) ?? [];
  if (isoYear) return realDate(isoYear, isoMonth, isoDay);
  const [, day, month, year] = DAY_MONTH.exec(text) ?? [];
  if (day) return dateOf(day, monthOf(month), year, today);
  const [, monthFirst, dayNext, yearLast] = MONTH_DAY.exec(text) ?? [];
  if (dayNext) return dateOf(dayNext, monthOf(monthFirst), yearLast, today);
  const [, dayDot, monthDot, yearDot] = /^(\d{1,2})\.(\d{1,2})\.?(20\d\d)?$/.exec(text) ?? [];
  if (dayDot) return dateOf(dayDot, monthDot, yearDot, today);
  const [, one, other, yearSlash] = /^(\d{1,2})\/(\d{1,2})(?:\/(20\d\d))?$/.exec(text) ?? [];
  if (!one || (one <= 12 && other <= 12)) return null;
  return one > 12 ? dateOf(one, other, yearSlash, today) : dateOf(other, one, yearSlash, today);
}

/** Without a year, the next time that day comes. */
function dateOf(day, month, year, today) {
  if (year) return realDate(year, month, day);
  const thisYear = Number(today.slice(0, 4));
  const date = realDate(thisYear, month, day);
  return date && date < today ? realDate(thisYear + 1, month, day) : date;
}

function realDate(year, month, day) {
  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date) ? date : null;
}

function clock(hour, minute, half) {
  if (half && (hour < 1 || hour > 12)) return null;
  const hours = half ? (hour % 12) + (half === "pm" ? 12 : 0) : hour;
  return hours > 23 || minute > 59 ? null : `${String(hours).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
