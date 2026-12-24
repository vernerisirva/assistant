// What the hourly stock command does when the public sites it reads stop working, and what it says about it.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DAY, EXAMPLE, OTHER, SITES, hoursBetween, inStockWorld, outageMessages } from "./fixtures/stock-world.mjs";

const REFUSED = 403;
const DOWN = 503;
const localHour = (iso) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Stockholm", hour: "2-digit", hourCycle: "h23" }).format(new Date(iso)));

describe("A source of official releases that stops working", { timeout: 60_000 }, () => {
  it("is not worth a message when it works again the same day, and what came out meanwhile is told", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, DOWN);
      world.releases.mfn.push({ id: "r1", title: "Example AB issues a profit warning", at: "2026-12-14T11:00:00Z", tags: [":regulatory", ":regulatory:mar"] });
      await world.runsUntil("2026-12-14T14:30:00Z");
      assert.deepEqual(world.texts(), []);
      world.broken.delete(SITES.mfn);
      await world.runsUntil("2026-12-14T20:30:00Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].text, /profit warning/);
      assert.match(world.chat[0].text, /found after a pause in checking/);
      await world.runsUntil("2026-12-18T20:00:00Z", { every: 4 });
      assert.equal(world.chat.length, 1, "it is told once");
    }));

  it("is told after a day and once more after a week, with what the user can do", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, REFUSED);
      await world.runsUntil("2026-12-16T09:30:00Z");
      await world.runsUntil("2026-12-26T09:30:00Z", { every: 4 });
      const messages = outageMessages(world);
      assert.equal(world.chat.length, messages.length, "nothing else happened");
      assert.equal(messages.length, 2, "twelve days of a refused source");
      const [first, second] = messages;
      const began = "2026-12-14T10:07:00Z";
      assert.ok(hoursBetween(began, first.at) >= 24 && hoursBetween(began, first.at) < 32, `${hoursBetween(began, first.at)} hours`);
      assert.match(first.text, /MFN/);
      assert.match(first.text, /since Mon 14 Dec, 11:07/, "in local time");
      assert.match(first.text, /HTTP 403/);
      assert.match(first.text, /could miss reports and other releases from Example AB/);
      assert.ok(hoursBetween(first.at, second.at) >= 7 * 24 && hoursBetween(first.at, second.at) < 8 * 24);
      assert.match(second.text, /still isn't working/);
      assert.match(second.text, /https:\/\/mfn\.se\/all\/a\/example/, "where to look instead");
      assert.match(second.text, /won't bring (?:it|this) up again/);
    }));

  it("is said to work again after the user was told to look for themselves, and lists what it missed", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, REFUSED);
      world.releases.mfn.push(
        { id: "r1", title: "Example AB appoints new sales director", at: "2026-12-15T07:00:00Z" },
        { id: "r2", title: "Example AB acquires Sample Fitness Oy", at: "2026-12-16T07:00:00Z", tags: [":regulatory", ":regulatory:mar"] },
        { id: "r3", title: "Example AB issues a profit warning", at: "2026-12-24T07:00:00Z", tags: [":regulatory", ":regulatory:mar"] },
      );
      await world.runsUntil("2026-12-24T09:30:00Z", { every: 4 });
      assert.equal(outageMessages(world).length, 2);
      world.broken.delete(SITES.mfn);
      const before = world.chat.length;
      await world.runsUntil("2026-12-26T20:00:00Z");
      // It came back at night: the profit warning is told at once, the rest in the morning.
      const after = world.chat.slice(before);
      assert.deepEqual(after.map(({ at }) => localHour(at)), [2, 7]);
      assert.match(after[0].text, /profit warning/);
      assert.match(after[1].text, /a source works again\*\*\nMFN: I've caught up[\s\S]*Found late[\s\S]*acquires Sample Fitness/);
      assert.doesNotMatch(world.texts().join("\n"), /sales director/, "an ordinary appointment is for the summary, not for a message");
    }));

  it("ends without a word when it worked again before the user had to do anything", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-16T09:30:00Z");
      assert.equal(world.chat.length, 1);
      world.broken.delete(SITES.mfn);
      await world.runsUntil("2026-12-28T20:00:00Z", { every: 4 });
      assert.equal(world.chat.length, 1);
    }));

  it("is one outage when it works for a moment in between", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      // Down, except for two hours every second day.
      world.broken.set(SITES.mfn, () => (Math.floor(world.now().getTime() / DAY) % 2 === 0 && world.now().getUTCHours() >= 6 && world.now().getUTCHours() < 14 ? null : DOWN));
      await world.runsUntil("2026-12-28T09:30:00Z", { every: 2 });
      const messages = outageMessages(world);
      assert.equal(messages.length, 2, "two weeks of it");
      assert.ok(hoursBetween(messages[0].at, messages[1].at) >= 7 * 24);
    }));

  it("is told again when it stops working months later", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-16T09:30:00Z");
      world.broken.delete(SITES.mfn);
      await world.runsUntil("2026-12-28T09:30:00Z", { every: 4 });
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-30T09:30:00Z");
      const messages = outageMessages(world);
      assert.equal(messages.length, 2);
      assert.match(messages[1].text, /since Mon 28 Dec/);
    }));

  it("is told when it has never worked since the user began to follow the stock", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE, { since: "2026-12-14T08:00:00.000Z" });
      world.broken.set(SITES.mfn, 404);
      await world.runsUntil("2026-12-16T09:30:00Z");
      assert.equal(outageMessages(world).length, 1);
      assert.match(world.chat[0].text, /MFN/);
    }));

  it("is told once for all the stocks it is read for, and names them", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      world.follow(OTHER);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.notices, DOWN);
      world.broken.set(SITES.cision, REFUSED);
      await world.runsUntil("2026-12-16T09:30:00Z");
      const messages = outageMessages(world);
      assert.equal(messages.length, 1);
      assert.match(messages[0].text, /Nasdaq.*trading halts.*Example AB and Other AB/);
      const cision = messages[0].text.split("\n").find((line) => /Cision/.test(line));
      assert.match(cision, /Other AB/);
      assert.doesNotMatch(cision, /Example AB/, "its releases don't come from there");
    }));

  it("waits for the morning", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T21:30:00Z");
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-17T09:30:00Z");
      const messages = outageMessages(world);
      assert.equal(messages.length, 1);
      assert.equal(localHour(messages[0].at), 7, messages[0].at);
      assert.ok(messages[0].at < "2026-12-16T07:00:00Z", "the first morning after a day");
    }));

  it("waits until alerts are on again, and is told only if it still doesn't work", async () => {
    for (const [stillDown, expected] of [[true, 1], [false, 0]]) {
      await inStockWorld({}, async (world) => {
        world.follow(EXAMPLE);
        await world.stocks(["preferences", "--json-stdin"], { alertsPaused: true });
        await world.runsUntil("2026-12-14T09:30:00Z");
        world.broken.set(SITES.mfn, DOWN);
        await world.runsUntil("2026-12-17T09:30:00Z");
        assert.deepEqual(world.texts(), []);
        if (!stillDown) world.broken.delete(SITES.mfn);
        await world.runsUntil("2026-12-17T20:30:00Z");
        await world.stocks(["preferences", "--json-stdin"], { alertsPaused: false });
        await world.runsUntil("2026-12-18T20:30:00Z");
        assert.equal(outageMessages(world).length, expected);
      });
    }
  });

  it("is not told for a stock the user wants no messages about, nor for a paused one", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE, { notificationLevel: "off" });
      const other = world.follow(OTHER);
      await world.stocks(["settings", "--json-stdin"], { id: other, status: "paused" });
      await world.runsUntil("2026-12-14T09:30:00Z");
      for (const host of [SITES.mfn, SITES.notices, SITES.cision]) world.broken.set(host, DOWN);
      await world.runsUntil("2026-12-17T09:30:00Z");
      assert.deepEqual(world.texts(), []);
    }));

  it("is only shown when asked for a source of news or report dates", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.news, DOWN);
      world.broken.set(SITES.mfnPages, DOWN);
      await world.runsUntil("2026-12-20T09:30:00Z", { every: 2 });
      assert.deepEqual(world.texts(), []);
      const { telegramText } = await world.stocks(["show", "--id", id]);
      assert.match(telegramText, /News \(Bing News search\): failing since 14 Dec,/);
      assert.match(telegramText, /MFN's calendar \(estimated\): failing since 15 Dec,/);
    }));

  it("is not told for a country's list the company never appears in, while its own releases are read", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.countryList, DOWN);
      await world.runsUntil("2026-12-16T09:30:00Z");
      assert.deepEqual(world.texts(), [], "it publishes through MFN");
      world.follow({ ...OTHER, identifiers: {} });
      await world.runsUntil("2026-12-17T20:30:00Z");
      assert.equal(outageMessages(world).length, 1);
      assert.match(world.chat[0].text, /GlobeNewswire: .* from Other AB\./, "no other source is known for this one");
    }));

  it("isn't told late when the message couldn't be sent and the source works by then", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-15T09:30:00Z");
      world.telegram = false;
      await world.run("2026-12-15T10:07:00.120Z");
      assert.deepEqual(world.texts(), []);
      world.telegram = true;
      world.broken.delete(SITES.mfn);
      await world.runsUntil("2026-12-16T20:00:00Z");
      assert.deepEqual(world.texts(), []);
    }));

  it("is told late when the message couldn't be sent and it still doesn't work", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-15T09:30:00Z");
      world.telegram = false;
      await world.run("2026-12-15T10:07:00.120Z");
      world.telegram = true;
      await world.runsUntil("2026-12-16T20:00:00Z");
      assert.equal(outageMessages(world).length, 1);
    }));

  it("takes the user's OK to such a message", async () =>
    inStockWorld({}, async (world) => {
      world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.broken.set(SITES.mfn, DOWN);
      await world.runsUntil("2026-12-15T12:30:00Z");
      const { alerts } = await world.stocks(["alerts"]);
      assert.equal(alerts.length, 1);
      const answer = await world.stocks(["ack", "--json-stdin"], { alert: alerts[0].id, decision: "seen", replyText: "ok" });
      assert.equal(answer.ok, true, JSON.stringify(answer));
      assert.match(answer.telegramText, /Noted/);
    }));
});
