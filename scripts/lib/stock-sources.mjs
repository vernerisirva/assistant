/**
 * The public sources the stock monitor reads, and resolving a security from
 * official listings.
 *
 * Each source is an adapter: its name, the kind of check (disclosures,
 * calendar, news, forums), which monitoring setting switches it on, which
 * securities it can cover, and `check(security, context)`, which fetches
 * through the shared polite fetcher (stock-http.mjs) and returns plain items,
 * with `listStartsAt` when its list only holds the latest ones. One that has
 * a page or feed per company names the `identifier` that leads to it. A source of
 * disclosures also says what of which companies could be missed without it (`atRisk(names)`), where a
 * person can look instead (`pageFor`), and whose releases it carries, if any:
 * one `company`'s own, or those of a `country`'s companies that use it.
 * Parsing is pure and tested against samples of the real responses.
 *
 * Only sources whose robots.txt allows this kind of reading, and whose terms
 * allow or plainly intend it (published feeds, open registers), are used.
 * What was checked and left out, and why, is in `SOURCES_NOT_USED`; a source
 * whose terms are unclear stays off until the owner turns it on.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { problemText } from "./stock-http.mjs";
import { formatTime } from "./stock-monitor.mjs";
import { isoDate, parseFeed, parseIcs } from "./stock-feeds.mjs";
import { MONITOR_NOTES, cleanExternalText, decodeEntities, detectReport, reportPeriod } from "./stock-events.mjs";
import { EXCHANGES, commonName, describeSecurity, fullName, isValidIsin, matchListings, nameKey, normalizeCik, normalizeIdentifiers, normalizeTicker } from "./stock-identity.mjs";
import { ensurePrivateDir, resolveStockWatchDir } from "./stock-watchlist.mjs";
import { writeFileAtomicSync } from "./state-file.mjs";
import { t } from "./wording.mjs";

/** Sources that were checked and are not read, with why (research of 2026-10-22). */
export const SOURCES_NOT_USED = Object.freeze({
  "api.nasdaq.com": "robots.txt disallows every path for every user agent (Nasdaq's screener, search and quote APIs).",
  "news.google.com": "robots.txt disallows /rss for every user agent.",
  "feeds.finance.yahoo.com": "robots.txt disallows everything.",
  "www.di.se": "blocks AI agents and reserves text and data mining.",
  "www.kauppalehti.fi": "robots.txt disallows everything but partner content; its feeds need a key.",
  "www.placera.se": "its terms forbid robots and other automatic tools, its RSS feed included.",
  "api.gdeltproject.org": "throttled even at one call per ten seconds, with little Nordic coverage.",
  "www.reddit.com": "robots.txt disallows everything; the Data API needs an app registered by the owner.",
  "forum.placera.se": "its terms forbid robots and other automatic tools.",
  "www.nordnet.se": "forbids scraping and automatic data collection for any purpose.",
  "www.globenewswire.com": "refuses plain clients; GlobeNewswire's own RSS host is read instead.",
});

/**
 * Sources that work but whose terms are unclear, off unless the owner turns
 * them on in config/schedules.json `stockWatch.sources`.
 */
export const OWNER_DECISION_SOURCES = Object.freeze({
  "nasdaq-company-news":
    "Nasdaq's per-company announcement API is undocumented (it is the backend of nasdaq.com's company news page) and nasdaq.com's terms forbid automated capture from its service; whether they cover this API is unclear.",
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NORDIC_EXCHANGES = new Set(["XSTO", "SSME", "FNSE", "XHEL", "FNFI", "XCSE"]);
const available = { status: "available", note: null };
const unsupported = (note) => ({ status: "unsupported", note });
const notConfigured = (note) => ({ status: "not_configured", note });
// A source for another market: not a gap in coverage, so previews and health views leave it out.
const notApplicable = (note) => ({ status: "not_applicable", note });
const disclosuresOn = (monitoring) => monitoring.reports || monitoring.companyNews;

/** An item's link only when it is an https page on the source's own hosts; anything else is dropped, never followed. */
export function linkOn(value, hosts) {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "https:" && hosts.includes(url.host) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The name the company goes by in headlines: the configured one, else the listing name without its legal form. */
export function headlineName({ companyName, identifiers }) {
  return identifiers?.newsName ?? commonName(companyName);
}

/** What follows each mention of a name in a text: as whole words, in any case. */
function afterMentions(text, name) {
  const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, "giu"))].map((match) => text.slice(match.index + match[0].length));
}

/** Whether a headline names the company: by the name the user gave, or else its listed one or the one MFN has for it. */
export function namesCompany(title, security) {
  const names = security.identifiers?.newsName ? [security.identifiers.newsName] : [headlineName(security), security.knownAs];
  return names.filter(Boolean).some((name) => afterMentions(String(title ?? ""), name).length > 0);
}

const FORM = String.raw`(?:AB|A[Bb][Pp]|O[Yy][Jj]?|ASA|A\/S|PLC|plc|Aktiebolag(?:et)?)(?![\p{L}\p{N}])`;
// More words of a name, then its legal form: " Invest AB", " & OTHER OYJ".
const LONGER_NAME = new RegExp(String.raw`^((?:(?: & | |-)(?!${FORM}|(?:AND|OCH|JA) )[\p{Lu}\p{N}][\p{L}\p{N}.'’/]*){1,4}),? ${FORM}`, "u");

/**
 * Whether an exchange notice is about the company. Notices give full names, so a longer one that only starts the same
 * is another company's: "Example Invest AB" is not Example AB.
 */
function noticeIsAbout(title, { companyName, identifiers }) {
  const own = nameKey(companyName).split(" ");
  const isOwn = (rest) => {
    const longer = LONGER_NAME.exec(rest)?.[1];
    return !longer || nameKey(longer).split(" ").every((word) => word === "" || own.includes(word));
  };
  return [commonName(companyName), identifiers?.newsName].filter(Boolean).some((name) => afterMentions(String(title ?? ""), name).some(isOwn));
}

const releasesFrom = (names) => t`reports and other releases from ${names}`;

/** Why a page couldn't be read, to go inside a sentence: the site's answer, or what went wrong. */
const whyUnread = ({ reason, status }) => /\bHTTP \d{3}\b/.exec(reason)?.[0] ?? problemText(reason ?? status);

/** When a list of the latest `size` items starts; null for a shorter one, which holds everything there is. */
function listStart(dates, size) {
  return dates.length < size ? null : dates.map(isoDate).filter(Boolean).sort()[0] ?? null;
}

// --- Nasdaq exchange notices -----------------------------------------------------------------------

/**
 * Nasdaq's official RSS feeds of exchange notices for its Nordic main
 * markets and First North (listed at subscribe.news.eu.nasdaq.com/rss): the
 * exchange's own decisions about listed shares, such as trading halts,
 * observation status and delistings. Each feed holds the latest 20 notices,
 * so on a busy day a notice can scroll off between two hourly checks. First
 * North's is overrun every trading day: warrants are listed there by the
 * dozen within a minute.
 */
export const NASDAQ_NOTICE_FEEDS = Object.freeze([
  { name: t`main market`, url: "https://api.news.eu.nasdaq.com/news/rss/mainMarketNotices", exchanges: ["XSTO", "XHEL", "XCSE"] },
  { name: "First North", url: "https://api.news.eu.nasdaq.com/news/rss/firstNorthNotices", exchanges: ["SSME", "FNSE", "FNFI"] },
]);
const NASDAQ_NOTICE_FEED_SIZE = 20;
/** The feed with the notices about a stock's own market. */
const ownNoticeFeed = (security) => NASDAQ_NOTICE_FEEDS.find(({ exchanges }) => exchanges.includes(security.exchange));

export function parseNasdaqNotices(text, { security }) {
  const feed = parseFeed(text);
  if (!feed) return null;
  const companyName = security.identifiers?.nasdaqCompany ?? null;
  return feed
    .filter((item) => {
      const company = item.categories.find((category) => /\/rss\/company$/i.test(category.domain ?? ""))?.value ?? "";
      if (companyName && company === companyName) return true;
      return noticeIsAbout(item.title, security);
    })
    .map((item) => ({
      documentId: /[?&]id=([a-z0-9]+)/i.exec(item.link ?? "")?.[1] ?? item.id,
      url: linkOn(item.link, ["view.news.eu.nasdaq.com"]),
      title: item.title,
      publishedAt: item.publishedAt,
      language: "en",
      evidence: "official_disclosure",
      category: item.categories.find((category) => /\/rss\/category$/i.test(category.domain ?? ""))?.value ?? "Exchange notice",
    }));
}

