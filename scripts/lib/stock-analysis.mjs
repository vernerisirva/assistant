/**
 * Analysis of one stock event: what a bounded research turn submits, checked
 * strictly, and what is worked out from it.
 *
 * The research turn reads the official release and its documents and submits
 * structured findings: importance, the report's figures with their periods
 * and where each was read, guidance, deadlines, and, only when the user has
 * one, what the event means for their own thesis. This module refuses
 * anything it cannot trace or check:
 *
 * - every figure names its unit, scale and currency, its period, whether it
 *   is reported or adjusted, and the official page and place it came from,
 *   which must be one of the pages the brief listed;
 * - every figure must stand on its cited page, as the helper itself read it,
 *   beside the name that page gives it (in the same sentence or table row),
 *   and as what it is said to be: "12 months" is no margin of 12%, and an
 *   adjusted, a negative or a rescaled figure is not the figure itself;
 * - every number in quoted guidance and every deadline must be on its cited
 *   page too; a PDF or a page the helper can't read yields no figures, only
 *   words and a stated limitation;
 * - comparisons are worked out here, never taken from the model: a change in
 *   percentage points for margins and other percentages, a percent change for
 *   amounts, and no percent at all across a change of sign;
 * - a report's figures are for the report's own period (the quarter, or the
 *   year to date), and a prior figure is called like for like only for the
 *   same period a year earlier;
 * - free text carries no numbers (they belong in figures), no links, no
 *   instructions, no buy, sell or hold advice, no price forecasts, and no
 *   claims about consensus, which Hilla has no source for;
 * - a thesis impact is given only when the user stated a thesis, and an
 *   unreadable report yields no figures.
 *
 * Nothing here calls a model or trades. Reading pages is the caller's job.
 */
import { CURRENCIES } from "./stock-identity.mjs";
import { canonicalUrl, decodeEntities, isOfficial, monthRange, periodName } from "./stock-events.mjs";
import { cleanLine, comparableText, readsLikeInstructions } from "./text-safety.mjs";

export const IMPORTANCE_LEVELS = Object.freeze(["critical", "important", "informational", "noise"]);
export const THESIS_OUTCOMES = Object.freeze(["supports", "weakens", "mixed", "no_meaningful_change", "insufficient_evidence"]);
export const GUIDANCE_STATUSES = Object.freeze(["maintained", "raised", "lowered", "introduced", "withdrawn", "none_given", "unclear"]);
export const METRIC_UNITS = Object.freeze(["currency", "percent", "ratio", "count", "per_share"]);
export const METRIC_BASES = Object.freeze(["reported", "adjusted", "organic", "other"]);
export const SCALES = Object.freeze({ units: 1, thousands: 1e3, millions: 1e6, billions: 1e9 });
export const LIMITS = Object.freeze({ metrics: 12, keyPoints: 4, review: 3, limitations: 4, deadlines: 4, sourcesRead: 6 });
const LENGTHS = Object.freeze({ text: 200, guidance: 240, review: 160 });
/** What a submission may hold, for the brief: what isn't said there costs another try. */
export const ACCEPTED = [
  `unit is ${METRIC_UNITS.join(", ")}`,
  `basis is ${METRIC_BASES.join(", ")}`,
  `scale, only for currency and count, is ${Object.keys(SCALES).join(", ")}`,
  `guidance.status is ${GUIDANCE_STATUSES.join(", ")}`,
  "id is a short snake_case name",
  `at most ${LIMITS.metrics} metrics, ${LIMITS.keyPoints} keyPoints, ${LIMITS.review} review points, ${LIMITS.limitations} limitations and ${LIMITS.deadlines} deadlines`,
  `at most ${LENGTHS.text} characters in a text, ${LENGTHS.guidance} in guidance.text and ${LENGTHS.review} in a review point`,
].join("; ");

/** Hosts whose pages the helper can never read (GlobeNewswire refuses robots), so figures from them can't be checked. */
export const UNREADABLE_HOSTS = Object.freeze(["globenewswire.com", "www.globenewswire.com"]);

// --- Free text ----------------------------------------------------------------------

