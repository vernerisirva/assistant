/**
 * Events: what the monitor found about a watched security, normalized and
 * deduplicated.
 *
 * Every item a source returns becomes one candidate event with a type, an
 * evidence class (official disclosure, company release, news, forum), a
 * publication time and its source. Types come from fixed words in Swedish,
 * Finnish and English, never from a model, and they are only a first
 * sorting: how much an event matters is decided later, with context.
 *
 * Deduplication merges only what is provably the same item:
 *
 * - the same source document id or the same canonical URL;
 * - the same report (security, report kind and period) from several sources
 *   or languages, unless one of them is a correction, which is kept as a new
 *   version linked to the first, or came out in another half-year, as a
 *   headline can name the wrong year, or its own source sends it again more
 *   than 24 hours later, as what came first may have been about the report only;
 * - a report that two sources carry within half an hour, when one of them
 *   doesn't say the period, or says it otherwise;
 * - the same official release in two languages: same security, same type,
 *   published within ten minutes, different languages;
 * - the same normalized headline about the same security within a few days
 *   (a repost or a syndicated copy, recorded as a repeat, never as a second
 *   confirmation);
 * - a news article about a report published shortly before, recorded as
 *   coverage of that report.
 *
 * Fuzzy text similarity alone never merges two events.
 *
 * Titles are external text. They are cleaned (no markup, control characters
 * or links) and shortened, stored as data and never followed as
 * instructions. No article body is ever stored.
 */
import { createHash } from "node:crypto";
import { nameKey } from "./stock-identity.mjs";
import { cleanLine } from "./text-safety.mjs";
import { t } from "./wording.mjs";

export const EVIDENCE_CLASSES = Object.freeze(["official_disclosure", "company_release", "news", "forum"]);
/** The monitor's own notes among a stock's events; their text is Hilla's, not a source's. */
export const MONITOR_NOTES = new Set(["report_date_changed", "report_missing"]);
/** Whether an event is something the company or its exchange released. */
export const isOfficial = (event) => ["official_disclosure", "company_release"].includes(event?.evidence) && !MONITOR_NOTES.has(event.type);
export const REPORT_KINDS = Object.freeze(["interim", "half_year", "year_end", "annual", "business_review", "earnings_release", "quarterly_filing", "annual_filing"]);
export const PREFILTER_LEVELS = Object.freeze(["critical", "important", "informational", "noise"]);
const TITLE_MAX = 240;
const LANGUAGE_TWIN_MS = 10 * 60_000;
const REPEAT_WINDOW_MS = 2 * 86_400_000;
const CHANNEL_WINDOW_MS = 30 * 60_000;
const SAME_REPORT_MS = 180 * 86_400_000;
const DAY_MS = 86_400_000;
const SENT_TWICE_MS = DAY_MS;
const COVERAGE_WINDOW_MS = 3 * 86_400_000;

// --- Text ------------------------------------------------------------------------------