function nasdaqNoticesSource() {
  return {
    key: "nasdaq-notices",
    kind: "disclosures",
    name: t`Nasdaq exchange notices`,
    label: t`Nasdaq exchange notices (trading halts, observation status, delistings)`,
    atRisk: (names) => t`trading halts and delistings of ${names}`,
    pageFor: () => "https://www.nasdaq.com/european-market-activity/news/market-notices",
    evidence: "official_disclosure",
    enabledFor: disclosuresOn,
    coverage: (security) => (ownNoticeFeed(security) ? available : notApplicable("they cover Nasdaq's Nordic markets")),
    /**
     * Notices about a company come in its own market's list, so that one decides whether the check worked. The other
     * list is read too, as a company can change market.
     */
    async check(security, { fetcher }) {
      const lists = [];
      for (const feed of NASDAQ_NOTICE_FEEDS) {
        const page = await fetcher.get(feed.url, { hosts: ["api.news.eu.nasdaq.com"], accept: "application/rss+xml, application/xml", shared: true });
        if (page.status === "budget") return page;
        const items = page.status === "ok" ? parseNasdaqNotices(page.body, { security }) : null;
        const failure = items ? null : page.status === "ok" ? { status: "error", reason: "Nasdaq returned something that is not its notice feed." } : page;
        lists.push({ feed, items, failure, body: page.body });
      }
      const items = lists.flatMap((list) => list.items ?? []);
      const { feed, body, failure } = lists.find((list) => list.feed === ownNoticeFeed(security));
      if (!failure) return { status: "ok", items, listStartsAt: listStart(parseFeed(body).map((item) => item.publishedAt), NASDAQ_NOTICE_FEED_SIZE) };
      if (lists.every((list) => list.failure)) return failure;
      return { status: "ok", items, partial: t`the ${feed.name} list, where this stock's notices come, could not be read (${whyUnread(failure)})` };
    },
  };
}

// --- Nasdaq company news (owner decision) ---------------------------------------------------------------

/**
 * Nasdaq's company news service lists every company announcement on its
 * Nordic markets, per company, by the exact name Nasdaq uses ("KONE Oyj").
 * Off by default: see OWNER_DECISION_SOURCES.
 */
export function nasdaqCompanyNewsUrl(companyName, { limit = 30 } = {}) {
  const url = new URL("https://api.news.eu.nasdaq.com/news/query.action");
  const params = {
    type: "json",
    showAttachments: "true",
    showCnsSpecific: "true",
    showCompany: "true",
    countResults: "false",
    freeText: "",
    company: companyName,
    market: "",
    cnscategory: "",
    fromDate: "",
    toDate: "",
    globalGroup: "",
    globalName: "NordicAllMarkets",
    displayLanguage: "en",
    language: "",
    timeZone: "UTC",
    dateMask: "yyyy-MM-dd'T'HH:mm:ss",
    limit: String(limit),
    start: "0",
    dir: "DESC",
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** Nasdaq's announcement categories that name a report. The period comes from the headline. */
const CNS_REPORT_CATEGORIES = [
  [/^interim report/i, "interim"],
  [/^half[- ]year(?:ly)? financial report/i, "half_year"],
  [/^annual financial (?:and audit )?report/i, "annual"],
  [/^financial statement release|^year[- ]end report/i, "year_end"],
];

export function parseNasdaqCompanyNews(text, { companyName }) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  const entries = document?.results?.item;
  if (!Array.isArray(entries)) return null;
  const items = [];
  for (const entry of entries) {
    if (entry?.company !== companyName || typeof entry.headline !== "string" || !Number.isInteger(entry.disclosureId)) continue;
    const category = typeof entry.cnsCategory === "string" ? entry.cnsCategory : "";
    const reportKind = CNS_REPORT_CATEGORIES.find(([pattern]) => pattern.test(category))?.[1] ?? null;
    const published = typeof entry.published === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(entry.published) ? `${entry.published}Z` : null;
    items.push({
      documentId: String(entry.disclosureId),
      url: linkOn(entry.messageUrl, ["view.news.eu.nasdaq.com"]),
      title: entry.headline,
      publishedAt: published,
      language: typeof entry.language === "string" ? entry.language : null,
      evidence: "official_disclosure",
      category,
      insideInformation: /^inside information/i.test(category),
      report: reportKind ? taggedReport(entry.headline, { kind: detectReport(entry.headline)?.kind === "year_end" ? "year_end" : reportKind, publishedAt: published }) : null,
      attachments: Array.isArray(entry.attachment) ? entry.attachment.map((attachment) => linkOn(attachment?.attachmentUrl, ["attachment.news.eu.nasdaq.com"])).filter(Boolean).slice(0, 5) : [],
    });
  }
  return items;
}

function nasdaqCompanyNewsSource() {
  return {
    key: "nasdaq-company-news",
    identifier: "nasdaqCompany",
    kind: "disclosures",
    name: t`Nasdaq company news`,
    label: t`Nasdaq Nordic company announcements`,
    releasesOf: "company",
    atRisk: releasesFrom,
    pageFor: () => "https://www.nasdaq.com/european-market-activity/news/company-news",
    evidence: "official_disclosure",
    documentHosts: ["attachment.news.eu.nasdaq.com"],
    enabledFor: disclosuresOn,
    coverage: (security) => {
      if (!NORDIC_EXCHANGES.has(security.exchange)) return notApplicable("it covers Nasdaq's Nordic markets");
      return security.identifiers?.nasdaqCompany ? available : unsupported("the company's name on Nasdaq isn't known");
    },
    async check(security, { fetcher }) {
      const companyName = security.identifiers.nasdaqCompany;
      const page = await fetcher.get(nasdaqCompanyNewsUrl(companyName), { hosts: ["api.news.eu.nasdaq.com"], accept: "application/json" });
      if (page.status !== "ok") return page;
      const items = parseNasdaqCompanyNews(page.body, { companyName });
      if (!items) return { status: "error", reason: "Nasdaq returned something that is not its announcement list." };
      return { status: "ok", items };
    },
  };
}

// --- MFN -----------------------------------------------------------------------------------------

/**
 * MFN (Modular Finance News) distributes many Swedish companies' releases.
 * The per-company JSON feed on feed.mfn.se (the one MFN's own WordPress
 * plugin reads) carries the company's ISINs and tickers, one id per release
 * and one per release group (its language versions), and tags:
 * `:regulatory`, `:regulatory:mar` (inside information) and report tags such
 * as `sub:report:interim:q3`. Only companies that publish through MFN have
 * an entity id; their company page on mfn.se shows it.
 */
export const MFN_FEED = "https://feed.mfn.se/v1/feed/";
const MFN_FEED_SIZE = 30;
const MFN_DOCUMENT_HOSTS = ["storage.mfn.se"];

/** A report from MFN's tags, or null. The fiscal year comes from the title, else the publication date. */
export function mfnReport(tags, { title = "", publishedAt = null } = {}) {
  // The most specific tag wins: "sub:report:interim:q1" over "sub:report:interim".
  const tag = tags.filter((entry) => entry.startsWith("sub:report:")).sort((left, right) => right.length - left.length)[0];
  if (!tag) return null;
  const quarter = /^sub:report:interim:q([1-4])$/.exec(tag)?.[1];
  const kind = tag.startsWith("sub:report:annual") ? "annual" : tag.startsWith("sub:report:interim") ? "interim" : null;
  if (!kind) return null;
  return taggedReport(title, { kind, quarter: quarter ? Number(quarter) : null, publishedAt });
}

/** A report a source itself marks as one: its period from the mark, the headline and the time. */
function taggedReport(title, { kind, quarter = null, publishedAt }) {
  const { period, fiscalYear } = reportPeriod(title, { kind, quarter, publishedAt });
  return { kind, period, fiscalYear };
}

/** Items of one company's MFN feed. Items authored by another company are left out. */
export function parseMfnFeed(text, { entityId }) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  if (!document || !Array.isArray(document.items)) return null;
  const items = [];
  for (const entry of document.items) {
    const authorId = entry?.author?.entity_id;
    const subjects = Array.isArray(entry?.subjects) ? entry.subjects.map((subject) => subject?.entity_id) : [];
    if (authorId !== entityId && !subjects.includes(entityId)) continue;
    const tags = Array.isArray(entry?.properties?.tags) ? entry.properties.tags.filter((tag) => typeof tag === "string") : [];
    const title = entry?.content?.title;
    const publishedAt = entry?.content?.publish_date ?? null;
    if (typeof title !== "string" || typeof entry.news_id !== "string") continue;
    items.push({
      documentId: entry.news_id,
      groupId: typeof entry.group_id === "string" ? entry.group_id : null,
      url: linkOn(entry.url, ["feed.mfn.se", "mfn.se", "www.mfn.se"]),
      title,
      publishedAt,
      language: typeof entry?.properties?.lang === "string" ? entry.properties.lang : null,
      evidence: tags.includes(":regulatory") ? "official_disclosure" : "company_release",
      insideInformation: tags.includes(":regulatory:mar"),
      report: mfnReport(tags, { title, publishedAt }),
      category: tags.filter((tag) => tag.startsWith("sub:")).join(" "),
      attachments: (Array.isArray(entry?.content?.attachments) ? entry.content.attachments : [])
        .filter((attachment) => attachment?.content_type === "application/pdf")
        .map((attachment) => linkOn(attachment.url, MFN_DOCUMENT_HOSTS))
        .filter(Boolean)
        .slice(0, 5),
    });
  }
  return items;
}