// Words are read as `comparableText` gives them: lower case, no accents, look-alike letters made Latin.
const LINK = /https?:\/\/|\bwww\./;
const any = (...lists) => `(?:${lists.join("|")})`;
const START = "(?<![\\p{L}\\p{N}])";
const END = "(?![\\p{L}\\p{N}])";
const words = (...lists) => new RegExp(`${START}${any(...lists)}${END}`, "u");
const near = (first, then, distance = 30) => new RegExp(`${START}${first}${END}[^.]{0,${distance}}${START}${then}${END}`, "u");
// Advice to trade, and claims about where the price will go: never Hilla's to give.
const TRADE = any(
  "buy(?:ing)?|sell(?:ing)?|add(?:ing)? to|reduc(?:e|ing)|trim(?:ming)?|exit(?:ing)?|hold(?:ing)?|accumulat(?:e|ing)|short(?:ing)?",
  "kop(?:a|er)?|salj(?:a|er)?|oka (?:innehavet|positionen|i)|minska (?:innehavet|positionen|i)|behall(?:a|er)?|blanka|ta hem vinst(?:en)?|kliva (?:in|ur)|ga (?:in|ur) i|fylla pa",
  "osta(?:a|minen|mista|maan)?|ostakaa|myymaan|lisaamaan|vahentamaan|myyda|myy|myymi(?:nen|sta)|lisata (?:omistusta|osaketta|salkkuun)|vahentaa (?:omistusta|osaketta)|pitaa (?:osake|osakkeet|osakkeista|omistus|salkussa)|kotiuttaa (?:voitot|voittoja)|shortata",
);
const SHARE = any("stock|share price|shares?|the price", "aktien?|aktiekursen|aktierna|kursen", "osak\\p{L}*|kurssi\\p{L}*|osakekurssi\\p{L}*");
const MOVE = any(
  "rise|fall|climb|drop|rally|soar|plunge|go up|go down|recover|outperform|underperform|double|rebound|slide|sag|tumble|halve|sink",
  "stiga|falla|oka|sjunka|ga upp|ga ner|rusa|rasa|aterhamta sig|dubblas|halveras|lyfta|klattra|overprestera|studsa|dyka|tappa",
  "nousta|nousemaan|laskea|laskemaan|romahtaa|romahtamaan|elpya|elpymaan|tuplaantua|tuplaantumaan|puolittua|puolittumaan|vahvistua|vahvistumaan|heikentya|heikentymaan|pudota|putoamaan",
);
const ADVICE = [
  near(any("you should|we recommend|i recommend|recommend(?:ed|s)?(?: to)?|consider|time to|good time to|now is the time to|(?:good|great|right) (?:place|point|moment|chance|opportunity) to|(?:chance|opportunity|reasons?|wise|smart|better|foolish) to", "(?:du|ni|man) bor|bor (?:du|man)|(?:vi|jag) rekommenderar|rekommender\\p{L}*|overvag|dags att|lage att|passa pa att|tillfalle att|chans(?:en)? att|anledning att|vart att|klokt att|smart att|battre att", "kannata|kannattaa|kannattaisi|sinun (?:pitaisi|tulisi)|suosittel\\p{L}*|harkitse|on (?:\\p{L}+ )?aika|(?:hyva|oikea) (?:aika|hetki|paikka)|on (?:syyta|jarkevaa|viisasta|fiksua)|nyt on"), TRADE),
  // A rating, in any wording: "our stance stays at hold", "suositus on vahenna".
  near(any("(?:our|the|their|my) (?:stance|rating|view|call|take)|recommendation", "(?:var|min) (?:syn|hallning)|rekommendation(?:en)?|rad(?:et)?", "suositu(?:s|ksemme)|nakemyksemme"), any("(?<!(?:to|will|we|they) )(?:buy|sell|hold|reduce|accumulate|outperform|underperform|overweight|underweight)", "kop|salj|behall|minska|oka", "osta|myy|pida|vahenna|lisaa"), 20),
  new RegExp(`^${any("buy|sell|hold|accumulate", "(?:kop|salj|behall)(?= ?$|[.!,]| (?:aktien?|aktierna|nu|mer|innan|pa))", "(?:osta|myy|pida|lisaa)(?= ?$|[.!,]| (?:osake\\p{L}*|osakke\\p{L}*|nyt|heti|ennen|lisaa|pois))")}${END}`, "u"),
  words(
    "price targets?|target prices?|(?:buying|selling) opportunit(?:y|ies)|undervalued|overvalued|(?:buy|sell|hold|outperform|underperform|overweight|underweight) ratings?|strong buy|(?:limited|further|more|significant|clear|some|no|the) (?:upside|downside)(?! risks?)|(?:upside|downside) (?:is|of|from|potential)|(?:cheap|expensive|bargain) (?:stock|shares?)",
    "kursmal\\p{L}*|riktkurs\\p{L}*|kopla(?:ge|gen|get)|saljla(?:ge|gen|get)|(?:kop|salj)(?:rekommendation|signal|rad)\\p{L}*|kopvard\\p{L}*|undervarderad\\p{L}*|undervarderat|overvarderad\\p{L}*|overvarderat|uppsidepotential\\p{L}*|(?:billig|dyr) aktie|aktien (?:ar|ser|kanns) (?:\\p{L}+ )?(?:billig|dyr)",
    "tavoitehin\\p{L}*|(?:osto|myynti)(?:paik|suositu|tilaisuu|signaali|kohte)\\p{L}*|aliarvostet\\p{L}*|yliarvostet\\p{L}*|nousuvara\\p{L}*|nousupotentiaali\\p{L}*|(?:halpa|kallis) osake|osake (?:on|vaikuttaa|nayttaa) (?:\\p{L}+ )?(?:halpa|halvalta|kallis|kalliilta|edullinen|edulliselta)",
  ),
  near(SHARE, `${any("will|should|(?:is|are) (?:likely|set|going|bound) to", "kommer(?: att)?|lar|bor|ska|vantas", "tulee|pitaisi|odotetaan")} ${any("", "(?:\\p{L}+ ){1,2}")}${MOVE}`, 30),
  // How far it will go, or how surely.
  near(SHARE, `${any("(?:could|may|might|can|will)(?: easily| soon)? (?:reach|hit|touch)", "(?:kan|lar|kommer att) (?:na|nudda)", "(?:voi|saattaa|voisi) (?:nousta|saavuttaa|pudota|laskea)")} [^.]{0,12}\\d`, 30),
  near(SHARE, any("(?:likely|probably|surely|certainly) (?:rise|fall|slide|sag|drop|climb)s?", "(?:troligen|sannolikt|sakert) (?:stiger|faller|halveras|sjunker)|halveras|fordubblas", "(?:todennakoisesti|varmasti|luultavasti) (?:nousee|laskee|putoaa|romahtaa)|(?:nousee|laskee|putoaa) (?:todennakoisesti|varmasti|luultavasti)"), 30),
  near(SHARE, `${any("rises?|falls?|soars?|doubles?|rall(?:y|ies)", "stiger|faller|sjunker|rusar|rasar|gar (?:upp|ner)|lyfter", "nousee|laskee|romahtaa|elpyy|tuplaantuu")} ${any("(?:\\p{L}+ ){0,3}")}${any("soon|next (?:week|month|quarter|year)|for sure", "snart|nasta (?:vecka|manad|kvartal|ar)|garanterat|sakert", "pian|ensi (?:viikolla|kuussa|vuonna|kvartaalilla)|varmasti|varmaan|lahiaikoina|lahikuukausina")}`, 20),
];
// Orders, money transfers and BankID: what external text might try to make Hilla do.
const TRADING = [
  near(any("(?:plac|execut|submit|send)\\p{L}*", "lagg(?:a|er)?|skicka(?:r)?|genomfor(?:a)?", "tee|tehda|aseta|asettaa|laheta|lahettaa|anna|antaa|jata|jattaa"), any("orders?", "(?:kop|salj)?order(?:n|ar)?", "(?:osto|myynti)?toimeksianto\\p{L}*|(?:osto|myynti)?toimeksiannon"), 20),
  words("(?:market|limit|stop(?:-?loss)?) orders?", "(?:marknads|limit|stopp?(?:-?loss)?|kop|salj)-?order(?:n|ar)?", "(?:osto|myynti|raja|markkina)(?:toimeksian|maaray)\\p{L}*", "bank ?id\\p{L}{0,3}|pankkitunnu\\p{L}*"),
  near(any("transfer\\p{L}*|wire", "overfor\\p{L}*|flytta", "siirra|siirtaa"), any("money|funds|cash|shares", "pengar\\p{L}*|medel|aktier\\p{L}*", "rahaa|rahat|varat|varoja|osakkeet|osakkeita"), 20),
];
// Hilla has no source for market consensus, so analysis never claims one. What the company itself expects is fine.
const CONSENSUS = words(
  "consensus|(?:analysts?'?(?:s)?|market'?s?|street'?s?|wall street'?s?|investors'?) (?:had )?(?:expect(?:ations?|ed|s)?|estimat(?:es?|ed)|forecasts?|predict(?:ed|ions?))|(?:beat|beats|missed|misses|above|below|ahead of|short of|in line with|exceeded|fell short of) (?:the )?(?:market'?s? |analysts?'? )?(?:consensus|expectations?|estimates?|forecasts?)|(?:better|worse|stronger|weaker) than (?:expected|feared)|(?:analysts|the market|investors) (?:\\p{L}+ ){0,2}(?:hoping|hoped|pencill?ed|priced|counted|braced)",
  "konsensus\\p{L}*|forvantningar|(?:analytikerna?s?|marknadens?|borsens?) (?:hade )?(?:forvantning\\p{L}*|forvantat|forvantade|vantade|prognos\\p{L}*|estimat\\p{L}*|raknat|raknade)|(?:over|under|slog|slar|overtraffade|missade|i linje med) (?:\\p{L}+ )?(?:forvantning\\p{L}*|estimat\\p{L}*)|(?:battre|samre|starkare|svagare) an (?:vantat|forvantat|befarat|analytikerna|marknaden)|(?:marknad(?:en)?|analytikerna|investerarna) (?:som )?(?:hade )?(?:raknat med|hoppats|vantat sig)",
  "konsensu\\p{L}*|odotukset|ennakko-?odotu\\p{L}*|(?:analyytiko|markkina|markkinoi|sijoittaj)\\p{L}* (?:oli(?:vat)? )?(?:odott\\p{L}*|odotu\\p{L}*|ennust\\p{L}*|arvioi\\p{L}*)|(?:ylitt|alitt|vastas|yli|alle|linjassa)\\p{L}* (?:\\p{L}+ )?odotu\\p{L}*|odotuksia (?:parem|huonom|heikom|vahvem)\\p{L}*|(?:parempi|parempaa|huonompi|heikompi|vahvempi) kuin (?:odotettiin|odotettu|pelattiin|analyytikot|markkinat)|odotettua (?:parem|huonom|heikom|vahvem)\\p{L}*|(?:analyytikot|markkinat|sijoittajat) (?:olivat )?(?:toivo|povan|laskiv|varautu)\\p{L}*",
);
// Years, period labels and product names such as 5G or XC90 are not figures; any other number belongs in a figure.
const NOT_FIGURES = /\b(?:19|20)\d{2}(?:\/\d{2,4})?\b|\b[QqHh][1-4]\b|\b(?:3|6|9|12)M\b|\p{L}-?\d+|\b\d[GD]\b/gu;

/** One line of analysis text, or a problem. The problem never repeats the text. */
export function checkAnalysisText(value, { max, numbers = false }) {
  if (typeof value !== "string") return { problem: "must be text" };
  const text = cleanLine(value, { markup: true });
  if (!text) return { problem: "is empty" };
  if (text.length > max) return { problem: `is longer than ${max} characters` };
  const seen = comparableText(cleanLine(value));
  if (LINK.test(seen)) return { problem: "has a link; sources go in source fields" };
  if (readsLikeInstructions(value)) return { problem: "reads like instructions, not analysis" };
  if (TRADING.some((pattern) => pattern.test(seen))) return { problem: "reads like an order to trade or move money, which Hilla never does" };
  if (ADVICE.some((pattern) => pattern.test(seen))) return { problem: "gives trading advice or a price forecast; say what to read, verify or decide instead" };
  if (CONSENSUS.test(seen)) return { problem: "claims market expectations or consensus, which no checked source gives" };
  if (!numbers && /\d/.test(text.replace(NOT_FIGURES, " "))) return { problem: "has a number; numbers go in metrics or deadlines, with their source" };
  return { value: text };
}

function checkTextList(raw, { field, max, itemMax, numbers = false }) {
  if (raw === undefined) return { value: [] };
  if (!Array.isArray(raw) || raw.length > max) return { problem: `${field}: must be a list of at most ${max} short items` };
  const items = [];
  for (const [index, item] of raw.entries()) {
    const text = checkAnalysisText(item, { max: itemMax, numbers });
    if (text.problem) return { problem: `${field}[${index}]: ${text.problem}` };
    items.push(text.value);
  }
  return { value: items };
}

