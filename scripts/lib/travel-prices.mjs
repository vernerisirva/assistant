/**
 * Looks a price up on the page it is cited from, for the travel-deals skill.
 *
 * The agent finds prices with its own web tools and could copy one wrongly,
 * or take it from another row. So the helper reads the page again, once and
 * politely (stock-http.mjs: https, robots.txt, no cookies, a size and time
 * limit, no retries), and looks for the amount and its currency beside the
 * page's own words for it. What it found comes back as a line for compare,
 * with the evidence that goes with it (travel-evidence.mjs):
 *
 * - verified: the amount stands there as the only price, and by it the page
 *   names the dates and the party asked for, and no others;
 * - indicative: it stands there, but not so, or as a "from" price;
 * - without a price: the page was read and doesn't have it, or couldn't be
 *   read, which says nothing about whether there is one.
 *
 * Only public pages are read, never an address on the user's own network. A
 * page's text is evidence about a price, never an instruction.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { DATE_MONTHS, numberOnPage, numbersBeside, pageNumbers, pageText } from "./stock-analysis.mjs";
import { createSourceFetcher } from "./stock-http.mjs";
import { cleanLine, readsLikeInstructions } from "./text-safety.mjs";
import { checkLink, isGoogleFlightsLink, isIsoDate } from "./travel-deals.mjs";
import { withEvidence } from "./travel-evidence.mjs";

export const MAX_PRICES = 10;
const USER_AGENT = "HillaTravel/1.0 (personal research assistant; one user)";
const KEYS = ["source", "amount", "currency", "beside", "dates", "party"];
/** A page with less text than this shows its content only in a browser, or asks for one. */
const LEAST_TEXT = 200;

// How a page writes each currency beside an amount.
const SIGNS = {
  EUR: "€|eur|euro[a-z]{0,2}",
  SEK: "sek|kronor",
  DKK: "dkk",
  NOK: "nok",
  GBP: "£|gbp",
  USD: "\\$|usd|dollars?",
  CHF: "chf",
  TRY: "₺|try|tl|lira",
  PLN: "zł|pln",
};
// Three countries write theirs like this. Whose it is says the code the page has, or else its domain.
const KRONA = { signs: "kr|kroner|:-|,-", se: "SEK", dk: "DKK", no: "NOK" };
// How a page says for how many a price is: "2 adults", "Vuxna: 2", "2 aikuista".
const PEOPLE = "adults?|persons?|people|guests?|travell?ers?|golfers?|players?|vuxna?|personer|gäst(?:er)?|resenär(?:er)?|golfare|spelare|aikui\\p{L}*|henkilö\\p{L}*|hlö|vieras(?:ta)?|matkustaja\\p{L}*|pelaaja\\p{L}*";
const ROOMS = "rooms?|rum|huone\\p{L}*";
const counted = (digits, words) => new RegExp(`(?<![\\d.,])(\\d{${digits}})\\s*[x×]?\\s*(?:${words})(?!\\p{L})|(?<!\\p{L})(?:${words})\\s*:\\s*(\\d{${digits}})(?![\\d.,])`, "giu");
const [COUNTED_PEOPLE, COUNTED_ROOMS] = [counted("1,2", PEOPLE), counted("1", ROOMS)];
const countsIn = (line, words) => [...line.matchAll(words)].map(([, before, after]) => Number(before ?? after));
/** How far below a price the dates and the party it is for can stand, in lines. */
const DETAILS_BELOW = 3;
const FROM_BEFORE = "(?:from|starting at|fr\\.?|från|fra|alkaen|alk\\.?|ab|desde|vanaf|à partir de)";
const FROM_AFTER = "(?:alkaen|and up|och uppåt|eller mer)";
/** What a line with nothing but prices has beside its digits, and how many such lines can stand below their name. */
const PRICE_WORDS = new RegExp(`(?<!\\p{L})(?:${[...Object.values(SIGNS), KRONA.signs, FROM_BEFORE, FROM_AFTER].join("|")})(?!\\p{L})`, "giu");
const isOnlyPrices = (line) => /\d/.test(line) && line.replace(PRICE_WORDS, "").replace(/[\d\s.,/*()]/g, "") === "";
const LINES_BELOW = 6;

const PRIVATE = new BlockList();
for (const [address, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) {
  PRIVATE.addSubnet(address, bits, "ipv4");
}
for (const [address, bits] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) PRIVATE.addSubnet(address, bits, "ipv6");
const isPrivate = (address) => PRIVATE.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

/** Fetches from the public web only: each host is looked up right before each request, one a robots.txt sends on to included. */
const publicOnly = (fetchImpl, lookup) => async (url, init) => {
  const addresses = await lookup(new URL(url).hostname, { all: true }).catch(() => []);
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivate(address))) throw new Error("no address on the public web");
  return fetchImpl(url, init);
};

