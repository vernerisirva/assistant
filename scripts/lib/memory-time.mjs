/**
 * When a memory begins and is over. An entry may name the last day it holds
 * (`until`, a date in the user's time zone; null holds until the user says
 * otherwise). After that day nothing that uses memory sees it any more. It
 * stays in the store, and in memory management, until the user deletes it.
 * One that starts later names its first day (`from`).
 *
 * The assistant works the dates out, because it understands "while I'm at my
 * parents'". The store reads the text for words that name an end, a single week
 * or a date, in English, Swedish and Finnish, and asks for the day when none
 * came with them (`readsAsTemporary`, `readsAsLater`).
 */
import { word } from "./plan-words.mjs";
import { localDateInTimeZone } from "./routine-skips.mjs";
import { MONTHS as MONTH_NAMES, shortWeekday } from "./weekly-plan-dates.mjs";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Today, as the user's calendar has it. */
export const memoryDay = (now = new Date()) => localDateInTimeZone(now);

/** The day an entry was saved or last changed, or null when that isn't known. */
export const savedOn = ({ updatedAt }) => (Number.isNaN(Date.parse(updatedAt ?? "")) ? null : memoryDay(updatedAt));

/**
 * The last day a writer gave: a date, null for one that has no end, undefined when they gave none.
 * @throws for what isn't a date, or a day that has passed
 */
export function readUntil(until, today) {
  const last = readDate(until, 'until is the last day this holds, as YYYY-MM-DD, or "none" when it has no end.');
  if (last && last < today) throw new Error(`${last} has passed, so there is nothing left to remember. Work the last day out from today, ${today}.`);
  return last;
}

/**
 * The first day a writer gave when it is still to come: a date, null for one that holds already, undefined when they gave none.
 * @throws for what isn't a date, or a day after the last one
 */
export function readFrom(from, today, until) {
  const first = readDate(from, 'from is the first day this holds, as YYYY-MM-DD, or "none" when it holds already.');
  if (first && until && first > until) throw new Error(`This can't begin on ${first} and be over after ${until}.`);
  return first && first <= today ? null : first;
}