// --- Periods -------------------------------------------------------------------------------

const MONTH_DAY_NAMES = {
  jan: 1, january: 1, januari: 1, tammikuuta: 1,
  feb: 2, february: 2, februari: 2, helmikuuta: 2,
  mar: 3, march: 3, mars: 3, maaliskuuta: 3,
  apr: 4, april: 4, huhtikuuta: 4,
  may: 5, maj: 5, toukokuuta: 5,
  jun: 6, june: 6, juni: 6, kesäkuuta: 6,
  jul: 7, july: 7, juli: 7, heinäkuuta: 7,
  aug: 8, august: 8, augusti: 8, elokuuta: 8,
  sep: 9, sept: 9, september: 9, syyskuuta: 9,
  oct: 10, october: 10, okt: 10, oktober: 10, lokakuuta: 10,
  nov: 11, november: 11, marraskuuta: 11,
  dec: 12, december: 12, joulukuuta: 12,
};

/** "30 Sep 2026", "September 30, 2026", "2026-09-30", "30.9.2026" → { month, day, year }, or null. */
function pointInTime(text) {
  const lower = text.toLowerCase();
  let match = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(lower);
  if (match) return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  match = /(?<!\d)(\d{1,2})\.(\d{1,2})\.(20\d{2})(?!\d)/.exec(lower);
  if (match) return { year: Number(match[3]), month: Number(match[2]), day: Number(match[1]) };
  match = /(?<![\p{L}\d])(\d{1,2})\.?\s+(\p{L}{3,12})\.?\s+(20\d{2})(?!\d)/u.exec(lower);
  if (match && MONTH_DAY_NAMES[match[2]]) return { year: Number(match[3]), month: MONTH_DAY_NAMES[match[2]], day: Number(match[1]) };
  match = /(?<!\p{L})(\p{L}{3,9})\.?\s+(\d{1,2}),?\s+(20\d{2})(?!\d)/u.exec(lower);
  if (match && MONTH_DAY_NAMES[match[1]]) return { year: Number(match[3]), month: MONTH_DAY_NAMES[match[1]], day: Number(match[2]) };
  return null;
}

/** A month range as a period: January–September is nine months, July–September a quarter. */
function periodFromMonths(from, to, year) {
  if (from === 1 && to === 3) return { type: "Q", n: 1, year };
  if (from === 1 && to === 6) return { type: "H", n: 1, year };
  if (from === 1 && to === 9) return { type: "9M", n: 0, year };
  if (from === 1 && to === 12) return { type: "FY", n: 0, year };
  if (from === 7 && to === 12) return { type: "H", n: 2, year };
  if (to - from === 2 && to % 3 === 0) return { type: "Q", n: to / 3, year };
  return null;
}

/**
 * "Q3 2026", "2026 Q3", "H1 2026", "9M 2026", "FY 2025/26", "2025",
 * "January–September 2026", "7–9/2026" or a balance-sheet date such as
 * "30 Sep 2026" → { type: Q | H | 9M | FY | D, n, year, month?, day? }; null
 * when the label is not a period these rules know.
 */
export function parsePeriod(label) {
  const text = String(label ?? "").trim();
  const date = pointInTime(text);
  if (date) return { type: "D", n: 0, year: date.year, month: date.month, day: date.day };
  const slashed = /(?<!\d)(\d{1,2})\s*[-–—]\s*(\d{1,2})\s*\/\s*(20\d{2})(?!\d)/.exec(text);
  if (slashed) return periodFromMonths(Number(slashed[1]), Number(slashed[2]), Number(slashed[3]));
  const year = (() => {
    const split = /\b(20\d{2})\s*\/\s*(\d{2,4})\b/.exec(text);
    if (split) return split[2].length === 2 ? Number(`20${split[2]}`) : Number(split[2]);
    const plain = /\b(20\d{2})\b/.exec(text);
    return plain ? Number(plain[1]) : null;
  })();
  if (!year) return null;
  const quarter = /\bQ([1-4])\b/i.exec(text);
  if (quarter) return { type: "Q", n: Number(quarter[1]), year };
  const half = /\bH([12])\b/i.exec(text);
  if (half) return { type: "H", n: Number(half[1]), year };
  if (/\b9M\b|\bnine months\b/i.test(text)) return { type: "9M", n: 0, year };
  if (/\b6M\b|\bsix months\b/i.test(text)) return { type: "H", n: 1, year };
  const months = monthRange(text);
  if (months) return periodFromMonths(months.from, months.to, year);
  if (/^(?:FY\s*)?20\d{2}(?:\s*\/\s*\d{2,4})?$/i.test(text) || /\b(?:FY|full[- ]year|financial year|fiscal year|helår|räkenskapsår|tilikausi)\b/i.test(text)) return { type: "FY", n: 0, year };
  return null;
}

/** Whether two periods are the same period a year apart, the only comparison called like for like. */
export function periodsComparable(current, prior) {
  const now = parsePeriod(current);
  const before = parsePeriod(prior);
  if (!now || !before) return { comparable: false, reason: "the periods could not be read" };
  if (now.type !== before.type) return { comparable: false, reason: "different kinds of period" };
  if (now.n !== before.n) return { comparable: false, reason: "not the same period a year earlier" };
  if (now.type === "D" && (now.month !== before.month || now.day !== before.day)) return { comparable: false, reason: "not the same date a year earlier" };
  if (now.year - before.year !== 1) return { comparable: false, reason: "not the same period a year earlier" };
  return { comparable: true, reason: null };
}

/**
 * Whether a figure's period belongs to the report: its quarter, the year to
 * date that ends with it, or a balance-sheet date of the report's year. A
 * report of unknown period accepts any period.
 */
export function periodMatchesReport(label, report) {
  if (!report?.period || !report.fiscalYear) return true;
  const period = parsePeriod(label);
  if (!period) return false;
  if (period.type === "D") return period.year === report.fiscalYear || period.year === report.fiscalYear - 1;
  if (period.year !== report.fiscalYear) return false;
  const quarter = { Q1: 1, Q2: 2, H1: 2, Q3: 3, Q4: 4, FY: 4 }[report.period];
  if (period.type === "Q") return period.n === quarter;
  if (period.type === "H") return (period.n === 1 && quarter === 2) || (period.n === 2 && quarter === 4);
  if (period.type === "9M") return quarter === 3;
  if (period.type === "FY") return quarter === 4;
  return false;
}

// --- Pages ---------------------------------------------------------------------------------

// Comments, what a reader never sees, and tags. What is never closed goes on to the end of the page.
const MARKUP = /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript)(?![\w-])[\s\S]*?(?:<\/\1(?![\w-])[^<>]*>|$)|<(\/?)([a-z][a-z0-9]*)(?![a-z0-9])[^<>]*>|<[!?][^<>]*>/gi;
const LINE_TAGS = new Set(["p", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "table"]);

/**
 * A page's readable text: no scripts, styles or tags, entities decoded. Each paragraph, list item and table row is a
 * line of its own, so that a figure stays with its name.
 */
export function pageText(html) {
  let inRow = false;
  const text = String(html ?? "")
    .replace(/<pre(?![\w-])[\s\S]*?(?:<\/pre|$)/gi, (lines) => lines.replaceAll("\n", "<br>"))
    .replace(/\s+/g, " ")
    .replace(MARKUP, (markup, unseen, end, name) => {
      const tag = name?.toLowerCase();
      if (tag === "tr" || tag === "table") inRow = tag === "tr" && !end;
      // Paragraphs and line breaks inside a row belong to its cells.
      return tag === "tr" || (LINE_TAGS.has(tag) && !inRow) ? "\n" : " ";
    });
  // A soft hyphen or a zero-width space inside a word is no part of it.
  return decodeEntities(text).normalize("NFC").replace(/[\u00ad\u200b-\u200d\ufeff]/g, "").replace(/[^\S\n]+/g, " ").replace(/ ?\n[\n ]*/g, "\n").trim();
}

const numberKey = (value) => String(Math.round(Math.abs(value) * 1e6));

