// What an exchange decides about a share: trading halted or started again, observation status, a delisting. Told by the exchange, by the company, or by both.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyDisclosure } from "../scripts/lib/stock-events.mjs";
import { triageEvent } from "../scripts/lib/stock-alerts.mjs";
import { EXAMPLE, MINUTE, inStockWorld } from "./fixtures/stock-world.mjs";

const FIRST_NORTH = { ...EXAMPLE, exchange: "SSME" };

describe("headlines about an exchange's decision", () => {
  const read = (headlines, type, level) => {
    for (const title of headlines) {
      const found = classifyDisclosure(title);
      assert.deepEqual([found.type, found.prefilter], [type, level], title);
    }
  };

  it("are a halt, in the words of the exchange and of the company", () =>
    read(
      [
        "Trading halt in Example AB",
        "Nasdaq Stockholm decides to halt trading in the shares of Example",
        "Trading in Example AB’s shares has been halted",
        "Trading in the shares of Example AB (publ) is temporarily suspended",
        "Trading in Example is stopped pending an announcement",
        "Trading is halted in Example AB",
        "Nasdaq suspends trading in Example AB",
        "Example AB’s shares are suspended from trading",
        "Example AB suspended from trading on Nasdaq First North Growth Market",
        "The share in Example is temporarily halted",
        "Trading halt in Example AB continues",
        "Handelsstopp i Example AB",
        "Nasdaq Stockholm beslutar att handelsstoppa aktien i Example",
        "Examples aktie handelsstoppas",
        "Handeln i Examples aktie stoppas tillfälligt",
        "Handeln i Example AB (publ) är stoppad",
        "Börsen stoppar handeln i Example AB",
        "Nasdaq stoppar tillfälligt all handel i Example AB",
        "Nasdaq stoppar handeln med Examples aktie",
        "Förlängt börsstopp för Example AB",
        "Kaupankäynti Esimerkki Oyj:n osakkeella on keskeytetty",
        "Kaupankäynti Esimerkki Oyj:n osakkeella keskeytetään",
        "Nasdaq Helsinki keskeyttää kaupankäynnin Esimerkki Oyj:n osakkeella",
        "Kaupankäynnin keskeytys jatkuu: Esimerkki Oyj",
      ],
      "trading_suspension",
      "critical",
    ));

  it("are the end of a halt when trading starts again", () =>
    read(
      [
        "Trading halt in Example AB is lifted",
        "The trading halt in Example’s shares has ended",
        "Nasdaq lifts the trading halt in Example AB",
        "Nasdaq lifts the suspension of trading in Example AB",
        "Trading in Example AB resumes at 16:00",
        "Trading in Example AB resumes",
        "Trading resumes in Example AB",
        "Trading in Example’s share to resume on Monday",
        "Trading to resume in Example AB",
        "Trading in the shares of Example AB (publ) will be resumed",
        "Resumption of trading in Example AB",
        "Nasdaq Stockholm resumes trading in Example",
        "Handeln i Example återupptas klockan 16",
        "Handeln i Example AB är återupptagen",
        "Handelsstoppet i Example hävs",
        "Handeln i Example AB startar igen klockan 10",
        "Nasdaq återupptar handeln i Example",
        "Example: Handelsstopp hävs efter besked om emission",
        "Nasdaq häver handelsstoppet i Example",
        "Kaupankäynti Esimerkki Oyj:n osakkeella jatkuu",
        "Kaupankäyntiä Esimerkki Oyj:n osakkeella jatketaan kello 16",
        "Kaupankäynti Esimerkki Oyj:n osakkeella käynnistyy uudelleen",
        "Kaupankäynnin keskeytys päättyy: Esimerkki Oyj",
      ],
      "trading_resumed",
      "important",
    ));

  it("are observation status, which is no halt", () =>
    read(
      [
        "The observation status for Example AB (publ) is updated (252/26)",
        "The shares in Example AB are given observation status",
        "Example AB provides information regarding observation status on Nasdaq First North Growth Market",
        "Example informerar om observationsstatus på Nasdaq First North Growth Market",
        "Aktien i Example flyttas till observationslistan",
        "Esimerkki Oyj:n osakkeet siirretään tarkkailulistalle",
        "Esimerkki Oyj:n osakkeille tarkkailumerkintä",
      ],
      "observation_status",
      "critical",
    ));

  it("are a delisting, whatever word the language has for it", () =>
    read(
      [
        "Nasdaq First North announces intention to delist Example AB",
        "Beslut om avlistning av Example AB från Nasdaq First North Growth Market",
        "Example AB avlistas från Nasdaq First North Growth Market",
        "Example AB ansöker om avnotering",
        "Esimerkki Oyj:n osakkeiden poistaminen pörssilistalta",
        "Esimerkki Oyj hakee osakkeidensa poistamista Helsingin pörssin pörssilistalta",
        "Esimerkki Oyj:n osakkeet poistetaan pörssilistalta",
      ],
      "delisting",
      "critical",
    ));

  it("are none of these when something other than trading stops or goes on", () => {
    for (const title of [
      "Example AB: Phase II study halted",
      "Production halted at Example’s mine",
      "Example suspends production in Gävle",
      "Example AB suspends its share buy-back programme",
      "Example AB pausar rekryteringen till studien",
      "Example stoppar produktionen tillfälligt",
      "Example stoppar all handel med Ryssland",
      "Handeln i Example AB startar på Nasdaq First North Growth Market",
      "Kaupankäynti Esimerkki Oyj:n osakkeella käynnistyy First North Growth Market Finland -markkinapaikalla",
      "Trading in Example AB starts on Nasdaq First North Growth Market",
      "Example resumes production in Gävle",
      "Example återupptar produktionen",
      "Esimerkki Oyj:n tuotanto keskeytetty",
      "Esimerkki Oyj:n tuotanto jatkuu",
      "Last day of trading in paid subscribed shares in Example AB",
      "Example AB: strong trading in the third quarter resumes growth",
      "Trading in Example AB resumes growth",
      "Trading update: Example resumes dividend payments",
      "Trading update – production halted in Gävle",
      "Strong trading in Norway; production halted in Gävle",
      "Strong trading in the fourth quarter was stopped by a strike",
      "Trading company Example paused its expansion",
      "Handeln med Ryssland stoppas",
      "Examples e-handel i Norge stoppas",
      "E-handeln återupptas i Norge",
    ])
      assert.ok(!["trading_suspension", "trading_resumed", "observation_status", "delisting"].includes(classifyDisclosure(title).type), title);
  });
});