/** The company's own releases in an MFN feed, newest first. Others' releases about it can be in the feed too. */
function ownReleases(text, { entityId }) {
  try {
    return (JSON.parse(text).items ?? []).filter((entry) => entry?.author?.entity_id === entityId);
  } catch {
    return [];
  }
}

/** The company an MFN feed belongs to, as its own releases there describe it, or null when the feed has none. */
export function mfnCompany(text, { entityId }) {
  const [latest] = ownReleases(text, { entityId });
  return latest ? mfnEntity(latest.author) : null;
}

/** One company as MFN describes it. The ISINs and "MIC:ticker" pairs are those of all its shares, in no common order. */
function mfnEntity({ entity_id: entityId, slug, name, isins, leis, tickers }) {
  const texts = (list) => (Array.isArray(list) ? list : []).filter((entry) => typeof entry === "string");
  return {
    entityId,
    slug,
    name: cleanExternalText(name ?? "", { max: 80 }),
    isins: texts(isins).filter(isValidIsin),
    leis: texts(leis),
    tickers: texts(tickers).filter((ticker) => /^[A-Z]{4}:/.test(ticker)),
  };
}

const tickersOn = (exchange, tickers) =>
  tickers.filter((tag) => (FIRDS_VENUES[tag.slice(0, 4)] ?? tag.slice(0, 4)) === exchange).map((tag) => normalizeTicker(tag.slice(5))).filter(Boolean);

/** Whether MFN's company issued the followed share: the share's ISIN, the company's LEI or the ticker on that exchange must say so. */
function isIssuer({ isins, leis, tickers }, { isin, lei, ticker, exchange }) {
  return isins.includes(isin) || leis.includes(lei) || tickersOn(exchange, tickers).includes(ticker);
}

/** The ticker of the followed share among those MFN gives for all of a company's, or null when it isn't clear which one it is. */
export function tickerOf(tickers, { exchange, shareClass }) {
  const classOf = (ticker) => /[ -]([A-D]|PREF)$/.exec(ticker)?.[1] ?? null;
  const listed = tickersOn(exchange, tickers);
  const exact = listed.filter((ticker) => classOf(ticker) === shareClass);
  // A ticker that says nothing about the class, or a class the register's name left out.
  const possible = listed.filter((ticker) => (shareClass ? classOf(ticker) === null : classOf(ticker) !== "PREF"));
  const [ticker, ...others] = exact.length > 0 ? exact : possible;
  return ticker && others.length === 0 ? ticker : null;
}

function mfnSource() {
  return {
    key: "mfn",
    identifier: "mfnEntityId",
    kind: "disclosures",
    name: "MFN",
    label: t`Company releases via MFN`,
    releasesOf: "company",
    atRisk: releasesFrom,
    pageFor: ({ identifiers }) => (identifiers.mfnSlug ? mfnCompanyPageUrl(identifiers.mfnSlug) : null),
    evidence: "company_release",
    documentHosts: MFN_DOCUMENT_HOSTS,
    enabledFor: disclosuresOn,
    coverage: (security) => (security.identifiers?.mfnEntityId ? available : unsupported("the company doesn't publish through MFN, or its MFN id isn't known")),
    async check(security, { fetcher }) {
      const entityId = security.identifiers.mfnEntityId;
      const page = await fetcher.get(`${MFN_FEED}${entityId}?limit=${MFN_FEED_SIZE}`, { hosts: ["feed.mfn.se"], accept: "application/json" });
      if (page.status !== "ok") return page;
      const items = parseMfnFeed(page.body, { entityId });
      if (!items) return { status: "error", reason: "MFN returned something that is not its feed." };
      const company = mfnCompany(page.body, { entityId });
      if (!company) return { status: "blocked", reason: "MFN has no releases of the company's own under that id; check the MFN id." };
      if (!isIssuer(company, security)) return { status: "blocked", reason: "MFN's feed for that id belongs to another company; check the MFN id." };
      return { status: "ok", items, listStartsAt: listStart(JSON.parse(page.body).items.map((entry) => entry?.content?.publish_date), MFN_FEED_SIZE) };
    },
  };
}

// --- MFN's financial calendar ---------------------------------------------------------------------

/**
 * MFN's company pages (mfn.se/all/a/<slug>) have a calendar table for every
 * Nordic listed company: report dates with an estimated time ("Est. tid",
 * the time of the previous report). MFN compiles it, so its dates are a
 * third party's and stay `estimated` until the company's own calendar or
 * announcement confirms them. The page also shows an MFN entity id when the
 * company publishes through MFN.
 */
export function mfnCompanyPageUrl(slug) {
  return `https://mfn.se/all/a/${encodeURIComponent(slug)}`;
}

export function parseMfnCompanyPage(html) {
  const text = String(html ?? "");
  const title = /<title>\s*MFN\.se\s*&gt;\s*([^<]{1,100})<\/title>|<title>\s*MFN\.se\s*>\s*([^<]{1,100})<\/title>/i.exec(text);
  if (!title) return null;
  const entityId = /var\s+entityId\s*=\s*"([0-9a-f-]{36})"/.exec(text)?.[1] ?? null;
  const table = /<table class="table-calender">([\s\S]*?)<\/table>/i.exec(text)?.[1] ?? "";
  // Cut up rather than matched as a whole: the real cells are padded with empty lines, which a pattern tries in every combination.
  const calendar = table
    .split(/<tr\b/i)
    .map((row) => row.split(/<td\b[^>]*>/i).slice(1).map((cell) => cleanExternalText(decodeEntities(cell.split("</td")[0]), { max: 120 })))
    .filter((cells) => cells.length === 3 && /^\d{4}-\d{2}-\d{2}$/.test(cells[0]))
    .map(([date, time, label]) => ({ date, time: /^\d{2}:\d{2}$/.test(time) ? time : null, label }));
  return { name: cleanExternalText(decodeEntities(title[1] ?? title[2] ?? ""), { max: 80 }), entityId: entityId && UUID.test(entityId) ? entityId : null, calendar };
}

/** "Kvartalsrapport 2026-Q3", "Kvartalsrapport 2025-26-Q3", "Bokslutskommuniké 2026", "Halvårsrapport 2026" → a calendar report, or null. */
export function mfnCalendarReport(label) {
  const found = /^(?:(?<interim>kvartalsrapport|delårsrapport|interim report|quarterly report)|(?<year_end>bokslutskommunik[ée]|year[- ]end report)|(?<half_year>halvårsrapport|half[- ]year report)|(?<annual>årsredovisning|annual report))\s+(?<year>\d{4})(?<split>-\d{2})?(?:-Q(?<quarter>[1-4]))?$/i.exec(label)?.groups;
  const kind = found && ["interim", "year_end", "half_year", "annual"].find((name) => found[name]);
  if (!kind || Boolean(found.quarter) !== (kind === "interim")) return null;
  // A financial year has the number of the year it ends in, "2027" as well as "2026-27".
  return { kind, fiscalYear: Number(found.year) + (found.split ? 1 : 0), period: { interim: `Q${found.quarter}`, half_year: "H1" }[kind] ?? "FY" };
}

function mfnCalendarSource() {
  return {
    key: "mfn-calendar",
    identifier: "mfnSlug",
    kind: "calendar",
    name: t`MFN's financial calendar`,
    label: t`Report dates from MFN's calendar (estimated)`,
    evidence: "news",
    enabledFor: (monitoring) => monitoring.reports,
    coverage: (security) => (security.identifiers?.mfnSlug ? available : unsupported("the company's MFN page isn't known")),
    async check(security, { fetcher, now }) {
      const url = mfnCompanyPageUrl(security.identifiers.mfnSlug);
      const page = await fetcher.get(url, { hosts: ["mfn.se"], accept: "text/html", maxResponseBytes: 2_000_000 });
      if (page.status !== "ok") return page;
      const parsed = parseMfnCompanyPage(page.body);
      if (!parsed) return { status: "error", reason: "MFN's company page could not be read." };
      // MFN answers any address with a page; one without a company has no name.
      if (!parsed.name) return { status: "blocked", reason: "MFN has no company page by that name; check the MFN page name." };
      if (![security.companyName, security.identifiers.newsName, security.knownAs].filter(Boolean).some((name) => nameKey(name) === nameKey(parsed.name))) {
        return { status: "blocked", reason: "That MFN page belongs to another company; check the MFN page name." };
      }
      const today = now.toISOString().slice(0, 10);
      const calendar = parsed.calendar
        .filter((row) => row.date >= today)
        .map((row) => ({ row, report: mfnCalendarReport(row.label) }))
        .filter(({ report }) => report)
        .map(({ row, report }) => ({ ...report, date: row.date, time: row.time, timezone: "Europe/Stockholm", status: "estimated", url }));
      return { status: "ok", items: [], calendar };
    },
  };
}