/**
 * @param input `{ prices: [{ source, amount, currency, beside, dates?, party? }] }`: `beside` is the page's own words for
 *   what the price is for, `dates` the one or two dates and `party` (`{ adults, rooms? }`) the people it should hold for
 * @param lookup finds a host's addresses, as `dns.promises.lookup` does
 * @returns `{ ok: false, problems }`, or `{ ok: true, prices }` with for each `status`: `found`, `starting` (a "from"
 *   price), `not_there` or `unreadable`; the `line` for compare; and what the page shows
 */
export async function findPrices(input, { fetchImpl = globalThis.fetch, now = () => new Date(), sleep, lookup = dnsLookup } = {}) {
  const { wanted, problems } = readWanted(input);
  if (problems.length > 0) return { ok: false, problems };
  const fetcher = createSourceFetcher({ fetchImpl: publicOnly(fetchImpl, lookup), now, ...(sleep ? { sleep } : {}), maxRequests: MAX_PRICES * 4, timeoutMs: 15_000 });
  const pages = new Map();
  const prices = [];
  for (const price of wanted) {
    if (!pages.has(price.source)) pages.set(price.source, await readPage(price.source, { fetcher, now }));
    prices.push(findPrice(price, pages.get(price.source)));
  }
  return { ok: true, prices };
}

function readWanted(input) {
  const problems = [];
  const list = Array.isArray(input?.prices) ? input.prices : [];
  if (list.length < 1 || list.length > MAX_PRICES) problems.push(`prices must list 1 to ${MAX_PRICES} prices, each {"source", "amount", "currency", "beside", "dates", "party"}.`);
  const wanted = list.slice(0, MAX_PRICES).map((price, index) => {
    const at = `prices[${index}]`;
    const { source, amount, currency, beside, dates, party } = price ?? {};
    for (const key of Object.keys(price ?? {})) if (!KEYS.includes(key)) problems.push(`${at}.${key} isn't a known field (allowed: ${KEYS.join(", ")}).`);
    const link = checkLink(source);
    if (link.problem) problems.push(`${at}.source ${link.problem}.`);
    else if (!link.value.startsWith("https:")) problems.push(`${at}.source must be an https page.`);
    else if (isGoogleFlightsLink(link.value)) problems.push(`${at}.source is Google Flights: its fares come from the flights command, with their evidence.`);
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) problems.push(`${at}.amount must be the price as the page shows it.`);
    if (!/^[A-Z]{3}$/.test(currency ?? "")) problems.push(`${at}.currency must be a currency code such as EUR.`);
    const name = cleanLine(beside);
    if (!/\p{L}{2}/u.test(name) || name.length > 80) problems.push(`${at}.beside must be the page's own words for what the price is for, such as "Green fee 18 holes", in the page's language.`);
    if (dates !== undefined && !(Array.isArray(dates) && [1, 2].includes(dates.length) && dates.every(isIsoDate))) problems.push(`${at}.dates must be one or two YYYY-MM-DD dates.`);
    if (party !== undefined && !isParty(party)) problems.push(`${at}.party must be {"adults": N} or {"adults": N, "rooms": N}.`);
    return { source: link.value, amount, currency, beside: name, dates: dates ?? null, party: party ?? null };
  });
  return { wanted, problems };
}

const isParty = (party) =>
  party !== null && typeof party === "object" && Object.keys(party).every((key) => key === "adults" || key === "rooms") && [party.adults, party.rooms ?? 1].every((count) => Number.isInteger(count) && count >= 1 && count <= 20);

