/**
 * What Todoist understands in words, as far as Hilla writes it: due dates and filters. What this can't read is refused with
 * 400, as Todoist does. Such an answer shows in the commands' output, and is then a gap here and no mistake of Hilla's.
 */
import { MONTHS, addDays, daysBetween, weekdayOf } from "./clock.mjs";

const WEEKDAYS = [
  ["sunday", "sun", "söndag", "sunnuntai", "sunnuntaina"],
  ["monday", "mon", "måndag", "maanantai", "maanantaina"],
  ["tuesday", "tue", "tisdag", "tiistai", "tiistaina"],
  ["wednesday", "wed", "onsdag", "keskiviikko", "keskiviikkona"],
  ["thursday", "thu", "torsdag", "torstai", "torstaina"],
  ["friday", "fri", "fredag", "perjantai", "perjantaina"],
  ["saturday", "sat", "lördag", "lauantai", "lauantaina"],
];
const DAYS = { today: 0, idag: 0, "i dag": 0, tänään: 0, tod: 0, tomorrow: 1, tom: 1, imorgon: 1, "i morgon": 1, huomenna: 1, yesterday: -1, igår: -1, eilen: -1 };
const MONTH_NAMES = MONTHS.map((names) => new RegExp(`^(?:${names})`));

const refuse = (message) => {
  throw Object.assign(new Error(message), { status: 400 });
};