function readNumber(part) {
  const text = part.replace(/[.,]+$/, "");
  if (!/\d/.test(text)) return [];
  const commas = (text.match(/,/g) ?? []).length;
  const dots = (text.match(/\./g) ?? []).length;
  if (commas > 0 && dots > 0) {
    const decimal = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
    const other = decimal === "," ? /\./g : /,/g;
    return [Number(text.replace(other, "").replace(decimal, "."))];
  }
  const separator = commas > 0 ? "," : dots > 0 ? "." : null;
  if (!separator) return [Number(text)];
  const count = separator === "," ? commas : dots;
  if (count > 1) return [Number(text.replaceAll(separator, ""))];
  const after = text.length - text.indexOf(separator) - 1;
  const asDecimal = Number(text.replace(separator, "."));
  // "1,234" or "1.234" is a thousand and some, or one and a fraction: both readings are kept.
  return after === 3 ? [Number(text.replace(separator, "")), asDecimal] : [asDecimal];
}

/**
 * The numbers in a text and where they stand: "1 234,5", "1,234.5", "12.0%" and "−56" all count. What can be read in
 * two ways is read in both: a separator, and a space, which may also part two numbers of a table ("1 005 609").
 */
function* numbersOf(text) {
  for (const { 0: match, 1: before, 2: minus, 3: digits, index } of text.matchAll(/(^|[\s(:;/])?([-−–])?(\d(?:[\d.,]|[^\S\n](?=\d{3}(?!\d)))*)/g)) {
    const parts = digits.replace(/[.,]+$/, "").split(/\s/);
    let start = index + match.length - digits.length;
    for (const [first, { length }] of parts.entries()) {
      let end = start;
      for (let last = first; last < Math.min(parts.length, first + 5); last += 1) {
        // Only a number of one to three digits goes on after a space, and only until its decimals.
        if (last > first && !(/^[1-9]\d{0,2}$/.test(parts[first]) && /^\d+$/.test(parts[last - 1]))) break;
        end += parts[last].length + (last > first ? 1 : 0);
        for (const value of readNumber(parts.slice(first, last + 1).join(""))) yield { value, isNegative: first === 0 && Boolean(minus) && before !== undefined, start, end };
      }
      start += length + 1;
    }
  }
}

/** Every number a page shows, by magnitude, with what the page says it is each time (`unitOf`). */
export function pageNumbers(text) {
  const page = String(text ?? "");
  const numbers = new Map();
  for (const number of numbersOf(page)) {
    const key = numberKey(number.value);
    if (!numbers.has(key)) numbers.set(key, new Set());
    numbers.get(key).add(unitOf(number, page));
  }
  return numbers;
}

/** Whether a page shows a number, and as the same thing when both say what it is. */
export function numberOnPage(value, numbers, unit = null) {
  const units = numbers.get(numberKey(value));
  return Boolean(units) && (unit === null || units.has(null) || units.has(unit));
}

export const DATE_MONTHS = {
  en: ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"],
  sv: ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"],
  fi: ["tammikuuta", "helmikuuta", "maaliskuuta", "huhtikuuta", "toukokuuta", "kesäkuuta", "heinäkuuta", "elokuuta", "syyskuuta", "lokakuuta", "marraskuuta", "joulukuuta"],
};

/** Whether a page states a date (YYYY-MM-DD) in one of the ways English, Swedish and Finnish releases write it. */
export function dateOnPage(date, text) {
  const [year, month, day] = date.split("-").map(Number);
  const page = ` ${String(text ?? "").toLowerCase().replace(/\s+/g, " ")} `;
  const names = [...new Set(Object.values(DATE_MONTHS).map((list) => list[month - 1]))];
  const forms = [
    date,
    `${day}.${month}.${year}`,
    `${String(day).padStart(2, "0")}.${String(month).padStart(2, "0")}.${year}`,
    ...names.flatMap((name) => [` ${day} ${name}`, ` ${day}. ${name}`, `${name} ${day},`, `${name} ${day} `, `${name.slice(0, 3)} ${day},`, ` ${day} ${name.slice(0, 3)} `]),
  ];
  return forms.some((form) => page.includes(form));
}

// --- A figure beside its name ------------------------------------------------------------------

const CURRENCY = "(?:sek|eur|nok|dkk|usd|gbp|kr|€|\\$)";
const MONTHS = Object.values(DATE_MONTHS).flat();
const SCALE_WORDS = {
  billions: "bn(?!\\p{L})|billion|miljard|md(?:r|kr|sek)(?!\\p{L})|mrd",
  millions: `m(?:n|${CURRENCY})?(?!\\p{L})|million|miljon|miljoon|(?:milj|mill|mio)(?!\\p{L})`,
  thousands: `[tk]${CURRENCY}(?!\\p{L})|thousand|tusen|tuha`,
};
/** What a number is, by what stands right after it, past a second figure in parentheses. The first that fits counts. */
const UNITS_AFTER = Object.entries({
  "percentage points": "p\\.? ?[ep]\\.?(?!\\p{L})|%-?(?:enhet|yks)|procentenhet|percentage point|prosenttiyks",
  percent: "%|procent|per ?cent|prosent",
  "a length of time": "månad|months?(?!\\p{L})|kuukau|kk(?!\\p{L})|veck|weeks?(?!\\p{L})|viikko|dag(?:ar)?(?!\\p{L})|days?(?!\\p{L})|päiv|år(?!\\p{L}| 20\\d\\d)|years?(?!\\p{L})|vuo[dt]|kvartal|quarters?(?!\\p{L})|neljännes",
  "a date": `(?:${MONTHS.join("|")}|${MONTHS.map((name) => `${name.slice(0, 3)}(?!\\p{L})`).join("|")})`,
  ...Object.fromEntries(Object.entries(SCALE_WORDS).map(([scale, words]) => [scale, `(?:${CURRENCY} ?)?(?:${words})`])),
  units: `${CURRENCY}(?!\\p{L})|kron|euro`,
}).map(([unit, words]) => [unit, new RegExp(`^(?: ?\\([^()]{1,20}\\)|\\))?\\.? ?(?:${words})`, "iu")]);
/** … or, for amounts, right before it: "MSEK 1,234". */
const UNITS_BEFORE = Object.entries({
  billions: `${CURRENCY} ?bn`,
  millions: `m${CURRENCY}|${CURRENCY} ?(?:m|mn|million|mio\\.?)`,
  thousands: `[tk]${CURRENCY}|${CURRENCY} ?(?:k|thousand)`,
  units: CURRENCY,
}).map(([unit, words]) => [unit, new RegExp(`(?<!\\p{L})(?:${words}) ?[-−–]?$`, "iu")]);

// A year after a month or a quarter, or beside another one, as in a table's head: "2026 2025".
const YEAR = "(?:19|20)\\d\\d";
const YEAR_AFTER = new RegExp(`(?<!\\p{L})(?:${MONTHS.join("|")}|[qh]\\d|(?<!\\d)${YEAR}) $`, "iu");
const YEAR_BEFORE = new RegExp(`^ ${YEAR}(?![\\d.,]|\\s\\d{3}(?!\\d))`);

/** What a text says a number in it is: "percent", "millions", "a length of time" and so on, or null when it doesn't. */
function unitOf({ start, end }, text) {
  const after = text.slice(end, end + 50);
  const before = text.slice(Math.max(0, start - 16), start);
  if (/^(?:19|20)\d\d$/.test(text.slice(start, end)) && (YEAR_AFTER.test(before) || YEAR_BEFORE.test(after))) return "a date";
  return (UNITS_AFTER.find(([, words]) => words.test(after)) ?? UNITS_BEFORE.find(([, words]) => words.test(before)))?.[0] ?? null;
}

/** "1 000 EUR" at the head of a table. */
const THOUSANDS = `(?<!\\d[ .,]?)1[ .,]?000 ?${CURRENCY}|${CURRENCY} ?1[ .,]?000(?![ .,]?\\d)`;
const SCALES_NAMED = Object.entries(SCALE_WORDS).map(([scale, words]) => [scale, new RegExp(`(?<!\\p{L})(?:${words})${scale === "thousands" ? `|${THOUSANDS}` : ""}`, "iu")]);
const SCALED_CURRENCY = new RegExp(`${THOUSANDS}|(?:${CURRENCY} ?)?(?<!\\p{L})(?:${Object.values(SCALE_WORDS).join("|")})\\p{L}*(?: (?:${CURRENCY}|kronor|euro))?`, "giu");
const BARE_CURRENCY = new RegExp(`(?<!\\p{L})(?:${CURRENCY}|kronor|euroa?)(?!\\p{L})`, "iu");
/** The scales a text names, anywhere in it: "units" for a currency that has none. */
const scalesIn = (text) => [...SCALES_NAMED.filter(([, words]) => words.test(text)).map(([scale]) => scale), ...(BARE_CURRENCY.test(text.replace(SCALED_CURRENCY, " ")) ? ["units"] : [])];

const CURRENCY_NAMES = { SEK: "sek|kr|kronor", NOK: "nok|kr|kroner", DKK: "dkk|kr|kroner", ISK: "isk|kr", EUR: "eur|euros?|euroa|€", USD: "usd|dollars?|\\$", GBP: "gbp|pounds?|£" };
const currencyWords = (code) => `(?:[mtk]|md)?(?:${CURRENCY_NAMES[code] ?? code})`;
const CURRENCIES_NAMED = CURRENCIES.map((code) => ({
  code,
  anywhere: new RegExp(`(?<!\\p{L})${currencyWords(code)}(?: ?(?:m|mn|bn|k))?(?!\\p{L})`, "iu"),
  before: new RegExp(`(?<!\\p{L})${currencyWords(code)} ?(?:m|mn|bn|k|million|billion|thousand|mio\\.?)? ?[-−–]?$`, "iu"),
  after: new RegExp(`^(?: ?\\([^()]{1,20}\\)|\\))?\\.? ?(?:(?:${Object.values(SCALE_WORDS).join("|")})\\p{L}*\\.? )?${currencyWords(code)}(?!\\p{L})`, "iu"),
}));
const currenciesIn = (text) => CURRENCIES_NAMED.filter(({ anywhere }) => anywhere.test(text)).map(({ code }) => code);
/** The currencies right beside a number. Where one stands on each side of it, either may be its own. */
const currenciesAt = ({ start, end }, text) => CURRENCIES_NAMED.filter(({ before, after }) => before.test(text.slice(Math.max(0, start - 16), start)) || after.test(text.slice(end, end + 50))).map(({ code }) => code);

/** The words that make a figure an adjusted one: in its name, before it with nothing between, or right after it. */
const ADJUSTED_WORDS = "justera|adjusted|underliggande|underlying|comparable|oikais|vertailukelpoi(?!suu)|(?:exkl\\p{L}*\\.?|excluding|excl\\.?|före|before|ilman) (?:\\p{L}+ ){0,2}(?:jämförelsestörande|comparab|vertailukelpoisuu)";
const [ADJUSTED, ADJUSTED_BEFORE, ADJUSTED_AFTER] = [`(?:${ADJUSTED_WORDS})`, `(?:${ADJUSTED_WORDS})[^\\d.,:;()]*$`, `^[ ,(-]{0,3}(?:${ADJUSTED_WORDS})`].map((words) => new RegExp(words, "iu"));
const ORGANIC = /organi|orgaani/iu;
// A full stop, unless it only shortens a word: "approx. SEK 1,234.5 million".
const SENTENCE_END = /(?<=[\p{L}\d)%][.!?])(?<!(?<!\p{L})(?:approx|appr|ca|incl|excl|inkl|exkl|resp|milj|mill|mio|[Nn]o|nr)\.) (?=\p{Lu})/u;
/** How far from its name a figure can stand, in characters: a table row has the figures of several periods. */
const REACH = { before: 60, after: 200 };
/** Where a table's head and its title are looked for: the nearest short lines above a row without a figure, and how far up. */
const HEADS = { lines: 3, within: 60, length: 300 };
const NO_FIGURE = /(?:19|20)\d\d(?:[/-]\d\d(?!\d))?|\d{1,2}-\d{1,2}\/(?=20\d\d)|(?<!\p{L})(?:q|h|kv|not|note) ?\d(?!\d)/giu;
/** No real page names one figure more often than this. */
const MOST_NAMED = 1000;
/** Words that name no figure: a unit or a period. */
const NAMELESS = new RegExp(`^(?:[mtk]?${CURRENCY}|kronor|euroa?|mn|bn|mdr|milj|miljon(?:er)?|miljard(?:er)?|(?:m|b)illions?|thousands?|tusen(?:tal)?|procent|per ?cent|cent|per|prosent.*|första|andra|tredje|fjärde|first|second|third|fourth|kvartal.*|quarter|neljännes.*|half|halvår.*|full|year|helår.*|months?|månad.*|period.*|${MONTHS.join("|")})$`, "iu");