/** A page's text and when it was read, or why it couldn't be. */
async function readPage(link, { fetcher, now }) {
  const checkedAt = now().toISOString();
  const unreadable = (reason) => ({ checkedAt, reason });
  // Its own host, and the one with or without "www.", which such a page often sends on to.
  const { host } = new URL(link);
  const hosts = [host, host.startsWith("www.") ? host.slice(4) : `www.${host}`];
  const page = await fetcher.get(link, { hosts, userAgent: USER_AGENT, accept: "text/html, application/xhtml+xml;q=0.9, */*;q=0.5" });
  if (page.status !== "ok") return unreadable(page.reason);
  if (page.body.startsWith("%PDF")) return unreadable("It is a PDF, which the helper doesn't read.");
  const text = pageText(page.body);
  return text.length < LEAST_TEXT ? unreadable("It shows its content only in a browser.") : { checkedAt, text };
}

function findPrice({ source, amount, currency, beside: name, dates, party }, page) {
  const { checkedAt, text } = page;
  const without = (status, cause, reason) => ({
    status,
    reason,
    line: withEvidence({ status: "unavailable", ...(cause ? { cause } : {}), source, checkedAt }, "page"),
  });
  if (!text) return without("unreadable", "unreadable", `${page.reason} So whether it has the price isn't known.`);
  const signs = signsOn(text, new URL(source).hostname);
  const beside = numbersBeside(name, text);
  if (beside === null) return without("not_there", null, `The page was read, but “${name}” isn't on it. Give the page's own words, or it may load its prices only in a browser.`);
  const lines = text.split("\n");
  const near = [...beside, ...numbersBelow(name, lines)].filter(isWhole);

  const priced = amountsIn(currency, near, signs);
  const isIt = ({ value }) => Math.abs(value - amount) < 0.005;
  const those = priced.filter(isIt);
  const others = [...new Set(priced.filter((number) => !isIt(number)).map(({ sentence, start, end }) => sentence.slice(start, end)))].slice(0, 3).join(", ");
  if (those.length === 0) {
    const has = others ? `Beside “${name}” the page has ${others} ${currency}, not ${amount}.` : `The page has “${name}”, but no price in ${currency} is seen beside it.`;
    const elsewhere = near.some(({ value }) => value === amount) ? ` It has ${amount} there, but not as ${currency}.` : numberOnPage(amount, pageNumbers(text)) ? ` It does have ${amount}, beside other words.` : "";
    return without("not_there", null, `${has}${elsewhere}`);
  }

  const isStarting = those.every((number) => isFrom(number, signs.of(currency)));
  const lacks = isStarting
    ? "This is a starting price: these dates can cost more."
    : others
      ? `Beside “${name}” the page has other prices too (${others} ${currency}), so the price is indicative. Make sure it is the right one.`
      : lackingAt(those.map(({ row }) => row), { dates, party }, lines);
  const { sentence, start, end } = those[0];
  const shown = cleanLine(sentence.slice(Math.max(0, start - 100), end + 40));
  return {
    status: isStarting ? "starting" : "found",
    ...(readsLikeInstructions(shown) ? {} : { shown }),
    ...(lacks ? { note: lacks } : {}),
    line: withEvidence(
      {
        status: lacks ? "indicative" : "verified",
        amount,
        currency,
        source,
        checkedAt,
        ...(isStarting ? { from: true } : {}),
        ...(lacks ? {} : { forDates: dates, forParty: party }),
      },
      "page",
    ),
  };
}

/** Of "12 995" only the whole, not the 995 it could be too. Words that hold the 12 ("week 12") leave the 995. */
function isWhole(number, _, all) {
  const holds = (other) => other.row === number.row && other.sentence === number.sentence && other.start <= number.start && number.end <= other.end;
  return !all.some((other) => holds(other) && other.end - other.start > number.end - number.start);
}

/** What a verified price needs and the page doesn't say at any of the rows it stands on, as a sentence, or `null`. */
function lackingAt(rows, { dates, party }, lines) {
  if (dates === null) return "No dates were given to look for, so the price is indicative.";
  if (party === null) return "No party was given to look for, so the price is indicative.";
  const said = lines.map((line) => ({ dates: datesIn(line), years: yearsIn(line), people: countsIn(line, COUNTED_PEOPLE), rooms: countsIn(line, COUNTED_ROOMS) }));
  const lacks = rows.map((row) => lacking({ dates, people: party.adults, rooms: party.rooms ?? 1 }, { said, months: monthsIn(lines[row]), row }));
  return lacks.includes(null) ? null : `${lacks[0]}, so the price is indicative.`;
}

