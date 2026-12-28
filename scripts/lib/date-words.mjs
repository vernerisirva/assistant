/**
 * The names of months and weekdays in the user's languages: English, Swedish and Finnish, and how a text for the user
 * writes a day in each (`dayText`, `momentText`).
 *
 * A Finnish month is in the form a date has, "12. tammikuuta". A word is read in any case, whole or short as calendars
 * write it, and one that only begins like a name ("decimeters", "junior") is none.
 */
import { capital, currentLanguage, retell, t } from "./wording.mjs";

export const MONTH_NAMES = Object.freeze({
  en: ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"],
  sv: ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"],
  fi: ["tammikuuta", "helmikuuta", "maaliskuuta", "huhtikuuta", "toukokuuta", "kesäkuuta", "heinäkuuta", "elokuuta", "syyskuuta", "lokakuuta", "marraskuuta", "joulukuuta"],
});
export const WEEKDAY_NAMES = Object.freeze({
  en: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
  sv: ["måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag"],
  fi: ["maanantai", "tiistai", "keskiviikko", "torstai", "perjantai", "lauantai", "sunnuntai"],
});

const oneOf = (...words) => new RegExp(`^(?:${words.join("|")})$`, "iu");
const MONTHS = MONTH_NAMES.en.map((en, index) => {
  const [sv, fi] = [MONTH_NAMES.sv[index], MONTH_NAMES.fi[index].slice(0, -2)];
  return { whole: oneOf(en, sv, `${fi}\\p{L}*`), short: oneOf(en.slice(0, 3), sv.slice(0, 3), fi.slice(0, -3), ...(index === 8 ? ["sept"] : [])) };
});
const WEEKDAYS = WEEKDAY_NAMES.en.map((en, index) => {
  const [sv, fi] = [WEEKDAY_NAMES.sv[index], WEEKDAY_NAMES.fi[index]];
  return oneOf(en, en.slice(0, 3), ...(index === 1 ? ["tues"] : index === 3 ? ["thurs?", "tors"] : []), sv, sv.slice(0, 3), `${fi}(?:na)?`, fi.slice(0, 2));
});

/** The number of the month a word names, 1 to 12, or `null`; with `isWhole` never from a short form. */
export function monthOf(word, { isWhole = false } = {}) {
  const index = MONTHS.findIndex(({ whole, short }) => whole.test(word) || (!isWhole && short.test(word)));
  return index < 0 ? null : index + 1;
}

/** The weekday a word names, 0 for Monday to 6 for Sunday, or `null`. */
export function weekdayOf(word) {
  const index = WEEKDAYS.findIndex((name) => name.test(word));
  return index < 0 ? null : index;
}

const SHORT_MONTHS = MONTH_NAMES.en.map((name) => capital(name.slice(0, 3)));
// Texts like any other, as a stored one may name a day.
const SHORT_WEEKDAYS = [t`Mon`, t`Tue`, t`Wed`, t`Thu`, t`Fri`, t`Sat`, t`Sun`];
const FULL_WEEKDAYS = [t`Monday`, t`Tuesday`, t`Wednesday`, t`Thursday`, t`Friday`, t`Saturday`, t`Sunday`];

/** A YYYY-MM-DD day: "1 Mar 2027", "1 mars 2027", "1.3.2027". */
export function dayText(date, { withYear = true } = {}) {
  const [year, month, day] = date.split("-").map(Number);
  const language = currentLanguage();
  if (language === "fi") return `${day}.${month}.${withYear ? year : ""}`;
  return `${day} ${language === "sv" ? MONTH_NAMES.sv[month - 1] : SHORT_MONTHS[month - 1]}${withYear ? ` ${year}` : ""}`;
}

/** The days from one to another: "28 Sep–4 Oct", "28 september–4 oktober", "28.9.–4.10." */
export const daysText = (from, to) => [from, to].map((date) => dayText(date, { withYear: false })).join("–");

/** 0 for Monday to 6 for Sunday, for a YYYY-MM-DD day. */
const weekdayIndex = (date) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

/** "Thu", "tors", "to" for a YYYY-MM-DD day. */
export const weekdayText = (date) => retell(SHORT_WEEKDAYS[weekdayIndex(date)]);

/** "Thursday", "torsdag", "torstai" for a YYYY-MM-DD day. */
export const weekdayName = (date) => retell(FULL_WEEKDAYS[weekdayIndex(date)]);

const clockText = (time) => ({ en: `, ${time}`, sv: ` kl. ${time.replace(":", ".")}`, fi: ` klo ${time.replace(":", ".")}` })[currentLanguage()];

/** A day with its weekday, and an HH:mm time when there is one: "Thu 31 Dec 2026, 12:00", "tors 31 december 2026 kl. 12.00", "to 31.12.2026 klo 12.00". */
export const deadlineText = ({ day, time }, { withYear = true } = {}) => `${weekdayText(day)} ${dayText(day, { withYear })}${time ? clockText(time) : ""}`;

/** An instant on the user's clock: its day, YYYY-MM-DD, and its time, HH:mm. */
export function onClock(iso, { timezone }) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const { year, month, day, hour, minute } = Object.fromEntries(format.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return { day: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
}

/** "14 Dec, 11:07", "14 december kl. 11.07", "14.12. klo 11.07"; with its weekday "Mon 14 Dec, 11:07". */
export function timeText(iso, { timezone, withWeekday = false }) {
  const { day, time } = onClock(iso, { timezone });
  return withWeekday ? deadlineText({ day, time }, { withYear: false }) : `${dayText(day, { withYear: false })}${clockText(time)}`;
}

/** From one instant to another: "Tue 5 Jan, 10:00–11:00", "tis 5 januari kl. 10.00–11.00". The end is left out when it is on another day. */
export function spanText(from, to, { timezone }) {
  const [start, end] = [from, to].map((moment) => onClock(moment, { timezone }));
  return `${deadlineText(start, { withYear: false })}${start.day === end.day ? `–${currentLanguage() === "en" ? end.time : end.time.replace(":", ".")}` : ""}`;
}

/** When something happens, as a sentence says it: "21:00 on Saturday 26 Sep", "lördag 26 september kl. 21.00", "lauantaina 26.9. klo 21.00". */
export function momentText(iso, { timezone }) {
  const { day, time } = onClock(iso, { timezone });
  const date = dayText(day, { withYear: false });
  const weekday = weekdayName(day);
  return { en: `${time} on ${weekday} ${date}`, sv: `${weekday} ${date}${clockText(time)}`, fi: `${weekday}na ${date}${clockText(time)}` }[currentLanguage()];
}