/** External text as one plain line: entities decoded, tags, links and control characters removed, shortened. */
export function cleanExternalText(value, { max = TITLE_MAX } = {}) {
  if (typeof value !== "string") return "";
  const text = decodeEntities(value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"))
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+|\bwww\.\S+/gi, " ")
    .replace(/[`|\\]/g, " ");
  return shorten(cleanLine(text, { markup: true }), max);
}

function shorten(text, max) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function decodeEntities(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", minus: "−", shy: "", thinsp: " ", ensp: " ", emsp: " ", euro: "€", oslash: "ø", Oslash: "Ø", aelig: "æ", AElig: "Æ", auml: "ä", ouml: "ö", aring: "å", Auml: "Ä", Ouml: "Ö", Aring: "Å", uuml: "ü", eacute: "é", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…" };
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === "#") {
      const code = entity[1].toLowerCase() === "x" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    }
    return named[entity] ?? match;
  });
}

/** Lower case, letters and digits only, company-name prefix removed: for exact headline comparison. */
export function headlineKey(title, { companyName = "", ticker = "" } = {}) {
  let text = String(title ?? "").normalize("NFC").toLowerCase();
  for (const prefix of [companyName, ticker].filter(Boolean)) {
    const lower = prefix.toLowerCase();
    if (text.startsWith(lower)) text = text.slice(lower.length);
  }
  return text
    .replace(/^[\s:–—-]+/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A URL without fragments, tracking parameters or a trailing slash, for comparing two links. */
export function canonicalUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|fbclid$|gclid$|mc_|ref$|source$|cmpid$|ocid$)/i.test(key)) url.searchParams.delete(key);
  }
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1);
  return url.toString();
}

// --- Report detection ------------------------------------------------------------------

const MONTHS = {
  // English, Scandinavian and Finnish months, as a period such as "January–September" names them.
  1: ["january", "jan", "januari", "januar", "tammi"],
  2: ["february", "feb", "februari", "februar", "helmi"],
  3: ["march", "mar", "mars", "marts", "maalis"],
  4: ["april", "apr", "huhti"],
  5: ["may", "maj", "mai", "touko"],
  6: ["june", "jun", "juni", "kesä"],
  7: ["july", "jul", "juli", "heinä"],
  8: ["august", "aug", "augusti", "elo"],
  9: ["september", "sep", "sept", "syys"],
  10: ["october", "oct", "oktober", "okt", "loka"],
  11: ["november", "nov", "marras"],
  12: ["december", "dec", "desember", "joulu"],
};
const MONTH_BY_WORD = new Map(Object.entries(MONTHS).flatMap(([month, words]) => words.map((word) => [word, Number(month)])));

// JavaScript's \b only knows ASCII letters, so "delårsrapport" would contain a word "årsrapport".
// Patterns here use \b as a word boundary in any script, and a pattern without a closing \b is a
// stem: "osavuosikatsau" also matches the Finnish inflections "osavuosikatsauksen" and "-kseen".
const UNICODE_BOUNDARY = String.raw`(?:(?<![\p{L}\p{N}])(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}])(?![\p{L}\p{N}]))`;
function words(pattern) {
  return new RegExp(pattern.source.replaceAll(String.raw`\b`, UNICODE_BOUNDARY), "iu");
}

const REPORT_PATTERNS = [
  ["year_end", words(/\b(?:year[- ]end (?:report|release)|full[- ]year report|financial statements? (?:release|bulletin|review)|bokslutskommunik|bokslutsrapport|tilinpäätöstiedot)/)],
  ["annual", words(/\b(?:annual (?:(?:and|&) sustainability )?report|annual review \d{4}|integrated report|årsredovisning|års- (?:och|&) hållbarhetsredovisning|årsrapport|vuosikertomu|vuosiraport)/)],
  ["half_year", words(/\b(?:half[- ]year(?:ly)? (?:financial )?(?:report|review)|six[- ]month (?:interim )?report|halvårsrapport|sexmånadersrapport|puolivuosikatsau|puolivuotiskatsau)/)],
  ["business_review", words(/\b(?:business review|liiketoimintakatsau)/)],
  ["interim", words(/\b(?:interim (?:financial )?(?:report|review)|interim (?:management )?statement|quarterly report|(?:q[1-4]|(?:first|second|third|fourth)[- ]quarter)(?: \d{4})? (?:interim )?report|(?:three|nine)[- ]month (?:interim )?report|report for (?:the )?(?:q[1-4]|(?:first|second|third|fourth) quarter)|delårsrapport|kvartalsrapport|delårsredogörelse|(?:tre|nio)månadersrapport|osavuosikatsau|osavuotinen selvity)/)],
];
// "Results for January–September 2026", "Q3 results 2026": a results release with a stated period …
const RESULTS_PATTERNS = [
  ["year_end", words(/\bfull[- ]year results\b/)],
  ["half_year", words(/\b(?:half[- ]year|first[- ]half|h1)(?: \d{4})? (?:results|report)\b/)],
  ["interim", words(/\b(?:(?:q[1-4]|(?:first|second|third|fourth)[- ]quarter)(?: \d{4})? results\b|results? (?:for|of) (?:the )?(?:(?:first|second|third|fourth) quarter|q[1-4]|h1|first half|january|jan|full[- ]year|financial year|fiscal year|period)|resultat för (?:första|andra|tredje|fjärde|perioden|januari|helåret)|tulos (?:tammi|ensimmäiseltä|toiselta|kolmannelta|viimeiseltä))/)],
];
// … unless the same part of the headline is about what they will be, or about a study's.
const PRELIMINARY = words(/\b(?:preliminar|preliminär|alustav)/);
const NOT_THE_RESULTS = words(/\b(?:preliminar|preliminär|alustav|guidance|outlook|forecast|expect|prognos|utsikter|förvänt|ohjeistu|trial|study|studie|clinical|klinisk|phase \d)/);
// Notices about a report that is still to come are calendar news, never a publication.
const NOT_YET_PUBLISHED = words(
  /\b(?:invitation|invites|inbjudan|bjuder in|kutsu|will (?:publish|present|release|report|announce)|to (?:publish|present|release)|(?<!(?:pleased|proud|happy) )to announce|to report (?:its )?(?:interim|results|q[1-4]|first|second|third|fourth|half|full)|(?:to|will) be (?:published|presented|released|announced)|schedules (?:its |the )?(?:interim|results|q[1-4]|first|second|third|fourth|half|full)|dates? for .*(?:reports?|results)|publiceras|presenteras|kommer att (?:publicera|presentera)|julkaistaan|julkaisee .* (?:\d{1,2}\.\d{1,2}\.|päivänä)|webcast|telephone conference|telefonkonferens|conference call|audiocast|webbsändning|financial calendar|finansiell kalender|taloudellinen kalenteri|change of (?:date|reporting date)|changed date|date of|ändrat datum|nytt datum|datum för|päivämäärän muutos|päivämäärä)\b|\b(?:on|den|päivänä) \d{1,2}(?:st|nd|rd|th|:e|\.)? |\b\d{1,2}\.\d{1,2}\.20\d{2}\b|\bon (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b|\b(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)(?:en)? den\b|\b(?:maanantaina|tiistaina|keskiviikkona|torstaina|perjantaina)\b|\bat \d{1,2}[:.]\d{2}\s*(?:a\.?m\.?|p\.?m\.?|eet|eest|cet|cest|gmt|utc)\b|\bkl\.? \d{1,2}[:.]\d{2}\b|\bklo \d{1,2}[:.]\d{2}\b|\b\d{1,2}\.\s*(?:tammi|helmi|maalis|huhti|touko|kesä|heinä|elo|syys|loka|marras|joulu)kuuta\b/,
);
const CORRECTION = words(/^(?:correction|rättelse|korrigering|oikaisu|korjaus)\b|\((?:corrected|correction|rättad|korrigerad|oikaistu|korjattu)\)|\bcorrection to\b|\brättelse av\b|\boikaisu\b/);

/**
 * The report a headline announces as published, or null. Returns `{ kind,
 * fiscalYear, period, months, correction }`: the period as reportPeriod reads
 * it, and months the stated month range. An invitation or a date notice is
 * not a report.
 */
export function detectReport(title, { notice = false, publishedAt = null, companyName = "" } = {}) {
  const text = String(title ?? "").slice(0, HEADLINE_MAX);
  // `notice` reads which report a date notice is about; a published report is never read from a notice.
  if (!notice && NOT_YET_PUBLISHED.test(withoutRange(text))) return null;
  const named = (patterns, part) => patterns.find(([, pattern]) => pattern.test(part))?.[0] ?? null;
  const results = text.split(/[:;]\s/).filter((part) => !NOT_THE_RESULTS.test(part)).map((part) => named(RESULTS_PATTERNS, part)).find(Boolean);
  const kind = named(REPORT_PATTERNS, text) ?? results ?? (isOnlyAPeriod(text, companyName) ? "interim" : null);
  if (!kind) return null;
  return { kind, ...reportPeriod(text, { kind, publishedAt }), correction: CORRECTION.test(text) };
}

// --- A report's period ---------------------------------------------------------------------

const HEADLINE_MAX = 500;
const DASH = "[-‐‑‒–—−]{1,2}";
const DAY_OF_MONTH = String.raw`\d{1,2}(?:st|nd|rd|th|\.)?`;
const MONTH = `(?:${[...MONTH_BY_WORD.keys()].sort((left, right) => right.length - left.length).join("|")})(?:kuu\\p{L}{0,4})?`;
/** A period as headlines write it: in months, with or without days and years. */
const RANGES = [
  // "January–September 2026", "1 april 2025 – 31 mars 2026", "January, 1 – September 30, 2026", "tammi–syyskuulta"
  new RegExp(String.raw`(?<![\p{L}\d])(?:${DAY_OF_MONTH}\s*)?(?<from>${MONTH})(?!\p{L})\.?(?:,?\s*${DAY_OF_MONTH}(?!\d))?(?:,?\s*(?<fromYear>20\d{2}))?\s*(?:${DASH}|to|till|until|through)\s*(?:${DAY_OF_MONTH}\s*)?(?<to>${MONTH})(?!\p{L})\.?(?:,?\s*${DAY_OF_MONTH}(?!\d))?(?:,?\s*(?<toYear>20\d{2})(?!\s*/|\d))?`, "giu"),
  // "1.1.–30.9.2026", "1/1 – 30/9 2026"
  new RegExp(String.raw`(?<![\d.])\d{1,2}[./](?<from>\d{1,2})\.?(?:\s*(?<fromYear>20\d{2}))?\s*${DASH}\s*\d{1,2}[./](?<to>\d{1,2})\.?(?:\s*(?<toYear>20\d{2}))?(?!\d)`, "gu"),
  // "2026-01-01 – 2026-09-30"
  new RegExp(String.raw`(?<!\d)(?<fromYear>20\d{2})-(?<from>\d{2})-\d{2}\s*(?:${DASH}|to|till)\s*(?<toYear>20\d{2})-(?<to>\d{2})-\d{2}(?!\d)`, "gu"),
  // "1–9/2026"
  new RegExp(String.raw`(?<![\d./])(?<from>\d{1,2})\s*${DASH}\s*(?<to>\d{1,2})\s*/\s*(?<toYear>20\d{2})(?!\d)`, "gu"),
];
const monthNumber = (word) => (/^\d/.test(word) ? (Number(word) >= 1 && Number(word) <= 12 ? Number(word) : null) : MONTH_BY_WORD.get(word.toLowerCase().replace(/kuu\p{L}{0,4}$/u, "")) ?? null);

/** The first period a headline states in months: `{ from, to, year, start, end }`, `year` being the one it ends in, when given. */
function statedRange(text) {
  for (const pattern of RANGES) {
    for (const { 0: found, index, groups } of text.matchAll(pattern)) {
      const [from, to] = [monthNumber(groups.from), monthNumber(groups.to)];
      if (!from || !to) continue;
      const year = groups.toYear ? Number(groups.toYear) : groups.fromYear ? Number(groups.fromYear) + (to < from ? 1 : 0) : null;
      return { from, to, year, start: index, end: index + found.length };
    }
  }
  return null;
}

/** The headline without its period, whose days would otherwise look like a date something happens on. */
function withoutRange(text) {
  const range = statedRange(text);
  return range ? `${text.slice(0, range.start)} ${text.slice(range.end)}` : text;
}

/** "January–September 2026", "1 januari–30 september" or "1.1.–30.9.2026" → { from: 1, to: 9 }; null without a clear range. */
export function monthRange(text) {
  const range = statedRange(String(text ?? "").slice(0, HEADLINE_MAX));
  return range && { from: range.from, to: range.to };
}

const ORDINALS = new Map(Object.entries({ first: 1, "1st": 1, första: 1, første: 1, ensimmäi: 1, second: 2, "2nd": 2, andra: 2, andet: 2, annet: 2, toi: 2, third: 3, "3rd": 3, tredje: 3, kolma: 3, fourth: 4, "4th": 4, fjärde: 4, fjerde: 4, neljä: 4, viimei: 4, three: 3, tre: 3, kolmen: 3, six: 6, sex: 6, kuuden: 6, nine: 9, nio: 9, yhdeksän: 9, h1: 6, "first half": 6, "första halvår": 6 }));
const QUARTERS = [
  // "Q1–Q3/2026" is the year up to the third.
  words(/\bq1[-–]q?(?<n>[2-4])\b/),
  words(/\bq(?<n>[1-4])\b/),
  words(/\b(?<n>first|1st|second|2nd|third|3rd|fourth|4th)[- ]quarter/),
  words(/\b(?<n>första|første|andra|andet|annet|tredje|fjärde|fjerde|[1-4])(?::[ae]|\.)? kvartal/),
  words(/\b(?<n>ensimmäi|toi(?=nen|se)|kolma|neljä|viimei)\p{L}* (?:vuosi)?neljänne/),
  words(/\b(?<n>[1-4])\. (?:vuosi)?neljänne/),
  // "Interim Report 3, 2026"
  words(/\b(?:report|rapport|\p{L}+rapport|\p{L}*katsaus) (?<n>[1-4])(?=,? 20\d{2}\b|$)/),
];
const MONTHS_SO_FAR = [
  words(/\b(?<n>three|six|nine|3|6|9)[- ]months?\b/),
  words(/\b(?<n>tre|sex|nio)[- ]?månader/),
  words(/\b(?<n>kolmen|kuuden|yhdeksän|3|6|9) kuukauden\b/),
  words(/\b(?<n>[369]) ?m\b/),
  words(/\b(?<n>h1|first half|första halvår)/),
];

/** The first match of any of the patterns, as a number and its place. */
function stated(patterns, text) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return { n: ORDINALS.get(match.groups.n.toLowerCase()) ?? Number(match.groups.n), start: match.index, end: match.index + match[0].length };
  }
  return null;
}

/**
 * Whether a headline names nothing but a period and the company: "Second quarter, August–October 2026/27", or
 * "Example Q3 2026: Strong growth", which must give the year as well.
 */
function isOnlyAPeriod(text, companyName) {
  const [name, ...news] = text.split(/:\s/);
  if (PRELIMINARY.test(text) || !stated(QUARTERS, name) || (news.length > 0 && !/20\d{2}/.test(name))) return false;
  let rest = withoutRange(name).replace(/[’'´](?:s(?!\p{L}))?/giu, " ");
  for (const pattern of QUARTERS) rest = rest.replace(new RegExp(`${pattern.source}\\p{L}*`, "iu"), " ");
  rest = rest.replace(words(/\b(?:and|och) (?:the )?(?:full[- ]year|first (?:half|nine months)|helåret)\b/), " ").replace(/20\d{2}(?:\s*[/–-]\s*(?:20)?\d{2})?/gu, " ");
  const own = nameKey(companyName).split(" ").flatMap((word) => [word, `${word}s`, `${word}n`]);
  return nameKey(rest).split(" ").every((word) => !/[\p{L}\d]/u.test(word) || own.includes(word));
}

/** The quarter a report closes, as a number: a half-year report the second, a year-end or annual report the fourth. */
const QUARTER_OF = { Q1: 1, Q2: 2, H1: 2, Q3: 3, Q4: 4, FY: 4 };

/**
 * Which period and financial year a report is about: `{ period, fiscalYear,
 * months }`, from its headline, a source's own tag for the quarter, and the
 * time it was published. The period is Q1–Q4, H1 or FY, and null when nothing
 * says it; a quarter is never guessed. The financial year is the one it ends
 * in, so "2026/27" is 2027.
 */
export function reportPeriod(title, { kind, quarter = null, publishedAt = null }) {
  const text = String(title ?? "").slice(0, HEADLINE_MAX);
  const range = statedRange(text);
  const named = stated(QUARTERS, text);
  const soFar = stated(MONTHS_SO_FAR, text);
  const period = periodOf({ kind, quarter: quarter ?? named?.n ?? null, range, soFar: soFar?.n ?? null });
  const months = range && { from: range.from, to: range.to };
  const at = new Date(publishedAt ?? Number.NaN);
  const published = Number.isFinite(at.getTime()) ? { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1 } : null;
  const anchors = [REPORT_PATTERNS, RESULTS_PATTERNS].flat().map(([, pattern]) => pattern.exec(text)).filter(Boolean).map((match) => ({ start: match.index, end: match.index + match[0].length }));
  for (const place of [range, named, soFar]) if (place) anchors.push(place);
  return { period, fiscalYear: financialYear(text, { kind, closes: QUARTER_OF[period] ?? null, range, anchors, published }), months };
}

function periodOf({ kind, quarter, range, soFar }) {
  if (kind === "annual") return "FY";
  if (quarter) return `Q${quarter}`;
  const length = range ? ((range.to - range.from + 12) % 12) + 1 : null;
  // Three months are a calendar quarter; which quarter others are ("May–July") depends on the company's year.
  if (length === 3 && range.to % 3 === 0) return `Q${range.to / 3}`;
  if (kind === "year_end") return "FY";
  // More than that is the year so far.
  return { 6: "H1", 9: "Q3", 12: "FY" }[length] ?? (length ? null : { 3: "Q1", 6: "H1", 9: "Q3" }[soFar]) ?? (kind === "half_year" ? "H1" : null);
}

/** The year in which the financial year ends whose quarter number `closes` ends in that month. */
const yearEndAfter = ({ year, month }, closes) => year + (month + 3 * (4 - closes) > 12 ? 1 : 0);

function financialYear(text, { kind, closes, range, anchors, published }) {
  // "2025/26" says it all. (A dash also joins the years of a strategy, but not two that follow each other.)
  const split = [...withoutRange(text).matchAll(/(?<!\d)20(\d{2})\s*[/–-]\s*(?:20)?(\d{2})(?!\d)/gu)].find(([, first, second]) => Number(second) === Number(first) + 1);
  if (split) return 2000 + Number(split[2]);
  // Stated months end in the year given with them, or else before the report came out.
  const rangeYear = range && (range.year ?? (published && published.year - (range.to > published.month ? 1 : 0)));
  const fromRange = rangeYear ? (closes ? yearEndAfter({ year: rangeYear, month: range.to }, closes) : rangeYear) : null;
  if (range?.year) return fromRange;
  const years = [...text.matchAll(/(?<![\d.,]|\d{4}\/)20\d{2}(?!\d|\/\d|[.,]\d)/gu)].map((match) => ({ year: Number(match[0]), start: match.index, end: match.index + 4 }));
  // Beside the words that name the report or its period, a year is the report's own; elsewhere it may be what is compared.
  const beside = years.find((year) => anchors.some((anchor) => isBeside(text, anchor, year)));
  if (beside) return fromRange && beside.year === rangeYear ? fromRange : beside.year;
  const usual = fromRange ?? (closes && published ? yearByPublication(kind, closes, published) : null);
  if (usual && kind !== "annual") return usual;
  const first = Math.min(...anchors.map(({ end }) => end));
  return (years.find(({ start }) => start >= first) ?? years.at(-1))?.year ?? usual;
}

const BETWEEN = words(/^[\s,()/]*(?:(?:for|of|för|av|the|financial|fiscal|year|fy|räkenskapsåret|verksamhetsåret|året|år|vuoden|vuodelta|tilikauden|tilikaudelta)[\s,]+)*$/);
const isBeside = (text, anchor, year) => (year.start >= anchor.end && BETWEEN.test(text.slice(anchor.end, year.start))) || (year.end <= anchor.start && BETWEEN.test(text.slice(year.end, anchor.start)));

/**
 * The financial year of a report that names none. A calendar year's quarterly
 * report comes within three months, its annual report within six; at any
 * other time, it is a company whose financial year isn't the calendar year,
 * and the quarter ended about a month before.
 */
function yearByPublication(kind, closes, { year, month }) {
  const since = (month - 3 * closes + 12) % 12;
  if (since >= 1 && since <= (kind === "annual" ? 6 : 3)) return closes === 4 ? year - 1 : year;
  return month === 1 ? yearEndAfter({ year: year - 1, month: 12 }, closes) : yearEndAfter({ year, month: month - 1 }, closes);
}

/**
 * A report's period by its usual name: "Q3 2026", or "Q2 2026/27" when the
 * financial year isn't the calendar year, as its reports then come out (or are
 * due, for `date`) long before the calendar quarter of that number has ended.
 */
export function periodName(report, date = null) {
  if (!report?.period) return "";
  return [report.period, yearName(report, date)].filter(Boolean).join(" ");
}

/** A period as the user's language has it: "Q3 2026" in each, "FY 2026" and "9M 2026" in words outside English. */
export function periodText(period) {
  const [, kind, year] = /^(FY|9M) (\d.*)$/.exec(period) ?? [];
  if (kind) return kind === "FY" ? t`FY ${year}` : t`9M ${year}`;
  return period;
}

/** "Q3 2026 report", "year-end report 2026", "Q1 2026 business review" */
export function reportLabel({ report, publishedAt }) {
  if (!report) return t`report`;
  const year = yearName(report, publishedAt);
  const period = report.period && year ? periodText(periodName(report, publishedAt)) : null;
  const label = {
    year_end: t`year-end report ${year}`,
    annual: t`annual report ${year}`,
    half_year: t`half-year report ${year}`,
    quarterly_filing: t`quarterly filing ${year}`,
    annual_filing: t`annual filing ${year}`,
    earnings_release: period ? t`${period} results` : t`results`,
    business_review: period ? t`${period} business review` : t`business review`,
  }[report.kind] ?? (period ? t`${period} report` : t`report`);
  return report.correction ? t`corrected ${label.trim()}` : label.trim();
}

export function yearName(report, date = null) {
  if (!report?.fiscalYear) return "";
  const closes = QUARTER_OF[report.period];
  const early = closes ? Date.UTC(report.fiscalYear, 3 * closes, 0) - Date.parse(date ?? "") : 0;
  return early > 45 * 86_400_000 ? `${report.fiscalYear - 1}/${String(report.fiscalYear).slice(2)}` : String(report.fiscalYear);
}

// Month names as a single date writes them: English and Swedish, and Finnish in the partitive
// a date uses ("28. lokakuuta"). The Finnish stems above only open ranges ("tammi–syyskuu").
const FINNISH_DATE_MONTHS = ["tammikuuta", "helmikuuta", "maaliskuuta", "huhtikuuta", "toukokuuta", "kesäkuuta", "heinäkuuta", "elokuuta", "syyskuuta", "lokakuuta", "marraskuuta", "joulukuuta"];
const MONTH_NAMES = new Map([
  ...Object.entries(MONTHS).flatMap(([month, names]) => names.filter((name) => name.length >= 3 && !/kuu$/.test(name) && !["tammi", "helmi", "maalis", "huhti", "touko", "kesä", "heinä", "elo", "syys", "loka", "marras", "joulu"].includes(name)).map((name) => [name, Number(month)])),
  ...FINNISH_DATE_MONTHS.map((name, index) => [name, index + 1]),
]);

/**
 * The day a notice says a report comes out: "on 23 October 2026", "den 23
 * oktober", "October 23, 2026", "23.10.2026" or "2026-10-23". Without a year,
 * the first such day on or after the notice. Null when no single day is named.
 */
export function noticeDate(title, { publishedAt = null } = {}) {
  const text = withoutRange(String(title ?? "").slice(0, HEADLINE_MAX)).toLowerCase();
  const iso = (year, month, day) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const valid = (year, month, day) => month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
  let found = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(text);
  if (found && valid(Number(found[1]), Number(found[2]), Number(found[3]))) return iso(found[1], Number(found[2]), Number(found[3]));
  found = /(?<!\d)(\d{1,2})\.(\d{1,2})\.(20\d{2})?(?!\d)/.exec(text);
  let day;
  let month;
  let year = null;
  if (found) [day, month, year] = [Number(found[1]), Number(found[2]), found[3] ? Number(found[3]) : null];
  else {
    const dayMonth = [...text.matchAll(/(?<![\p{L}\d])(\d{1,2})(?:st|nd|rd|th|:e|\.)?\s+(?:of\s+)?(\p{L}{3,12})(?:\s+(20\d{2}))?(?!\p{L})/gu)]
      .filter((match) => MONTH_NAMES.has(match[2]))
      .at(-1);
    const monthDay = /(?<!\p{L})(\p{L}{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})(?!\d)/u.exec(text);
    if (dayMonth) [day, month, year] = [Number(dayMonth[1]), MONTH_NAMES.get(dayMonth[2]), dayMonth[3] ? Number(dayMonth[3]) : null];
    else if (monthDay && MONTH_NAMES.has(monthDay[1])) [day, month, year] = [Number(monthDay[2]), MONTH_NAMES.get(monthDay[1]), Number(monthDay[3])];
    else return null;
  }
  if (year === null) {
    const from = publishedAt ? new Date(publishedAt) : null;
    if (!from || !Number.isFinite(from.getTime())) return null;
    year = from.getUTCFullYear();
    if (iso(year, month, day) < from.toISOString().slice(0, 10)) year += 1;
  }
  return valid(year, month, day) ? iso(year, month, day) : null;
}

// --- Corporate event types ---------------------------------------------------------------

/**
 * What an exchange decides about a share, in its own words or in the company's: "Nasdaq Stockholm decides to halt
 * trading in the shares of Example". The company's name, or anything else in the same part of the headline, can stand
 * between the words that say it. What stops or goes on has to be the trading in the share: a study can be halted too,
 * a company can resume its dividend in a trading update, and "handeln" is also what shops do.
 */
const BETWEEN_THEM = String.raw`(?:\S*[^\s;:–—] ){0,12}?`;
const TRADING = String.raw`trading (?:(?:in|of|with|for) (?!(?:\S+ ){0,3}?(?:quarter|half|year|period|line|q[1-4]|h[12])\b)|(?=(?:is|was|has|will|to|temporarily|resum|re-?open|re-?start|starts? again|halted|suspended|stopped|paused)))`;
const HANDELN = String.raw`(?<!-)handeln?(?! med (?!.*aktie))`;
// "Trading in Example resumes at 16:00", never "resumes growth".
const AND_NOTHING_MORE = String.raw`(?=$|[^\p{L}\p{N}\s]| (?:at|on|in|from|for|after|following|with|as|when|once|today|tomorrow|\p{N}|\())`;
const anyOf = (...patterns) => words(new RegExp(String.raw`\b(?:${patterns.join("|")})`));
const MARKET_DECISIONS = [
  // First, as the end of a halt is told with the word for a halt.
  [
    "trading_resumed",
    "important",
    anyOf(
      String.raw`trading halt ${BETWEEN_THEM}(?:lifted|ended|ends|removed|over)\b`,
      String.raw`(?:lifts?|ends?|removes?) (?:the )?(?:trading halt|halt|suspension) `,
      String.raw`${TRADING}${BETWEEN_THEM}(?:resum(?:es?|ed|ing)|re-?open(?:s|ed)?|re-?start(?:s|ed)?|starts? again)${AND_NOTHING_MORE}`,
      String.raw`resum(?:es?|ed|ing|ption of) (?:the )?trading\b`,
      String.raw`handelsstopp\p{L}* ${BETWEEN_THEM}(?:häv|upphäv|upphör|avsluta|lyft|släpp)`,
      String.raw`(?:häver|upphäver|lyfter|avslutar) ${BETWEEN_THEM}handelsstopp`,
      String.raw`${HANDELN} ${BETWEEN_THEM}(?:återuppt|återstart|(?:öppnar?|startar?|släpps) (?:på )?igen)`,
      String.raw`återuppt\p{L}* (?:av )?${HANDELN}\b`,
      String.raw`kaupankäyn\p{L}* (?:(?!keskeyt)\S*[^\s;:–—] ){0,12}?(?:jatku|jatket|(?:käynnist|alka|avata)\p{L}* uudelleen)`,
      String.raw`keskeyty\p{L}* ${BETWEEN_THEM}päätty`,
    ),
  ],
  [
    "trading_suspension",
    "critical",
    anyOf(
      "trading halt",
      String.raw`(?:halt(?:s|ed|ing)?|suspen(?:ds?|ded|ding|sion of)) (?:all |the )?trading\b`,
      "suspended from trading",
      String.raw`${TRADING}${BETWEEN_THEM}(?:halted|suspended|stopped|paused)`,
      String.raw`shares?(?: (?:in|of) (?:\S+ ){1,8}?| )(?:is|are|was|were|has been|have been) (?:temporarily )?(?:halted|suspended)`,
      "handelsstopp|börsstopp",
      String.raw`${HANDELN} ${BETWEEN_THEM}(?:stoppa[dst]|pausa[dst]|avbryts|avbruten|suspender)`,
      String.raw`stoppa(?:r|de|t)? (?:tillfälligt )?(?:all )?${HANDELN}\b`,
      String.raw`kaupankäyn\p{L}* ${BETWEEN_THEM}keskeyt`,
      String.raw`keskeyt\p{L}* ${BETWEEN_THEM}kaupankäyn`,
    ),
  ],
  ["delisting", "critical", anyOf("delist", "avnoter|avlist|avregistrer", "(?:pörssi)?listalta poist", String.raw`poist\p{L}* ${BETWEEN_THEM}pörssilistalta`)],
  ["observation_status", "critical", anyOf("observation (?:status|list|segment)", "observations(?:status|list|avdelning|segment)|obs-?lista", "tarkkailu(?:list|luettelo|merkin)")],
];
const MARKET_DECISION_TYPES = new Set(MARKET_DECISIONS.map(([type]) => type));
const UNDONE_BY = { trading_suspension: "trading_resumed", trading_resumed: "trading_suspension" };

/** Whether a headline about observation status says that it is over. */
export const isObservationOver = (title) => /(?:remov|lift|no longer|häv[sdt]|tas bort|borttag|upphör|poist|päätty)/i.test(title);

/**
 * Event types from fixed words, most specific first. The prefilter level is a
 * first guess that only orders work: a report is "important", a trading halt
 * "critical", a routine notice "informational". Context decides later.
 */
const TYPE_RULES = [
  ...MARKET_DECISIONS,
  ["insolvency", "critical", words(/\b(?:bankruptcy|insolvency|konkurs|rekonstruktion|företagsrekonstruktion|yrityssaneerau|chapter 11|administration proceedings)/)],
  ["profit_warning", "critical", words(/\b(?:profit warning|vinstvarning|tulosvaroitu|negativ resultatavvikelse|lowers? (?:its )?(?:full[- ]year )?(?:outlook|guidance|forecast)|cuts? (?:its )?(?:outlook|guidance|forecast)|sänker (?:sin |sina )?(?:prognos|utsikter)|laskee (?:tulos)?ohjeistu|heikentää (?:tulos)?ohjeistu|alentaa (?:tulos)?ohjeistu|downgrades? (?:its )?(?:outlook|guidance))/)],
  ["takeover_offer", "critical", words(/\b(?:public (?:cash |tender )?offer|tender offer|takeover bid|offentligt uppköpserbjudande|uppköpserbjudande|julkinen ostotarjou|julkinen vaihtotarjou|ostotarjou)/)],
  ["rights_issue", "critical", words(/\b(?:rights issue|företrädesemission|nyemission med företrädesrätt|merkintäoikeusanti|osakeanti merkintäoikeuksin|claims issue)/)],
  ["preliminary_results", "important", words(/\b(?:preliminary|preliminär\p{L}*|alustav\p{L}*) (?:\p{L}+ |q[1-4] |h1 )*(?:results?|figures|numbers|information|sales|revenues?|resultat|siffror|uppgifter|omsättning|försäljning|tulo\p{L}*|lu[vk]u\p{L}*|tieto\p{L}*|tiedot)/)],
  ["guidance_upgrade", "important", words(/\b(?:raises? (?:its )?(?:full[- ]year )?(?:outlook|guidance|forecast)|upgrades? (?:its )?(?:outlook|guidance)|höjer (?:sin |sina )?(?:prognos|utsikter)|nostaa (?:tulos)?ohjeistu|parantaa (?:tulos)?ohjeistu|positiv resultatavvikelse|positiivinen tulosvaroitu)/)],
  ["guidance_change", "important", words(/\b(?:revised? (?:outlook|guidance)|updated? (?:outlook|guidance)|new (?:outlook|guidance)|(?:changes|updates|specifies) (?:its )?(?:outlook|guidance)|ändrad prognos|ny prognos|uppdaterad prognos|ändrar (?:sin )?prognos|tarkentaa (?:tulos)?ohjeistu|muuttaa (?:tulos)?ohjeistu|päivittää (?:tulos)?ohjeistu|tulosohjeistu)/)],
  ["share_issue", "important", words(/\b(?:directed (?:share )?issue|share issue|new share issue|issue of new shares|private placement|riktad nyemission|riktad emission|nyemission|kvittningsemission|suunnattu osakeanti|suunnattu anti|osakeanti|convertible|konvertib|vaihtovelkakirj|warrants? issue|teckningsoptioner|optio-oikeu)/)],
  ["acquisition", "important", words(/\b(?:acquires|acquisition|to acquire|agreed to acquire|merger|förvärv|fusion|yrityskaup|yritysosto|sulautu)/)],
  ["divestment", "important", words(/\b(?:divests?|divestment|divestiture|sells? (?:its |the )?(?:business|unit|subsidiary|division|stake)|avyttr|säljer (?:sitt |sin |dotterbolag|verksamhet)|myy (?:liiketoimintansa|tytäryhtiö)|luopuu)/)],
  ["management_change", "important", words(/\b(?:ceo|chief executive|cfo|chief financial|vd|verkställande direktör|koncernchef|finansdirektör|toimitusjohtaj|talousjohtaj)\b.*\b(?:resign|steps down|leaves|leaving|appoint|new|to leave|lämnar|avgår|utse|ny|tillträder|ero|jättää|nimit|uusi)|\b(?:resign|steps down|appoint|new|lämnar|avgår|utse|ny|ero|nimit|uusi)\b.*\b(?:ceo|chief executive|cfo|vd|verkställande direktör|koncernchef|finansdirektör|toimitusjohtaj|talousjohtaj)/)],
  ["major_order", "important", words(/\b(?:receives? (?:an? )?(?:major |large |significant )?order|wins? (?:an? )?(?:major |large )?(?:order|contract)|signs? (?:an? )?(?:major |large )?(?:contract|agreement)|order worth|contract worth|erhåller (?:en )?(?:stor |större )?order|tecknar (?:avtal|order)|vinner (?:upphandling|order)|saa (?:merkittävän |suuren )?tilaukse|toimitussopimu)/)],
  ["litigation", "important", words(/\b(?:lawsuit|litigation|court|arbitration|class action|ruling|verdict|stämning|stämmer|domstol|tingsrätt|hovrätt|skiljedom|skiljeförfarande|oikeudenkäyn|kanne|tuomioistuin|välimiesmenettel|oikeuden päätö)/)],
  ["regulatory", "important", words(/\b(?:regulator|regulatory decision|authority|competition authority|fda|ema|approval|approves|approved|license|licence|fined?|sanction|investigation|myndighet|konkurrensverket|finansinspektionen|godkännande|godkänner|tillstånd|sanktionsavgift|utredning|viranomai|kilpailuvirasto|finanssivalvonta|hyväksyn|hyväksyi|lupa|seuraamusmaksu|tutkinta)\b/)],
  ["dividend", "informational", words(/\b(?:dividend|utdelning|osinko|osingo)/)],
  ["buyback", "informational", words(/\b(?:buy-?back|repurchase|återköp|own shares|egna aktier|omien osakkei|omia osakkeita)/)],
  ["shareholder_meeting", "informational", words(/\b(?:annual general meeting|extraordinary general meeting|general meeting|agm|egm|årsstämma|bolagsstämma|yhtiökokou|kallelse|notice of)\b/)],
  ["board_change", "informational", words(/\b(?:board of directors|board member|chairman|chair of the board|nomination committee|styrelse|valberedning|hallitu|nimitystoimikun)/)],
  ["insider_transaction", "informational", words(/\b(?:managers[’']? transactions?|insider transaction|insynshandel|insynspersoners transaktioner|johdon liiketoim|pdmr)/)],
  ["major_holding", "informational", words(/\b(?:flagging|flaggning|major shareholder|notification of major holding|change in holding|liputusilmoitu|omistusosuuden muutos)/)],
  ["capital_markets_day", "informational", words(/\b(?:capital markets day|kapitalmarknadsdag|pääomamarkkinapäiv|investor day)/)],
];
const INSIDE_INFORMATION = words(/\b(?:inside information|insiderinformation|sisäpiiritie)/);
const REPORT_WORDS = words(/(?:report|rapport|katsau|tiedot|results?|resultat|tulos|\bq[1-4]\b)/);

/**
 * Type and prefilter level of an official or company item. `category` is the
 * source's own category, such as Nasdaq's "Inside information", when it has one.
 */
export function classifyDisclosure(title, { category = "", publishedAt = null, companyName = "" } = {}) {
  const report = detectReport(title, { publishedAt, companyName });
  if (report) return { type: "report", report, prefilter: "important", insideInformation: INSIDE_INFORMATION.test(`${category} ${title}`) };
  const insideInformation = INSIDE_INFORMATION.test(`${category} ${title}`);
  if (NOT_YET_PUBLISHED.test(withoutRange(title)) && REPORT_WORDS.test(title)) {
    return { type: "report_notice", report: null, prefilter: "informational", insideInformation };
  }
  for (const [type, level, pattern] of TYPE_RULES) {
    if (pattern.test(title)) {
      // Inside information lifts an informational type one step: the company itself judged it price-sensitive.
      const prefilter = insideInformation && level === "informational" ? "important" : level;
      return { type, report: null, prefilter, insideInformation };
    }
  }
  return { type: "other_disclosure", report: null, prefilter: insideInformation ? "important" : "informational", insideInformation };
}

// --- Events --------------------------------------------------------------------------------

/** A deterministic event id: the same first key always gives the same id, so retries and restarts never duplicate. */
export function eventId(key) {
  return `ev-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

/**
 * One key per published report. A half-year report is the second quarter's
 * results and a year-end report the fourth's, whatever a source calls them,
 * so "Half-year report January–June" and a distributor's "interim, Q2" tag
 * meet. The annual report is a separate document from the year-end report.
 */
export function reportIdentity(report) {
  if (!report || !report.fiscalYear || (!report.period && !report.months)) return null;
  const period = report.period ? ({ H1: "Q2", FY: "Q4" }[report.period] ?? report.period) : `M${report.months.from}-${report.months.to}`;
  return `${report.kind === "annual" ? "annual" : "results"}:${report.fiscalYear}:${period}`;
}

function reportKey(watchId, report) {
  const identity = reportIdentity(report);
  return identity ? `report:${watchId}:${identity}` : null;
}

/**
 * One source item as a candidate event. `item`: { sourceKey, sourceName,
 * evidence, documentId, url, title, publishedAt, language, category,
 * publisher }. Returns null when the item has no usable title.
 */
export function normalizeItem(item, { watchId, security, now }) {
  const title = cleanExternalText(item.title);
  if (!title) return null;
  const evidence = EVIDENCE_CLASSES.includes(item.evidence) ? item.evidence : "news";
  const official = evidence === "official_disclosure" || evidence === "company_release";
  let classification = official ? classifyDisclosure(title, { category: item.category ?? "", publishedAt: item.publishedAt ?? null, companyName: security.companyName }) : { type: evidence === "forum" ? "forum_discussion" : "news_article", report: null, prefilter: "informational", insideInformation: false };
  // A source's own structured tags, such as a distributor's "interim report, Q1" or "MAR", beat words in a headline.
  if (official && item.report && REPORT_KINDS.includes(item.report.kind)) {
    const fromTitle = classification.report;
    classification = {
      ...classification,
      type: "report",
      prefilter: "important",
      report: {
        kind: item.report.kind,
        fiscalYear: item.report.fiscalYear ?? fromTitle?.fiscalYear ?? null,
        period: item.report.period ?? fromTitle?.period ?? null,
        months: monthRange(title),
        correction: Boolean(fromTitle?.correction || CORRECTION.test(title)),
      },
    };
  }
  if (official && item.insideInformation === true && !classification.insideInformation) {
    classification = { ...classification, insideInformation: true, prefilter: classification.prefilter === "informational" ? "important" : classification.prefilter };
  }
  if (MONITOR_NOTES.has(item.note)) classification = { type: item.note, report: null, prefilter: "informational", insideInformation: false };
  const url = canonicalUrl(item.url);
  const publishedMs = Date.parse(item.publishedAt ?? "");
  const published = Number.isFinite(publishedMs) ? new Date(publishedMs).toISOString() : null;
  const report = reportKey(watchId, classification.report);
  return {
    title,
    titleKey: headlineKey(title, security),
    type: classification.type,
    report: classification.report,
    prefilter: classification.prefilter,
    insideInformation: classification.insideInformation,
    evidence,
    language: typeof item.language === "string" && /^[a-z]{2}$/.test(item.language) ? item.language : null,
    publishedAt: published,
    discoveredAt: now.toISOString(),
    source: {
      key: item.sourceKey,
      name: item.sourceName,
      documentId: typeof item.documentId === "string" && item.documentId.length <= 200 ? item.documentId : null,
      url,
      publisher: item.publisher ? cleanExternalText(item.publisher, { max: 80 }) : null,
      category: item.category ? cleanExternalText(item.category, { max: 80 }) : null,
      // Links to the documents the release carries (the report PDF, the filing), https only.
      documents: (Array.isArray(item.attachments) ? item.attachments : []).filter((link) => typeof link === "string" && /^https:\/\//.test(link) && link.length <= 500).slice(0, 5),
    },
    keys: [
      item.documentId ? `doc:${item.sourceKey}:${item.documentId}` : null,
      // A source's own grouping of one release's language versions.
      typeof item.groupId === "string" && item.groupId.length <= 100 ? `group:${item.sourceKey}:${item.groupId}` : null,
      url ? `url:${url}` : null,
      // A correction is its own version of the report: its language versions share a key, the original's never.
      report ? (classification.report.correction ? `${report}:correction:${(published ?? now.toISOString()).slice(0, 10)}` : report) : null,
    ].filter(Boolean),
  };
}

/**
 * Merges candidates into a security's stored events. Returns `{ events, added,
 * merged }` without mutating the input: `added` are the new events, `merged`
 * the existing ones that gained a source, a language version or a repeat.
 * `baseline` marks what a source's first successful check finds, so history
 * is never reported as new: all of it, or what the given test says.
 */
export function mergeEvents(existing, candidates, { watchId, baseline = false, now }) {
  const isHistory = typeof baseline === "function" ? baseline : () => baseline;
  const events = existing.map((event) => ({ ...event, sources: [...event.sources], keys: [...event.keys] }));
  const byKey = new Map();
  for (const event of events) for (const key of event.keys) byKey.set(key, event);
  const added = [];
  const merged = new Set();

  for (const candidate of candidates) {
    const sameKey = candidate.keys.map((key) => [key, byKey.get(key)]).find(([key, event]) => event && !(key.startsWith("report:") && isAnotherReport(event, candidate)))?.[1];
    const twin = sameKey ?? findTwin(events, candidate);
    if (twin) {
      if (absorb(twin, candidate)) merged.add(twin.id);
      for (const key of candidate.keys) byKey.set(key, twin);
      continue;
    }
    const covered = candidate.evidence === "news" ? findCoveredReport(events, candidate) : null;
    if (covered) {
      if (absorb(covered, candidate, { as: "coverage" })) merged.add(covered.id);
      for (const key of candidate.keys) byKey.set(key, covered);
      continue;
    }
    const firstKey = candidate.keys[0] ?? `title:${watchId}:${candidate.titleKey}:${candidate.publishedAt ?? candidate.discoveredAt}`;
    const correctionOf = candidate.report?.correction ? findCorrected(events, candidate) : null;
    const event = {
      id: eventId(`${watchId}|${firstKey}`),
      watchId,
      type: candidate.type,
      title: candidate.title,
      titleKey: candidate.titleKey,
      evidence: candidate.evidence,
      prefilter: candidate.prefilter,
      insideInformation: candidate.insideInformation,
      report: candidate.report ? { ...candidate.report, documentRetrieved: null } : null,
      correctionOf: correctionOf?.id ?? null,
      language: candidate.language,
      publishedAt: candidate.publishedAt,
      discoveredAt: candidate.discoveredAt,
      baseline: isHistory(candidate),
      sources: [{ ...candidate.source, title: candidate.title, language: candidate.language, publishedAt: candidate.publishedAt, role: "original" }],
      keys: [...new Set([...candidate.keys, `id-seed:${firstKey}`])],
    };
    if (events.some((existingEvent) => existingEvent.id === event.id)) continue;
    events.push(event);
    added.push(event);
    for (const key of event.keys) byKey.set(key, event);
    // News about this report found before it (a source checked earlier) becomes its coverage too.
    if (event.type === "report" && event.evidence !== "news") {
      for (const news of coveringNews(events, event)) {
        absorb(event, { ...news, source: news.sources[0], keys: news.keys, title: news.title }, { as: "coverage" });
        for (const source of news.sources.slice(1)) event.sources.push({ ...source, role: "coverage" });
        for (const key of news.keys) byKey.set(key, event);
        events.splice(events.indexOf(news), 1);
        if (added.includes(news)) added.splice(added.indexOf(news), 1);
        merged.delete(news.id);
      }
    }
  }
  return { events, added, merged: [...merged].map((id) => events.find((event) => event.id === id)).filter(Boolean) };
}

const isCorrection = (entry) => Boolean(entry.report?.correction);

/** The same release in another language, or a repost or syndicated copy of the same headline. */
function findTwin(events, candidate) {
  const at = Date.parse(candidate.publishedAt ?? "");
  const official = candidate.evidence === "official_disclosure" || candidate.evidence === "company_release";
  for (const event of events) {
    // A correction and the release it corrects stay two versions.
    if (isCorrection(event) !== isCorrection(candidate)) continue;
    const eventAt = Date.parse(event.publishedAt ?? "");
    const close = (window) => Number.isFinite(at) && Number.isFinite(eventAt) && Math.abs(at - eventAt) <= window;
    const eventOfficial = event.evidence === "official_disclosure" || event.evidence === "company_release";
    if (official && eventOfficial && candidate.type === event.type && candidate.language && event.language && candidate.language !== event.language && close(LANGUAGE_TWIN_MS) && (candidate.type !== "report" || maybeSameReport(candidate.report, event.report))) return event;
    if (official && eventOfficial && isFromAnother(candidate, event) && close(CHANNEL_WINDOW_MS) && maybeSameReport(candidate.report, event.report)) return event;
    if (official && eventOfficial && isFromAnother(candidate, event) && close(DAY_MS) && isSameDecision(candidate, event, events)) return event;
    if (!candidate.titleKey || candidate.titleKey !== event.titleKey || official !== eventOfficial) continue;
    // The same headline proves the same item only in narrow cases. An official release is the same one
    // when another channel (the exchange, a distributor) carries it within half an hour; from the same
    // channel, a new id is a new release, such as this week's "Managers' transactions". A news headline
    // is a syndicated copy when another publisher carries it within two days.
    if (official && isFromAnother(candidate, event) && close(CHANNEL_WINDOW_MS)) return event;
    if (!official && close(REPEAT_WINDOW_MS) && differentPublisher(candidate, event)) return event;
  }
  return null;
}

/**
 * Whether two items close in time tell of one decision about the share, as the exchange does and, some hours before or
 * after, the company. A halt after trading had started again is another one, and so is the end of observation status.
 */
function isSameDecision(candidate, event, events) {
  if (!MARKET_DECISION_TYPES.has(candidate.type) || candidate.type !== event.type) return false;
  if (candidate.type === "observation_status" && isObservationOver(candidate.title) !== isObservationOver(event.title)) return false;
  const [first, second] = [candidate.publishedAt, event.publishedAt].map((at) => Date.parse(at)).sort((one, other) => one - other);
  return !events.some(({ type, publishedAt }) => type === UNDONE_BY[candidate.type] && Date.parse(publishedAt) > first && Date.parse(publishedAt) < second);
}

/** Whether two reports of one name are two after all: a year apart, or sent by one source in one language more than 24 hours apart. */
function isAnotherReport(event, candidate) {
  const between = (publishedAt) => Math.abs(Date.parse(publishedAt ?? "") - Date.parse(candidate.publishedAt ?? ""));
  if (between(event.publishedAt) > SAME_REPORT_MS) return true;
  return event.sources.some((source) => source.key === candidate.source.key && languageOf(source) === languageOf(candidate) && between(source.publishedAt) > SENT_TWICE_MS);
}

/** A report's language: as its source says, or else by what its headline calls it. */
const languageOf = ({ language, title }) => language ?? (/rapport|kommunik|redovisning|kvartal|resultat|redogörelse/i.test(title) ? "sv" : /katsau|tiedot|kertomu|neljänne|selvity|tulos/i.test(title) ? "fi" : "en");

const isFromAnother = (candidate, event) => !event.sources.some((source) => source.key === candidate.source.key);

/** Whether nothing in two reports' names says that they are two: an annual and a year-end report are, and two different quarters. */
function maybeSameReport(one, other) {
  if (!one || !other || (one.kind === "annual") !== (other.kind === "annual")) return false;
  if (one.months && other.months) return one.months.from === other.months.from && one.months.to === other.months.to;
  return !one.period || !other.period || QUARTER_OF[one.period] === QUARTER_OF[other.period];
}

function differentPublisher(candidate, event) {
  const publisher = (source) => String(source.publisher ?? source.key ?? "").toLowerCase();
  return !event.sources.some((source) => publisher(source) === publisher(candidate.source));
}

/** A report published shortly before, which a news headline about the same period's results most likely covers. */
const REPORT_NEWS = words(/\b(?:report|results?|earnings|quarter|q[1-4]|rapport|resultat|kvartal|delårs|tulos|katsau|neljännek|osavuosi)/);

/**
 * News that covers a report: about results and published from an hour before
 * the report to three days after, or with the report's own headline within
 * two days either side (a news site repeating the release, whatever its clock says).
 */
function coveringNews(events, report) {
  const reportAt = Date.parse(report.publishedAt ?? "");
  if (!Number.isFinite(reportAt)) return [];
  return events.filter((event) => {
    if (event.evidence !== "news") return false;
    const at = Date.parse(event.publishedAt ?? event.discoveredAt);
    if (event.titleKey && event.titleKey === report.titleKey && Math.abs(at - reportAt) <= 2 * 86_400_000) return true;
    return REPORT_NEWS.test(event.title) && at >= reportAt - 3_600_000 && at - reportAt <= COVERAGE_WINDOW_MS;
  });
}

function findCoveredReport(events, candidate) {
  const at = Date.parse(candidate.publishedAt ?? candidate.discoveredAt);
  // A news copy of an official release, by its exact headline.
  const copy = events.find((event) => event.evidence !== "news" && event.evidence !== "forum" && candidate.titleKey && event.titleKey === candidate.titleKey && Math.abs(Date.parse(event.publishedAt ?? event.discoveredAt) - at) <= 2 * 86_400_000);
  if (copy) return copy;
  if (!REPORT_NEWS.test(candidate.title)) return null;
  return events
    .filter((event) => event.type === "report" && Number.isFinite(Date.parse(event.publishedAt ?? "")))
    .filter((event) => at >= Date.parse(event.publishedAt) - 3_600_000 && at - Date.parse(event.publishedAt) <= COVERAGE_WINDOW_MS)
    .sort((left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt))[0] ?? null;
}

function findCorrected(events, candidate) {
  const identity = reportIdentity(candidate.report);
  if (!identity) return null;
  return events.find((event) => event.type === "report" && !event.correctionOf && !isCorrection(event) && reportIdentity(event.report) === identity) ?? null;
}

/** Adds the candidate's source to an event. `as`: original (another source of the same item), language, repeat or coverage. */
function absorb(event, candidate, { as } = {}) {
  const official = (entry) => entry.evidence === "official_disclosure" || entry.evidence === "company_release";
  // The exchange's notice and the company's own release of the same item are both sources of it; only news or talk about it is coverage.
  const role =
    as ??
    (candidate.evidence !== event.evidence && !(official(candidate) && official(event))
      ? "coverage"
      : candidate.language && event.language && candidate.language !== event.language
        ? "language_version"
        : candidate.source.key === event.sources[0]?.key || candidate.titleKey === event.titleKey
          ? "repeat"
          : "original");
  const already = event.sources.some(
    (source) => (candidate.source.documentId && source.key === candidate.source.key && source.documentId === candidate.source.documentId) || (candidate.source.url && source.url === candidate.source.url),
  );
  for (const key of candidate.keys) if (!event.keys.includes(key)) event.keys.push(key);
  if (already) return false;
  event.sources.push({ ...candidate.source, title: candidate.title, language: candidate.language, publishedAt: candidate.publishedAt, role });
  // The earliest publication time and an official source's evidence win.
  if (candidate.publishedAt && (!event.publishedAt || candidate.publishedAt < event.publishedAt) && role !== "coverage" && role !== "repeat") event.publishedAt = candidate.publishedAt;
  // A source that says the period tells it for one that doesn't.
  if (event.report && candidate.report && !(event.report.period && event.report.fiscalYear) && candidate.report.period) event.report = { ...event.report, period: candidate.report.period, fiscalYear: candidate.report.fiscalYear ?? event.report.fiscalYear, months: event.report.months ?? candidate.report.months };
  return true;
}

/** How many separate publishers carried an event. Repeats and syndicated copies of one headline count once. */
export function independentSourceCount(event) {
  const publishers = new Set();
  for (const source of event.sources) {
    if (source.role === "repeat") continue;
    publishers.add(source.publisher ?? source.key);
  }
  return publishers.size;
}
