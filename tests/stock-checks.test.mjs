// How the hourly stock command reads its sources again after trouble, and what it makes of the time in between.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EXAMPLE, HOUR, SITES, hoursBetween, inStockWorld, outageMessages } from "./fixtures/stock-world.mjs";

const REFUSED = 403;
const DOWN = 503;

describe("Nasdaq's two lists of notices", { timeout: 60_000 }, () => {
  const halt = { id: "h1", company: "Nasdaq Stockholm AB", title: "Trading halt in Example AB", at: "2026-12-14T10:30:00Z" };
  const firstNorth = { ...EXAMPLE, exchange: "SSME" };
  const only = (list) => (url) => (url.pathname.endsWith(list) ? DOWN : null);

  it("keeps a halt from the main market's list when First North's can't be read", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.notices, only("firstNorthNotices"));
      world.notices.main.push(halt);
      await world.runsUntil("2026-12-17T11:30:00Z");
      assert.equal(world.chat.length, 1, "the halt, and not a word about the other market's list");
      assert.match(world.chat[0].text, /trading halted/);
      const { telegramText } = await world.stocks(["events", "--id", id, "--days", "1"]);
      assert.doesNotMatch(telegramText, /Not fully checked/, "the list for this stock's market is read");
    }));

  it("is only partly checked, and that is told, when the list of the stock's own market can't be read", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(firstNorth);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.notices, only("firstNorthNotices"));
      world.notices.main.push(halt);
      await world.runsUntil("2026-12-14T12:30:00Z");
      assert.equal(world.chat.length, 1, "what the other list says is kept");
      const { telegramText } = await world.stocks(["events", "--id", id]);
      assert.match(telegramText, /Not fully checked[\s\S]*Nasdaq exchange notices[\s\S]*First North/);
      await world.runsUntil("2026-12-16T12:30:00Z");
      assert.equal(outageMessages(world).length, 1);
      assert.match(outageMessages(world)[0].text, /only partly readable since .*, as the First North list, where this stock's notices come, could not be read \(HTTP 503\)\. I could miss trading halts/);
    }));

  it("knows which notices are older than the user's interest also when that list is first read days later", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(firstNorth, { since: "2026-12-14T08:00:00.000Z" });
      world.noticeEveryMs = 6 * HOUR;
      world.broken.set(SITES.notices, only("firstNorthNotices"));
      world.notices.firstNorth.push({ ...halt, id: "h0", at: "2026-12-13T10:30:00Z" }, { ...halt, id: "h1", title: "Example AB to be delisted", at: "2026-12-14T15:30:00Z" });
      await world.runsUntil("2026-12-14T18:30:00Z");
      world.broken.delete(SITES.notices);
      await world.runsUntil("2026-12-14T20:30:00Z");
      assert.deepEqual(world.state(id).events.map(({ title, baseline }) => [title, baseline]).sort(), [["Example AB to be delisted", false], ["Trading halt in Example AB", true]]);
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].text, /delist/);
    }));
});

describe("Trying a source again", { timeout: 60_000 }, () => {
  const checksOf = (world, host) => world.requests.filter(({ url }) => new URL(url).host === host && !url.endsWith("/robots.txt")).map(({ at }) => at);

  it("happens at the next hourly run, whatever the milliseconds it starts at", async () =>
    inStockWorld({ start: "2026-12-14T08:07:00.135Z" }, async (world) => {
      world.follow(EXAMPLE);
      await world.run();
      world.broken.set(SITES.mfn, "timeout");
      await world.run("2026-12-14T09:07:00.135Z");
      world.broken.delete(SITES.mfn);
      await world.run("2026-12-14T10:07:00.131Z");
      assert.deepEqual(checksOf(world, SITES.mfn).map((at) => at.slice(11, 16)), ["08:07", "09:07", "10:07"]);
    }));

  it("happens at least every six hours when the source only fails, and once a day when it refuses", async () => {
    for (const [answer, longest] of [[DOWN, 6], ["timeout", 6], [REFUSED, 24]]) {
      await inStockWorld({}, async (world) => {
        world.follow(EXAMPLE);
        world.broken.set(SITES.mfn, answer);
        await world.runsUntil("2026-12-19T09:30:00Z");
        const checks = checksOf(world, SITES.mfn);
        const pauses = checks.slice(1).map((at, index) => Math.round(hoursBetween(checks[index], at)));
        assert.equal(Math.max(...pauses), longest, `${answer}: ${pauses}`);
        assert.deepEqual(pauses.slice(0, 3), [1, 2, 4], "after a growing pause");
      });
    }
  });

  it("waits as long as the source asks, given in seconds or as a time, but no longer than a day", async () => {
    for (const [retryAfter, next] of [["10800", "12:07"], ["Mon, 14 Dec 2026 11:50:00 GMT", "12:07"], ["31536000", "09:07"], ["soon", "10:07"]]) {
      await inStockWorld({}, async (world) => {
        world.follow(EXAMPLE);
        await world.run();
        world.broken.set(SITES.mfn, () => ({ status: 429, headers: { "retry-after": retryAfter } }));
        await world.run("2026-12-14T09:07:00.100Z");
        world.broken.delete(SITES.mfn);
        await world.runsUntil("2026-12-15T09:30:00Z");
        assert.equal(checksOf(world, SITES.mfn)[2].slice(11, 16), next, retryAfter);
      });
    }
  });

  it("reads the site's rules again at the next run when they couldn't be read", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      world.robots.set(SITES.mfn, DOWN);
      await world.run();
      assert.deepEqual(checksOf(world, SITES.mfn), [], "unknown rules allow nothing");
      assert.notEqual(world.state(id).sources.mfn.health, "blocked", "the site hasn't refused anything");
      world.robots.delete(SITES.mfn);
      await world.run("2026-12-14T09:07:00.090Z");
      assert.equal(checksOf(world, SITES.mfn).length, 1);
      assert.equal(world.state(id).sources.mfn.health, "ok");
    }));
});

