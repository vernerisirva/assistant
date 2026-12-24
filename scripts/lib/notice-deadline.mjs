/**
 * The deadline of a finding, on the user's clock.
 *
 * The assistant copies it from an email, a calendar event or a web page, so it
 * comes in the forms people and programs write: "2026-12-31T12:00:00+02:00",
 * "31.12.2026 klo 12", "Thu 31 December, 5 pm". All of those are read, with
 * their time zone and across a clock change. Nothing is guessed: "5/1/2027"
 * can be two days, "Friday" depends on when it was written, and a weekday that
 * doesn't fit its date is a mistake somewhere. Those come back as null, and the
 * notice shows the words as they were written.
 */
const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// English, Swedish and Finnish, each month whole or cut short, and Finnish with its endings: "joulukuuta".
const MONTH_WORDS = [
  /^(?:jan(?:uary|uari)?|tammi(?:kuu\p{L}*)?)$/u,
  /^(?:feb(?:ruary|ruari|r)?|helmi(?:kuu\p{L}*)?)$/u,
  /^(?:mar(?:ch|s)?|maalis(?:kuu\p{L}*)?)$/u,
  /^(?:apr(?:il)?|huhti(?:kuu\p{L}*)?)$/u,
  /^(?:may|maj|touko(?:kuu\p{L}*)?)$/u,
  /^(?:june?|juni|kesä(?:kuu\p{L}*)?)$/u,
  /^(?:july?|juli|heinä(?:kuu\p{L}*)?)$/u,
  /^(?:aug(?:ust|usti)?|elo(?:kuu\p{L}*)?)$/u,
  /^(?:sept?(?:ember)?|syys(?:kuu\p{L}*)?)$/u,
  /^(?:oct(?:ober)?|okt(?:ober)?|loka(?:kuu\p{L}*)?)$/u,
  /^(?:nov(?:ember)?|marras(?:kuu\p{L}*)?)$/u,
  /^(?:dec(?:ember)?|joulu(?:kuu\p{L}*)?)$/u,
];
const WEEKDAY_WORDS = [
  /^(?:sun(?:day)?|sön(?:dag(?:en)?)?|su(?:nnuntai(?:na)?)?)$/u,
  /^(?:mon(?:day)?|mån(?:dag(?:en)?)?|ma(?:anantai(?:na)?)?)$/u,
  /^(?:tue(?:s(?:day)?)?|tis(?:dag(?:en)?)?|ti(?:istai(?:na)?)?)$/u,
  /^(?:wed(?:nesday)?|ons(?:dag(?:en)?)?|ke(?:skiviikko(?:na)?)?)$/u,
  /^(?:thu(?:rs?(?:day)?)?|tors?(?:dag(?:en)?)?|to(?:rstai(?:na)?)?)$/u,
  /^(?:fri(?:day)?|fre(?:dag(?:en)?)?|pe(?:rjantai(?:na)?)?)$/u,
  /^(?:sat(?:urday)?|lör(?:dag(?:en)?)?|la(?:uantai(?:na)?)?)$/u,
];
// Words around a date that leave the last day as it is. "Before" doesn't, so it is not one of them.
const LEADING = /^(?:by|until|till?|on|due(?: (?:by|on))?|no later than|at the latest|latest|senast|den|viimeistään)[\s:]+/iu;
const TRAILING = /[\s,]+(?:at the latest|latest|senast|mennessä|asti)$/iu;

const ZONES = { z: 0, utc: 0, gmt: 0, cet: 60, cest: 120, eet: 120, eest: 180 };
const ZONE = "z|(?:utc|gmt)?[+-]\\d{1,2}(?::?\\d{2})?|utc|gmt|cest|cet|eest|eet";
const TIME = new RegExp(`^(at |kl\\.? ?|klockan |klo\\.? ?|kello )?(\\d{1,2})(?:[:.](\\d{2})(?::\\d{2}(?:[.,]\\d+)?)?)?(?: ?([ap])\\.?m\\.?)?(?: ?(${ZONE}))?(?: ?\\[[\\w/+-]+\\])?$`, "iu");