// --- Euroland financial calendars --------------------------------------------------------------------

/**
 * Many Nordic companies publish their own financial calendar through
 * Euroland's IR tools, which also offer it as an iCalendar file. Those are
 * the company's own announced dates, so they count as confirmed. Only report
 * events become calendar entries; roadshows and conferences are ignored.
 * robots.txt allows /tools/ with a 20-second crawl delay, which the fetcher
 * keeps.
 */
export const EUROLAND_HOSTS = Object.freeze(["tools.eurolandir.com", "tools.euroland.com"]);

export function eurolandCalendarUrl(companyCode, { language = "en-GB" } = {}) {
  return `https://tools.eurolandir.com/tools/fincalendar2/Download/ExportUpcommingToCalendar?companyCode=${encodeURIComponent(companyCode)}&lang=${encodeURIComponent(language)}`;
}

/**
 * Report dates from calendar events. A summary must name a report
 * ("Interim Report January-September", "Financial Statements Bulletin 2026");
 * the financial year comes from the summary, else from the date.
 */
export function calendarFromEvents(events, { url = null } = {}) {
  const entries = [];
  for (const event of events) {
    const report = detectReport(String(event.summary ?? "").replace(/^[^:]{1,80}:\s*/, ""), { publishedAt: event.start.date });
    if (!report || !["interim", "half_year", "year_end", "annual", "business_review"].includes(report.kind)) continue;
    entries.push({ kind: report.kind, fiscalYear: report.fiscalYear, period: report.period, date: event.start.date, time: event.start.time, timezone: event.start.tzid, status: "confirmed", url });
  }
  return entries;
}

function eurolandSource() {
  return {
    key: "euroland-calendar",
    identifier: "eurolandCode",
    kind: "calendar",
    name: t`the company's financial calendar (Euroland)`,
    label: t`Report dates from the company's own calendar`,
    evidence: "official_disclosure",
    enabledFor: (monitoring) => monitoring.reports,
    coverage: (security) => (security.identifiers?.eurolandCode ? available : unsupported("the company's calendar file isn't known")),
    async check(security, { fetcher }) {
      const page = await fetcher.get(eurolandCalendarUrl(security.identifiers.eurolandCode), { hosts: [...EUROLAND_HOSTS], accept: "text/calendar" });
      if (page.status !== "ok") return page;
      const events = parseIcs(page.body);
      if (!events) return { status: "error", reason: "Euroland returned something that is not a calendar." };
      return { status: "ok", items: [], calendar: calendarFromEvents(events) };
    },
  };
}

// --- GlobeNewswire --------------------------------------------------------------------------------

/**
 * GlobeNewswire distributes many Finnish and some Swedish, Danish and
 * Norwegian companies' releases. Its public country feeds on
 * rss.globenewswire.com list the latest 20 releases with each issuer's ISIN
 * and exchange ticker, one id shared by a release's language versions, and
 * subjects such as "European Regulatory News". One request per country per
 * run covers every followed company there.
 */
export const GLOBENEWSWIRE_COUNTRY_FEEDS = Object.freeze({
  SE: "https://rss.globenewswire.com/RssFeed/country/Sweden/feedTitle/GlobeNewswire%20-%20News%20from%20Sweden",
  FI: "https://rss.globenewswire.com/RssFeed/country/Finland/feedTitle/GlobeNewswire%20-%20News%20from%20Finland",
  DK: "https://rss.globenewswire.com/RssFeed/country/Denmark/feedTitle/GlobeNewswire%20-%20News%20from%20Denmark",
  NO: "https://rss.globenewswire.com/RssFeed/country/Norway/feedTitle/GlobeNewswire%20-%20News%20from%20Norway",
});

const GLOBENEWSWIRE_FEED_SIZE = 20;

/** Items of a GlobeNewswire feed for one ISIN. */
export function parseGlobeNewswire(text, { isin }) {
  const feed = parseFeed(text);
  if (!feed) return null;
  return feed
    .filter((item) => item.categories.some((category) => /\/rss\/isin$/i.test(category.domain ?? "") && category.value === isin))
    .map((item) => ({
      documentId: item.identifier ? `${item.identifier}:${item.language ?? ""}` : item.id,
      groupId: item.identifier,
      url: linkOn(item.link, ["www.globenewswire.com", "globenewswire.com"]),
      title: item.title,
      publishedAt: item.publishedAt,
      language: item.language,
      evidence: item.subjects.some((subject) => /regulatory/i.test(subject)) ? "official_disclosure" : "company_release",
      category: item.subjects.join("; "),
    }));
}

/** The exchange ticker GlobeNewswire gives an ISIN ("Helsinki:NOKIA" → NOKIA on Helsinki), or null. */
export function globeNewswireTicker(text, { isin, venue }) {
  const feed = parseFeed(text) ?? [];
  for (const item of feed) {
    if (!item.categories.some((category) => /\/rss\/isin$/i.test(category.domain ?? "") && category.value === isin)) continue;
    const stock = item.categories.find((category) => /\/rss\/stock$/i.test(category.domain ?? "") && category.value.startsWith(`${venue}:`));
    if (stock) return normalizeTicker(stock.value.slice(venue.length + 1));
  }
  return null;
}

function globeNewswireSource() {
  return {
    key: "globenewswire",
    kind: "disclosures",
    name: "GlobeNewswire",
    label: t`Company releases via GlobeNewswire`,
    releasesOf: "country",
    atRisk: releasesFrom,
    pageFor: () => null,
    evidence: "company_release",
    enabledFor: disclosuresOn,
    coverage: (security) => {
      if (!GLOBENEWSWIRE_COUNTRY_FEEDS[security.country]) return notApplicable("GlobeNewswire's country feeds don't cover this country");
      return security.isin ? available : unsupported("it needs the ISIN");
    },
    async check(security, { fetcher }) {
      const page = await fetcher.get(GLOBENEWSWIRE_COUNTRY_FEEDS[security.country], { hosts: ["rss.globenewswire.com"], accept: "application/rss+xml, application/xml", shared: true });
      if (page.status !== "ok") return page;
      const items = parseGlobeNewswire(page.body, { isin: security.isin });
      if (!items) return { status: "error", reason: "GlobeNewswire returned something that is not a feed." };
      return { status: "ok", items, listStartsAt: listStart(parseFeed(page.body).map((item) => item.publishedAt), GLOBENEWSWIRE_FEED_SIZE) };
    },
  };
}

// --- Cision ---------------------------------------------------------------------------------------

/**
 * Cision News publishes an RSS feed per company newsroom, as its About page
 * offers readers: all releases, or only regulatory ones (`r=regulatory`).
 * Items carry a title, link, id and date, but no identifiers or language,
 * and each language version is its own item.
 */
export function cisionFeedUrl(slug, { regulatory = false } = {}) {
  return `https://news.cision.com/${encodeURIComponent(slug)}/ListItems?${regulatory ? "r=regulatory&" : ""}format=rss`;
}

export function parseCisionFeed(text, { regulatory = false } = {}) {
  const feed = parseFeed(text);
  if (!feed) return null;
  return feed
    .filter((item) => item.title)
    .map((item) => ({
      documentId: item.id ?? /,c(\d+)$/.exec(item.link ?? "")?.[1] ?? null,
      url: linkOn(item.link, ["news.cision.com"]),
      title: item.title,
      publishedAt: item.publishedAt,
      language: null,
      evidence: regulatory ? "official_disclosure" : "company_release",
    }));
}

/** Newsroom slugs in a Cision search result, with how many of their items name the company: at least `naming`, most first. */
export function cisionNewsrooms(text, { security, naming = 1 }) {
  const counts = new Map();
  for (const item of parseFeed(text ?? "") ?? []) {
    const slug = /^https:\/\/news\.cision\.com\/(?:(?:se|fi|dk|no)\/)?([a-z0-9][a-z0-9-]{0,79})\/r\//.exec(item.link ?? "")?.[1];
    if (!slug) continue;
    const entry = counts.get(slug) ?? { slug, items: 0, naming: 0 };
    entry.items += 1;
    if (namesCompany(item.title, security)) entry.naming += 1;
    counts.set(slug, entry);
  }
  return [...counts.values()].filter((entry) => entry.naming >= naming).sort((left, right) => right.naming - left.naming || right.items - left.items);
}

/** The company a Cision newsroom page is for, which is its title ("KONE Oyj"), and when its latest release came out. */
export function parseCisionNewsroom(html) {
  const text = String(html ?? "");
  const title = /<title>\s*([^<]{1,100}?)\s*<\/title>/i.exec(text)?.[1];
  const times = [...text.matchAll(/<time\b[^<>]*\bdatetime="(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})Z"/g)].map(([, date, time]) => `${date}T${time}.000Z`);
  return title ? { name: cleanExternalText(decodeEntities(title), { max: 100 }), latestAt: times.sort().at(-1) ?? null } : null;
}

