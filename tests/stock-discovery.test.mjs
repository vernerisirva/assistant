import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSourceFetcher } from "../scripts/lib/stock-http.mjs";
import { findCompanySources } from "../scripts/lib/stock-sources.mjs";
import { ENTITY, EXAMPLE, HOUR, OTHER, SITES, TIMES, inStockWorld, isin } from "./fixtures/stock-world.mjs";

/** The made-up company as it is listed, before anything says where it publishes. */
const LISTED = Object.freeze({ ...EXAMPLE, ticker: null, identifiers: {} });
const REPORT = Object.freeze({ id: "q3", title: "Example AB: Interim report January–September 2026", at: "2026-11-12T06:30:00Z", tags: [":regulatory", ":regulatory:mar", "sub:report:interim:q3"] });
const DEAL = Object.freeze({ id: "deal", title: "Example AB acquires Sample Fitness Oy", at: "2026-11-27T07:00:00Z", tags: [":regulatory", ":regulatory:mar"] });

/** The lookup on its own, at the simulated sites. */
function lookUp(world, security, { maxRequests = 20 } = {}) {
  const fetcher = createSourceFetcher({ fetchImpl: world.fetch, now: world.now, sleep: async () => {}, maxRequests });
  return findCompanySources(security, { fetcher, now: world.now() });
}

const asked = (world, host) => world.requests.map(({ url }) => new URL(url)).filter((url) => url.host === host && url.pathname !== "/robots.txt");
const show = async (world, id) => (await world.stocks(["show", "--id", id])).telegramText;