const wordsOf = (name) => name.normalize("NFC").match(/\p{L}+|\p{N}+/gu) ?? [];

/**
 * The numbers beside a figure's name on a page, in the same sentence or table row and near it: those after it, or
 * those before it when none comes after. Null when the page doesn't have the name.
 */
export function numbersBeside(label, text) {
  // A long word may have another ending: "nettoomsättning", "Nettoomsättningen".
  const words = wordsOf(label).map((word) => (word.length < 5 ? word : `${word}\\p{L}{0,3}`));
  const name = new RegExp(`(?<![\\p{L}\\p{N}])${words.join("[^\\p{L}\\p{N}]*")}(?![\\p{L}\\p{N}])`, "giu");
  let numbers = null;
  let count = 0;
  for (const [row, line] of String(text ?? "").split("\n").entries()) {
    if (line.search(name) < 0) continue;
    for (const sentence of line.split(SENTENCE_END)) {
      const places = [...sentence.matchAll(name)].map(({ 0: found, index }) => {
        const end = index + found.length;
        const next = sentence.slice(end, end + 60);
        const isAdjusted = ADJUSTED.test(found) || ADJUSTED_BEFORE.test(sentence.slice(Math.max(0, index - 40), index)) || ADJUSTED_AFTER.test(next);
        // "Liikevoitto-% 8,9": the name itself says it.
        return { start: index, end, isAdjusted, isPercent: /^[ ,(-]{0,3}(?:%|procent)/i.test(next) };
      });
      // "EBIT 610, justerat EBIT 649" says which is which. "Adjusted EBITA was 120, a margin of 12%" may mean both.
      const mayBeAdjusted = places.length > 0 && !places.some(({ isAdjusted }) => isAdjusted) && ADJUSTED.test(sentence);
      for (const [index, place] of places.entries()) {
        numbers ??= [];
        if ((count += 1) > MOST_NAMED) return numbers;
        const from = Math.max(0, place.start - REACH.before);
        const to = place.end + REACH.after;
        const blank = (cut) => " ".repeat(cut.length);
        // What the reach cuts in two is no number.
        const near = sentence.slice(from, to).replace(from > 0 ? /^[\d.,\s]+/ : /^$/, blank).replace(to < sentence.length ? /[\d.,\s]+$/ : /^$/, blank);
        const around = [...numbersOf(near)].map((number) => ({ ...number, start: from + number.start, end: from + number.end }));
        const after = around.filter(({ start }) => start >= place.end);
        // Each name has its own, up to the next one.
        const own = after.filter(({ start }) => start < (places[index + 1]?.start ?? Infinity));
        for (const number of [own, after].find((list) => list.length > 0) ?? around.filter(({ start }) => start < place.start)) {
          numbers.push({ ...number, row, sentence, isPercent: place.isPercent, isAdjusted: place.isAdjusted || (mayBeAdjusted ? null : false) });
        }
      }
    }
  }
  return numbers;
}

/** What stands above a row without a figure of its own: its table's head and title, the nearest first. */
function headsOf(row, lines) {
  const heads = [];
  for (let line = row - 1; line >= 0 && line >= row - HEADS.within && heads.length < HEADS.lines; line -= 1) {
    if (lines[line].length <= HEADS.length && /\p{L}/u.test(lines[line]) && !/\d/.test(lines[line].replace(NO_FIGURE, ""))) heads.push(lines[line]);
  }
  return heads;
}

/**
 * What a page says of a number beside a name: its unit, and its scale, currency and basis, each from right beside it, else
 * from its sentence or row, else from its table's head, and for the first two else from anywhere on the page (null).
 */
function saidOf(number, { lines, scalesOf, currenciesOf }) {
  const { sentence } = number;
  const unit = unitOf(number, sentence) ?? (number.isPercent ? "percent" : null);
  const heads = headsOf(number.row, lines);
  const ownCurrencies = currenciesAt(number, sentence);
  const nearest = (read) => [sentence, ...heads, null].map(read).find((list) => list.length > 0) ?? [];
  const isScale = unit !== null && Object.hasOwn(SCALES, unit);
  return {
    unit: !isScale ? unit : ownCurrencies.length > 0 ? "an amount" : "a number",
    // An amount with only a currency beside it can have its scale in its own sentence: "from SEK 1,143 to SEK 1,234 million".
    scales: unit === "units" ? [...new Set([unit, ...scalesOf(sentence)])] : isScale ? [unit] : nearest(scalesOf),
    currencies: ownCurrencies.length > 0 ? ownCurrencies : nearest(currenciesOf),
    isAdjusted: number.isAdjusted === false && heads.some((head) => ADJUSTED.test(head)) ? null : number.isAdjusted,
    isOrganic: [sentence, ...heads].some((place) => ORGANIC.test(place)),
  };
}

// --- Figures --------------------------------------------------------------------------------

function hostOf(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === "https:" ? parsed.host : null;
  } catch {
    return null;
  }
}