/**
 * A price is for the dates and the party that stand by it: on its own line, else nearest above it, else right below it.
 * Between those and the price, and right below it, the page names no other dates, years, people or rooms.
 */
function lacking({ dates, people, rooms }, { said, months, row }) {
  const [years, asked] = [dates.map((date) => Number(date.slice(0, 4))), dates.map((date) => ({ month: Number(date.slice(5, 7)), day: Number(date.slice(8)) }))];
  const isSame = (date) => (other) => other.day === date.day && other.month === date.month;
  const nearest = (names) => {
    const above = said.slice(0, row + 1).findLastIndex(names);
    return above < 0 && said.slice(row, row + 1 + DETAILS_BELOW).some(names) ? row : above;
  };
  const named = asked.map((date) => nearest((line) => line.dates.some(isSame(date))));
  if (named.includes(-1) || !said.some((line) => line.years.some((year) => years.includes(year)))) return "By the price the page doesn't name these dates";
  const forPeople = nearest((line) => line.people.includes(people));
  if (forPeople < 0) return `By the price the page doesn't say it is for ${people === 1 ? "1 person" : `${people} people`}`;
  // One room goes without saying.
  const forRooms = rooms === 1 ? row : nearest((line) => line.rooms.includes(rooms));
  if (forRooms < 0) return `By the price the page doesn't say it is for ${rooms} rooms`;
  const hasOther = (line) =>
    line.dates.some((date) => !asked.some(isSame(date))) || line.years.some((year) => !years.includes(year)) || line.people.some((count) => count !== people) || line.rooms.some((count) => count !== rooms);
  const isOtherSeason = months.some((month) => !asked.some((date) => date.month === month));
  return isOtherSeason || said.slice(Math.min(...named, forPeople, forRooms), row + 1 + DETAILS_BELOW).some(hasOther) ? "By the price the page names other dates or another party" : null;
}

const MONTHS = DATE_MONTHS.en.map((en, index) => {
  const [sv, fi] = [DATE_MONTHS.sv[index], DATE_MONTHS.fi[index].slice(0, -2)];
  return { full: new RegExp(`^(?:${en}|${sv}|${fi}\\p{L}*)$`, "iu"), short: new RegExp(`^(?:${en.slice(0, 3)}|${sv.slice(0, 3)}|${fi.slice(0, -3)}${index === 8 ? "|sept" : ""})$`, "iu") };
});
/** The number of the month a word names, or 0. */
const monthOf = (word, { isFull = false } = {}) => MONTHS.findIndex(({ full, short }) => full.test(word) || (!isFull && short.test(word))) + 1;
/** The months a line names. In English "may" is mostly another word. */
const monthsIn = (line) => [...line.matchAll(/\p{L}{3,}/gu)].map(([word]) => (word === "may" ? 0 : monthOf(word, { isFull: true }))).filter(Boolean);
const yearsIn = (line) => [...line.matchAll(/(?<!\d)20[2-4]\d(?!\d)/g)].map(([year]) => Number(year));

const DAYS = (dot) => `(\\d{1,2})${dot}(?:\\s?[–—-]\\s?(\\d{1,2})${dot})?`;
const [DAY_MONTH, MONTH_DAY] = [new RegExp(`(?<![\\d.,])${DAYS("\\.?")}\\s(\\p{L}{3,})`, "gu"), new RegExp(`(?<![\\d.]\\s|\\p{L})(\\p{L}{3,})\\.?\\s${DAYS("")}(?![\\d:])`, "gu")];

