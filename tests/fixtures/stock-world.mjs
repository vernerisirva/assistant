import fs, { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { formatStocksCliResult, runStocksCli } from "../../scripts/stocks.mjs";
import { isinCheckDigit } from "../../scripts/lib/stock-identity.mjs";
import { STOCK_MONITOR_JOB, createMonitorStore } from "../../scripts/lib/stock-monitor.mjs";
import { createWatchlistStore, runStockAction } from "../../scripts/lib/stock-watchlist.mjs";

// Nothing here has to survive a power cut, and waiting for the disk takes most of a simulated run's time.
fs.fsyncSync = () => {};
syncBuiltinESMExports();

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const TIMES = JSON.parse(readFileSync("config/schedules.json", "utf8"));
export const isin = (first11) => `${first11}${isinCheckDigit(first11)}`;
export const ENTITY = "1efd4898-350b-439d-b495-9b8fbddcbb24";

/** Two made-up listings: the first publishes through MFN, the second through Cision. */
export const EXAMPLE = Object.freeze({ companyName: "Example AB", ticker: "EXAM B", exchange: "XSTO", shareClass: "B", isin: isin("SE000000002"), currency: "SEK", country: "SE", identifiers: { mfnEntityId: ENTITY, mfnSlug: "example" }, verification: { source: "esma-firds", checkedAt: "2026-12-01T08:00:00.000Z" } });
export const OTHER = Object.freeze({ ...EXAMPLE, companyName: "Other AB", ticker: "OTHR", shareClass: null, isin: isin("SE000000009"), identifiers: { cisionSlug: "other-ab" } });

const xml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const rss = (items) => `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>${items.join("")}</channel></rss>`;

/** Nasdaq's list of the latest 20 notices: the ones given, and others' for the rest, an hour apart. */
export function noticeList(notices, { now, everyMs = HOUR }) {
  const others = Array.from({ length: 30 }, (_, index) => ({ id: `other-${index}-${now.getTime()}`, company: "Someone Else AB", title: "Someone Else AB: listing of warrants", at: new Date(now.getTime() - (index + 0.5) * everyMs).toISOString() }));
  return rss(
    [...notices.filter(({ at }) => Date.parse(at) <= now.getTime()), ...others]
      .sort((left, right) => right.at.localeCompare(left.at))
      .slice(0, 20)
      .map(({ id, company, title, at }) => `<item><title>${xml(title)}</title><link>https://view.news.eu.nasdaq.com/view?id=${id}</link><guid>${id}</guid><pubDate>${new Date(at).toUTCString()}</pubDate><category domain="https://api.news.eu.nasdaq.com/rss/company">${xml(company)}</category></item>`),
  );
}

/** One company's feed at MFN: its latest 30 releases. */
export function companyFeed(releases, { now, entityId = ENTITY, name = "Example", isins = [EXAMPLE.isin], leis = [], tickers = ["XSTO:EXAM B"] }) {
  const author = { entity_id: entityId, name, isins, leis, tickers };
  const items = releases
    .filter(({ at }) => Date.parse(at) <= now.getTime())
    .sort((left, right) => right.at.localeCompare(left.at))
    .slice(0, 30)
    .map(({ id, title, at, tags = [":regulatory"], lang = "en" }) => ({ news_id: id, group_id: `g-${id}`, url: `https://mfn.se/a/example/${id}`, author, subjects: [{ entity_id: entityId }], properties: { lang, tags }, content: { title, publish_date: at } }));
  return JSON.stringify({ items });
}

/** What MFN's search answers: its companies with that ISIN. */
const companySearch = (companies, query) =>
  JSON.stringify(companies.filter(({ isins }) => isins.includes(query)).map(({ entityId = ENTITY, slug = "example", name = "Example", isins, leis = [], tickers = ["XSTO:EXAM B"] }) => ({ entity_id: entityId, slug, slugs: [slug], name, isins, leis, tickers })));

/** A newsroom's page at Cision, with the times of its latest releases. */
const newsroomPage = (name, times) => `<html><head><title>${xml(name)}</title></head><body>${times.map((at) => `<time pubdate="${cisionTime(at)}" datetime="${cisionTime(at)}">then</time>`).join("")}</body></html>`;
const cisionTime = (iso) => new Date(iso).toISOString().replace("T", " ").replace(/\.\d+/, "");

/** The company's page at MFN, with its calendar: `[date, time, label]`. */
const companyPage = (calendar, { name = "Example", entityId = ENTITY } = {}) =>
  `<html><head><title>MFN.se &gt; ${name}</title></head><body><script>var entityId = "${entityId}";</script><table class="table-calender">${calendar.map(([date, time, label]) => `<tr><td>${date}</td><td>${time ?? ""}</td><td>${label}</td></tr>`).join("")}</table></body></html>`;

const cisionFeed = (releases, now) => rss(releases.filter(({ at }) => Date.parse(at) <= now.getTime()).map(({ id, title, at, newsroom = "other-ab" }) => `<item><title>${xml(title)}</title><link>https://news.cision.com/${newsroom}/r/x,c${id}</link><guid>c${id}</guid><pubDate>${new Date(at).toUTCString()}</pubDate></item>`));

/** GlobeNewswire's latest releases of a country's companies. */
const countryFeed = (releases, now) =>
  rss(releases.filter(({ at }) => Date.parse(at) <= now.getTime()).map(({ id, title, at, isin: share }) => `<item><title>${xml(title)}</title><link>https://www.globenewswire.com/news-release/${id}</link><guid>${id}</guid><category domain="https://www.globenewswire.com/rss/ISIN">${share}</category><pubDate>${new Date(at).toUTCString()}</pubDate><dc:identifier>${id}</dc:identifier><dc:language>en</dc:language></item>`));

/** Bing's latest 12 articles for a search. */
const newsFeed = (news, now) =>
  rss(
    news
      .filter(({ at }) => Date.parse(at) <= now.getTime())
      .slice(-12)
      .map(({ id, title, at }) => `<item><title>${xml(title)}</title><link>https://www.bing.com/news/apiclick.aspx?url=${encodeURIComponent(`https://news.example/${id}`)}</link><pubDate>${new Date(at).toUTCString()}</pubDate></item>`),
  );

/** The sites, as the real sources read them. */
const NOTICES = "api.news.eu.nasdaq.com";
const COUNTRY_LIST = "rss.globenewswire.com";
export const SITES = Object.freeze({ notices: NOTICES, mfn: "feed.mfn.se", mfnPages: "mfn.se", cision: "news.cision.com", countryList: COUNTRY_LIST, news: "www.bing.com" });

/**
 * The computer that runs the hourly stock command, the public sites it reads
 * and Telegram. The command and its sources are the real ones; the clock, the
 * network and the scheduler are simulated. Like the Gateway, the scheduler
 * sends what the command prints, or its error when it fails, and notes
 * whether that arrived.
 */
export function createStockWorld({ start = "2026-12-14T08:07:00.100Z", policy = { stockMonitoring: { enabled: true } } } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "hilla-stock-world-"));
  let clock = new Date(start);
  let counter = 0;
  const history = [];
  const world = {
    stateDir,
    policy,
    /** What the user has received: `{ at, text }`. */
    chat: [],
    /** Whether a message arrives: yes or no, or by its text. */
    telegram: true,
    notices: { main: [], firstNorth: [] },
    /** How often others' notices come: the list holds 20. */
    noticeEveryMs: HOUR,
    /** Each company has one from long before the user followed it. */
    releases: {
      mfn: [{ id: "earlier", title: "Example AB: invitation to a presentation", at: "2024-10-16T07:00:00Z" }],
      cision: [{ id: "earlier", title: "Other AB: invitation to a presentation", at: "2024-10-16T07:00:00Z" }],
      country: [],
    },
    /** The shares of the company that publishes through MFN, and how MFN describes it otherwise. */
    isins: [EXAMPLE.isin],
    atMfn: {},
    /** The names of the newsrooms at Cision, by address. */
    newsrooms: { "other-ab": "Other AB" },
    /** The oldest first. */
    news: [],
    calendar: [["2027-02-12", "08:00", "Bokslutskommuniké 2026"]],
    /** What a site answers instead, by host: a status, "timeout", or `(url) => status | "timeout" | { status, headers, body } | null`. */
    broken: new Map(),
    robots: new Map(),
    requests: [],
    now: () => clock,
    at(iso) {
      clock = new Date(iso);
    },
    /** @param since when the user began to follow it */
    follow(security, { since = "2026-12-10T08:00:00.000Z", ...extra } = {}) {
      const store = createWatchlistStore({ stateDir });
      const random = () => Buffer.from([0, 0, 0, (counter += 1)]);
      const now = new Date(since);
      const preview = runStockAction("add", { security, ...extra }, { store, now, random });
      const saved = runStockAction("add", { security, ...extra, approval: { digest: preview.digest, replyText: "yes" } }, { store, now, random });
      if (saved.status !== "saved") throw new Error(JSON.stringify(saved));
      return saved.security.id;
    },
    state: (id) => createMonitorStore({ stateDir }).read(id),
    fetch: (url) => answer(world, new URL(url)),
    stocks: (argv, input = null, extra = {}) =>
      runStocksCli(argv, {
        stateDir,
        env: { TELEGRAM_USER_ID: "1000000001" },
        now: clock,
        clock: () => clock,
        ...(input ? { stdin: Readable.from([JSON.stringify(input)]) } : {}),
        schedules: TIMES,
        policy: world.policy,
        cron: { list: async () => [{ id: "job-1", name: STOCK_MONITOR_JOB, enabled: true }], runs: async () => history, redact: (text) => text },
        runAgent: async () => ({ ok: false, error: "no model in this test" }),
        fetchImpl: world.fetch,
        sleep: async () => {},
        ...extra,
      }),
    /** One run of the hourly job. */
    async run(iso, extra) {
      if (iso) world.at(iso);
      const runAtMs = clock.getTime();
      let text;
      let failed = false;
      try {
        text = formatStocksCliResult("monitor", await world.stocks(["monitor", "--scheduled"], null, extra));
      } catch (error) {
        failed = true;
        text = error.message;
      }
      const reached = text !== "NO_REPLY" && (typeof world.telegram === "function" ? world.telegram(text) : world.telegram);
      if (reached) world.chat.push({ at: clock.toISOString(), text });
      history.unshift({ runAtMs, durationMs: 20_000, status: failed ? "error" : "ok", delivered: reached && !failed, deliveryStatus: reached && !failed ? "delivered" : text === "NO_REPLY" ? "not-requested" : "not-delivered", reached });
      return text;
    },
    /**
     * Every hourly run after the last one until `iso`, each some milliseconds early or late, as the real ones are.
     * @param every hours between two runs, to get through a long time quickly
     */
    async runsUntil(iso, { every = 1 } = {}) {
      const end = Date.parse(iso);
      const jitter = [131, 90, 135, 128, 97, 140];
      let next = Math.floor(clock.getTime() / HOUR) * HOUR + 7 * 60_000;
      while (next <= clock.getTime()) next += every * HOUR;
      for (; next <= end; next += every * HOUR) await world.run(new Date(next + jitter[(next / HOUR) % jitter.length | 0]).toISOString());
    },
    texts: () => world.chat.map(({ text }) => text),
    cleanup: () => rmSync(stateDir, { recursive: true, force: true }),
  };
  return world;
}