function cisionSource() {
  return {
    key: "cision",
    identifier: "cisionSlug",
    kind: "disclosures",
    name: "Cision",
    label: t`Company releases via Cision`,
    releasesOf: "company",
    atRisk: releasesFrom,
    pageFor: ({ identifiers }) => `https://news.cision.com/${encodeURIComponent(identifiers.cisionSlug)}`,
    evidence: "company_release",
    enabledFor: disclosuresOn,
    coverage: (security) => (security.identifiers?.cisionSlug ? available : unsupported("the company's Cision newsroom isn't known")),
    async check(security, { fetcher }) {
      const slug = security.identifiers.cisionSlug;
      const hosts = ["news.cision.com"];
      // Regulatory releases first: they are the official ones. The full feed adds the company's other releases.
      const regulatory = await fetcher.get(cisionFeedUrl(slug, { regulatory: true }), { hosts, accept: "application/rss+xml, application/xml" });
      if (regulatory.status !== "ok") return regulatory;
      const official = parseCisionFeed(regulatory.body, { regulatory: true });
      if (!official) return { status: "error", reason: "Cision returned something that is not a feed." };
      const all = await fetcher.get(cisionFeedUrl(slug), { hosts, accept: "application/rss+xml, application/xml" });
      const others = all.status === "ok" ? parseCisionFeed(all.body) : null;
      const officialIds = new Set(official.map((item) => item.documentId));
      const items = [...official, ...(others ?? []).filter((item) => !officialIds.has(item.documentId))];
      // The regulatory releases are kept; the source is only partly checked until the full feed reads again.
      if (!others) return { status: "ok", items, partial: t`the full feed could not be read (${all.status === "ok" ? t`not a feed` : whyUnread(all)}), so only regulatory releases were checked` };
      if (items.length === 0) return { status: "error", reason: "That Cision newsroom has no releases; check its name." };
      return { status: "ok", items };
    },
  };
}

// --- SEC EDGAR ------------------------------------------------------------------------------------

/**
 * SEC EDGAR for US-listed companies: the official submissions API lists every
 * filing with its form type, acceptance time, period and 8-K items. SEC's fair
 * access rules require a User-Agent that names who is asking, with a contact
 * address (`SEC_EDGAR_USER_AGENT`), and at most ten requests a second;
 * without the address EDGAR is not read at all. SEC publishes no earnings
 * calendar: an 8-K with Item 2.02 is the results release.
 */
const EDGAR_FORMS = {
  "10-Q": { kind: "quarterly_filing", label: "quarterly report (10-Q)" },
  "10-K": { kind: "annual_filing", label: "annual report (10-K)" },
  "20-F": { kind: "annual_filing", label: "annual report (20-F)" },
  "40-F": { kind: "annual_filing", label: "annual report (40-F)" },
};
const EDGAR_8K_ITEMS = {
  "1.01": "material agreement",
  "1.02": "agreement terminated",
  "1.03": "bankruptcy or receivership",
  "1.05": "cybersecurity incident",
  "2.01": "acquisition or disposal completed",
  "2.02": "results of operations",
  "2.05": "exit or restructuring costs",
  "2.06": "material impairment",
  "3.01": "delisting notice",
  "3.02": "unregistered share sales",
  "4.02": "financial statements no longer reliable",
  "5.01": "change in control",
  "5.02": "director or officer change",
  "7.01": "Regulation FD disclosure",
  "8.01": "other events",
};

export function edgarUserAgent(env) {
  const value = String(env?.SEC_EDGAR_USER_AGENT ?? "").trim();
  return /^[^\r\n]{3,120}\s\S+@\S+\.\S+$/.test(value) ? value : null;
}

/**
 * When EDGAR accepted a filing, in real UTC. The submissions API writes
 * `acceptanceDateTime` with a "Z", but its clock reads New York time plus
 * New York's UTC offset: Microsoft's earnings 8-K accepted at 16:04 New York
 * time on 29 July 2026 shows as "2026-07-30T00:04:53.000Z". Read as UTC, many
 * filings would fall outside EDGAR's 06:00–22:00 New York hours; taking the
 * offset off once more puts every one of them inside.
 */
export function edgarAcceptedAt(shown) {
  const ms = Date.parse(String(shown ?? ""));
  if (!Number.isFinite(ms)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  const newYorkWall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return new Date(ms - (ms - newYorkWall)).toISOString();
}

/** Filings from one EDGAR submissions document, newest first. */
export function parseEdgarSubmissions(text, { cik }) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  const recent = document?.filings?.recent;
  if (!recent || !Array.isArray(recent.accessionNumber) || normalizeCik(document.cik) !== cik) return null;
  const items = [];
  const cikNumber = String(Number(cik));
  for (let index = 0; index < Math.min(recent.accessionNumber.length, 100); index += 1) {
    const form = recent.form?.[index];
    const accession = recent.accessionNumber[index];
    if (typeof form !== "string" || typeof accession !== "string" || !/^\d{10}-\d{2}-\d{6}$/.test(accession)) continue;
    const base = form.replace(/\/A$/, "");
    const amended = form.endsWith("/A");
    if (!EDGAR_FORMS[base] && base !== "8-K") continue;
    const items8k = base === "8-K" ? String(recent.items?.[index] ?? "").split(",").map((item) => item.trim()).filter(Boolean) : [];
    const primary = String(recent.primaryDocument?.[index] ?? "");
    const folder = `https://www.sec.gov/Archives/edgar/data/${cikNumber}/${accession.replace(/-/g, "")}`;
    const documentUrl = /^[A-Za-z0-9._-]{1,120}$/.test(primary) ? `${folder}/${primary}` : null;
    const reportDate = /^\d{4}-\d{2}-\d{2}$/.test(recent.reportDate?.[index] ?? "") ? recent.reportDate[index] : null;
    const accepted = recent.acceptanceDateTime?.[index] ?? null;
    let title;
    let report = null;
    if (base === "8-K") {
      const described = items8k.map((item) => EDGAR_8K_ITEMS[item]).filter(Boolean);
      title = `8-K: ${described.length > 0 ? described.join(", ") : "current report"}`;
      if (items8k.includes("2.02")) report = { kind: "earnings_release", period: null, fiscalYear: null };
    } else {
      title = `${EDGAR_FORMS[base].label}${reportDate ? ` for the period ending ${reportDate}` : ""}`;
      report = { kind: EDGAR_FORMS[base].kind, period: base === "10-Q" ? edgarQuarter(reportDate) : "FY", fiscalYear: reportDate ? Number(reportDate.slice(0, 4)) : null };
    }
    items.push({
      documentId: accession,
      url: documentUrl ?? `${folder}/`,
      title: `${amended ? "Amended " : ""}${title}`,
      publishedAt: accepted ? edgarAcceptedAt(accepted) : recent.filingDate?.[index] ? `${recent.filingDate[index]}T12:00:00.000Z` : null,
      language: "en",
      evidence: "official_disclosure",
      category: base === "8-K" ? `8-K items ${items8k.join(", ")}` : form,
      // An amendment is its own version, never the report again.
      report: amended ? null : report,
      attachments: documentUrl ? [documentUrl] : [],
      edgar: { form, items: items8k, reportDate },
    });
  }
  return items;
}

/** The calendar quarter a 10-Q's period ends in; a fiscal quarter may differ, so it is only a label. */
function edgarQuarter(reportDate) {
  const month = Number(String(reportDate ?? "").slice(5, 7));
  return month ? `Q${Math.ceil(month / 3)}` : null;
}

function edgarSource({ env }) {
  const userAgent = edgarUserAgent(env);
  return {
    key: "sec-edgar",
    identifier: "secCik",
    kind: "disclosures",
    name: "SEC EDGAR",
    label: t`SEC filings (EDGAR)`,
    releasesOf: "company",
    atRisk: (names) => t`SEC filings by ${names}`,
    pageFor: ({ identifiers }) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${identifiers.secCik}`,
    evidence: "official_disclosure",
    documentHosts: ["www.sec.gov"],
    userAgent,
    enabledFor: disclosuresOn,
    coverage: (security) => {
      if (EXCHANGES[security.exchange]?.region !== "us") return notApplicable("EDGAR covers US-listed companies");
      if (!security.identifiers?.secCik) return unsupported("the company's SEC CIK isn't known");
      return userAgent ? available : notConfigured("EDGAR needs SEC_EDGAR_USER_AGENT with a contact address in .env");
    },
    async check(security, { fetcher }) {
      const cik = security.identifiers.secCik;
      const page = await fetcher.get(`https://data.sec.gov/submissions/CIK${cik}.json`, { hosts: ["data.sec.gov"], userAgent, accept: "application/json" });
      if (page.status !== "ok") return page;
      const items = parseEdgarSubmissions(page.body, { cik });
      if (!items) return { status: "error", reason: "EDGAR returned something that is not this company's submissions." };
      return { status: "ok", items };
    },
  };
}