describe("Where a company publishes", () => {
  it("is found by the share's ISIN, whatever its page is called", async () =>
    inStockWorld({}, async (world) => {
      world.atMfn = { name: "NEB", slug: "neb-group", tickers: ["XSTO:NEB A", "XSTO:NEB B"] };
      world.releases.mfn.push(REPORT);
      const found = await lookUp(world, { ...LISTED, companyName: "Nordiska Exempelbanken AB" });
      assert.deepEqual(found, { identifiers: { mfnSlug: "neb-group", mfnEntityId: ENTITY, cisionSlug: null }, name: "NEB", ticker: "NEB B", problems: [], outOfBudget: false });
    }));

  it("is not an MFN page that only lists its report dates", async () =>
    inStockWorld({}, async (world) => {
      world.broken.set(SITES.mfn, 400);
      const { identifiers, problems } = await lookUp(world, LISTED);
      assert.deepEqual([identifiers, problems], [{ mfnSlug: "example" }, []]);
    }));

  it("is not a page it has left", async () =>
    inStockWorld({}, async (world) => {
      Object.assign(world.newsrooms, { example: "Example", "ab-example": "AB Example" });
      world.releases.cision.push({ newsroom: "example", id: "old", title: "Example: Interim report January–March 2018", at: "2018-04-20T06:00:00Z" }, { newsroom: "ab-example", id: "new", title: "Interim report January–September 2026", at: "2026-10-22T06:00:00Z" });
      const { identifiers } = await lookUp(world, { ...LISTED, companyName: "Example, AB" });
      assert.deepEqual([identifiers.cisionSlug, identifiers.mfnEntityId], ["ab-example", null], "MFN has only a release from 2024");
    }));

  it("is not another company's newsroom that names it, unless the releases carry its ISIN and the name has all of its own", async () => {
    for (const [name, body, expected] of [
      ["Example Cars AB", "", null],
      ["X & E Example AB", `The share (${LISTED.isin}) is listed on Nasdaq Stockholm.`, "their-newsroom"],
      ["Sample Bank AB", `The certificate follows the share ${LISTED.isin}.`, null],
    ]) {
      await inStockWorld({}, async (world) => {
        world.newsrooms["their-newsroom"] = name;
        for (const id of ["a", "b"]) world.releases.cision.push({ newsroom: "their-newsroom", id, title: `Example: a release (${id})`, body, at: "2026-12-01T07:00:00Z" });
        assert.equal((await lookUp(world, LISTED)).identifiers.cisionSlug ?? null, expected, name);
      });
    }
  });

  it("says what could not be looked up, and asks a site that doesn't answer once only", async () =>
    inStockWorld({}, async (world) => {
      world.releases.mfn.push(REPORT);
      world.broken.set(SITES.cision, 503);
      const { identifiers, problems } = await lookUp(world, { ...LISTED, identifiers: { cisionSlug: "example-ab" } });
      assert.deepEqual(identifiers, { mfnSlug: "example", mfnEntityId: ENTITY }, "nothing about Cision");
      assert.equal(problems.length, 1);
      assert.match(problems[0], /^Cision could not be checked: .*503/);
      assert.equal(asked(world, SITES.cision).length, 1);
    }));

  it("is kept when MFN's search doesn't know the share, as long as it is in use", async () => {
    for (const [releases, expected] of [[[REPORT], ENTITY], [[], null]]) {
      await inStockWorld({}, async (world) => {
        world.atMfn = { isins: [] };
        world.releases.mfn.push(...releases);
        const { identifiers } = await lookUp(world, { ...LISTED, identifiers: { mfnSlug: "example", mfnEntityId: ENTITY } });
        assert.equal(identifiers.mfnEntityId, expected);
      });
    }
  });

  it("is given up when a known page is another company's or has nothing newer than from long ago, not when it is just empty or gone", async () => {
    const known = { ...LISTED, identifiers: { cisionSlug: "example-ab" } };
    for (const [name, releases, expected] of [
      ["Example AB", ["2026-10-22T06:00:00Z"], { cisionSlug: "example-ab" }],
      ["Example AB", ["2018-04-20T06:00:00Z"], { cisionSlug: null }],
      ["Example Cars AB", ["2026-10-22T06:00:00Z"], { cisionSlug: null }],
      ["Example AB", [], {}],
      [null, [], {}],
    ]) {
      await inStockWorld({}, async (world) => {
        if (name) world.newsrooms["example-ab"] = name;
        for (const at of releases) world.releases.cision.push({ newsroom: "example-ab", id: at, title: "Interim report", at });
        assert.deepEqual((await lookUp(world, known)).identifiers, { mfnSlug: "example", mfnEntityId: null, ...expected }, `${name}: ${releases}`);
        // Once the company is found elsewhere, an empty page is no loss.
        world.releases.mfn.push(REPORT);
        assert.deepEqual((await lookUp(world, known)).identifiers, { mfnSlug: "example", mfnEntityId: ENTITY, cisionSlug: expected.cisionSlug ?? null });
      });
    }
  });

  it("is looked up for Nordic shares only, with few requests", async () =>
    inStockWorld({}, async (world) => {
      assert.equal(await lookUp(world, { ...LISTED, exchange: "XNAS", isin: isin("US000000000") }), null);
      assert.equal(world.requests.length, 0);
      await lookUp(world, LISTED);
      assert.ok(world.requests.length <= 12, `${world.requests.length} requests`);
      assert.equal((await lookUp(world, LISTED, { maxRequests: 3 })).outOfBudget, true);
    }));
});