describe("how pressing it is", () => {
  const level = (title) => {
    const { type } = classifyDisclosure(title);
    return triageEvent({ id: "ev-000000000001", type, title, evidence: "official_disclosure", publishedAt: "2026-12-14T10:30:00.000Z", sources: [] }).level;
  };

  it("is critical for a halt, a delisting and observation status, and important when it is over", () => {
    assert.equal(level("Trading halt in Example AB"), "critical");
    assert.equal(level("Example AB avlistas"), "critical");
    assert.equal(level("The shares in Example AB are given observation status"), "critical");
    assert.equal(level("Trading in Example AB resumes"), "important");
    for (const over of ["The observation status for Example AB is removed", "Observationsstatusen för Example AB hävs", "Observationsstatus för Example AB tas bort", "Esimerkki Oyj:n osakkeet poistetaan tarkkailulistalta"]) assert.equal(level(over), "important", over);
  });
});

describe("a followed First North share", { timeout: 60_000 }, () => {
  const byExchange = { id: "h1", company: "Nasdaq Stockholm AB", title: "Trading halt in Example AB", at: "2026-12-14T10:20:00Z" };
  const byCompany = { id: "own-1", title: "Nasdaq Stockholm decides to halt trading in the shares of Example", at: "2026-12-14T10:40:00Z" };

  it("is halted in a message also when the notice has left the exchange's list, as the company says it too", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(FIRST_NORTH);
      world.noticeEveryMs = MINUTE;
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push(byExchange);
      world.releases.mfn.push(byCompany);
      await world.runsUntil("2026-12-14T12:30:00Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].text, /Example AB \(EXAM B\) — trading halted \(time-sensitive\)/);
      assert.deepEqual(world.state(id).events.filter(({ type }) => type === "trading_suspension").map(({ sources }) => sources.map(({ key }) => key)), [["mfn"]]);
    }));

  it("is one halt, told once, when the exchange and the company both say it", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push(byExchange);
      world.releases.mfn.push({ ...byCompany, at: "2026-12-14T11:40:00Z" });
      await world.runsUntil("2026-12-14T14:30:00Z");
      assert.equal(world.chat.length, 1, world.texts().join("\n---\n"));
      const halts = world.state(id).events.filter(({ type }) => type === "trading_suspension");
      assert.deepEqual(halts.map(({ sources }) => sources.map(({ key }) => key)), [["nasdaq-notices", "mfn"]]);
    }));

  it("is told apart from a second halt later the same day", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push(byExchange, { ...byExchange, id: "h2", at: "2026-12-14T13:20:00Z" });
      await world.runsUntil("2026-12-14T15:30:00Z");
      assert.equal(world.state(id).events.filter(({ type }) => type === "trading_suspension").length, 2);
      assert.equal(world.chat.length, 2);
    }));

  it("trades again: the user hears that at once, and in those words", async () =>
    inStockWorld({}, async (world) => {
      world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push(byExchange);
      await world.runsUntil("2026-12-14T11:30:00Z");
      world.notices.firstNorth.push({ ...byExchange, id: "h3", title: "Trading halt in Example AB is lifted", at: "2026-12-14T12:20:00Z" });
      await world.runsUntil("2026-12-14T13:30:00Z");
      assert.equal(world.chat.length, 2);
      assert.match(world.chat[1].text, /Example AB \(EXAM B\) — trading resumes\*\*/);
      assert.doesNotMatch(world.chat[1].text, /trading halted|time-sensitive|analysis/);
    }));

  it("trades again also when the exchange told of the halt and only the company of its end", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push(byExchange);
      world.releases.mfn.push({ ...byCompany, title: "Trading in Example’s shares resumes at 14:00", at: "2026-12-14T12:30:00Z" });
      await world.runsUntil("2026-12-14T13:30:00Z");
      assert.deepEqual(world.state(id).events.filter(({ type }) => type.startsWith("trading_")).map(({ type }) => type), ["trading_suspension", "trading_resumed"]);
      assert.match(world.chat.at(-1).text, /trading resumes/);
    }));

  it("is halted a second time when trading had started again in between, also when only the company says so", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push(byExchange, { ...byExchange, id: "h4", title: "Trading halt in Example AB is lifted", at: "2026-12-14T11:20:00Z" });
      await world.runsUntil("2026-12-14T12:30:00Z");
      world.releases.mfn.push({ ...byCompany, at: "2026-12-14T13:20:00Z" });
      await world.runsUntil("2026-12-14T14:30:00Z");
      const decisions = world.state(id).events.filter(({ type }) => type.startsWith("trading_"));
      assert.deepEqual(decisions.map(({ type, sources }) => [type, ...sources.map(({ key }) => key)]), [["trading_suspension", "nasdaq-notices"], ["trading_resumed", "nasdaq-notices"], ["trading_suspension", "mfn"]]);
      assert.match(world.chat.at(-1).text, /trading halted/);
    }));

  it("loses its observation status in a message of its own, also on the day it got it", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push({ ...byExchange, title: "The shares in Example AB are given observation status" });
      await world.runsUntil("2026-12-14T12:30:00Z");
      world.releases.mfn.push({ ...byCompany, title: "The observation status of Example’s shares is removed", at: "2026-12-14T13:20:00Z" });
      await world.runsUntil("2026-12-14T15:30:00Z");
      assert.equal(world.state(id).events.filter(({ type }) => type === "observation_status").length, 2);
      assert.equal(world.chat.length, 2);
    }));

  it("is halted again when the exchange says so on one day and the company two days later", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push(byExchange);
      await world.runsUntil("2026-12-16T10:10:00Z");
      world.releases.mfn.push({ ...byCompany, at: "2026-12-16T10:40:00Z" });
      await world.runsUntil("2026-12-16T12:30:00Z");
      assert.equal(world.state(id).events.filter(({ type }) => type === "trading_suspension").length, 2);
      assert.equal(world.chat.length, 2);
    }));

  it("gets observation status in a message that doesn't call it a halt", async () =>
    inStockWorld({}, async (world) => {
      world.follow(FIRST_NORTH);
      await world.runsUntil("2026-12-14T10:10:00Z");
      world.notices.firstNorth.push({ ...byExchange, title: "The observation status for Example AB (publ) is updated (252/26)" });
      await world.runsUntil("2026-12-14T11:30:00Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].text, /Example AB \(EXAM B\) — observation status \(time-sensitive\)/);
      assert.doesNotMatch(world.chat[0].text, /halt/);
    }));
});