// --- News: Bing News RSS ------------------------------------------------------------------------------

/**
 * News about a company from Bing News' RSS search, whose feed terms allow
 * personal, non-commercial use in an RSS reader. An item counts only when its
 * headline names the company; the publisher's own link is taken from Bing's
 * click-through link without following it. News is a publisher's report,
 * never a company fact, and the same story from several outlets is merged as
 * repeats.
 */
const BING_MARKETS = { SE: "sv-SE", FI: "fi-FI", DK: "da-DK", NO: "nb-NO", US: "en-US", GB: "en-GB", DE: "de-DE", FR: "fr-FR", NL: "nl-NL", CH: "de-CH" };

/** Publishers whose business is financial or general news of record; others are labelled as other sources. */
const ESTABLISHED_PUBLISHERS = /\b(?:reuters|bloomberg|financial times|ft\.com|wall street journal|wsj|cnbc|associated press|ap news|barron'?s|marketwatch|the economist|dagens industri|di\.se|svenska dagbladet|svd|dagens nyheter|affärsvärlden|placera|nyhetsbyrån direkt|direkt|finwire|privata affärer|realtid|breakit|kauppalehti|helsingin sanomat|talouselämä|yle|arvopaperi|inderes|børsen|finans\.dk|e24|dagens næringsliv|handelsblatt|les echos|nikkei|forbes|fortune|the guardian|bbc)\b/i;

/**
 * The search asks for the full listed name ("Investor AB", "KONE Corporation"),
 * so an article must at least mention the company itself, and the headline
 * must then name it: "Investor" alone would match every investor in the news.
 * A news name the user set replaces both.
 */
export function bingNewsUrl(security) {
  const url = new URL("https://www.bing.com/news/search");
  url.searchParams.set("q", `"${security.identifiers?.newsName ?? fullName(security.companyName)}"`);
  url.searchParams.set("format", "rss");
  url.searchParams.set("mkt", BING_MARKETS[security.country] ?? "en-US");
  url.searchParams.set("qft", 'sortbydate="1"');
  return url.toString();
}

export function parseBingNews(text, { security }) {
  const feed = parseFeed(text);
  if (!feed) return null;
  const items = [];
  for (const item of feed) {
    if (!item.title || !namesCompany(item.title, security)) continue;
    let publisherUrl = null;
    try {
      const target = new URL(item.link ?? "").searchParams.get("url");
      const parsed = target ? new URL(target) : null;
      if (parsed && (parsed.protocol === "https:" || parsed.protocol === "http:")) publisherUrl = parsed.toString();
    } catch {
      publisherUrl = null;
    }
    const publisher = cleanExternalText(item.source ?? "", { max: 80 }) || null;
    items.push({
      documentId: publisherUrl ? null : item.id,
      url: publisherUrl,
      title: item.title,
      publishedAt: item.publishedAt,
      language: null,
      evidence: "news",
      publisher,
      category: publisher && ESTABLISHED_PUBLISHERS.test(publisher) ? "established publisher" : "other source",
    });
  }
  return items;
}

function bingNewsSource() {
  return {
    key: "bing-news",
    kind: "news",
    name: "Bing News",
    label: t`News (Bing News search)`,
    evidence: "news",
    enabledFor: (monitoring) => monitoring.generalNews,
    coverage: () => available,
    async check(security, { fetcher }) {
      const page = await fetcher.get(bingNewsUrl(security), { hosts: ["www.bing.com"], accept: "application/rss+xml, application/xml" });
      if (page.status !== "ok") return page;
      const items = parseBingNews(page.body, { security });
      if (!items) return { status: "error", reason: "Bing returned something that is not a news feed." };
      return { status: "ok", items };
    },
  };
}

// --- Forums: the Inderes forum ---------------------------------------------------------------------

/**
 * The Inderes investor forum (forum.inderes.com, mostly Finnish companies) has
 * one long thread per company. Its robots.txt allows a topic's JSON
 * (/t/<id>.json) but not search or topic RSS, so a thread is followed by its
 * id, found once on the company's Inderes page. Only activity is recorded:
 * how many new posts since the last check and a link to the thread, never
 * usernames or post text. Forum talk is unverified discussion, never fact.
 */
export function parseInderesTopic(text, { topicId }) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  if (!document || document.id !== topicId || !Number.isInteger(document.posts_count) || typeof document.slug !== "string") return null;
  return {
    title: cleanExternalText(document.title ?? "", { max: 120 }),
    postsCount: document.posts_count,
    lastPostedAt: typeof document.last_posted_at === "string" ? new Date(document.last_posted_at).toISOString() : null,
    url: `https://forum.inderes.com/t/${encodeURIComponent(document.slug)}/${topicId}`,
  };
}

function inderesForumSource() {
  return {
    key: "inderes-forum",
    identifier: "inderesTopic",
    kind: "forums",
    name: t`Inderes forum`,
    label: t`Investor discussion (Inderes forum)`,
    evidence: "forum",
    enabledFor: (monitoring) => monitoring.forums,
    coverage: (security) => (security.identifiers?.inderesTopic ? available : unsupported("no Inderes forum thread is known for the company")),
    async check(security, { fetcher, notes }) {
      const topicId = security.identifiers.inderesTopic;
      const page = await fetcher.get(`https://forum.inderes.com/t/${topicId}.json`, { hosts: ["forum.inderes.com"], accept: "application/json" });
      if (page.status !== "ok") return page;
      const topic = parseInderesTopic(page.body, { topicId });
      if (!topic) return { status: "error", reason: "The forum returned something that is not that thread." };
      const seen = Number.isInteger(notes?.cursor?.postsCount) ? notes.cursor.postsCount : null;
      const fresh = seen === null ? 0 : topic.postsCount - seen;
      const items =
        fresh > 0
          ? [{ documentId: `posts-${topic.postsCount}`, url: topic.url, title: `${fresh} new post${fresh === 1 ? "" : "s"} in the Inderes forum thread “${topic.title}”`, publishedAt: topic.lastPostedAt, language: null, evidence: "forum" }]
          : [];
      return { status: "ok", items, cursor: { postsCount: topic.postsCount } };
    },
  };
}

// --- All sources ------------------------------------------------------------------------------------

/**
 * The sources this installation reads. EDGAR needs `SEC_EDGAR_USER_AGENT`;
 * sources in OWNER_DECISION_SOURCES are read only when `stockWatch.sources`
 * in config/schedules.json turns them on.
 */
export function createStockSources({ env = {}, enabled = {} } = {}) {
  return [
    nasdaqNoticesSource(),
    ...(enabled["nasdaq-company-news"] === true ? [nasdaqCompanyNewsSource()] : []),
    mfnSource(),
    cisionSource(),
    globeNewswireSource(),
    edgarSource({ env }),
    eurolandSource(),
    mfnCalendarSource(),
    bingNewsSource(),
    inderesForumSource(),
  ];
}

/**
 * Which sources can follow a security with the given monitoring settings:
 * `[{ key, label, kind, status: available | not_configured | unsupported | not_applicable, note }]`,
 * only for sources the settings switch on.
 */
export function sourceCoverage(security, monitoring, sources) {
  return sources
    .filter((source) => source.enabledFor(monitoring))
    .map((source) => {
      const coverage = source.coverage(security);
      return { key: source.key, label: source.label, kind: source.kind, releasesOf: source.releasesOf ?? null, status: coverage.status, note: coverage.note ?? null };
    });
}

// --- Text for people ----------------------------------------------------------------------------------

export const TYPE_TEXT = {
  report: t`report`,
  report_notice: t`report date notice`,
  report_date_changed: t`report date moved`,
  report_missing: t`report not found`,
  trading_suspension: t`trading halt`,
  trading_resumed: t`trading resumes`,
  observation_status: t`observation status`,
  delisting: t`delisting`,
  insolvency: t`insolvency`,
  profit_warning: t`profit warning`,
  takeover_offer: t`takeover offer`,
  rights_issue: t`rights issue`,
  guidance_upgrade: t`guidance raised`,
  guidance_change: t`guidance change`,
  preliminary_results: t`preliminary figures`,
  share_issue: t`share issue`,
  acquisition: t`acquisition`,
  divestment: t`divestment`,
  management_change: t`management change`,
  major_order: t`order`,
  litigation: t`legal`,
  regulatory: t`regulatory`,
  dividend: t`dividend`,
  buyback: t`buyback`,
  shareholder_meeting: t`shareholder meeting`,
  board_change: t`board`,
  insider_transaction: t`insider transaction`,
  major_holding: t`major holding`,
  capital_markets_day: t`capital markets day`,
  other_disclosure: t`announcement`,
  news_article: t`news`,
  forum_discussion: t`forum talk`,
};

export const EVIDENCE_TEXT = {
  official_disclosure: "official",
  company_release: "company release",
  news: "news report, not confirmed by the company",
  forum: "forum discussion, unverified",
};