describe("A followed stock", () => {
  it("gets the source nobody had found, what came out since the user followed it once, and new reports at once", async () =>
    inStockWorld({}, async (world) => {
      world.releases.mfn.push({ id: "q2", title: "Example AB: Half-year report January–June 2026", at: "2026-08-20T06:30:00Z", tags: [":regulatory", "sub:report:interim:q2"] }, REPORT, DEAL);
      const id = world.follow(LISTED, { since: "2026-11-08T10:00:00.000Z" });
      await world.runsUntil("2026-12-15T12:30:00Z");
      assert.equal(world.chat.length, 1, world.texts().join("\n---\n"));
      const [late] = world.texts();
      assert.match(late, /Found late/);
      assert.match(late, /Interim report January–September 2026/);
      assert.match(late, /acquires Sample Fitness Oy/);
      assert.doesNotMatch(late, /Half-year report/, "from before they followed it");

      world.releases.mfn.push({ id: "offer", title: "Example AB: Sample Holding announces a public offer to the shareholders of Example AB", at: "2026-12-15T12:45:00Z", tags: [":regulatory", ":regulatory:mar"] });
      await world.runsUntil("2026-12-15T13:30:00Z");
      assert.equal(world.chat.length, 2);
      assert.match(world.texts()[1], /public offer/);
      assert.match(await show(world, id), /Company releases via MFN: last checked/);
    }));

  it("is followed to where the company moves", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(OTHER, { since: "2026-12-01T08:00:00.000Z" });
      world.releases.cision.push({ id: "last", title: "Other AB: Interim report January–September 2026", at: "2026-10-28T06:00:00Z" });
      await world.runsUntil("2026-12-20T12:30:00Z");
      Object.assign(world, { isins: [OTHER.isin], atMfn: { name: "Other", slug: "other", tickers: ["XSTO:OTHR"] } });
      world.releases.mfn = [{ id: "moved", title: "Other AB: Year-end report 2026", at: "2027-02-10T06:30:00Z", tags: [":regulatory", "sub:report:annual", "sub:report:interim:q4"] }];
      await world.runsUntil("2027-03-05T12:30:00Z", { every: 24 });
      assert.equal(world.texts().filter((text) => /Year-end report 2026/.test(text)).length, 1, world.texts().join("\n---\n"));
      assert.match(await show(world, id), /Company releases via MFN: last checked/);
    }));

  it("keeps a source that works when a look finds nothing or fails", async () => {
    for (const goesWrong of [
      (world) => world.broken.set(SITES.mfnPages, 500),
      (world) => (world.atMfn = { isins: [] }),
      // The feed is empty in the hour of the look.
      (world) => world.broken.set(SITES.mfn, () => (world.now().toISOString().startsWith("2026-12-20T08") ? { status: 200, body: '{"items":[]}' } : null)),
    ]) {
      await inStockWorld({}, async (world) => {
        world.releases.mfn.push(REPORT);
        const id = world.follow(EXAMPLE, { since: "2026-11-20T08:00:00.000Z" });
        goesWrong(world);
        await world.runsUntil("2026-12-22T12:30:00Z");
        assert.ok(asked(world, SITES.mfnPages).some(({ pathname }) => pathname === "/search/companies"), "it did look");
        assert.match(await show(world, id), /Company releases via MFN: last checked 22 Dec/);
        assert.equal(world.chat.length, 0);
      });
    }
  });

  it("is looked up again a day after a look that failed", async () =>
    inStockWorld({}, async (world) => {
      world.releases.mfn.push(REPORT);
      world.follow(LISTED, { since: "2026-11-08T10:00:00.000Z" });
      world.broken.set(SITES.mfnPages, 503);
      await world.runsUntil("2026-12-14T20:30:00Z");
      assert.equal(asked(world, SITES.mfnPages).length, 1);
      world.broken.delete(SITES.mfnPages);
      await world.runsUntil("2026-12-15T12:30:00Z");
      assert.match(world.texts().join("\n"), /Interim report January–September 2026/);
    }));

  it("never gets back a source the user removed, and keeps the one they set", async () =>
    inStockWorld({}, async (world) => {
      world.releases.mfn.push(REPORT);
      world.newsrooms["example-ab"] = "Example AB";
      world.releases.cision.push({ newsroom: "example-ab", id: "r", title: "Example AB: Interim report January–September 2026", at: "2026-11-12T06:30:00Z" });
      const id = world.follow(LISTED, { since: "2026-11-20T08:00:00.000Z" });
      await world.run();
      const view = await show(world, id);
      assert.match(view, /via MFN: last checked/);
      assert.match(view, /via Cision: last checked/);
      const saved = await world.stocks(["settings", "--json-stdin"], { id, sources: { mfnEntityId: null, cisionSlug: "other-ab" } });
      assert.equal(saved.ok, true);
      await world.runsUntil("2027-01-20T12:30:00Z", { every: 12 });
      assert.doesNotMatch(await show(world, id), /via MFN/);
      assert.ok(asked(world, SITES.cision).at(-1).pathname.startsWith("/other-ab/"));
    }));

  it("doesn't take what a corrected address shows of the time before for news", async () =>
    inStockWorld({}, async (world) => {
      world.newsrooms["other"] = "Other Sweden AB";
      world.releases.cision.push({ newsroom: "other", id: "theirs", title: "Other Sweden AB: a release", at: "2026-12-01T06:00:00Z" });
      const months = ["2026-04-28", "2026-07-15", "2026-10-28"];
      for (const day of months) world.releases.cision.push({ id: day, title: `Other AB: Interim report ${day}`, at: `${day}T06:00:00Z` });
      world.releases.cision.push({ id: "since", title: "Other AB acquires Sample Fitness Oy", at: "2026-12-02T06:00:00Z" });
      const id = world.follow({ ...OTHER, identifiers: { cisionSlug: "other" } }, { since: "2026-11-20T08:00:00.000Z" });
      await world.runsUntil("2026-12-15T12:30:00Z");
      const before = world.chat.length;
      assert.equal((await world.stocks(["settings", "--json-stdin"], { id, sources: { cisionSlug: "other-ab" } })).ok, true);
      await world.runsUntil("2026-12-16T12:30:00Z");
      const since = world.texts().slice(before).join("\n");
      assert.match(since, /acquires Sample Fitness Oy/);
      for (const day of months) assert.doesNotMatch(since, new RegExp(day));
    }));
});