function readDate(given, help) {
  if (given === undefined) return undefined;
  const text = String(given ?? "none").trim().toLowerCase();
  if (["", "none", "null"].includes(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  if (!ISO_DATE.test(text) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) throw new Error(help);
  return text;
}

/** The first day an entry holds, or null when it always did. */
export const firstDay = (entry) => (typeof entry.from === "string" && ISO_DATE.test(entry.from) ? entry.from : null);

/** The last day an entry holds, or null when it has none. */
export function lastDay(entry) {
  if (entry.until !== undefined) return typeof entry.until === "string" && ISO_DATE.test(entry.until) ? entry.until : null;
  return entry.playbook ? null : lastDayInText(entry);
}

/** Whether an entry is over on a day: the day after its last one, and later. */
export const isOver = (entry, day) => (lastDay(entry) ?? day) < day;

/** "Tue 5 Jan 2027" */
export const longDay = (date) => `${shortWeekday(date)} ${Number(date.slice(8))} ${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

/** What a prompt says about the time of an entry, as the store hands it out: when it counts, or how old it is when it lasts. */
export function timeNote({ from, until, pausedUntil, updatedAt }) {
  const saved = until ? null : savedOn({ updatedAt });
  return [from && `from ${from}`, until && `until ${until}`, saved && `saved ${saved}`, pausedUntil && `paused until ${pausedUntil}`].filter(Boolean).join(", ") || null;
}

/** How to read several memories side by side, for whoever has them in front of them. */
export const WHICH_COUNTS = "Where two of these disagree, one with a last day counts while it holds, and otherwise the one saved last.";

/**
 * An entry stored before entries had an end: over after the date in its text when it was written ahead of that date, as an
 * appointment is. A date it was written on, or after, is a record of what happened, and stays.
 */
function lastDayInText({ value, createdAt }) {
  const last = [...String(value).matchAll(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g)].map(([date]) => date).sort().at(-1);
  return last && createdAt && last > memoryDay(createdAt) && !GOES_ON.test(plainly(value)) ? last : null;
}

// Both sides without their dots and rings: many people write "talla viikolla" on a phone.
const plainly = (text) => text.normalize("NFD").replace(/\p{M}/gu, "");
const anyOf = (...lists) => word(plainly(lists.flat().join("|")));

const DAYS = {
  en: "(?:mon|tues|wednes|thurs|fri|satur|sun)day",
  sv: "(?:mån|tis|ons|tors|fre|lör|sön)dag",
  fi: "(?:maanantai|tiistai|keskiviikko|torstai|perjantai|lauantai|sunnuntai)",
};
const MONTHS = {
  en: "(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)",
  sv: "(?:januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december|jan|feb|apr|aug|sept?|okt|nov|dec)",
  fi: "(?:tammi|helmi|maalis|huhti|touko|kesä|heinä|elo|syys|loka|marras|joulu)kuu",
};
const SEASONS = {
  en: "(?:spring|summer|autumn|fall|winter|christmas|xmas|easter|midsummer|new year(?:['’]?s(?: (?:eve|day))?)?|the holidays)",
  sv: "(?:vår|sommar|höst|vinter|jul|nyår|påsk|midsommar|sportlov|höstlov|semester)(?:en|n|et|s|s?afton|dagen|helgen)?",
  fi: "(?:kevää|kesä|syksy|talve|joulu|uudenvuode|pääsiäise|juhannukse|vapu|hiihtoloma|syysloma|loma)",
};
const COUNT = {
  en: "(?:an?|one|two|three|four|five|six|seven|eight|ten|\\d+|(?:a )?few|(?:a )?couple(?: of)?|several)",
  sv: "(?:en|ett|två|tre|fyra|fem|sex|sju|åtta|tio|\\d+|några|ett par|par)",
  fi: "(?:yhden|kahden|kolmen|neljän|viiden|kuuden|seitsemän|kahdeksan|kymmenen|\\d+|parin|muutaman)",
};

// A last day is named, or the time it is said of is a short one: over by itself, whatever else the text says.
const ENDS = anyOf(
  [
    `(?:until|till?|'til)(?! (?:i(?:['’]ll)? (?:say|tell|change|decide)|further notice|now(?!\\p{L})|then(?!\\p{L})|(?:about |around )?\\d{1,2}(?:[:.]\\d\\d)?(?: ?(?:am|pm|o['’]clock))?(?! ?(?:st|nd|rd|th|${MONTHS.en}|[./]\\d))|noon|midnight|late|lunch|dinner|bedtime|the last|done|ready))`,
    `(?:through|thru|up to|by|before) (?:the end of|the \\d{1,2}(?:st|nd|rd|th)|(?:next|this) \\p{L}+|${DAYS.en}(?!s)|\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTHS.en}|${MONTHS.en}(?: \\d{1,2})?|${SEASONS.en})`,
    `(?<!(?:from|starting|beginning|as of|since|after|every) )(?:this|next|(?:the )?(?:coming|upcoming|following)) (?:(?:coming|whole|entire|\\d+|two|three|few|couple of) )*(?:week|weekend|month|year|evening|morning|afternoon|night|trip|time|semester|term|season|${DAYS.en}|${MONTHS.en}|${SEASONS.en})s?`,
    "today|tonight|tomorrow|for (?:now|the moment|the time being|once)|at the moment|right now|currently|temporar\\p{L}*|just this once|one[- ]off|in the meantime|while (?:i|we|he|she|they|my|our)|for (?:as|so) long as",
    `(?:for|in|over|within|during)(?: (?:the|about|around|another|at least|only|just|next|coming|first|past))* ${COUNT.en} (?:days?|nights?|weeks?|weekends?|months?)|(?:during|on) (?:my|our|the|this|a) (?:\\p{L}+ )?(?:trip|holidays?|vacation|leave|visit|stay|exam\\p{L}*|project)|(?:the )?rest of (?:the|this|next) (?:week|month|year|${SEASONS.en})|expires?|ends (?:on|in|at)`,
  ],
  [
    `tills(?! ?vidare| (?:jag|vi) (?:säger|ber|ändrar))|till och med|t\\.? ?o\\.? ?m\\.?|fram (?:till|tills)(?! (?:kl|klockan|\\d{1,2}(?:[:.]\\d\\d)?(?! ?(?:/|${MONTHS.sv}))))|(?<!${MONTHS.sv} )till (?:den \\d|slutet|början|mitten|\\d{1,2}(?::?[ea])? ${MONTHS.sv}|\\d{1,2}/\\d|${MONTHS.sv}|${SEASONS.sv}|${DAYS.sv}(?!ar))`,
    `(?:senast|före|innan) (?:den \\d|\\d{1,2}(?:/\\d|:[ea]| ${MONTHS.sv})|${DAYS.sv}|${MONTHS.sv}|${SEASONS.sv}|nästa|helgen)`,
    `(?<!(?:från|med|fr\\.?o\\.?m\\.?|efter|start) )(?:den här|det här|denna|detta|nästa|nästkommande|kommande|innevarande) (?:\\p{L}*(?:vecka|veckan|helg|helgen|månad|månaden|år|året|gång|gången|dag|dagen|kväll|kvällen|period|perioden|resa|resan|termin|terminen|omgång\\p{L}*)|${MONTHS.sv}|${SEASONS.sv})`,
    `i ?dag|i ?morgon|i ?kväll|i ?natt|i ?övermorgon|(?<!(?:gånger|gång|ggr|pass|dagar|dag|timmar|\\d) )i veckan|i (?:helgen|år|vår|somras?|sommar|höst|vinter|jul|påsk)|just nu|för (?:tillfället|närvarande|stunden)|tillfällig\\p{L}*|bara nu|under tiden|medan|så länge(?! det går)`,
    `(?:i|under|om|på|inom)(?: (?:ungefär|cirka|bara|minst|ytterligare|de|den|närmaste|kommande|nästa|första))* ${COUNT.sv} (?:dagar?|nätter|veck(?:a|or)|helger|månad(?:er)?)|(?:de|den) (?:närmaste|kommande|nästa) (?:\\p{L}+ )?(?:dagarna|veckorna|veckan|månaderna|månaden|tiden)|under (?:resan|semestern|ledigheten|besöket|tentaperioden|projektet)|resten av (?:den här |denna )?(?:veckan?|månaden?|året|${SEASONS.sv})|(?:${MONTHS.sv}|veckan|månaden|året|${SEASONS.sv}) ut|går ut|upphör`,
  ],
  [
    `(?<!(?:kello|klo|kl)\\.? ?\\d{1,2}(?:[:.]\\d\\d)?(?: |:\\p{L}+ ))(?<!(?:tähän|siihen|tänne|sinne|loppuun|yhteen|kahteen|kymmeneen|myöhään|\\d) )(?:asti|saakka)|(?:\\d{1,2}\\.(?:\\d{1,2}\\.)?|\\p{L}+) mennessä|kunnes(?! (?:toisin|sanon|ilmoitan|muutan))|ennen (?:\\d|${DAYS.fi}|${MONTHS.fi}|${SEASONS.fi})\\p{L}*`,
    `(?:tällä|tämän|tän|tänä|tässä|tätä|täksi|ensi?|tulevalla|tulevana|tulevan|seuraavalla|seuraavana|seuraavan|seuraavat|lähipäivät|lähiviikot) (?:(?:\\d+|kaksi|kolme|pari|muutama\\p{L}*) )?(?:viiko\\p{L}*|viikon|viikko|viikonlop\\p{L}*|kuu\\p{L}*|vuo\\p{L}*|ker\\p{L}*|ilta\\p{L}*|aamu\\p{L}*|yö\\p{L}*|päiv\\p{L}*|matka\\p{L}*|reissu\\p{L}*|kau\\p{L}*|${DAYS.fi}\\p{L}*|${SEASONS.fi}\\p{L}*)`,
    "tänään|huomenna|huomise\\p{L}*|ylihuomenna|loppu(?:viiko|kuu|vuode|kevää|kesä|syksy|talve)\\p{L}*|(?:kuu|vuosi|viikko) vaihtuu|tällä hetkellä|juuri nyt|tällä erää|väliaikai\\p{L}*|tilapäi\\p{L}*|hetkellise\\p{L}*|toistaiseksi|sillä (?:aikaa|välin)|niin kauan (?:kuin|kun)|lähipäivi\\p{L}*|lähiviikko\\p{L}*|\\p{L}+n ajaksi",
    `${COUNT.fi}(?: (?:seuraavan|viimeisen))? (?:päivän|yön|viikon|vko:n|viikonlopun|kuukauden|kk:n)(?: (?:ajan|verran|päästä|kuluttua|päähän|sisällä|aikana))?|(?:viikon|kuukauden|päivän|matkan|loman|reissun|projektin|tenttien|vierailun) (?:ajan|verran|päästä|aikana|kestävä\\p{L}*)|(?:pari|kaksi|kolme|neljä|\\d+) (?:päivää|viikkoa|kuukautta)(?! sitten)|umpeutu\\p{L}*|päättyy`,
  ],
);
// A day, a month or a season: one of them, unless the text says that it comes back, or tells what has been.
const DATED = anyOf(
  [
    `\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTHS.en}|${MONTHS.en} \\d{1,2}(?:st|nd|rd|th)?|the \\d{1,2}(?:st|nd|rd|th)|(?:on|over|before|after|to|from) \\d{1,2}/\\d{1,2}|\\d{1,2}/\\d{1,2} ?[-–] ?\\d{1,2}/\\d{1,2}|\\d{1,2}/\\d{1,2}/\\d{2,4}`,
    `(?:in|during|over|after|since|for|at|all) (?:early |late |mid-?)?(?:${MONTHS.en}|${SEASONS.en})|(?:dry|whole|entire) ${MONTHS.en}|on (?:${DAYS.en}(?!s)|${SEASONS.en})|${DAYS.en} (?:the )?\\d{1,2}|week \\d{1,2}|(?:i['’]?m|i am|we['’]?re|we are|is|are|be) (?:away|travell?ing|abroad|out of town|on (?:a |my |our |sick |parental )?(?:trip|holiday|vacation|leave))`,
  ],
  [
    `(?:den )?\\d{1,2}(?::?[ea])? ${MONTHS.sv}|den \\d{1,2}(?::?[ea])?|(?:den|på|till|från|under|innan) \\d{1,2}/\\d{1,2}`,
    `(?:i|under|över|efter|sedan|hela) (?:början av |slutet av |mitten av )?(?:${MONTHS.sv}|${SEASONS.sv})|på (?:${DAYS.sv}(?!ar)(?:en)?|${SEASONS.sv})|vit(?:a)? ${MONTHS.sv}|(?:vecka|v\\.?) ?\\d{1,2}|bortrest|utomlands|sjukskriven|på (?:semester|\\p{L}*resa|besök)`,
  ],
  [
    `\\d{1,2}\\.(?: ?[-–] ?\\d{1,2}\\.)? ?(?:${MONTHS.fi}\\p{L}*|\\d{1,2}\\.(?:\\d{2,4})?)|${MONTHS.fi}(?:n|ssa|ta|sta|hun)?|${DAYS.fi}(?:na|ksi)|viikonloppu(?:na|ksi)`,
    `(?:keväällä|kesällä|syksyllä|talvella|joulun|jouluna|uutenavuotena|\\p{L}*aattona|(?:viikolla|vko|vk) ?\\d{1,2}|pääsiäisenä|juhannuksena|vappuna|lomalla|lomaviikolla)|matkoilla|reissussa|matkalla|ulkomailla|poissa`,
  ],
);
const IS_OR_WAS = anyOf(
  [
    `every|each|always|usually|normally|generally|typically|often|weekly|monthly|yearly|annual\\p{L}*|birthdays?|b-?day|anniversary|name ?day|born|${DAYS.en}s|weekends|weekdays|paid|payday|salary|rent|was|were|has been|moved|bought|last|ago|since`,
    `varje|varannan|alltid|vanligtvis|oftast|brukar|ofta|årlig\\p{L}*|födelsedag\\p{L}*|fyller|namnsdag\\p{L}*|bröllopsdag\\p{L}*|född|${DAYS.sv}ar\\p{L}*|helger(?:na)?|vardagar|lön\\p{L}*|hyra\\p{L}*|var|blev|har varit|flyttade|köpte|\\p{L}+ades|sedan|förra`,
    `joka|jokainen|aina|yleensä|tavallisesti|usein|vuosittain|syntymäpäiv\\p{L}*|synttäri\\p{L}*|nimipäiv\\p{L}*|hääpäiv\\p{L}*|syntynyt|${DAYS.fi}(?:sin|isin)|viikonloppuisin|arkisin|palkka\\p{L}*|vuokra\\p{L}*|oli|on ollut|muutin|muutimme|\\p{L}+(?:ttiin|ttu|tty)|viimeksi?|sitten|viime`,
  ],
);
// "Starts 2027-01-04", "from 2027-01-04": what comes after the date is what matters.
const GOES_ON = anyOf(
  [
    "starts?|starting|started|begins?|from|since|as of|new|valid|every|each|yearly|birthdays?|anniversary|born",
    "börjar|började|från|fr\\.?o\\.?m\\.?|sedan|sen|ny|nytt|gäller|varje|födelsedag\\p{L}*|född",
    "alkaa|alkoi|alkaen|lähtien|uusi|voimassa|joka|syntymäpäiv\\p{L}*|syntynyt",
  ],
);

/** Whether a text names a last day, or a time as short as one: "until Friday", "den här veckan". */
export const namesAnEnd = (text) => ENDS.test(plainly(String(text ?? "")));

/** Whether a text says something that is over by itself after a while: "no dairy this week", "bortrest till den 5:e". */
export function readsAsTemporary(text) {
  const plain = plainly(String(text ?? ""));
  return namesAnEnd(text) || (DATED.test(plain) && !IS_OR_WAS.test(plain));
}

// A day or a time that can be ahead, after "from", "starting" or "after". Not a range of weekdays, nor hours: "from 9 to 5".
const AHEAD = {
  en: `(?:(?:on|in) )?(?:the )?(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTHS.en}|\\d{1,2}(?:st|nd|rd|th)|\\d{1,2}/\\d{1,2}|${MONTHS.en}|next \\p{L}+|tomorrow|${DAYS.en}(?!s| to | till| until| through| ?[-–])|${SEASONS.en}|holidays)`,
  sv: `(?:(?:den|i|på|från) )?(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?::?[ea])? ${MONTHS.sv}|(?<=den )\\d{1,2}|\\d{1,2}/\\d{1,2}|${MONTHS.sv}|nästa \\p{L}+|i ?morgon|${DAYS.sv}(?!ar| till| t\\.?o\\.?m| ?[-–])|${SEASONS.sv})`,
  fi: `(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\.\\d{1,2}\\.(?:\\d{2,4})?|\\d{1,2}\\. ?${MONTHS.fi}\\p{L}*|${MONTHS.fi}\\p{L}*|ensi \\p{L}+|huomisesta|${DAYS.fi}(?:sta)?|viikosta \\d{1,2}|${SEASONS.fi}\\p{L}*)`,
};
const BEGINS = anyOf(
  [`(?:from|starting|beginning|as of|effective|after) (?:from )?${AHEAD.en}`, `(?:starts?|begins?|switch(?:es)?|changes?|moves?)(?: \\p{L}+){0,4}? ${AHEAD.en}`],
  [`(?:från(?: och med)?|fr\\.? ?o\\.? ?m\\.?|med (?:start|början)|efter) ${AHEAD.sv}`, `(?:börjar|startar|byter|flyttar|ändras|gäller)(?: \\p{L}+){0,4}? ${AHEAD.sv}`],
  [`${AHEAD.fi} (?:alkaen|lähtien|eteenpäin|jälkeen)`, `(?:alkaa|alkavat|aloittaa|vaihtuu|siirtyy|muuttuu)(?: \\p{L}+){0,3}? ${AHEAD.fi}`],
);

/** Whether a text says something that begins on a day that may be ahead: "gym on Tuesdays from 1 March", "nytt schema från och med mars". */
export const readsAsLater = (text) => BEGINS.test(plainly(String(text ?? "")));