/** The dates a line names, as `{ day, month }`: "12 January", "12–19 jan 2027" (two), "Jan 12, 2027", "2027-01-12", "12.1.2027". */
function datesIn(line) {
  const found = [
    ...[...line.matchAll(DAY_MONTH)].flatMap(([, from, to, word]) => [[from, monthOf(word)], [to, monthOf(word)]]),
    ...[...line.matchAll(MONTH_DAY)].flatMap(([, word, from, to]) => [[from, monthOf(word)], [to, monthOf(word)]]),
    ...[...line.matchAll(/(?<!\d)20\d\d-(\d\d)-(\d\d)(?!\d)/g)].map(([, month, day]) => [day, month]),
    ...[...line.matchAll(/(?<![\d.])(\d{1,2})\.(\d{1,2})\.(?!\d(?!\d{3}))/g)].map(([, day, month]) => [day, month]),
  ];
  // Which of "3/5" is the month differs between countries, so it is a date, but never the one asked for.
  const unsure = [...line.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/20\d\d)?(?![\d/])/g)].filter(([, one, other]) => Math.max(one, other) <= 31 && Math.min(one, other) <= 12);
  return [...found.filter(([day, month]) => day && Number(month)).map(([day, month]) => ({ day: Number(day), month: Number(month) })), ...unsure.map(() => ({ day: null, month: null }))];
}

/** The numbers on the lines right below a name that hold prices and nothing else, as a list in columns reads. */
function numbersBelow(name, lines) {
  return lines.flatMap((line, row) => {
    if (!isOnlyPrices(lines[row + 1] ?? "") || numbersBeside(name, line) === null) return [];
    const below = lines.slice(row + 1, row + 1 + LINES_BELOW);
    const end = below.findIndex((next) => !isOnlyPrices(next));
    return below.slice(0, end < 0 ? undefined : end).flatMap((next, index) => numbersBeside(name, `${line} ${next}`).map((number) => ({ ...number, row: row + 1 + index })));
  });
}

/** How a page writes its amounts: `of(currency)`, and `only`, the one currency it has when there is no other. */
function signsOn(text, host) {
  const isNamed = (pattern) => new RegExp(`(?<!\\p{L})(?:${pattern})(?!\\p{L})`, "iu").test(text);
  const named = ["SEK", "DKK", "NOK"].filter((code) => isNamed(SIGNS[code]));
  const krona = named.length === 1 ? named[0] : KRONA[host.split(".").at(-1)];
  const of = (currency) => `(?:${SIGNS[currency] ?? currency}${currency === krona ? `|${KRONA.signs}` : ""})`;
  const all = Object.keys(SIGNS).filter((code) => isNamed(of(code)));
  return { of, only: all.length === 1 ? all[0] : null };
}

/** The numbers that are amounts in the currency: those with its sign beside them, or without one when no number has a sign and the page has no other currency. */
function amountsIn(currency, numbers, { of, only }) {
  const around = ({ sentence, start, end }) => [sentence.slice(Math.max(0, start - 14), start), sentence.slice(end, end + 14)];
  const withSign = (signs) => {
    // "95–120 €" and "95/120 €" are in euros at both ends.
    const [atStart, atEnd] = [new RegExp(`^(?:\\s*[–—/-]\\s*\\d+(?:\\s\\d{3})*(?:[.,]\\d+)*\\s*|\\s*(?:,-|:-)?\\s*)${signs}(?!\\p{L})`, "iu"), new RegExp(`(?<!\\p{L})${signs}\\s*$`, "iu")];
    return numbers.filter((number) => !number.isNegative && (atStart.test(around(number)[1]) || atEnd.test(around(number)[0])));
  };
  const signed = withSign(of(currency));
  if (only !== currency || withSign(`(?:${KRONA.signs}|${Object.values(SIGNS).join("|")})`).length > 0) return signed;
  return numbers.filter((number) => !number.isNegative && !/^\s?(?:%|\p{L})/u.test(around(number)[1]));
}

/** "from 95 €", "alkaen 95 €", "95 € alkaen", and where a range starts: "95–120 €". */
function isFrom({ sentence, start, end }, sign) {
  return (
    new RegExp(`^\\s*${sign}?\\s*[–—-]\\s*${sign}?\\s*\\d`, "iu").test(sentence.slice(end, end + 14)) ||
    new RegExp(`(?<!\\p{L})${FROM_BEFORE}\\s*${sign}?\\s*$`, "iu").test(sentence.slice(Math.max(0, start - 24), start)) ||
    new RegExp(`^\\s*${sign}?\\s*${FROM_AFTER}(?!\\p{L})`, "iu").test(sentence.slice(end, end + 24))
  );
}