describe("A company whose releases Hilla can't find", () => {
  const GAP = /I haven't found where it publishes them/;

  it("is said wherever its sources or news are shown, and looked up every week", async () =>
    inStockWorld({}, async (world) => {
      world.isins = [];
      const preview = await world.stocks(["add", "--json-stdin"], { security: LISTED });
      assert.match(preview.telegramText, /I haven't found where the company publishes its own releases/);
      assert.doesNotMatch(preview.telegramText, /Cision|via MFN/, "one line instead of one per distributor");
      const id = world.follow(LISTED);
      await world.runsUntil("2026-12-28T12:30:00Z");
      assert.match(await show(world, id), GAP);
      const events = await world.stocks(["events", "--id", id]);
      assert.match(events.telegramText, GAP);
      assert.doesNotMatch(events.telegramText, /Nothing new found/);
      const looks = asked(world, SITES.mfnPages).filter(({ pathname }) => pathname === "/search/companies");
      assert.equal(looks.length, 3, "14, 21 and 28 December");
      assert.equal(world.chat.length, 0, "and is no message of its own");
    }));

  it("is not said of one whose releases come with its country's", async () =>
    inStockWorld({}, async (world) => {
      world.isins = [];
      const id = world.follow(LISTED);
      await world.run();
      assert.match(await show(world, id), GAP);
      world.releases.country.push({ id: "3386019", isin: LISTED.isin, title: "Example AB signs an agreement with Sample Fitness Oy", at: "2026-12-14T08:30:00Z" });
      await world.runsUntil("2026-12-14T10:30:00Z");
      assert.doesNotMatch(await show(world, id), GAP);
    }));

  it("costs a run no more than two looks, and none that it can't finish", async () =>
    inStockWorld({}, async (world) => {
      world.isins = [];
      for (let index = 1; index <= 5; index += 1) world.follow({ ...LISTED, companyName: `Example${index} AB`, isin: isin(`SE00000001${index}`) });
      const looks = () => asked(world, SITES.mfnPages).length;
      for (const expected of [2, 4, 5, 5]) {
        await world.runsUntil(new Date(world.now().getTime() + HOUR).toISOString());
        assert.equal(looks(), expected);
      }
      const { stockWatch } = TIMES;
      const inHours = (hours) => new Date(world.now().getTime() + hours * HOUR).toISOString();
      await world.run(inHours(8 * 24), { schedules: { stockWatch: { ...stockWatch, limits: { ...stockWatch.limits, maxRequestsPerRun: 3 } } } });
      const before = looks();
      await world.runsUntil(inHours(1));
      assert.equal(looks(), before + 2, "again an hour later");
    }));
});
