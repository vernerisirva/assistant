// What the hourly stock command remembers: what it has told, what didn't arrive, and for how long.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DAY, EXAMPLE, HOUR, inStockWorld, localHour } from "./fixtures/stock-world.mjs";

const INSIDE = [":regulatory", ":regulatory:mar"];
const warning = { id: "warning", title: "Example AB issues a profit warning", at: "2026-12-14T09:40:00Z", tags: INSIDE };
const acquisition = { id: "acquisition", title: "Example AB acquires Sample Fitness Oy", at: "2026-12-14T09:45:00Z", tags: INSIDE };
const mentions = (world, words) => world.chat.filter(({ text }) => text.includes(words)).length;

/** An article every half hour, for so many days. */
const manyArticles = (from, days) => Array.from({ length: days * 48 }, (_, index) => ({ id: `n${index}`, title: `Example AB in the news, story ${index}`, at: new Date(Date.parse(from) + index * (HOUR / 2)).toISOString() }));

describe("What the user has been told", { timeout: 60_000 }, () => {
  it("is not told again, however long the source goes on listing it", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.releases.mfn.push(warning, acquisition);
      await world.runsUntil("2026-12-15T09:30:00Z");
      const told = world.chat.length;
      assert.equal(mentions(world, "profit warning"), 1);
      assert.equal(mentions(world, "Sample Fitness"), 1);
      // Four months on, and a year.
      for (const day of ["2027-04-14", "2027-04-15", "2027-04-16", "2027-08-20", "2027-08-21", "2027-12-20", "2027-12-21", "2027-12-22"]) await world.run(`${day}T09:07:00.100Z`);
      assert.deepEqual(world.texts().slice(told), []);
      assert.deepEqual(world.state(id).events.map(({ title }) => title).sort(), [acquisition.title, warning.title], "and it can still be looked up");
    }));

  it("stays known when hundreds of articles have come since", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.releases.mfn.push(acquisition);
      world.news = manyArticles("2026-12-14T10:00:00Z", 12);
      await world.runsUntil("2026-12-24T09:30:00Z", { every: 4 });
      const { events } = world.state(id);
      assert.ok(events.filter(({ evidence }) => evidence === "news").length >= 90, "the latest articles are there");
      assert.ok(events.some(({ title }) => title === acquisition.title), "and so is the company's own release from before them");
      assert.equal(mentions(world, "Sample Fitness"), 1);
    }));

  it("doesn't come to include old releases from before they followed the stock", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      world.releases.mfn = Array.from({ length: 25 }, (_, index) => ({ id: `old-${index}`, title: `Example AB acquires Old Company ${index} AB`, at: new Date(Date.parse("2026-12-01T07:00:00Z") - index * 6 * DAY).toISOString(), tags: INSIDE }));
      world.news = manyArticles("2026-12-14T10:00:00Z", 12);
      await world.runsUntil("2026-12-24T09:30:00Z", { every: 4 });
      assert.deepEqual(world.texts(), []);
    }));

  it("is forgotten after two years, and not told again even then", async () =>
    inStockWorld({ start: "2024-11-01T08:07:00.100Z" }, async (world) => {
      const id = world.follow(EXAMPLE, { since: "2024-10-28T08:00:00.000Z" });
      await world.run();
      world.releases.mfn.push({ ...warning, at: "2024-11-01T09:40:00Z" }, { ...acquisition, at: "2026-10-01T09:40:00Z" });
      await world.run("2024-11-01T10:07:00.100Z");
      assert.equal(world.chat.length, 1);
      for (const day of ["2026-11-10", "2026-11-11", "2026-11-12"]) await world.run(`${day}T09:07:00.100Z`);
      assert.deepEqual(world.state(id).events.map(({ title }) => title), [acquisition.title]);
      assert.equal(mentions(world, "profit warning"), 1);
      const { alerts } = await world.stocks(["alerts", "--days", "365"]);
      assert.deepEqual(alerts.map(({ kind }) => kind), ["missed"], "the messages themselves go after three months");
    }));
});

describe("A message that didn't arrive", { timeout: 60_000 }, () => {
  it("is sent again until it does, and says that it is late", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.releases.mfn.push(warning);
      world.telegram = false;
      await world.runsUntil("2026-12-16T09:30:00Z");
      world.telegram = true;
      await world.runsUntil("2026-12-17T20:30:00Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].text, /^Sent late: this was ready at 11:07 on Monday 14 Dec\.\n\n\*\*Example AB/);
      assert.match(world.chat[0].text, /profit warning/);
      const { alerts } = await world.stocks(["alerts"]);
      assert.deepEqual(alerts.map(({ delivery }) => delivery), ["delivered"]);
    }));

  it("comes soon after a short trouble", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.releases.mfn.push(warning);
      world.telegram = false;
      await world.runsUntil("2026-12-14T10:30:00Z");
      world.telegram = true;
      await world.runsUntil("2026-12-14T20:30:00Z");
      assert.deepEqual(world.chat.map(({ at }) => at.slice(0, 13)), ["2026-12-14T11"]);
    }));

  it("waits for the morning like any other, unless it can't wait", async () => {
    for (const [release, hours] of [[acquisition, [7]], [warning, [23]]]) {
      await inStockWorld({ start: "2026-12-14T17:07:00.100Z" }, async (world) => {
        world.follow(EXAMPLE);
        await world.runsUntil("2026-12-14T18:30:00Z");
        world.releases.mfn.push({ ...release, at: "2026-12-14T18:50:00Z" });
        // Ready at 20:07 and 21:07, after two tries to have it analysed; Telegram is back at half past ten.
        world.telegram = false;
        await world.runsUntil("2026-12-14T21:30:00Z");
        world.telegram = true;
        await world.runsUntil("2026-12-15T20:30:00Z");
        assert.deepEqual(world.chat.map(({ at }) => localHour(at)), hours, release.id);
      });
    }
  });

  it("doesn't hold up the next one, when it is one that Telegram won't take", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.telegram = (text) => !text.includes("Sample Fitness");
      world.releases.mfn.push(acquisition, { ...warning, at: "2026-12-14T10:50:00Z" });
      const before = world.requests.length;
      await world.runsUntil("2026-12-14T13:30:00Z");
      assert.equal(mentions(world, "profit warning"), 1, "two hours later at most");
      assert.ok(world.requests.length > before);
      // It isn't tried for ever.
      let tries = 0;
      world.telegram = (text) => (tries += text.includes("Sample Fitness") ? 1 : 0) < 0;
      await world.runsUntil("2026-12-28T20:30:00Z", { every: 4 });
      assert.ok(tries >= 5 && tries <= 12, `${tries} more tries`);
      await world.run("2026-12-30T09:07:00.100Z");
      assert.equal(world.chat.length, 1);
      const { alerts } = await world.stocks(["alerts", "--days", "30"]);
      assert.deepEqual(alerts.map(({ delivery }) => delivery).sort(), ["delivered", "failed"], "and it is not said to have arrived");
    }));

  it("isn't sent any more once the user pauses all alerts", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.releases.mfn.push(warning);
      world.telegram = false;
      await world.runsUntil("2026-12-14T10:30:00Z");
      world.telegram = true;
      await world.stocks(["preferences", "--json-stdin"], { alertsPaused: true });
      await world.runsUntil("2026-12-15T09:30:00Z");
      await world.stocks(["preferences", "--json-stdin"], { alertsPaused: false });
      await world.runsUntil("2026-12-17T09:30:00Z", { every: 4 });
      assert.deepEqual(world.texts(), []);
    }));
});
