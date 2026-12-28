/** Days and times on the made-up person's clock. */
export const TIMEZONE = "Europe/Stockholm";
const DAY_MS = 86_400_000;
/** How the names of the months begin, in English, Swedish and Finnish. */
export const MONTHS = ["jan|tammi", "feb|helmi", "mar|maalis", "apr|huhti", "ma[jy]|touko", "jun|kesä", "jul|heinä", "aug|elo", "sep|syys", "o[kc]t|loka", "nov|marras", "de[cs]|joulu"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Making a format takes far longer than using it. */
const formats = new Map();
function shown(moment, timeZone, options) {
  const key = `${timeZone} ${Object.keys(options)}`;
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat("sv-SE", { timeZone, ...options }));
  return formats.get(key).format(moment);
}
/** "2027-01-04" */
export const localDate = (moment, timeZone = TIMEZONE) => shown(moment, timeZone, { year: "numeric", month: "2-digit", day: "2-digit" });
/** "09:05" */
export const localTime = (moment, timeZone = TIMEZONE) => shown(moment, timeZone, { hour: "2-digit", minute: "2-digit" });
export const addDays = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS);
/** 0 for Sunday. */
export const weekdayOf = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** The first such weekday after a date, or on it with `including`. */
export function nextWeekday(date, name, { including = false } = {}) {
  const ahead = (WEEKDAYS.indexOf(name) - weekdayOf(date) + 7) % 7;
  return addDays(date, ahead === 0 && !including ? 7 : ahead);
}

/** The moment in milliseconds when their clock shows this. */
export function moment(date, time, timeZone = TIMEZONE) {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  // What the clock shows at that moment in UTC tells how far off it is. Twice, for the days when the clocks change.
  let guess = wanted;
  for (let round = 0; round < 2; round += 1) guess += wanted - Date.parse(`${localDate(guess, timeZone)}T${localTime(guess, timeZone)}:00Z`);
  return guess;
}

/** "28 February", "28 februari" or "28. helmikuuta" */
export function inWords(date, language = "en", { year = false } = {}) {
  const locale = { en: "en-GB", sv: "sv-SE", fi: "fi-FI" }[language];
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) }).format(new Date(`${date}T12:00:00Z`));
}

/** The dates a scenario writes and checks with, seen from one moment. */
export function datesAt(now) {
  const today = localDate(now);
  return Object.freeze({ today, in: (days) => addDays(today, days), next: (weekday, options) => nextWeekday(today, weekday, options), words: inWords, between: daysBetween });
}

const NAMES_OF_WEEKDAYS = [
  ["sunday", "sun", "söndag", "sunnuntai", "sunnuntaina"],
  ["monday", "mon", "måndag", "maanantai", "maanantaina"],
  ["tuesday", "tue", "tisdag", "tiistai", "tiistaina"],
  ["wednesday", "wed", "onsdag", "keskiviikko", "keskiviikkona"],
  ["thursday", "thu", "torsdag", "torstai", "torstaina"],
  ["friday", "fri", "fredag", "perjantai", "perjantaina"],
  ["saturday", "sat", "lördag", "lauantai", "lauantaina"],
];
const NAMES_OF_DAYS = { now: 0, today: 0, idag: 0, "i dag": 0, tänään: 0, tod: 0, tomorrow: 1, tom: 1, imorgon: 1, "i morgon": 1, huomenna: 1, yesterday: -1, igår: -1, eilen: -1 };
const NAMES_OF_MONTHS = MONTHS.map((names) => new RegExp(`^(?:${names})`));

/**
 * A day in words, in one of the three languages: "today", "friday", "29 Dec", "in 3 days", "2026-12-29".
 * @param isPastToo true where "23 Dec" may be a few days ago. Otherwise it is the next one.
 * @returns the day, or null
 */
export function dayNamed(words, today, { isPastToo = false } = {}) {
  const text = words.trim().replace(/^(?:on|på|next|den) /, "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return isReal(text) ? text : null;
  if (Object.hasOwn(NAMES_OF_DAYS, text)) return addDays(today, NAMES_OF_DAYS[text]);
  const weekday = NAMES_OF_WEEKDAYS.findIndex((names) => names.includes(text));
  if (weekday >= 0) return addDays(today, (weekday - weekdayOf(today) + 7) % 7 || 7);
  const [, count, unit] = text.match(/^(?:in |om |\+)?(\d+) (d|w|v)(?:ay|eek|ag|eck)\p{L}*$/u) ?? [];
  if (count) return addDays(today, Number(count) * (unit === "d" ? 1 : 7));
  const [, day, name, year] = text.match(/^(\d{1,2})(?:st|nd|rd|th|\.)? ?(?:of )?(\p{L}{3,})\.?(?:,? (\d{4}))?$/u) ?? swapped(text.match(/^(\p{L}{3,})\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/u)) ?? [];
  const month = name ? NAMES_OF_MONTHS.findIndex((pattern) => pattern.test(name)) : -1;
  if (month < 0) return null;
  const inYear = (one) => `${one}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  if (year) return isReal(inYear(year)) ? inYear(year) : null;
  const thisYear = Number(today.slice(0, 4));
  const near = [thisYear - 1, thisYear, thisYear + 1].map(inYear).filter(isReal);
  return isPastToo ? near.sort((one, other) => Math.abs(daysBetween(today, one)) - Math.abs(daysBetween(today, other)))[0] : near.find((date) => date >= today);
}
const swapped = (found) => found && [found[0], found[2], found[1], found[3]];
const isReal = (date) => !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