/** @param isPastToo true where "23 Dec" may be a few days ago. Otherwise it is the next one. @returns the day, or null */
function dayNamed(words, today, { isPastToo = false } = {}) {
  const text = words.trim().replace(/^(?:on|på|next|den) /, "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return isReal(text) ? text : null;
  if (Object.hasOwn(DAYS, text)) return addDays(today, DAYS[text]);
  const weekday = WEEKDAYS.findIndex((names) => names.includes(text));
  if (weekday >= 0) return addDays(today, (weekday - weekdayOf(today) + 7) % 7 || 7);
  const [, count, unit] = text.match(/^(?:in |om |\+)?(\d+) (d|w|v)(?:ay|eek|ag|eck)\p{L}*$/u) ?? [];
  if (count) return addDays(today, Number(count) * (unit === "d" ? 1 : 7));
  const [, day, name, year] = text.match(/^(\d{1,2})(?:st|nd|rd|th|\.)? ?(?:of )?(\p{L}{3,})\.?(?:,? (\d{4}))?$/u) ?? swapped(text.match(/^(\p{L}{3,})\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/u)) ?? [];
  const month = name ? MONTH_NAMES.findIndex((pattern) => pattern.test(name)) : -1;
  if (month < 0) return null;
  const inYear = (one) => `${one}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  if (year) return isReal(inYear(year)) ? inYear(year) : null;
  const thisYear = Number(today.slice(0, 4));
  const near = [thisYear - 1, thisYear, thisYear + 1].map(inYear).filter(isReal);
  return isPastToo ? near.sort((one, other) => Math.abs(daysBetween(today, one)) - Math.abs(daysBetween(today, other)))[0] : near.find((date) => date >= today);
}
const swapped = (found) => found && [found[0], found[2], found[1], found[3]];
const isReal = (date) => !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date);

/** A due date in words, with the time and a repetition if it has them. */
export function readDue(words, { today, timezone }) {
  const text = String(words).trim().toLowerCase();
  const [whole = "", hour, minutes, half] = text.match(/(?:^|\s)(?:at |kl\.? ?|klo ?)?(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)$/) ?? text.match(/(?:^|\s)(?:at |kl\.? ?|klo ?)?(\d{1,2})[:.](\d{2})$/) ?? [];
  const day = text.slice(0, text.length - whole.length).trim();
  const [, repeated] = day.match(/^(?:every|varje|joka)!? (.+)$/) ?? [];
  const date = repeated ? firstOf(repeated, today) : day === "" && whole ? today : dayNamed(day, today);
  if (!date) refuse(`Date is invalid: ${words}`);
  const hours = half ? (Number(hour) % 12) + (half === "pm" ? 12 : 0) : Number(hour);
  const time = whole ? `T${String(hours).padStart(2, "0")}:${minutes ?? "00"}:00` : "";
  return { date: `${date}${time}`, string: String(words), lang: "en", is_recurring: Boolean(repeated), timezone: null, ...(time ? { zone: timezone } : {}) };
}

/** The first day of something that comes again. */
function firstOf(repeated, today) {
  if (/^(?:(?:\d+|other) )?(?:day|week|month|year|dag|vecka|månad|år|päivä|viikko|kuukausi|vuosi)s?$/.test(repeated)) return today;
  if (/^(?:weekday|workday|vardag|arkipäivä)$/.test(repeated)) return [0, 1, 2].map((ahead) => addDays(today, ahead)).find((date) => ![0, 6].includes(weekdayOf(date)));
  const [, number] = repeated.match(/^(\d{1,2})(?:st|nd|rd|th|\.)?$/) ?? [];
  if (number) return Array.from({ length: 62 }, (_, ahead) => addDays(today, ahead)).find((date) => Number(date.slice(8)) === Number(number)) ?? null;
  return dayNamed(repeated.split(/,| and | och | ja /)[0], today);
}

/**
 * Todoist's filters: days ("today", "overdue", "29 Dec", "7 days", "due before: 1 Jan", "no date"), "#Project", "@label",
 * "p1", "recurring" and "search: words", put together with |, &, ! and brackets.
 * @returns a function that tells whether a task is one of them
 */
export function readFilter(query, { today, projects = [] }) {
  const parts = String(query ?? "").split(/([|&()!])/).map((part) => part.trim()).filter(Boolean);
  const wrong = () => refuse(`The search query is incorrect: ${query}`);
  const dayOf = (task) => task.due?.date?.slice(0, 10) ?? null;
  const onDay = (is) => (task) => dayOf(task) !== null && is(dayOf(task));
  const named = (pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`, "i");

  function one(words = "") {
    const text = words.toLowerCase();
    const [, count] = text.match(/^(?:next )?(\d+) days?$/) ?? [];
    if (count) return onDay((day) => day >= today && day < addDays(today, Number(count)));
    if (/^(?:over ?due|od)$/.test(text)) return onDay((day) => day < today);
    if (/^no (?:due )?date$/.test(text)) return (task) => dayOf(task) === null;
    if (text === "no time") return (task) => !task.due?.date?.includes("T");
    if (text === "recurring") return (task) => Boolean(task.due?.is_recurring);
    if (/^(?:view )?all$/.test(text)) return () => true;
    const [, wanted] = text.match(/^search: ?(.+)$/) ?? [];
    if (wanted) return (task) => named(`*${wanted}*`).test(`${task.content} ${task.description}`.replace(/\s+/g, " "));
    const [, priority] = text.match(/^(?:p|priority )([1-4])$/) ?? [];
    if (priority) return (task) => task.priority === 5 - Number(priority);
    if (/^no labels?$/.test(text)) return (task) => task.labels.length === 0;
    if (text.startsWith("@")) return (task) => task.labels.some((label) => named(text.slice(1)).test(label));
    if (text.startsWith("#")) return ({ project_id: id }) => projects.some((project) => project.id === id && named(text.replace(/^#+/, "")).test(project.name));
    const [, side, when] = text.match(/^(?:(?:due|date)(?: (before|after))?: ?)?(.+)$/) ?? [];
    const date = when && dayNamed(when, today, { isPastToo: true });
    if (!date) return wrong();
    return onDay((day) => (side === "before" ? day < date : side === "after" ? day > date : day === date));
  }
  // The usual order: ! before & before |.
  const joined = (sign, next, how) => () => {
    const all = [next()];
    while (parts[0] === sign) {
      parts.shift();
      all.push(next());
    }
    return (task) => all[how]((is) => is(task));
  };
  const single = () => {
    const part = parts.shift();
    if (part === "!") {
      const is = single();
      return (task) => !is(task);
    }
    if (part !== "(") return /^[|&)]?$/.test(part ?? "") ? wrong() : one(part);
    const is = either();
    return parts.shift() === ")" ? is : wrong();
  };
  const either = joined("|", joined("&", single, "every"), "some");
  const is = either();
  return parts.length === 0 ? is : wrong();
}