/** One event as a line: when, what kind, the headline as the source gave it, and where it came from. */
export function describeEvent(event, record, { timezone = "Europe/Stockholm" } = {}) {
  const when = event.publishedAt ? formatTime(event.publishedAt, timezone) : "date unknown";
  const kind = TYPE_TEXT[event.type] ?? "announcement";
  const original = event.sources.find((source) => source.role === "original") ?? event.sources[0];
  const flags = [
    MONITOR_NOTES.has(event.type) ? "my own note" : EVIDENCE_TEXT[event.evidence],
    original?.publisher ? `${original.publisher}${original.category ? `, ${original.category}` : ""}` : null,
    event.insideInformation ? "inside information" : null,
    event.correctionOf ? "correction" : null,
    event.catchUp ? "found after a pause in checking" : null,
    event.missed ? "missed, older than the catch-up window" : null,
  ].filter(Boolean);
  const others = event.sources.length - 1;
  return `${when} · ${record.security.ticker ?? record.security.companyName} · ${kind}: “${event.title}” (${flags.join("; ")}) ${original?.url ?? original?.name ?? ""}${others > 0 ? ` (+${others} more source${others === 1 ? "" : "s"})` : ""}`.trim();
}

// --- Listing caches and resolving --------------------------------------------------------------------------

const CACHE_TTL_MS = 24 * 3_600_000;

/** Public listing data, cached for a day in the monitor's own folder. Nothing private is ever cached. */
export function createListingCache({ stateDir }) {
  const base = resolveStockWatchDir(stateDir);
  const root = join(base, "cache");
  const path = (name) => join(root, `${name}.json`);
  return {
    read(name, { now = new Date(), maxAgeMs = CACHE_TTL_MS } = {}) {
      if (!existsSync(path(name))) return null;
      try {
        const document = JSON.parse(readFileSync(path(name), "utf8"));
        if (!document || typeof document.fetchedAt !== "string" || now.getTime() - Date.parse(document.fetchedAt) > maxAgeMs) return null;
        return document;
      } catch {
        return null;
      }
    },
    write(name, data, { now = new Date() } = {}) {
      ensurePrivateDir(base, { base: join(base, "..") });
      ensurePrivateDir(root, { base: join(base, "..") });
      writeFileAtomicSync(path(name), `${JSON.stringify({ fetchedAt: now.toISOString(), data })}\n`, { mode: 0o600 });
    },
  };
}

/** SEC's ticker list (company_tickers_exchange.json) as listings: ticker, name, CIK and exchange. */
export function parseSecTickers(text) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(document?.fields) || !Array.isArray(document?.data)) return null;
  const at = (name) => document.fields.indexOf(name);
  const [cikAt, nameAt, tickerAt, exchangeAt] = ["cik", "name", "ticker", "exchange"].map(at);
  if ([cikAt, nameAt, tickerAt, exchangeAt].some((index) => index < 0)) return null;
  const mics = { Nasdaq: "XNAS", NYSE: "XNYS", "NYSE American": "XASE", "NYSE MKT": "XASE" };
  const listings = [];
  for (const row of document.data) {
    const exchange = mics[row[exchangeAt]];
    const ticker = normalizeTicker(String(row[tickerAt] ?? ""));
    const cik = normalizeCik(row[cikAt]);
    if (!exchange || !ticker || !cik) continue;
    listings.push({ companyName: cleanExternalText(String(row[nameAt] ?? ""), { max: 80 }), ticker, exchange, shareClass: null, isin: null, currency: "USD", country: "US", identifiers: { secCik: cik } });
  }
  return listings;
}

/**
 * ESMA's FIRDS register: the EU's official reference data for every
 * instrument traded on an EU venue. One record per venue; only equity shares
 * (CFI ES…) on the Nordic venues Hilla knows are kept. It gives the ISIN,
 * venue, currency, full name and LEI, but no exchange ticker.
 */
export const FIRDS_SELECT = "https://registers.esma.europa.eu/solr/esma_registers_firds/select";
const FIRDS_VENUES = { XSTO: "XSTO", MSTO: "XSTO", SSME: "SSME", FNSE: "SSME", XHEL: "XHEL", FSME: "FNFI", FNFI: "FNFI", XCSE: "XCSE", DSME: "XCSE" };
const FIRDS_FIELDS = "isin,mic,gnr_full_name,gnr_short_name,gnr_cfi_code,gnr_notional_curr_code,lei,mrkt_trdng_trmination_date,status";

export function firdsUrl(query) {
  const url = new URL(FIRDS_SELECT);
  const venues = Object.keys(FIRDS_VENUES).join(" OR ");
  const isin = String(query).trim().toUpperCase();
  let q;
  if (isValidIsin(isin)) q = `isin:${isin} AND mic:(${venues})`;
  else {
    // The longest plain word of the name, so nothing the user typed becomes query syntax.
    const word = (String(query).normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []).filter((part) => !/^(?:ab|oyj|abp|asa|plc|inc|corp|class|serie|ser)$/i.test(part) && !/^[a-d]$/i.test(part)).sort((left, right) => right.length - left.length)[0];
    if (!word) return null;
    q = `gnr_full_name:${word}* AND mic:(${venues}) AND gnr_cfi_code:ES*`;
  }
  url.searchParams.set("q", q);
  url.searchParams.set("fl", FIRDS_FIELDS);
  url.searchParams.set("wt", "json");
  url.searchParams.set("rows", "60");
  return url.toString();
}

/** The company's name and the share class in a register's name: "Volvo, AB ser. B", "Sagax AB D", "A.P. Møller - Mærsk B A/S". */
function splitShareClass(name) {
  const found = /\s+(?:ser\.?|serie|series|class|cl\.?)\s*([A-D])$/i.exec(name) ?? /(?<= (?:AB|Abp|Oyj|ASA|A\/S|\(publ\)))\s+([A-D])$/.exec(name) ?? /\s+([A-D])(?= A\/S$)/.exec(name);
  return found ? { companyName: name.slice(0, found.index) + name.slice(found.index + found[0].length), shareClass: found[1] } : { companyName: name, shareClass: null };
}

/** Listings from a FIRDS answer: one per share on a Nordic venue, ended listings apart. */
export function parseFirds(text, { now = new Date() } = {}) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  const docs = document?.response?.docs ?? document?.docs;
  if (!Array.isArray(docs)) return null;
  const listings = new Map();
  const ended = new Map();
  for (const doc of docs) {
    const exchange = FIRDS_VENUES[doc?.mic];
    if (!exchange || typeof doc.isin !== "string" || !isValidIsin(doc.isin) || !/^ES/.test(doc.gnr_cfi_code ?? "")) continue;
    const { companyName, shareClass } = splitShareClass(cleanExternalText(String(doc.gnr_full_name ?? ""), { max: 100 }));
    const shortClass = /\b(?:SH|CL)\s+([A-D])\s*$/i.exec(String(doc.gnr_short_name ?? ""));
    const listing = {
      companyName,
      ticker: null,
      exchange,
      shareClass: (shareClass ?? shortClass?.[1] ?? null)?.toUpperCase() ?? null,
      isin: doc.isin,
      currency: typeof doc.gnr_notional_curr_code === "string" ? doc.gnr_notional_curr_code : null,
      country: EXCHANGES[exchange].country,
      lei: typeof doc.lei === "string" ? doc.lei : null,
      identifiers: {},
    };
    const key = `${listing.isin}:${exchange}`;
    const termination = doc.mrkt_trdng_trmination_date ? Date.parse(doc.mrkt_trdng_trmination_date) : null;
    if (doc.status === "TERM" || (Number.isFinite(termination) && termination < now.getTime())) {
      const endedOn = doc.mrkt_trdng_trmination_date ? String(doc.mrkt_trdng_trmination_date).slice(0, 10) : null;
      // First North's shares have a record under its code until May 2019 and one under its present code.
      if (!ended.has(key) || endedOn > (ended.get(key).endedOn ?? "")) ended.set(key, { ...listing, endedOn });
      continue;
    }
    listings.set(key, listing);
  }
  for (const key of listings.keys()) ended.delete(key);
  return { listings: [...listings.values()], ended: [...ended.values()] };
}

/**
 * Which listed security the user's words mean, from official registers:
 * ESMA's FIRDS for Nordic shares and SEC's ticker list for US ones (which
 * needs SEC_EDGAR_USER_AGENT). Then, for a single Nordic match, where its
 * releases and calendar can be read (findCompanySources). Returns
 * { status: resolved | ambiguous | none, candidates, ended, listingsChecked,
 * problems }. Only public company names, tickers and ISINs are sent.
 */
