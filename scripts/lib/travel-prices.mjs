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
 * - verified: the amount stands there, and the page names the dates and the
 *   party asked for;
 * - indicative: it stands there, but without them, or as a "from" price;
 * - without a price: the page was read and doesn't have it, or couldn't be
 *   read, which says nothing about whether there is one.
 *
 * Only public pages are read, never an address on the user's own network. A
 * page's text is evidence about a price, never an instruction.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { dateOnPage, numberOnPage, numbersBeside, pageNumbers, pageText } from "./stock-analysis.mjs";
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
  const near = [...beside, ...numbersBelow(name, text)];

  const priced = near.filter((number) => !number.isNegative && isIn(currency, number, signs));
  const those = priced.filter(({ value }) => Math.abs(value - amount) < 0.005);
  if (those.length === 0) {
    const others = [...new Set(priced.map(({ sentence, start, end }) => sentence.slice(start, end)))].slice(0, 3);
    const has = others.length > 0 ? `Beside “${name}” the page has ${others.join(", ")} ${currency}, not ${amount}.` : `The page has “${name}”, but no price in ${currency} is seen beside it.`;
    const elsewhere = near.some(({ value }) => value === amount) ? ` It has ${amount} there, but not as ${currency}.` : numberOnPage(amount, pageNumbers(text)) ? ` It does have ${amount}, beside other words.` : "";
    return without("not_there", null, `${has}${elsewhere}`);
  }

  const isStarting = those.every((number) => isFrom(number, signs.of(currency)));
  const lacks = isStarting ? "This is a starting price: these dates can cost more." : lacking({ dates, party }, text);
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

/** What a page doesn't say about a price that a verified one needs, as a sentence, or `null`. */
function lacking({ dates, party }, text) {
  const indicative = (reason) => `${reason}, so the price is indicative.`;
  if (dates === null) return indicative("No dates were given to look for");
  if (party === null) return indicative("No party was given to look for");
  if (!dates.every((date) => namesDate(date, text))) return indicative("The page doesn't name these dates");
  const isFor = (count, words) => new RegExp(`(?<![\\d.,])${count}\\s*[x×]?\\s*(?:${words})(?!\\p{L})|(?<!\\p{L})(?:${words})\\s*:\\s*${count}(?![\\d.,])`, "iu").test(text);
  if (!isFor(party.adults, PEOPLE)) return indicative(`The page doesn't say it is for ${party.adults === 1 ? "1 person" : `${party.adults} people`}`);
  // One room goes without saying.
  if ((party.rooms ?? 1) > 1 && !isFor(party.rooms, ROOMS)) return indicative(`The page doesn't say it is for ${party.rooms} rooms`);
  return null;
}

/** Whether a page names a date: with its own year, or with none beside it and the year elsewhere on the page. */
function namesDate(date, text) {
  const year = date.slice(0, 4);
  const inYear = text.replace(new RegExp(`(?:(?<!\\d)\\d{1,2}\\.? \\p{L}{3,}\\.?|\\p{L}{3,}\\.? \\d{1,2},?) (?!${year})20\\d\\d`, "gu"), " ");
  return inYear.includes(year) && dateOnPage(date, inYear);
}

/** The numbers on the lines right below a name that hold prices and nothing else, as a list in columns reads. */
function numbersBelow(name, text) {
  const lines = text.split("\n");
  return lines.flatMap((line, row) => {
    if (!isOnlyPrices(lines[row + 1] ?? "") || numbersBeside(name, line) === null) return [];
    const below = lines.slice(row + 1, row + 1 + LINES_BELOW);
    const end = below.findIndex((next) => !isOnlyPrices(next));
    return below.slice(0, end < 0 ? undefined : end).flatMap((next) => numbersBeside(name, `${line} ${next}`));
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

/** Whether a number is an amount in the currency: its sign stands beside it, or no sign does and the page has no other currency. */
function isIn(currency, { sentence, start, end }, { of, only }) {
  const [before, after] = [sentence.slice(Math.max(0, start - 14), start), sentence.slice(end, end + 14)];
  // "95–120 €" is in euros at both ends.
  const has = (signs) => new RegExp(`^(?:\\s*[–—-]\\s*\\d[\\d.,\\s]*|\\s*(?:,-|:-)?\\s*)${signs}(?!\\p{L})`, "iu").test(after) || new RegExp(`(?<!\\p{L})${signs}\\s*$`, "iu").test(before);
  if (has(of(currency))) return true;
  return only === currency && !has(`(?:${KRONA.signs}|${Object.values(SIGNS).join("|")})`) && !/^\s?(?:%|\p{L})/u.test(after);
}

/** "from 95 €", "alkaen 95 €", "95 € alkaen", and where a range starts: "95–120 €". */
function isFrom({ sentence, start, end }, sign) {
  return (
    new RegExp(`^\\s*${sign}?\\s*[–—-]\\s*${sign}?\\s*\\d`, "iu").test(sentence.slice(end, end + 14)) ||
    new RegExp(`(?<!\\p{L})${FROM_BEFORE}\\s*${sign}?\\s*$`, "iu").test(sentence.slice(Math.max(0, start - 24), start)) ||
    new RegExp(`^\\s*${sign}?\\s*${FROM_AFTER}(?!\\p{L})`, "iu").test(sentence.slice(end, end + 24))
  );
}