describe("Catching up", { timeout: 60_000 }, () => {
  it("says which time it couldn't see when a list no longer reaches back to the outage", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      world.noticeEveryMs = HOUR / 4;
      await world.runsUntil("2026-12-14T09:30:00Z");
      const { telegramText: before } = await world.stocks(["events", "--id", id]);
      assert.match(before, /^Nothing new found/, "twenty notices reach back further than an hour");
      world.broken.set(SITES.notices, DOWN);
      await world.runsUntil("2026-12-15T13:30:00Z");
      assert.equal(outageMessages(world).length, 1);
      world.broken.delete(SITES.notices);
      await world.runsUntil("2026-12-15T19:30:00Z");
      const messages = outageMessages(world);
      assert.equal(messages.length, 2);
      assert.match(messages[1].text, /works again/);
      assert.match(messages[1].text, /haven't seen what came out between Mon 14 Dec, 10:07 and Tue 15 Dec, \d\d:\d\d/s);
      const { telegramText } = await world.stocks(["events", "--id", id, "--days", "3"]);
      assert.doesNotMatch(telegramText, /^Nothing new/, "what came out then is unknown");
      assert.match(telegramText, /Nasdaq exchange notices.*between 14 Dec, 10:07 and 15 Dec, \d\d:\d\d/);
    }));

  it("doesn't take what came out after the user began to follow a stock for history, also when the source works days later", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE, { since: "2026-12-14T08:00:00.000Z" });
      world.releases.mfn.push(
        { id: "r0", title: "Example AB issues a profit warning", at: "2026-12-10T07:00:00Z", tags: [":regulatory", ":regulatory:mar"] },
        { id: "r1", title: "Example AB acquires Sample Fitness Oy", at: "2026-12-15T07:00:00Z", tags: [":regulatory", ":regulatory:mar"] },
      );
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-18T09:30:00Z");
      world.broken.delete(SITES.mfn);
      await world.runsUntil("2026-12-18T20:00:00Z");
      const text = world.texts().at(-1);
      assert.match(text, /Found late[\s\S]*acquires Sample Fitness/);
      assert.doesNotMatch(text, /profit warning/, "from before");
      assert.equal(world.state(id).events.find(({ title }) => /profit warning/.test(title)).baseline, true);
    }));

  it("calls only what came out during the pause found after one", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T20:30:00Z");
      world.releases.mfn.push(
        { id: "r1", title: "Example AB acquires Sample Fitness Oy", at: "2026-12-15T02:00:00Z", tags: [":regulatory", ":regulatory:mar"] },
        { id: "r2", title: "Example AB issues a profit warning", at: "2026-12-15T07:00:00Z", tags: [":regulatory", ":regulatory:mar"] },
      );
      // The computer slept all night.
      await world.run("2026-12-15T07:07:00.120Z");
      const flags = Object.fromEntries(world.state(id).events.map(({ title, catchUp }) => [title.split(" ")[2], Boolean(catchUp)]));
      assert.deepEqual(flags, { acquires: true, issues: false });
    }));
});
