/**
 * Which company something is about: names as the official register writes them,
 * share classes, companies whose names start the same, and ids at a distributor.
 * All companies here are made up, but for the forms of names.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commonName, matchListings, nameKey } from "../scripts/lib/stock-identity.mjs";
import { bingNewsUrl, createStockSources, mfnCompany, parseBingNews, parseFirds, parseMfnCompanyPage, parseNasdaqNotices, tickerOf } from "../scripts/lib/stock-sources.mjs";
import { companyFeed, ENTITY, EXAMPLE, inStockWorld, isin, noticeList } from "./fixtures/stock-world.mjs";

const NOW = new Date("2026-12-14T09:07:00.000Z");
const register = (...names) =>
  parseFirds(JSON.stringify({ response: { docs: names.map(([full, short], index) => ({ isin: isin(`SE0000000${10 + index}`), mic: "XSTO", gnr_full_name: full, gnr_short_name: short, gnr_cfi_code: "ESVUFR", gnr_notional_curr_code: "SEK", status: "UNCH" })) } }), { now: NOW }).listings;

describe("a company's name, as the register writes it", () => {
  // The register's own forms: https://registers.esma.europa.eu (legal form after a comma, class after the name).
  const forms = [
    { full: "Exempel, AB ser. B", short: "EXEMPEL/SH B", name: "Exempel", shareClass: "B", search: "AB Exempel" },
    { full: "Exempel, Investmentab. ser. B", short: "EXEMPEL/SH B", name: "Exempel", shareClass: "B", search: "Investment AB Exempel" },
    { full: "Exempel, Investment AB", short: "EXEMPEL/SH", name: "Exempel", shareClass: null, search: "Investment AB Exempel" },
    { full: "Exempel, Telefonab. E X ser. B", short: "EXEMPEL/SH B", name: "Exempel", shareClass: "B", search: "Exempel" },
    { full: "Exempel & Söner AB, E & S ser. B", short: "E&S/SH B", name: "Exempel & Söner", shareClass: "B", search: "Exempel & Söner AB" },
    { full: "Exempel AB D", short: "EXEMPEL/SH D", name: "Exempel", shareClass: "D", search: "Exempel AB" },
    { full: "AB Exempel (publ)", short: "EXEMPEL/SH", name: "Exempel", shareClass: null, search: "AB Exempel (publ)" },
    { full: "E.X. Empel - Mærke B A/S", short: "EXM - Empel/B Aktie", name: "E.X. Empel - Mærke", shareClass: "B", search: "E.X. Empel - Mærke A/S" },
    { full: "Exempel Oyj", short: "EXEMPEL OYJ/SH", name: "Exempel", shareClass: null, search: "Exempel Oyj" },
    { full: "Exempel Group AB", short: "EXEMPEL/SH", name: "Exempel", shareClass: null, search: "Exempel Group AB" },
    { full: "Exempel Group International AB", short: "EXEMPEL/SH", name: "Exempel Group International", shareClass: null, search: "Exempel Group International AB" },
    { full: "Investment AB Exempel", short: "EXEMPEL/SH", name: "Exempel", shareClass: null, search: "Investment AB Exempel" },
    { full: "Exempel & Co AB", short: "EXEMPEL/SH", name: "Exempel", shareClass: null, search: "Exempel & Co AB" },
    { full: "Plan B AB", short: "PLANB/SH", name: "Plan B", shareClass: null, search: "Plan B AB" },
    { full: "Exempel, Inc.", short: "EXEMPEL/SH", name: "Exempel", shareClass: null, search: "Exempel, Inc." },
  ];

  for (const { full, short, name, shareClass, search } of forms) {
    it(`finds headlines and exchange notices about “${full}”`, () => {
      const [security] = register([full, short]);
      assert.equal(security.shareClass, shareClass);
      assert.equal(commonName(security.companyName), name);
      const headline = `${name}: trading is halted`;
      const notices = parseNasdaqNotices(noticeList([{ id: "n1", company: "Nasdaq Stockholm AB", title: headline, at: NOW.toISOString() }], { now: NOW }), { security: { ...security, identifiers: {} } });
      assert.deepEqual(notices.map(({ title }) => title), [headline]);
      const news = parseBingNews(`<rss><channel><item><title>${name.replace(/&/g, "&amp;")} raises its dividend</title><link>https://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fnews.example%2f1</link></item></channel></rss>`, { security });
      assert.equal(news.length, 1);
      assert.equal(new URL(bingNewsUrl(security)).searchParams.get("q"), `"${search}"`);
    });
  }

  it("matches the user's words to a name written the other way round, and to one share class of several", () => {
    const listings = register(["Exempel, AB ser. A", "EXEMPEL/SH A"], ["Exempel, AB ser. B", "EXEMPEL/SH B"], ["Annat AB A", "ANNAT/SH A"], ["Annat AB D", "ANNAT/SH D"]);
    for (const words of ["Exempel B", "AB Exempel B", "Exempel AB ser. B"]) assert.deepEqual(matchListings(listings, words).candidates.map(({ shareClass }) => shareClass), ["B"], words);
    assert.equal(matchListings(listings, "Exempel").status, "ambiguous", "which share is asked, never guessed");
    assert.deepEqual(matchListings(listings, "Annat D").candidates.map(({ companyName, shareClass }) => [companyName, shareClass]), [["Annat AB", "D"]]);
    assert.equal(nameKey("Exempel, AB"), nameKey("AB Exempel (publ)"));
  });
});

describe("exchange notices about companies whose names start the same", () => {
  const about = (title, security = EXAMPLE) => parseNasdaqNotices(noticeList([{ id: "n1", company: "Nasdaq Stockholm AB", title, at: NOW.toISOString() }], { now: NOW }), { security }).length > 0;

  it("leaves out another company's halt", () => {
    for (const title of [
      "Trading halt in Example Invest AB",
      "The shares in Example Invest AB (publ) are given observation status",
      "EXCHANGE NOTICE 14 DECEMBER 2026: EXAMPLE INVEST OYJ, TRADING HALT",
      "Delisting of Example Real Estate Nordic AB",
      "Trading halt in Example & Other AB",
      "Trading halt in Example-Other AB",
      "Counterexample AB: trading halt",
    ]) assert.equal(about(title), false, title);
  });

  it("keeps the company's own, however it is written", () => {
    for (const title of [
      "Trading halt in Example AB",
      "Trading halt in Example",
      "Example: trading halt",
      "EXCHANGE NOTICE 14 DECEMBER 2026: EXAMPLE OYJ, TRADING HALT",
      "EXAMPLE OYJ TRADING HALT NASDAQ HELSINKI OY",
      "Observation status for Example Group AB (publ)",
      "Example shares are halted on Nasdaq Stockholm AB",
      "Example and Other AB: merger, last day of trading",
      "Merger of Example Invest AB and Example AB",
      "Listing of Example B shares",
    ]) assert.equal(about(title), true, title);
  });

  it("knows a longer name that is the company's own", () => {
    const invest = { ...EXAMPLE, companyName: "Example Invest AB" };
    assert.equal(about("Trading halt in Example Invest AB", invest), true);
    assert.equal(about("Trading halt in Example AB", invest), false);
  });
});

describe("MFN's company", () => {
  const releases = [{ id: "r1", title: "Example receives an order", at: "2026-12-14T08:30:00Z" }];
  const feed = (options) => companyFeed(releases, { now: NOW, ...options });
  const check = (body, security = EXAMPLE) => createStockSources({ env: {} }).find(({ key }) => key === "mfn").check(security, { fetcher: { get: async () => ({ status: "ok", body }) }, now: NOW });

  it("is read from the company's own releases, not from another's that is about it", async () => {
    const bid = JSON.parse(companyFeed([{ id: "bid", title: "Bidder AB makes an offer for Example AB", at: "2026-12-14T08:50:00Z" }], { now: NOW, entityId: "2efd4898-350b-439d-b495-9b8fbddcbb25", name: "Bidder", isins: [isin("SE000000077")] })).items[0];
    const both = JSON.stringify({ items: [{ ...bid, subjects: [{ entity_id: ENTITY }] }, ...JSON.parse(feed()).items] });
    assert.equal(mfnCompany(both, { entityId: ENTITY }).name, "Example");
    const result = await check(both);
    assert.equal(result.status, "ok", result.reason);
    assert.deepEqual(result.items.map(({ documentId }) => documentId), ["bid", "r1"]);
  });

  it("is the same for another share of the company, and refused for another company", async () => {
    const lei = "549300VEBQPHRZBKUX38";
    const other = isin("SE000000044");
    assert.equal((await check(feed({ isins: [EXAMPLE.isin, other], tickers: [] }))).status, "ok");
    assert.equal((await check(feed({ isins: [other], leis: [lei], tickers: [] }), { ...EXAMPLE, lei })).status, "ok", "the same issuer");
    const wrong = await check(feed({ isins: [other], leis: ["549300MSNMHPC3O60W78"], tickers: ["XSTO:OTHER B"] }), { ...EXAMPLE, lei });
    assert.equal(wrong.status, "blocked");
    assert.match(wrong.reason, /another company/);
  });

  it("must be proven by its own releases", async () => {
    const noIds = { isins: [], leis: [], tickers: [] };
    assert.equal((await check(feed(noIds))).status, "blocked", "nothing says whose share it is");
    assert.equal((await check(feed({ ...noIds, tickers: ["XSTO:EXAM A", "XSTO:EXAM B"] }), { ...EXAMPLE, isin: null })).status, "ok", "a share followed by its ticker");
    assert.equal((await check(feed({ ...noIds, tickers: ["XHEL:EXAM B"] }), { ...EXAMPLE, isin: null })).status, "blocked", "the ticker of another exchange");
    const [other] = JSON.parse(feed({ entityId: "2efd4898-350b-439d-b495-9b8fbddcbb25" })).items;
    for (const items of [[{ ...other, subjects: [{ entity_id: ENTITY }] }], [other], []]) {
      const { status, reason } = await check(JSON.stringify({ items }));
      assert.equal(status, "blocked");
      assert.match(reason, /no releases of the company's own/);
    }
  });

  it("gives the ticker of the followed share, or none when that isn't clear", () => {
    const tickers = ["XSTO:EXAM A", "CAPA:EXAMAs", "XLON:0AAA", "XSTO:EXAM B", "XSTO:EXAM PREF"];
    assert.equal(tickerOf(tickers, { exchange: "XSTO", shareClass: "B" }), "EXAM B");
    assert.equal(tickerOf(tickers, { exchange: "XSTO", shareClass: "A" }), "EXAM A");
    assert.equal(tickerOf(tickers, { exchange: "XSTO", shareClass: null }), null);
    assert.equal(tickerOf(["XSTO:EXAM", "XSTO:EXAM PREF"], { exchange: "XSTO", shareClass: null }), "EXAM");
    assert.equal(tickerOf(["XSTO:EXAM A"], { exchange: "XSTO", shareClass: "B" }), null, "the other share's");
    assert.equal(tickerOf(["XSTO:EXAM PREF"], { exchange: "XSTO", shareClass: null }), null, "the preference share's");
    assert.equal(tickerOf(["XHEL:EXAMBV"], { exchange: "XHEL", shareClass: "B" }), "EXAMBV", "a ticker that doesn't show the class");
    assert.equal(tickerOf(["XSTO:EXAM B"], { exchange: "XSTO", shareClass: null }), "EXAM B", "a class the register left out");
    assert.equal(tickerOf(["FNSE:EXAM"], { exchange: "SSME", shareClass: null }), "EXAM", "one market, two codes");
    assert.equal(tickerOf(["XLON:0AAA"], { exchange: "XSTO", shareClass: null }), null);
  });
});

describe("MFN's company page", () => {
  it("is read in no time, laid out as the real pages are", () => {
    const line = (indent, text = "") => `\n${" ".repeat(indent)}${text}`;
    const cell = (...lines) => `<td align="center">${line(28)}${lines.map((text) => line(32, text)).join("")}${line(28)}${line(24)}</td>`;
    const row = (date, time, ...label) => `<tr class="grey-background">${line(24)}<td align="center">${date}</td>${line(24)}${cell(time)}${line(24)}${cell(...label)}${line(20)}</tr>`;
    const html = `<html><title>MFN.se > Example</title><table class="table-calender">
      ${row("2027-04-08", "-", "Årsstämma", "", "   <!-- suppress printing the comment -->", "")}
      ${row("2027-02-12", "08:00", "Bokslutskommuniké", "    2026", "")}</table></html>`;
    const before = performance.now();
    const parsed = parseMfnCompanyPage(html);
    const ms = performance.now() - before;
    assert.deepEqual(parsed.calendar, [
      { date: "2027-04-08", time: null, label: "Årsstämma" },
      { date: "2027-02-12", time: "08:00", label: "Bokslutskommuniké 2026" },
    ]);
    assert.ok(ms < 200, `took ${Math.round(ms)} ms`);
  });

  it("belongs to the company when the names are the same but for the legal form", async () => {
    const calendar = createStockSources({ env: {} }).find(({ key }) => key === "mfn-calendar");
    const page = (name) => ({ get: async () => ({ status: "ok", body: `<html><title>MFN.se > ${name}</title><table class="table-calender"></table></html>` }) });
    const check = (companyName, name, identifiers = {}) => calendar.check({ ...EXAMPLE, companyName, identifiers: { mfnSlug: "example", ...identifiers } }, { fetcher: page(name), now: NOW });
    assert.equal((await check("Example, Telefonab. E M", "Example")).status, "ok");
    assert.equal((await check("Example AB", "AB Example (publ)")).status, "ok");
    assert.equal((await check("Other AB", "Example AB")).status, "blocked");
    assert.equal((await check("Other Real Estate AB", "Example Real Estate AB")).status, "blocked");
    assert.equal((await check("Example Real Estate AB", "Example")).status, "blocked");
    assert.equal((await check("Example", "Example Real Estate AB")).status, "blocked");
    assert.equal((await check("Example & Other AB", "E&O", { newsName: "E&O" })).status, "ok", "the name the user gave for it");
    const none = await check("Example AB", " ");
    assert.equal(none.status, "blocked");
    assert.match(none.reason, /no company page/);
  });
});

describe("two shares of one company", () => {
  const classA = { ...EXAMPLE, ticker: "EXAM A", shareClass: "A", isin: isin("SE000000001") };
  const purchase = (at) => ({ id: "big", title: "Example AB acquires a competitor", at, tags: [":regulatory", ":regulatory:mar"] });
  const toldAbout = (world, words) => world.texts().filter((text) => text.includes(words)).map((text) => /\((EXAM [AB])\)/.exec(text)[1]);
  const set = async (world, id, settings) => {
    const result = await world.stocks(["settings", "--json-stdin"], { id, ...settings });
    assert.equal(result.ok, true, result.telegramText);
  };
  /** Both shares are followed, class B first. */
  const inWorldOfBoth = (body, { levels = ["important", "important"] } = {}) =>
    inStockWorld({}, async (world) => {
      world.isins = [EXAMPLE.isin, classA.isin];
      const ids = { B: world.follow(EXAMPLE, { notificationLevel: levels[0] }), A: world.follow(classA, { notificationLevel: levels[1], since: "2026-12-11T08:00:00.000Z" }) };
      await world.run();
      await body(world, ids);
    });

  for (const [levels, ticker] of [[["important", "important"], "EXAM B"], [["critical", "important"], "EXAM A"]]) it(`get one message about a release of the company's, and one analysis (followed for ${levels.join(" and ")} news)`, async () => {
    await inWorldOfBoth(async (world) => {
      world.releases.mfn.push(purchase("2026-12-14T08:40:00Z"));
      const analysed = [];
      const runAgent = async ({ message }) => {
        analysed.push(message);
        return { ok: false, error: "no model in this test" };
      };
      for (let hour = 9; hour < 18; hour += 1) await world.run(`2026-12-14T${String(hour).padStart(2, "0")}:07:00.100Z`, { runAgent });
      assert.deepEqual(toldAbout(world, "acquires a competitor"), [ticker]);
      assert.equal(analysed.length, 2, "one release, tried twice");
    }, { levels });
  });

  it("are told for the other one when the first is paused before its message goes out", async () => {
    await inWorldOfBoth(async (world, { B }) => {
      world.releases.mfn.push(purchase("2026-12-14T21:40:00Z"));
      await world.runsUntil("2026-12-15T04:10:00.000Z");
      assert.deepEqual(toldAbout(world, "acquires a competitor"), [], "at night it waits");
      await set(world, B, { status: "paused" });
      await world.runsUntil("2026-12-15T12:10:00.000Z");
      assert.deepEqual(toldAbout(world, "acquires a competitor"), ["EXAM A"]);
    });
  });

  it("aren't told a week's releases again when a source works again for the second one", async () => {
    await inWorldOfBoth(async (world, { A }) => {
      await set(world, A, { sources: { mfnEntityId: null } });
      world.releases.mfn.push(purchase("2026-12-14T08:40:00Z"));
      await world.runsUntil("2026-12-17T12:10:00.000Z");
      await set(world, A, { sources: { mfnEntityId: ENTITY } });
      await world.runsUntil("2026-12-18T12:10:00.000Z");
      assert.deepEqual(toldAbout(world, "acquires a competitor"), ["EXAM B"]);
      const seen = world.state(A).events.filter(({ title }) => title.includes("acquires a competitor"));
      assert.equal(seen.length, 1, "known for the second one too");
    });
  });

  it("get no old news when the second one is followed later", async () => {
    await inStockWorld({}, async (world) => {
      world.isins = [EXAMPLE.isin, classA.isin];
      world.follow(EXAMPLE);
      await world.run();
      world.releases.mfn.push({ id: "r1", title: "Example AB carries out a rights issue", at: "2026-12-14T08:40:00Z", tags: [":regulatory", ":regulatory:mar"] });
      await world.run("2026-12-14T09:07:00.100Z");
      world.follow(classA, { since: "2026-12-14T09:30:00.000Z" });
      world.releases.mfn.push({ id: "r2", title: "Example AB: trading is halted", at: "2026-12-14T09:50:00Z" });
      await world.run("2026-12-14T10:07:00.100Z");
      assert.deepEqual(toldAbout(world, "rights issue"), ["EXAM B"], "known before the second share was followed");
      assert.deepEqual(toldAbout(world, "halted"), ["EXAM B"]);
    });
  });
});