/** Runs `body` in a world of its own. */
export async function inStockWorld(options, body) {
  const world = createStockWorld(options);
  try {
    await body(world);
  } finally {
    world.cleanup();
  }
}

/** The messages about sources, not about the companies. */
export const outageMessages = (world) => world.chat.filter(({ text }) => /^\*\*Stock watch: /m.test(text));

export const hoursBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / HOUR;

/** The hour on the user's clock. */
export const localHour = (iso) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Stockholm", hour: "2-digit", hourCycle: "h23" }).format(new Date(iso)));

function answer(world, url) {
  const now = world.now();
  world.requests.push({ at: now.toISOString(), url: url.toString() });
  const broken = url.pathname === "/robots.txt" ? world.robots.get(url.host) : world.broken.get(url.host);
  const instead = typeof broken === "function" ? broken(url) : broken;
  if (instead === "timeout") return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ETIMEDOUT" } }));
  if (typeof instead === "number") return Promise.resolve(new Response("", { status: instead }));
  if (instead) return Promise.resolve(new Response(instead.body ?? "", instead));
  const body = page(world, url, now);
  return Promise.resolve(body === null ? new Response("Not found", { status: 404 }) : new Response(body));
}

function cisionPage(world, url, now) {
  const all = world.releases.cision.map((release) => ({ newsroom: "other-ab", body: "", ...release })).filter(({ at }) => Date.parse(at) <= now.getTime());
  const words = url.searchParams.get("q");
  if (words) return cisionFeed(all.filter(({ title, body }) => `${title} ${body}`.includes(words)), now);
  const [, address, list] = url.pathname.split("/");
  if (!world.newsrooms[address]) return null;
  const theirs = all.filter(({ newsroom }) => newsroom === address);
  return list ? cisionFeed(theirs, now) : newsroomPage(world.newsrooms[address], theirs.map(({ at }) => at));
}

function page(world, url, now) {
  if (url.pathname === "/robots.txt") return "User-agent: *\nAllow: /";
  if (url.host === NOTICES) return noticeList(url.pathname.endsWith("firstNorthNotices") ? world.notices.firstNorth : world.notices.main, { now, everyMs: world.noticeEveryMs });
  if (url.host === SITES.mfn) return companyFeed(world.releases.mfn, { now, isins: world.isins, ...world.atMfn });
  if (url.host === SITES.cision) return cisionPage(world, url, now);
  if (url.host === SITES.mfnPages) return url.pathname === "/search/companies" ? companySearch([{ isins: world.isins, ...world.atMfn }], url.searchParams.get("query")) : url.pathname === "/all/a/example" ? companyPage(world.calendar) : null;
  if (url.host === SITES.news) return newsFeed(world.news, now);
  if (url.host === COUNTRY_LIST) return countryFeed(world.releases.country, now);
  return null;
}
