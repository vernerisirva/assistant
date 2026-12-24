// A report that was due and hasn't been found: the user is told, once, instead of never knowing that it was missed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EXAMPLE, OTHER, SITES, inStockWorld, isin } from "./fixtures/stock-world.mjs";

const OFFICIAL = [":regulatory"];
const Q3_DUE = ["2026-12-16", "07:30", "Kvartalsrapport 2026-Q3"];
/** How many reports the user has been told are missing; one message can name several. */
const told = (world) => world.texts().join("\n").split("not found**").length - 1;
const calendarFile = (...events) => ["BEGIN:VCALENDAR", ...events.flatMap(([day, summary]) => ["BEGIN:VEVENT", `DTSTART;VALUE=DATE:${day}`, `SUMMARY:${summary}`, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");

/** Runs a few times a day, where only the day matters. */
const FEW = { every: 6 };

/** A followed company whose report is due on 16 December, a Wednesday, according to MFN. */
async function withReportDue(options, body) {
  await inStockWorld(options, async (world) => {
    world.calendar = [Q3_DUE, ["2027-02-12", "08:00", "Bokslutskommuniké 2026"]];
    await body(world, world.follow(EXAMPLE));
  });
}

describe("A report that was due and hasn't been found", { timeout: 90_000 }, () => {
  it("is told once, when it is two days late by a third party's calendar", () =>
    withReportDue({}, async (world, id) => {
      await world.runsUntil("2026-12-17T20:30:00Z", FEW);
      await world.runsUntil("2026-12-18T05:30:00Z");
      assert.deepEqual(world.texts(), [], "not at night");
      await world.runsUntil("2026-12-18T09:30:00Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].at, /^2026-12-18T06:07/, "in the morning, at seven");
      assert.equal(
        world.texts()[0],
        [
          "**Example AB (EXAM B) — Q3 2026 report not found**",
          "MFN's financial calendar had it on 16 Dec, and I haven't found it. It may be late, or out where I don't look. I keep looking, and tell you if I find it.",
          "Where you can look: https://mfn.se/all/a/example",
        ].join("\n"),
      );
      const { telegramText } = await world.stocks(["events", "--id", id, "--days", "3"]);
      assert.match(telegramText, /report not found: “Q3 2026 report, due 2026-12-16” \(my own note\)/);
      const { events } = world.state(id);
      const brief = await world.stocks(["analysis-brief", "--event", events.find(({ type }) => type === "report_missing").id]);
      assert.equal(brief.status, "not_official", "nothing in it to analyse");
      await world.runsUntil("2027-01-12T09:30:00Z", FEW);
      assert.equal(world.chat.length, 1);
      assert.equal(world.state(id).events.some(({ type }) => type === "report_missing"), false, "and no longer than two weeks among the news");
    }));

  it("is told the next morning when the company itself gave the date", () =>
    inStockWorld({}, async (world) => {
      world.follow(OTHER);
      world.releases.cision.push({ id: "11", title: "Other AB publishes its interim report Q3 2026 on 16 December 2026", at: "2026-12-14T12:00:00Z" });
      await world.runsUntil("2026-12-16T20:30:00Z", FEW);
      await world.runsUntil("2026-12-17T09:30:00Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].at, /^2026-12-17T06:07/);
      assert.match(world.texts()[0], /The company gave 16 Dec as its date, and I haven't found it\..*\nWhere you can look: https:\/\/news\.cision\.com\/other-ab$/);
    }));

  it("is told by the company's own date when a third party has another for the same report", () =>
    inStockWorld({}, async (world) => {
      world.calendar = [["2026-12-15", "07:30", "Kvartalsrapport 2027-Q2"]];
      world.follow(EXAMPLE);
      world.releases.mfn.push({ id: "date", title: "Example AB publishes its half-year report May–October 2026/27 on 16 December 2026", at: "2026-12-14T12:00:00Z", tags: OFFICIAL });
      await world.runsUntil("2026-12-19T09:30:00Z", FEW);
      assert.equal(told(world), 1);
      assert.match(world.texts()[0], /— half-year report 2026\/27 not found\*\*\nThe company gave 16 Dec as its date/);
    }));

  it("is told of a company that publishes only through its country's list, without a page to look at", () =>
    inStockWorld({}, async (world) => {
      world.isins = [];
      world.follow({ ...EXAMPLE, identifiers: {} });
      world.notices.main.push({ id: "date", company: "Example AB", title: "Example AB: Example AB publishes its interim report Q3 2026 on 16 December 2026", at: "2026-12-14T12:00:00Z" });
      await world.runsUntil("2026-12-17T14:30:00Z", FEW);
      assert.equal(world.chat.length, 1);
      assert.match(world.texts()[0], /— Q3 2026 report not found\*\*\nThe company gave 16 Dec as its date, .* tell you if I find it\.$/);
    }));

  it("isn't told when it came, on its day, before it, or before the message went out", async () => {
    for (const at of ["2026-12-16T06:30:00Z", "2026-12-15T09:00:00Z", "2026-12-18T01:30:00Z"]) {
      await withReportDue({}, async (world, id) => {
        world.releases.mfn.push({ id: "q3", title: "Example AB: Interim report January–September 2026", at, tags: OFFICIAL });
        await world.runsUntil("2026-12-17T20:30:00Z", FEW);
        await world.runsUntil("2026-12-18T07:30:00Z");
        await world.runsUntil("2026-12-20T14:30:00Z", FEW);
        assert.equal(world.chat.length, 1, at);
        assert.match(world.texts()[0], /— Q3 2026 report published\*\*/, at);
        assert.equal(world.state(id).events.some(({ type }) => type === "report_missing"), false, at);
      });
    }
  });

  it("comes as any other report when it is found after all", () =>
    withReportDue({}, async (world, id) => {
      world.releases.mfn.push({ id: "q3", title: "Example AB: Interim report January–September 2026", at: "2026-12-21T07:00:00Z", tags: OFFICIAL });
      await world.runsUntil("2026-12-20T20:30:00Z", FEW);
      await world.runsUntil("2026-12-21T13:30:00Z", { every: 2 });
      assert.deepEqual(world.texts().map((text) => text.split("\n")[0]), ["**Example AB (EXAM B) — Q3 2026 report not found**", "**Example AB (EXAM B) — Q3 2026 report published**"]);
      const { telegramText } = await world.stocks(["events", "--id", id, "--days", "7"]);
      assert.doesNotMatch(telegramText, /not found/);
    }));

  it("names what the company released that day, as its headline may not say that it is the report", () =>
    inStockWorld({}, async (world) => {
      world.follow(OTHER);
      world.releases.cision.push(
        { id: "11", title: "Other AB publishes its interim report Q3 2026 on 16 December 2026", at: "2026-12-14T12:00:00Z" },
        { id: "12", title: "Other AB opens a new office", at: "2026-12-15T12:00:00Z" },
        { id: "13", title: "Continued volume growth in a dynamic market", at: "2026-12-16T06:30:00Z" },
      );
      await world.runsUntil("2026-12-17T14:30:00Z", FEW);
      assert.equal(world.chat.length, 1);
      assert.match(world.texts()[0], /and I haven't found it\. It may be “Continued volume growth in a dynamic market”, which the company released on 16 Dec: https:\/\/news\.cision\.com\/other-ab\/r\/\S+13\S*$/);
    }));

  it("is told only once its releases could be read again", () =>
    withReportDue({}, async (world) => {
      await world.runsUntil("2026-12-15T12:30:00Z", FEW);
      world.broken.set(SITES.mfn, 503);
      await world.runsUntil("2026-12-20T12:30:00Z", FEW);
      assert.equal(told(world), 0);
      assert.equal(world.chat.length, 1, "the outage, which says that something may be missed");
      world.broken.clear();
      await world.runsUntil("2026-12-21T14:30:00Z", FEW);
      assert.equal(told(world), 1);
    }));

  it("isn't told of a date that had passed when it was first seen, or that has moved", () =>
    inStockWorld({}, async (world) => {
      world.calendar = [["2027-01-20", "07:30", "Kvartalsrapport 2026-Q4"]];
      world.broken.set("tools.eurolandir.com", () => ({ status: 200, headers: { "content-type": "text/calendar" }, body: calendarFile(["20261210", "Interim report Q3 2026"], ["20270512", "Interim report Q1 2027"]) }));
      const id = world.follow({ ...EXAMPLE, identifiers: { ...EXAMPLE.identifiers, eurolandCode: "se-exam" } }, { since: "2026-12-14T08:00:00.000Z" });
      await world.runsUntil("2027-01-19T12:30:00Z", FEW);
      world.calendar = [["2027-01-28", "07:30", "Kvartalsrapport 2026-Q4"]];
      await world.runsUntil("2027-01-25T12:30:00Z", FEW);
      assert.deepEqual(world.state(id).calendar.entries.map(({ date }) => date).sort(), ["2026-12-10", "2027-01-28", "2027-05-12"]);
      assert.equal(told(world), 0);
    }));

  it("isn't told to a user who doesn't want that stock's reports or messages", async () => {
    for (const change of [{ monitoring: { reports: false } }, { notificationLevel: "critical" }, { notificationLevel: "off" }, { status: "paused" }]) {
      await withReportDue({}, async (world, id) => {
        await world.runsUntil("2026-12-15T12:30:00Z", FEW);
        const { ok } = await world.stocks(["settings", "--json-stdin"], { id, ...change });
        assert.equal(ok, true, JSON.stringify(change));
        await world.runsUntil("2026-12-19T14:30:00Z", FEW);
        assert.deepEqual(world.texts(), [], JSON.stringify(change));
      });
    }
  });

  it("is told once for two shares of one company", () =>
    withReportDue({}, async (world) => {
      const other = isin("SE000000003");
      world.isins.push(other);
      world.follow({ ...EXAMPLE, ticker: "EXAM A", shareClass: "A", isin: other });
      await world.runsUntil("2026-12-19T14:30:00Z", FEW);
      assert.equal(told(world), 1);
    }));

  it("isn't sent again when it didn't arrive and the report has been found meanwhile", () =>
    withReportDue({}, async (world) => {
      world.telegram = false;
      await world.runsUntil("2026-12-18T00:30:00Z", FEW);
      await world.runsUntil("2026-12-18T06:30:00Z");
      world.telegram = true;
      world.releases.mfn.push({ id: "q3", title: "Example AB: Interim report January–September 2026", at: "2026-12-18T06:45:00Z", tags: OFFICIAL });
      await world.runsUntil("2026-12-19T12:30:00Z");
      assert.deepEqual(world.texts().map((text) => text.split("\n")[0]), ["**Example AB (EXAM B) — Q3 2026 report published**"]);
    }));
});