export async function resolveSecurity(query, { exchange = null, fetcher, cache, now = new Date(), env = {} } = {}) {
  const listingsChecked = [];
  const problems = [];
  const listings = [];
  let ended = [];
  const region = exchange ? EXCHANGES[exchange]?.region : null;

  if (region !== "us" && fetcher) {
    const url = firdsUrl(query);
    if (url) {
      const page = await fetcher.get(url, { hosts: ["registers.esma.europa.eu"], accept: "application/json" });
      const parsed = page.status === "ok" ? parseFirds(page.body, { now }) : null;
      if (parsed) {
        listingsChecked.push("esma-firds");
        listings.push(...parsed.listings.map((listing) => ({ ...listing, verification: { source: "esma-firds", checkedAt: now.toISOString() } })));
        ended = parsed.ended;
      } else problems.push(`ESMA's register could not be read: ${page.reason ?? "unexpected answer"}`);
    }
  }
  if (!region || region === "us") {
    const userAgent = edgarUserAgent(env);
    let sec = cache?.read("sec-tickers", { now })?.data ?? null;
    if (!sec && userAgent && fetcher) {
      const page = await fetcher.get("https://www.sec.gov/files/company_tickers_exchange.json", { hosts: ["www.sec.gov"], userAgent, accept: "application/json", maxResponseBytes: 6_000_000 });
      sec = page.status === "ok" ? parseSecTickers(page.body) : null;
      if (sec) cache?.write("sec-tickers", sec, { now });
      else problems.push(`SEC's ticker list is unavailable: ${page.reason ?? page.status}`);
    } else if (!sec) problems.push("US listings need SEC_EDGAR_USER_AGENT with a contact address in .env.");
    if (sec) {
      listingsChecked.push("sec-edgar");
      listings.push(...sec.map((listing) => ({ ...listing, verification: { source: "sec-edgar", checkedAt: now.toISOString() } })));
    }
  }

  const match = matchListings(listings, query, { exchange });
  const candidates = match.candidates.slice(0, 8);
  if (match.status === "resolved" && fetcher) {
    const [listing] = candidates;
    const found = await findCompanySources(listing, { fetcher, now });
    if (found) {
      candidates[0] = { ...listing, ticker: listing.ticker ?? found.ticker, identifiers: { ...listing.identifiers, ...normalizeIdentifiers(found.identifiers, []) } };
      problems.push(...found.problems);
    }
  }
  // A company whose only listing has ended is said, never followed as if listed.
  const endedMatch = match.status === "none" ? matchListings(ended, query, { exchange }) : { candidates: [] };
  return { status: match.status, match: match.match, note: match.note ?? null, candidates, ended: endedMatch.candidates.slice(0, 4), listingsChecked, problems };
}

// A listed company reports at least twice a year: a page with nothing newer than this isn't where it publishes now.
const STILL_USED_DAYS = 240;
const NEWSROOMS_TRIED = 5;
const MFN_SEARCH = "https://mfn.se/search/companies?limit=5&query=";
const CISION_SEARCH = "https://news.cision.com/ListItems?format=rss&q=";

/**
 * Where a Nordic company publishes its own releases and has its report dates, found by the share's ISIN, and what MFN
 * calls it. A company that moves leaves its old page behind, so a page counts only while it is in use.
 * @param security with the `identifiers` known so far
 * @returns `{ identifiers, name, ticker, problems, outOfBudget }`, or null for a share that isn't Nordic. An identifier
 *   is null for a page the company has left or that isn't its own, and missing when nothing was found out about it.
 *   `problems` says what couldn't be looked up, and `outOfBudget` whether the run had no requests left for it.
 */
export async function findCompanySources(security, { fetcher, now }) {
  if (!["SE", "FI", "DK", "NO"].includes(EXCHANGES[security.exchange]?.country)) return null;
  const known = security.identifiers ?? {};
  const problems = new Map();
  let outOfBudget = false;
  const read = async (url, site, options) => {
    // A site that didn't answer isn't asked again today.
    if (problems.has(site)) return null;
    const page = await fetcher.get(url, options);
    if (page.status === "ok") return page.body;
    outOfBudget ||= page.status === "budget";
    // MFN answers 400 for a company that doesn't publish through it.
    if (page.status !== "not_found" && page.httpStatus !== 400) problems.set(site, `${site} could not be checked: ${page.reason ?? page.status}`);
    return null;
  };
  /** Whether a page is in use, from its latest release; null when it has none, as an empty page proves nothing. */
  const isUsed = (latestAt) => (latestAt ? now.getTime() - Date.parse(latestAt) < STILL_USED_DAYS * 86_400_000 : null);
  const identifiers = {};

  const answer = await read(`${MFN_SEARCH}${encodeURIComponent(security.isin ?? commonName(security.companyName))}`, "MFN", { hosts: ["mfn.se"], accept: "application/json" });
  const companies = answer === null ? [] : parseMfnSearch(answer);
  if (!companies) problems.set("MFN", "MFN could not be checked: its answer is not a list of companies.");
  const company = companies?.find((entry) => isIssuer(entry, security)) ?? null;
  if (company) identifiers.mfnSlug = company.slug;
  const entityId = company?.entityId ?? known.mfnEntityId;
  const feed = entityId ? await read(`${MFN_FEED}${entityId}?limit=${MFN_FEED_SIZE}`, "MFN", { hosts: ["feed.mfn.se"], accept: "application/json" }) : null;
  const usesMfn = isUsed(ownReleases(feed, { entityId })[0]?.content?.publish_date);

  // Cision's search finds releases by a word in them. Whose newsroom they are from, only its own page says.
  const newsroomsWith = async (words, naming) => {
    const found = await read(`${CISION_SEARCH}${encodeURIComponent(words)}`, "Cision", { hosts: ["news.cision.com"], accept: "application/rss+xml, application/xml" });
    return cisionNewsrooms(found, { security: { ...security, knownAs: company?.name }, naming }).slice(0, 2).map(({ slug }) => slug);
  };
  const withIsin = security.isin ? await newsroomsWith(security.isin, 0) : [];
  const names = [security.companyName, company?.name].filter(Boolean).map((name) => nameKey(name).split(" "));
  const isTheirs = (slug, name) => {
    const words = nameKey(name).split(" ");
    // Where the releases carry the share's ISIN, the name may have more to it: "H & M Hennes & Mauritz AB" for "Hennes & Mauritz AB".
    return names.some((own) => own.every((word) => words.includes(word)) && (withIsin.includes(slug) || own.length === words.length));
  };
  // Per newsroom whether it is the company's and in use; null when its page is gone or empty.
  const newsrooms = new Map();
  const firstInUse = async (slugs) => {
    for (const slug of slugs) {
      if (!slug || newsrooms.has(slug) || newsrooms.size === NEWSROOMS_TRIED) continue;
      const page = parseCisionNewsroom(await read(`https://news.cision.com/${slug}`, "Cision", { hosts: ["news.cision.com"], accept: "text/html", maxResponseBytes: 1_000_000 }));
      newsrooms.set(slug, page ? isTheirs(slug, page.name) && isUsed(page.latestAt) : null);
      if (newsrooms.get(slug)) return slug;
    }
    return null;
  };
  const byName = async () => {
    const form = { SE: "AB", FI: "Oyj", DK: "A/S", NO: "ASA" }[EXCHANGES[security.exchange].country];
    const likely = [fullName(security.companyName), company?.name, `${company?.name ?? commonName(security.companyName)} ${form}`].filter(Boolean).map(cisionSlugOf);
    // A single release that names the company can be anybody's.
    return [...(await newsroomsWith(company?.name ?? headlineName(security), 2)), ...likely];
  };
  const newsroom = (await firstInUse([...withIsin, known.cisionSlug])) ?? (await firstInUse(await byName()));

  // A page that is empty or gone is given up only when the company is found elsewhere. Until then the checks go on, and say what is wrong.
  const settle = (site, key, page, isInUse, isElsewhere) => {
    if (isInUse) identifiers[key] = page;
    else if (!problems.has(site) && (isInUse === false || isElsewhere)) identifiers[key] = null;
  };
  settle("MFN", "mfnEntityId", entityId, usesMfn, newsroom);
  settle("Cision", "cisionSlug", newsroom, newsroom ? true : newsrooms.get(known.cisionSlug), usesMfn);

  const wellFormed = normalizeIdentifiers(identifiers, []);
  return {
    identifiers: Object.fromEntries(Object.keys(identifiers).map((key) => [key, wellFormed[key] ?? null])),
    name: company ? commonName(company.name) || null : null,
    ticker: company ? tickerOf(company.tickers, security) : null,
    problems: [...problems.values()],
    outOfBudget,
  };
}

/** A name as Cision writes it in a newsroom's address: "h---m-hennes---mauritz-ab" for "H & M Hennes & Mauritz AB". */
const cisionSlugOf = (name) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/^-+/, "");

/** MFN's companies for a search, or null when the answer isn't its list. */
function parseMfnSearch(text) {
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.filter((entry) => UUID.test(entry?.entity_id)).map(mfnEntity) : null;
  } catch {
    return null;
  }
}

export { describeSecurity };