// Each form with what its groups are. The rest of the text, when there is any, must be a time.
const FORMS = [
  { pattern: /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?:(?:t|,? )(.+))?$/iu, read: ([, year, , month, day, rest]) => ({ year, month, day, rest }) },
  { pattern: /^(\d{4})(\d{2})(\d{2})(?:t(\d{2})(\d{2})(?:\d{2})?(z)?)?$/iu, read: ([, year, month, day, hour, minute, zone]) => ({ year, month, day, rest: hour && `${hour}:${minute}${zone ?? ""}` }) },
  { pattern: /^(\d{1,2})\. ?(\d{1,2})\.(?: ?(\d{4}|\d{2})(?=$|[ ,]))?(?:,? (.+))?$/iu, read: ([, day, month, year, rest]) => ({ year, month, day, rest }) },
  { pattern: /^(\d{1,2})([/-])(\d{1,2})(?:\2(\d{4}))?(?:,? (.+))?$/iu, read: ([, first, , second, year, rest]) => dayAndMonth(first, second, { year, rest }) },
  { pattern: /^(\d{1,2})(?:st|nd|rd|th|:?[ae]|\.)?(?: of)? (\p{L}+)\.?(?:,? (\d{4})(?=$|[ ,]))?(?:,? (.+))?$/iu, read: ([, day, name, year, rest]) => ({ year, month: monthOf(name), day, rest }) },
  { pattern: /^(\p{L}+)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4})(?=$|[ ,]))?(?:,? (.+))?$/iu, read: ([, name, day, year, rest]) => ({ year, month: monthOf(name), day, rest }) },
];

/**
 * @param value a date or time in any of the forms above, a Google Calendar `{ date }` or `{ dateTime }`, or a number of
 *   seconds or milliseconds since 1970
 * @returns `{ day: "YYYY-MM-DD", time: "HH:mm" | null, endsAt }`, the last in milliseconds: when it has passed. Null when
 *   it can't be read with certainty.
 */
export function readDeadline(value, { now = new Date(), timezone }) {
  if (value && typeof value === "object") return readDeadline(value.dateTime ?? value.date ?? null, { now, timezone });
  if (typeof value === "number") return value > 1e9 ? onClock(value < 1e11 ? value * 1000 : value, timezone) : null;
  if (typeof value !== "string") return null;

  let text = value.normalize("NFC").replace(/\s+/g, " ").trim().replace(/(\d{4}|\D)\.$/u, "$1");
  while (LEADING.test(text)) text = text.replace(LEADING, "");
  text = text.replace(TRAILING, "");
  const [, name, dated] = /^(\p{L}+)[.,]* (.*\d.*)$/u.exec(text) ?? [];
  const weekday = name ? WEEKDAY_WORDS.findIndex((words) => words.test(name.toLowerCase())) : -1;
  if (weekday >= 0) text = dated.replace(/^den /iu, "");

  for (const { pattern, read } of FORMS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const { year, month, day, rest } = read(match);
    const date = calendarDay({ year, month: Number(month), day: Number(day) }, localDay(now.getTime(), timezone));
    if (!date || (weekday >= 0 && new Date(`${date}T00:00:00Z`).getUTCDay() !== weekday)) return null;
    if (!rest) return wholeDay(date, timezone);
    const time = readTime(rest);
    if (!time) return null;
    if (time.clock === "24:00") return time.zone === null ? wholeDay(date, timezone) : onClock(Date.parse(`${date}T00:00:00Z`) + DAY_MS - time.zone * 60_000, timezone);
    if (time.zone !== null) return onClock(Date.parse(`${date}T${time.clock}:00Z`) - time.zone * 60_000, timezone);
    return atLocalTime(date, time.clock, timezone);
  }
  return null;
}