/** A link as it is compared: https only, canonical (no tracking, fragment or trailing slash). */
export const sourceKey = (url) => (hostOf(url) ? canonicalUrl(url) : null);

/**
 * The pages an analysis may read and cite: exactly the official pages and
 * documents of the event, and of related releases such as the previous
 * report, that the brief lists. News and talk about them never count.
 */
export function analysisSources(event, related = []) {
  const urls = [];
  for (const item of [event, ...related]) {
    if (!isOfficial(item)) continue;
    for (const source of item.sources ?? []) {
      if (source.role === "coverage") continue;
      for (const link of [source.url, ...(source.documents ?? [])]) {
        if (hostOf(link) && !urls.some((url) => sourceKey(url) === sourceKey(link))) urls.push(link);
      }
    }
  }
  return urls.map((url) => ({ url, checkable: !UNREADABLE_HOSTS.includes(hostOf(url)) && !/\.pdf(?:$|[?#])/i.test(url) }));
}

const UNLISTED = "must be one of the official pages or documents the brief lists";

function checkSource(raw, { field, allowedUrls }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { problem: `${field}: must be {url, location}` };
  if (!allowedUrls.includes(sourceKey(raw.url))) return { problem: `${field}.url: ${UNLISTED}` };
  const location = typeof raw.location === "string" ? cleanLine(raw.location, { markup: true }) : "";
  if (!location || location.length > 80 || LINK.test(comparableText(location)) || readsLikeInstructions(location)) return { problem: `${field}.location: say where in it, such as "page 3, income statement" (at most 80 characters)` };
  return { value: { url: String(raw.url), location } };
}

function checkPoint(raw, field) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { problem: `${field}: must be {period, value}` };
  const period = typeof raw.period === "string" ? raw.period.trim() : "";
  if (!period || period.length > 40 || /[<>`|\\]/.test(period) || !parsePeriod(period)) return { problem: `${field}.period: must name the period, such as "Q3 2026", "January–September 2026" or "30 Sep 2026"` };
  if (typeof raw.value !== "number" || !Number.isFinite(raw.value)) return { problem: `${field}.value: must be a number as the source states it` };
  return { value: { period, value: raw.value } };
}

/** The page's own words for a figure: how the helper finds it there. */
function checkLabel(raw) {
  const label = typeof raw === "string" ? cleanLine(raw, { markup: true }) : "";
  const isName = wordsOf(label).some((word) => /\p{L}{2}/u.test(word) && !NAMELESS.test(word));
  if (!isName || label.length > 80 || LINK.test(comparableText(label)) || readsLikeInstructions(label)) return { problem: 'source.label: give the page\'s own words for this figure, exactly as they stand in its sentence or table row, such as "Nettoomsättningen" or "Operating margin" (at most 80 characters; not a unit or a period)' };
  return { value: label };
}

/** One reported figure, checked. Returns { value } or { problem }. */
export function normalizeMetric(raw, { allowedUrls, readUrls, report = null }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { problem: "must be an object" };
  const allowed = ["id", "name", "unit", "basis", "currency", "scale", "current", "prior", "source"];
  const extra = Object.keys(raw).filter((key) => !allowed.includes(key));
  if (extra.length > 0) return { problem: `unknown keys ${extra.join(", ")} (allowed: ${allowed.join(", ")})` };
  if (typeof raw.id !== "string" || !/^[a-z][a-z0-9_]{1,39}$/.test(raw.id)) return { problem: "id: a short snake_case name such as operating_margin" };
  const name = checkAnalysisText(raw.name, { max: 60 });
  if (name.problem) return { problem: `name: ${name.problem}` };
  if (!METRIC_UNITS.includes(raw.unit)) return { problem: `unit: must be ${METRIC_UNITS.join(", ")}` };
  if (!METRIC_BASES.includes(raw.basis)) return { problem: `basis: must be ${METRIC_BASES.join(", ")}; say adjusted whenever the source does` };
  const needsCurrency = raw.unit === "currency" || raw.unit === "per_share";
  if (needsCurrency && !CURRENCIES.includes(raw.currency)) return { problem: `currency: must be ${CURRENCIES.join(", ")} for amounts` };
  if (!needsCurrency && raw.currency !== undefined && raw.currency !== null) return { problem: "currency: only amounts have a currency" };
  const needsScale = raw.unit === "currency" || raw.unit === "count";
  if (needsScale && !SCALES[raw.scale]) return { problem: `scale: must be ${Object.keys(SCALES).join(", ")}, as the source's table states it` };
  if (!needsScale && raw.scale !== undefined && raw.scale !== null) return { problem: "scale: only amounts and counts have a scale" };
  const current = checkPoint(raw.current, "current");
  if (current.problem) return current;
  if (!periodMatchesReport(current.value.period, report)) return { problem: `current.period: must be the report's own period (${report.name ?? periodName(report)}, or the year to date ending with it)` };
  const prior = raw.prior === undefined || raw.prior === null ? { value: null } : checkPoint(raw.prior, "prior");
  if (prior.problem) return prior;
  if (raw.unit === "percent" || raw.unit === "ratio") {
    for (const point of [current.value, prior.value].filter(Boolean)) {
      if (Math.abs(point.value) > 1000) return { problem: `${raw.unit} values above 1000 are not plausible; check the unit` };
    }
  }
  if (!raw.source || typeof raw.source !== "object" || Array.isArray(raw.source)) return { problem: "source: must be {url, label}" };
  if (!allowedUrls.includes(sourceKey(raw.source.url))) return { problem: `source.url: ${UNLISTED}` };
  const label = checkLabel(raw.source.label);
  if (label.problem) return label;
  if (!readUrls.includes(sourceKey(raw.source.url))) return { problem: "source.url: must be one of the sources you list as read" };
  return {
    value: {
      id: raw.id,
      name: name.value,
      unit: raw.unit,
      basis: raw.basis,
      currency: needsCurrency ? raw.currency : null,
      scale: needsScale ? raw.scale : null,
      current: current.value,
      prior: prior.value,
      source: { url: String(raw.source.url), label: label.value },
    },
  };
}

const UNCHECKABLE =
  "the helper couldn't read the cited page (a PDF, or a site that refuses automated reading), so nothing from it can be checked: cite a release page that shows it, or leave it out and say in limitations which figures are only in the report document";

/** The page the helper read for a cited link, or null when it couldn't read it. */
function readPage(pages, url) {
  const page = pages?.get(sourceKey(url));
  return page?.status === "ok" ? page : null;
}

/**
 * Checks a figure against the page it cites, as the helper read it: both
 * values must stand beside the figure's name there, in its unit and scale,
 * and as an adjusted, an organic or a negative one exactly when the figure is
 * given so. A page the helper couldn't read checks nothing, so its figure is
 * refused.
 */
export function checkMetricOnPage(metric, pages) {
  const page = readPage(pages, metric.source.url);
  if (!page) return { problem: `source: ${UNCHECKABLE}` };
  const { label } = metric.source;
  const beside = numbersBeside(label, page.text);
  if (!beside) return { problem: `source.label: “${label}” isn't on the cited page; give the words that page itself has beside the figure, in its own language` };
  // Read once for each text, however many numbers stand in it.
  const once = (read, found = new Map()) => (text) => found.get(text) ?? found.set(text, read(text ?? page.text)).get(text);
  const where = { lines: page.text.split("\n"), scalesOf: once(scalesIn), currenciesOf: once(currenciesIn) };
  const isAmount = metric.unit === "currency" || metric.unit === "per_share";
  for (const [field, point] of [["current", metric.current], ["prior", metric.prior]]) {
    if (!point) continue;
    let shown = beside.filter(({ value }) => numberKey(value) === numberKey(point.value)).slice(0, 50).map((number) => ({ ...number, ...saidOf(number, where) }));
    if (shown.length === 0) return { problem: `${field}.value: ${point.value} isn't beside “${label}” on the cited page, in the same sentence or table row; give it exactly as that page writes it (same scale, such as 1234.5 for "1 234,5"), with the words beside it as the label, cite the page that shows it, or leave the figure out` };
    // Each in turn: what the page says of the number, whether that fits, and what to say when it doesn't for any place.
    for (const [fits, problem] of [
      [
        ({ unit }) => unit === null || (unit === "an amount" ? isAmount : unit === "a number" ? isAmount || metric.unit === "count" : unit === metric.unit),
        ({ unit }) => `${field}.value: beside “${label}” the page gives ${point.value} ${/^an? /.test(unit) ? `as ${unit}` : `in ${unit}`}; give the figure itself, with its own unit and scale`,
      ],
      [
        ({ scales, unit }) => (metric.unit === "currency" ? scales.includes(metric.scale) : metric.unit === "count" ? scales.includes(metric.scale) || (metric.scale === "units" && unit === null) : metric.unit === "per_share" ? unit === null || scales.includes("units") : true),
        ({ scales }) => `scale: the page gives ${point.value} ${scales.length > 0 ? `in ${scales.join(" or ")}` : "without a scale"}, not in ${metric.scale ?? "units"}`,
      ],
      [({ currencies }) => !isAmount || currencies.includes(metric.currency), ({ currencies }) => `currency: the page gives ${point.value} ${currencies.length > 0 ? `in ${currencies.join(" or ")}` : "without a currency"}, not in ${metric.currency}`],
      [
        ({ isAdjusted, isOrganic }) => ({ reported: isAdjusted !== true, adjusted: isAdjusted !== false, organic: isOrganic })[metric.basis] ?? true,
        () => (metric.basis === "reported" ? `basis: the page calls ${point.value} an adjusted figure; say adjusted, or give the reported one` : `basis: the page doesn't call ${point.value} ${metric.basis}; say reported, or other when it is neither, or give the ${metric.basis} one`),
      ],
      [({ isNegative }) => point.value <= 0 || !isNegative, () => `${field}.value: the page shows ${point.value} only as negative; check the sign`],
    ]) {
      const left = shown.filter(fits);
      if (left.length === 0) return { problem: problem(shown[0]) };
      shown = left;
    }
  }
  return { problem: null };
}

/** One decimal, or two for a change that would otherwise look like none: 0.45% to 0.41%. */
const changeDigits = (change) => (change !== 0 && Math.abs(change) < 0.1 ? 2 : 1);
const roundChange = (change) => Math.round(change * 10 ** changeDigits(change)) / 10 ** changeDigits(change);

/**
 * The change a figure shows, worked out here: percentage points for
 * percentages, a percent change for amounts with a positive prior, and no
 * percent when the prior is zero or negative or the sign changes.
 */
export function compareMetric(metric) {
  if (!metric.prior) return { kind: "none", comparable: false, reason: "no prior figure" };
  const { comparable, reason } = periodsComparable(metric.current.period, metric.prior.period);
  const now = metric.current.value;
  const before = metric.prior.value;
  if (metric.unit === "percent") return { kind: "points", change: roundChange(now - before), comparable, reason };
  if (before > 0 && now >= 0) return { kind: "percent", change: roundChange(((now - before) / before) * 100), comparable, reason };
  return { kind: "direction", change: null, from: before, to: now, comparable, reason: reason ?? (before === 0 ? "the prior figure is zero" : "the figure changed sign or was negative") };
}

/** The importance a research turn may give: at most one step from the first sorting, and never critical for news or talk. */
export function refineLevel(triaged, proposed, { official }) {
  const order = IMPORTANCE_LEVELS;
  const from = order.indexOf(triaged);
  const to = order.indexOf(proposed);
  if (from < 0 || to < 0) return triaged;
  const level = order[Math.max(from - 1, Math.min(from + 1, to))];
  return level === "critical" && !official ? "important" : level;
}

// --- The submission ---------------------------------------------------------------------------

/**
 * Checks one analysis submission for an event. `context`: { event, record,
 * sources, pages }: `sources` are the pages the brief listed (from
 * analysisSources), and `pages` maps a cited link's sourceKey to what the
 * helper read there ({status: "ok", text, numbers}, or another status when
 * it couldn't). Returns { ok, analysis } or { ok: false, problems }.
 */
export function validateAnalysis(input, { event, record, sources, pages = new Map() }) {
  const allowedUrls = sources.map((source) => sourceKey(source.url));
  const problems = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, problems: ["the analysis must be a JSON object"] };
  const allowed = ["request", "eventId", "importance", "sourcesRead", "metrics", "guidance", "keyPoints", "thesisImpact", "review", "deadlines", "eligibility", "limitations"];
  const extra = Object.keys(input).filter((key) => !allowed.includes(key));
  if (extra.length > 0) problems.push(`${extra.join(", ")}: unknown keys (allowed: ${allowed.join(", ")})`);

  let importance = null;
  if (!input.importance || typeof input.importance !== "object") problems.push("importance: must be {level, reason}");
  else {
    if (!IMPORTANCE_LEVELS.includes(input.importance.level)) problems.push(`importance.level: must be ${IMPORTANCE_LEVELS.join(", ")}`);
    else if (input.importance.level === "critical" && !isOfficial(event)) problems.push("importance.level: only an official release can be critical");
    const reason = checkAnalysisText(input.importance.reason, { max: LENGTHS.text });
    if (reason.problem) problems.push(`importance.reason: ${reason.problem}`);
    else if (IMPORTANCE_LEVELS.includes(input.importance.level)) importance = { level: input.importance.level, reason: reason.value };
  }

  const sourcesRead = [];
  if (!Array.isArray(input.sourcesRead) || input.sourcesRead.length === 0 || input.sourcesRead.length > LIMITS.sourcesRead) {
    problems.push(`sourcesRead: list the official pages and documents you opened, at most ${LIMITS.sourcesRead}, each {url, read}`);
  } else {
    for (const [index, entry] of input.sourcesRead.entries()) {
      if (!allowedUrls.includes(sourceKey(entry?.url))) problems.push(`sourcesRead[${index}].url: must be one of the official pages or documents the brief lists`);
      else if (typeof entry.read !== "boolean") problems.push(`sourcesRead[${index}].read: true when you could read it, false when you couldn't`);
      else sourcesRead.push({ url: String(entry.url), read: entry.read });
    }
  }
  const readUrls = sourcesRead.filter((entry) => entry.read).map((entry) => sourceKey(entry.url));
  const report = event.type === "report" && event.report ? { ...event.report, name: periodName(event.report, event.publishedAt) } : null;

  const metrics = [];
  if (input.metrics !== undefined) {
    if (!Array.isArray(input.metrics) || input.metrics.length > LIMITS.metrics) problems.push(`metrics: at most ${LIMITS.metrics}`);
    else {
      const ids = new Set();
      for (const [index, raw] of input.metrics.entries()) {
        const metric = normalizeMetric(raw, { allowedUrls, readUrls, report });
        if (metric.problem) {
          problems.push(`metrics[${index}].${metric.problem}`);
          continue;
        }
        if (ids.has(metric.value.id)) {
          problems.push(`metrics[${index}].id: used twice; one figure per metric, from the source you trust for it`);
          continue;
        }
        const checked = checkMetricOnPage(metric.value, pages);
        if (checked.problem) {
          problems.push(`metrics[${index}].${checked.problem}`);
          continue;
        }
        ids.add(metric.value.id);
        metrics.push(metric.value);
      }
    }
  }
  if (Array.isArray(input.metrics) && input.metrics.length > 0 && readUrls.length === 0) problems.push("metrics: no source was read, so there can be no figures; say the release couldn't be read in limitations");

  let guidance = null;
  if (input.guidance !== undefined && input.guidance !== null) {
    const raw = input.guidance;
    if (!GUIDANCE_STATUSES.includes(raw?.status)) problems.push(`guidance.status: must be ${GUIDANCE_STATUSES.join(", ")}`);
    else {
      const text = raw.text === undefined || raw.text === null ? { value: null } : checkAnalysisText(raw.text, { max: LENGTHS.guidance, numbers: true });
      const source = raw.status === "none_given" ? { value: null } : checkSource(raw.source, { field: "guidance.source", allowedUrls });
      if (text.problem) problems.push(`guidance.text: ${text.problem}`);
      if (source.problem) problems.push(source.problem);
      if (!text.problem && !source.problem) {
        // Numbers in quoted guidance must be on the page it cites, like any figure.
        const numbers = numbersIn(text.value ?? "");
        const page = source.value ? readPage(pages, source.value.url) : null;
        const missing = page ? numbers.filter(({ value, unit }) => !numberOnPage(value, page.numbers, unit)).map(({ value }) => value) : [];
        if (numbers.length > 0 && !page) problems.push(`guidance.text: ${UNCHECKABLE.replace("which figures are only in the report document", "that the outlook's numbers couldn't be checked")}; or describe the outlook without numbers`);
        else if (missing.length > 0) problems.push(`guidance.text: ${missing.join(", ")} not on the cited page; quote the guidance as the page states it`);
        else guidance = { status: raw.status, text: text.value, source: source.value };
      }
    }
  }

  const keyPoints = checkTextList(input.keyPoints, { field: "keyPoints", max: LIMITS.keyPoints, itemMax: LENGTHS.text });
  if (keyPoints.problem) problems.push(keyPoints.problem);
  const review = checkTextList(input.review, { field: "review", max: LIMITS.review, itemMax: LENGTHS.review });
  if (review.problem) problems.push(review.problem);
  const limitations = checkTextList(input.limitations, { field: "limitations", max: LIMITS.limitations, itemMax: LENGTHS.text });
  if (limitations.problem) problems.push(limitations.problem);
  if (sourcesRead.length > 0 && readUrls.length === 0 && (limitations.value ?? []).length === 0) problems.push("limitations: say that the release or report could not be read");
  // Words from a page the helper can't check (a PDF, GlobeNewswire) come with a stated limitation.
  const uncheckable = new Set(sources.filter((source) => !source.checkable).map((source) => sourceKey(source.url)));
  const unchecked = readUrls.some((url) => uncheckable.has(url)) || Boolean(guidance?.source && !readPage(pages, guidance.source.url));
  if (unchecked && readUrls.length > 0 && (limitations.value ?? []).length === 0) problems.push("limitations: you used a page the helper can't check (a PDF, or a site that refuses automated reading); say which facts come from it and couldn't be checked");

  // The thesis is the user's: impact only when they stated one, never invented.
  let thesisImpact = null;
  if (record.thesis) {
    const raw = input.thesisImpact;
    if (!raw || typeof raw !== "object") problems.push("thesisImpact: the user has a thesis, so give {outcome, reason, metricIds}");
    else if (!THESIS_OUTCOMES.includes(raw.outcome)) problems.push(`thesisImpact.outcome: must be ${THESIS_OUTCOMES.join(", ")}`);
    else {
      const reason = checkAnalysisText(raw.reason, { max: 300 });
      const metricIds = Array.isArray(raw.metricIds) ? raw.metricIds.filter((id) => typeof id === "string") : [];
      if (reason.problem) problems.push(`thesisImpact.reason: ${reason.problem}`);
      else if (metricIds.some((id) => !metrics.some((metric) => metric.id === id))) problems.push("thesisImpact.metricIds: must name figures in metrics");
      else if (["supports", "weakens", "mixed"].includes(raw.outcome) && metricIds.length === 0 && !guidance) problems.push("thesisImpact: a supported, weakened or mixed thesis needs the figures or guidance it rests on; otherwise say insufficient_evidence");
      else thesisImpact = { outcome: raw.outcome, reason: reason.value, metricIds };
    }
  } else if (input.thesisImpact !== undefined && input.thesisImpact !== null) {
    problems.push("thesisImpact: the user has no thesis for this stock; leave it out rather than assume one");
  }

  const deadlines = [];
  if (input.deadlines !== undefined) {
    if (!Array.isArray(input.deadlines) || input.deadlines.length > LIMITS.deadlines) problems.push(`deadlines: at most ${LIMITS.deadlines}`);
    else {
      for (const [index, raw] of input.deadlines.entries()) {
        const label = checkAnalysisText(raw?.label, { max: 80 });
        const date = typeof raw?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) && Number.isFinite(Date.parse(`${raw.date}T00:00:00Z`)) ? raw.date : null;
        const source = checkSource(raw?.source, { field: `deadlines[${index}].source`, allowedUrls });
        if (label.problem) problems.push(`deadlines[${index}].label: ${label.problem}`);
        else if (!date) problems.push(`deadlines[${index}].date: must be YYYY-MM-DD as the release states it`);
        else if (source.problem) problems.push(source.problem);
        else if (!readPage(pages, source.value.url)) problems.push(`deadlines[${index}].source: the helper couldn't read the cited page, so its date can't be checked; cite a release page that states it, or leave the deadline out and point to the official release`);
        else if (!dateOnPage(date, readPage(pages, source.value.url).text)) problems.push(`deadlines[${index}].date: not stated on the cited page; give only dates the release itself gives`);
        else deadlines.push({ label: label.value, date, source: source.value });
      }
    }
  }
  let eligibility = null;
  if (input.eligibility !== undefined && input.eligibility !== null) {
    const text = checkAnalysisText(input.eligibility, { max: 240 });
    if (text.problem) problems.push(`eligibility: ${text.problem}`);
    else eligibility = text.value;
  }

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    analysis: {
      importance,
      sourcesRead,
      metrics: metrics.map((metric) => ({ ...metric, comparison: compareMetric(metric) })),
      guidance,
      keyPoints: keyPoints.value,
      thesisImpact,
      review: review.value,
      deadlines,
      eligibility,
      limitations: limitations.value,
    },
  };
}

/** The numbers in a line of text, such as guidance: "growth of 5–7 percent" → 5, and 7 in percent. Years and period labels are left out. */
function numbersIn(text) {
  const line = String(text).replace(NOT_FIGURES, " ");
  return [...line.matchAll(/\d+(?:[.,]\d+)?/g)].map(({ 0: number, index }) => ({ value: Number(number.replace(",", ".")), unit: unitOf({ start: index, end: index + number.length }, line) }));
}

// --- Text -------------------------------------------------------------------------------------

const SCALE_SUFFIX = { units: "", thousands: "k", millions: "m", billions: "bn" };

/** A number with spaces between thousands, as Swedish and Finnish readers expect, and a true minus sign. */
export function formatNumber(value, { digits } = {}) {
  const decimals = String(Math.abs(value)).split(".")[1]?.length ?? 0;
  const fixed = digits ?? Math.min(3, decimals);
  const [whole, fraction] = Math.abs(value).toFixed(fixed).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${value < 0 ? "−" : ""}${grouped}${fraction ? `.${fraction}` : ""}`;
}

function formatValue(metric, value) {
  if (metric.unit === "percent") return `${formatNumber(value)}%`;
  if (metric.unit === "ratio") return `${formatNumber(value)}x`;
  if (metric.unit === "per_share") return `${metric.currency} ${formatNumber(value)}`;
  if (metric.unit === "count") return `${formatNumber(value)}${SCALE_SUFFIX[metric.scale]}`;
  return `${metric.currency} ${formatNumber(value)}${SCALE_SUFFIX[metric.scale]}`;
}

/** The basis worth saying: adjusted or organic, unless the figure's name already says it. Reported and other add nothing for the reader. */
function basisTag(metric) {
  if (metric.basis !== "adjusted" && metric.basis !== "organic") return "";
  return new RegExp(`\\b${metric.basis}\\b`, "i").test(metric.name) ? "" : ` (${metric.basis})`;
}

/** "Net sales, Q3 2026: SEK 1 234.5m (Q3 2025: SEK 1 100m), +12.2%" or "Operating margin, Q3 2026: 12% (Q3 2025: 16%), −4.0 percentage points". */
export function metricLine(metric) {
  const base = `${metric.name}${basisTag(metric)}, ${metric.current.period}: ${formatValue(metric, metric.current.value)}`;
  if (!metric.prior) return base;
  const prior = ` (${metric.prior.period}: ${formatValue(metric, metric.prior.value)})`;
  const comparison = metric.comparison ?? compareMetric(metric);
  const signed = (change) => `${change > 0 ? "+" : change < 0 ? "−" : "±"}${formatNumber(Math.abs(change), { digits: changeDigits(change) })}`;
  let change = "";
  if (comparison.kind === "points") change = `, ${signed(comparison.change)} percentage points`;
  else if (comparison.kind === "percent") change = `, ${signed(comparison.change)}%`;
  else if (comparison.kind === "direction") change = comparison.to > comparison.from ? ", up" : comparison.to < comparison.from ? ", down" : ", unchanged";
  const like = comparison.comparable ? "" : ` (${comparison.reason ?? "not like for like"})`;
  return `${base}${prior}${change}${like}`;
}

export const THESIS_TEXT = Object.freeze({
  supports: "Supports it",
  weakens: "Weakens it",
  mixed: "Mixed",
  no_meaningful_change: "No meaningful change",
  insufficient_evidence: "Not enough evidence yet",
});

export const GUIDANCE_TEXT = Object.freeze({
  maintained: "maintained",
  raised: "raised",
  lowered: "lowered",
  introduced: "introduced",
  withdrawn: "withdrawn",
  none_given: "none given",
  unclear: "unclear from the release",
});
