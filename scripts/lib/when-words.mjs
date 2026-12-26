/**
 * The day the user wants something back: "remind me next month", "vi väntar till fredag", "palataan tähän kahden viikon
 * päästä".
 *
 * The plain ways to say it are read in English, Swedish and Finnish, with or without the dots, as a day after today. What
 * can be read two ways ("next Friday", "3/5"), and what names two days, is `null`: then the assistant, which has the whole
 * conversation, gives the date. Either way the user is told the date, so a wrong one is seen.
 */
import { withoutDots } from "./approval-language.mjs";
import { addDays, addMonths, daysBetween, isIsoDate } from "./contract-dates.mjs";
import { MONTH_NAMES, WEEKDAY_NAMES } from "./date-words.mjs";
import { clausesOf, saysNo, word } from "./plan-words.mjs";
import { weekdayIndex } from "./weekly-plan-dates.mjs";

/** A text as these patterns read it: small letters without dots, each in the place it has in the text. */
export const plainWords = (text) => withoutDots(String(text ?? "").normalize("NFC").replace(/[‘’`´]/g, "'").toLowerCase());

const COUNTS = {
  1: "an?|one|another|en|ett|yhden",
  2: "two|(?:a )?couple(?: of)?|tva|(?:ett )?par|kahden|parin",
  3: "three|(?:a )?few|tre|nagra|kolmen|muutaman",
  4: "four|fyra|neljan",
  5: "five|fem|viiden",
  6: "six|sex|kuuden",
  7: "seven|sju|seitseman",
  8: "eight|atta|kahdeksan",
  9: "nine|nio|yhdeksan",
  10: "ten|tio|kymmenen",
};
const COUNT = `(${Object.values(COUNTS).join("|")}|\\d{1,3})`;
const DAY = "days?|dagar|dag|paivan";
const WEEK = "weeks?|veckor|vecka|viikon|vko:n";
const MONTH = "months?|manader|manad|kuukauden|kk:n";
const UNIT = `(${DAY}|${WEEK}|${MONTH}|fortnight)`;

const fits = (body, text) => new RegExp(`^(?:${body})$`, "u").test(text);
const finnishStem = (name) => withoutDots(name).slice(0, -2);
const MONTHS = MONTH_NAMES.en.map((en, index) => `${en}|${MONTH_NAMES.sv[index]}|${finnishStem(MONTH_NAMES.fi[index])}\\p{L}*`);
const WEEKDAYS = WEEKDAY_NAMES.en.map((en, index) => `${en}|${withoutDots(WEEKDAY_NAMES.sv[index])}(?:en)?|${WEEKDAY_NAMES.fi[index].replace(/ko$/, "")}\\p{L}*`);
// Next to a day a month may be short: "Jan 15", "15 okt".
const SHORT_MONTHS = ["jan", "feb", "mar", "apr", "may|maj", "jun", "jul", "aug", "sept?", "oct|okt", "nov", "dec"];
const MONTH_OF_DAY = `(${MONTHS.join("|")}|(?:${SHORT_MONTHS.join("|")})\\.?)`;
const ANY_WEEKDAY = `(${WEEKDAYS.join("|")})`;
const indexIn = (names, text) => names.findIndex((name) => fits(name, text));
const monthOf = (text) => (indexIn(MONTHS, text) + 1 || indexIn(SHORT_MONTHS, text.replace(/\.$/, "")) + 1);

const NEXT = "(?:next|nasta|ensi|seuraava\\p{L}*)";
const BEFORE = "before|fore|innan|ennen";
const AFTER = "after|efter";
/** Said, but these words alone don't settle it. */
const EITHER_WAY = null;

/** A day that may have "before" or "after" with it. */
const dated = (body, dayOf) => [
  `(?:(${BEFORE}|${AFTER}) )?(?:the |den )?${body}( jalkeen)?`,
  ([side, ...rest], today) => {
    const day = dayOf(rest.slice(0, -1), today);
    const isAfter = rest.at(-1) || (side && fits(AFTER, side));
    return day && (isAfter || side) ? addDays(day, isAfter ? 1 : -1) : day;
  },
];

/** What each way to say it means. The first that fits takes its words, so "15 January" isn't also "January". */
const WAYS = [
  [`${ANY_WEEKDAY},? (?:of |i )?${NEXT} (?:week|vecka|viiko\\p{L}*)`, ([name], today) => addDays(nextMonday(today), indexIn(WEEKDAYS, name))],
  [`${NEXT} (?:week|vecka|viiko\\p{L}*),? (?:on |pa )?${ANY_WEEKDAY}`, ([name], today) => addDays(nextMonday(today), indexIn(WEEKDAYS, name))],
  [`(?:in|for|after|within|om|i|efter|inom) (?:about |around |ungefar |cirka |ca )?${COUNT} ${UNIT}`, ([count, unit], today) => later(count, unit, today)],
  [`${COUNT} ${UNIT} from (?:now|today)`, ([count, unit], today) => later(count, unit, today)],
  [`(?:${COUNT} )?(paivan|viikon|vko:n|kuukauden|kk:n) (?:paasta|kuluttua|paahan|jalkeen|verran)`, ([count, unit], today) => later(count ?? "one", unit, today)],
  dated("(\\d{4}-\\d\\d-\\d\\d)", ([date]) => (isIsoDate(date) ? date : EITHER_WAY)),
  dated(`(\\d{1,2})(?:st|nd|rd|th|\\.|:e)? (?:of )?${MONTH_OF_DAY}(?: (20\\d\\d))?`, ([day, month, year], today) => dateOf(day, monthOf(month), year, today)),
  dated(`${MONTH_OF_DAY} (\\d{1,2})(?:st|nd|rd|th)?(?:,? (20\\d\\d))?`, ([month, day, year], today) => dateOf(day, monthOf(month), year, today)),
  dated("(\\d{1,2})\\.(\\d{1,2})\\.(20\\d\\d)?", ([day, month, year], today) => dateOf(day, Number(month), year, today)),
  // "3/5" is a day in May or in March.
  dated("(\\d{1,2})/(\\d{1,2})", ([day, month], today) => (Number(day) > 12 ? dateOf(day, Number(month), undefined, today) : EITHER_WAY)),
  dated("(?<=(?:the|den) )(\\d{1,2})(?:st|nd|rd|th|:?[ea])?", ([day], today) => dayOfMonth(Number(day), today)),
  dated("(\\d{1,2})\\. ?paiva\\p{L}*", ([day], today) => dayOfMonth(Number(day), today)),
  [`${NEXT} (?:month|manad|kuu\\p{L}*)`, (_, today) => firstMonday(startOfMonth(today, 1), today)],
  [`${NEXT} (?:year|ar|vuo\\p{L}*)`, (_, today) => firstMonday(startOfNextYear(today), today)],
  [`${NEXT} (?:week|vecka|viiko\\p{L}*)`, (_, today) => nextMonday(today)],
  ["(?:after|efter) (?:the )?(?:weekend|helgen)|viikonlopun jalkeen", (_, today) => nextMonday(today)],
  // "Next Friday" is this week's to some, and the one after it to others.
  [`${NEXT} ${ANY_WEEKDAY}`, () => EITHER_WAY],
  dated(ANY_WEEKDAY, ([name], today) => comingWeekday(indexIn(WEEKDAYS, name), today)),
  // "I may" names no month, and "i maj" does.
  [`(?:(after)|in|until|till?|to|by) (?:early )?(${MONTH_NAMES.en.join("|")})`, ([isAfter, name], today) => monthNamed(indexIn(MONTHS, name), today, isAfter)],
  [`(?:(efter)|i|till|tills) (?:borjan av )?(${MONTH_NAMES.sv.join("|")})`, ([isAfter, name], today) => monthNamed(indexIn(MONTHS, name), today, isAfter)],
  [`((?:${MONTH_NAMES.fi.map(finnishStem).join("|")})(?:ssa|hun|lla|ksi|n))( jalkeen)?`, ([name, isAfter], today) => monthNamed(indexIn(MONTHS, name), today, isAfter)],
  ["(?:the )?day after tomorrow|(?:i ?)?overmorgon|ylihuomi\\p{L}*|ylihuomenna", (_, today) => addDays(today, 2)],
  ["tomorrow|i ?morgon|huomenna|huomise\\p{L}*", (_, today) => addDays(today, 1)],
].map(([body, dayOf]) => ({ pattern: word(body, "u"), dayOf }));

/** What a "no" leaves out: "not this week" is a wish for the next one. */
const NOT_NOW = [
  ["this week|den har veckan|denna vecka|i veckan|talla viikolla", nextMonday],
  ["this month|den har manaden|denna manad|tassa kuussa", (today) => firstMonday(startOfMonth(today, 1), today)],
  ["this year|det har aret|i ar|tana vuonna", (today) => firstMonday(startOfNextYear(today), today)],
  ["today|tonight|i ?dag|i ?kvall|tanaan|tana iltana", (today) => addDays(today, 1)],
].map(([body, dayOf]) => ({ pattern: word(body, "u"), dayOf }));

/**
 * @param text the user's own words
 * @param today YYYY-MM-DD, in the user's time zone
 * @returns a YYYY-MM-DD day after today, or `null`
 */
export function readWhen(text, today) {
  let left = plainWords(text);
  const days = new Set();
  for (const { pattern, dayOf } of WAYS) {
    for (let match = pattern.exec(left); match; match = pattern.exec(left)) {
      days.add(dayOf(match.slice(1), today));
      left = `${left.slice(0, match.index)} · ${left.slice(match.index + match[0].length)}`;
    }
  }
  if (days.size === 0) for (const day of daysAfterANo(text, today)) days.add(day);
  const [day] = days;
  return days.size === 1 && day && day > today ? day : null;
}

function daysAfterANo(text, today) {
  return clausesOf(text).flatMap((clause) =>
    NOT_NOW.flatMap(({ pattern, dayOf }) => {
      const match = pattern.exec(plainWords(clause));
      return match && saysNo(clause, match.index) ? [dayOf(today)] : [];
    }),
  );
}

function later(count, unit, today) {
  const number = Number(/^\d+$/.test(count) ? count : Object.keys(COUNTS).find((key) => fits(COUNTS[key], count)));
  if (!number) return EITHER_WAY;
  if (unit === "fortnight") return addDays(today, 14 * number);
  if (fits(DAY, unit)) return addDays(today, number);
  return fits(WEEK, unit) ? addDays(today, 7 * number) : addMonths(today, number);
}

const startOfMonth = (today, ahead) => addMonths(`${today.slice(0, 7)}-01`, ahead);
const startOfNextYear = (today) => `${Number(today.slice(0, 4)) + 1}-01-01`;

function nextMonday(today) {
  return addDays(today, 7 - weekdayIndex(today));
}

/** On its own day, a weekday means the next one: nobody asks for "Friday" on a Friday and means now. */
const comingWeekday = (weekday, today) => addDays(today, (weekday - weekdayIndex(today) + 7) % 7 || 7);

/** The first Monday from `first` on that is at least a week away: "next month" on the 30th isn't the day after tomorrow. */
function firstMonday(first, today) {
  const from = daysBetween(today, first) >= 7 ? first : addDays(today, 7);
  return addDays(from, (7 - weekdayIndex(from)) % 7);
}

/** The first Monday of the next month with that name, or of the one after it. The month of now is over soon or just begun: nobody can tell. */
function monthNamed(index, today, isAfter) {
  const ahead = (index + 1 - Number(today.slice(5, 7)) + 12) % 12;
  if (ahead === 0 && !isAfter) return EITHER_WAY;
  return firstMonday(startOfMonth(today, ahead + (isAfter ? 1 : 0)), today);
}

/** Without a year, the next time that day comes. */
function dateOf(day, month, year, today) {
  const inYear = (each) => {
    const date = `${each}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return isIsoDate(date) ? date : EITHER_WAY;
  };
  if (year) return inYear(year);
  const thisYear = Number(today.slice(0, 4));
  const date = inYear(thisYear);
  if (date === today) return EITHER_WAY;
  return date && date > today ? date : inYear(thisYear + 1);
}

function dayOfMonth(day, today) {
  const dates = [0, 1, 2].map((ahead) => `${startOfMonth(today, ahead).slice(0, 7)}-${String(day).padStart(2, "0")}`);
  return dates.find((date) => isIsoDate(date) && date > today) ?? EITHER_WAY;
}