/** "Thu 31 Dec 2026, 12:00" */
export function formatDeadline({ day, time }) {
  const date = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}${time ? `, ${time}` : ""}`;
}

/** The user's calendar day at an instant. */
export const localDay = (at, timezone) => localMinute(at, timezone).slice(0, 10);

/** Whole calendar days from one day to another. */
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

const monthOf = (name) => MONTH_WORDS.findIndex((words) => words.test(name.toLowerCase())) + 1;

/** "31/12" and "12/31" are one day; "5/1" is two, unless both say the same. */
function dayAndMonth(first, second, rest) {
  const [a, b] = [Number(first), Number(second)];
  if (a !== b && a <= 12 && b <= 12) return { ...rest, month: 0, day: 0 };
  return b > 12 ? { ...rest, month: a, day: b } : { ...rest, month: b, day: a };
}

/** A real day as YYYY-MM-DD, or null. Without a year it is the one closest to today, so a date that just passed stays passed. */
function calendarDay({ year, month, day }, today) {
  const real = (y) => {
    const date = new Date(Date.UTC(y, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
  };
  if (month < 1 || month > 12) return null;
  if (year) {
    const full = Number(year) + (year.length === 2 ? 2000 : 0);
    return full >= 2000 && full <= 2100 ? real(full) : null;
  }
  const thisYear = Number(today.slice(0, 4));
  const distance = (date) => Math.abs(daysBetween(today, date));
  return [thisYear - 1, thisYear, thisYear + 1].map(real).filter(Boolean).sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

/** `{ clock: "HH:mm", zone }`, the zone in minutes ahead of UTC or null for the user's own, or null when it isn't a time. */
function readTime(text) {
  const [, prefix, hours, minutes, half, zone] = TIME.exec(text.trim()) ?? [];
  // "31.12.2026 12" could be anything; "klo 12" and "12 pm" are hours.
  if (hours === undefined || (minutes === undefined && !prefix && !half)) return null;
  let hour = Number(hours);
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  }
  if (Number(minutes ?? 0) > 59 || hour > 24 || (hour === 24 && Number(minutes ?? 0) > 0)) return null;
  return { clock: `${String(hour).padStart(2, "0")}:${minutes ?? "00"}`, zone: zone ? zoneMinutes(zone.toLowerCase()) : null };
}

function zoneMinutes(zone) {
  if (zone in ZONES) return ZONES[zone];
  const [, sign, hours, minutes] = /([+-])(\d{1,2}):?(\d{2})?$/.exec(zone);
  return (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes ?? 0));
}

// --- The user's clock -------------------------------------------------------------

const clocks = new Map();

/** "YYYY-MM-DD HH:mm" on the user's clock at an instant. */
function localMinute(at, timezone) {
  if (!clocks.has(timezone)) {
    clocks.set(timezone, new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  }
  const parts = Object.fromEntries(clocks.get(timezone).formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

function onClock(at, timezone) {
  if (!(at >= Date.UTC(2000) && at < Date.UTC(2101))) return null;
  const [day, time] = localMinute(at, timezone).split(" ");
  return { day, time, endsAt: at };
}

/**
 * A time the user's clock shows. In autumn an hour comes twice: the deadline has passed only after the second. In spring
 * an hour is skipped: a time in it is the one an hour later, as clocks and calendars have it.
 */
function atLocalTime(day, time, timezone) {
  const { instants, skippedTo } = instantsOf(day, time, timezone);
  return instants.length > 0 ? { day, time, endsAt: instants.at(-1) } : onClock(skippedTo, timezone);
}

/** The whole day counts, until the user's clock shows the next one. */
function wholeDay(day, timezone) {
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  const { instants, skippedTo } = instantsOf(next, "00:00", timezone);
  return { day, time: null, endsAt: instants[0] ?? skippedTo };
}

function instantsOf(day, time, timezone) {
  const wall = Date.parse(`${day}T${time}:00Z`);
  const offsetAt = (at) => Date.parse(`${localMinute(at, timezone).replace(" ", "T")}:00Z`) - at;
  const offsets = [offsetAt(wall - DAY_MS), offsetAt(wall + DAY_MS)];
  const instants = [...new Set(offsets)].map((offset) => wall - offset).filter((at) => localMinute(at, timezone) === `${day} ${time}`);
  return { instants: instants.sort((a, b) => a - b), skippedTo: wall - offsets[0] };
}
