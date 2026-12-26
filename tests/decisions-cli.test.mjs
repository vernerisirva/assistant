/** The decisions command: what it takes, what the user is shown in their language, and that nothing private gets into an error. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { parseDecisionsArgs, runDecisionsCli } from "../scripts/decisions.mjs";
import { DECISION_ACTIONS } from "../scripts/lib/decision-register.mjs";
import { formatDecisions } from "../scripts/lib/decision-view.mjs";
import { englishIn } from "./fixtures/english-left.mjs";
import { chatRecord } from "./fixtures/chat-record.mjs";
import { CHAMPIONSHIP, ERIK, INSURANCE, withDecisions } from "./fixtures/decision-chat.mjs";

describe("the command line", () => {
  it("knows its commands, and refuses what one doesn't take", () => {
    assert.deepEqual(parseDecisionsArgs(["list", "--week"]), { command: "list", options: { week: true } });
    for (const [argv, problem] of [
      [["plan"], /Unknown decisions command/],
      [["list", "--sql"], /Unknown decisions option/],
      [["list", "--week", "--waiting"], /takes one of/],
      [["list", "--id", "dc-1a2b3c4d"], /list does not take --id/],
      [["show"], /requires --id/],
      [["forget", "--id", "the insurance"], /requires --id/],
      [["status", "--json-stdin"], /does not take --json-stdin/],
      ...DECISION_ACTIONS.map((action) => [[action], /reads its JSON from stdin/]),
    ]) assert.throws(() => parseDecisionsArgs(argv), problem);
  });

  it("every example in its help is one it takes", async () => {
    const { examples, commands } = await runDecisionsCli(["help"]);
    for (const example of examples) {
      const [line, json] = example.split("\n");
      const argv = line.replace("npm run --silent decisions -- ", "").replace(" <<'JSON'", "").split(" ");
      assert.ok(commands.includes(parseDecisionsArgs(argv).command), example);
      if (json) assert.doesNotThrow(() => JSON.parse(json), example);
    }
    await withDecisions(async (chat) => {
      const inputs = examples.filter((example) => /-- add/.test(example)).map((example) => JSON.parse(example.split("\n")[1]));
      for (const input of inputs) assert.equal((await chat.run("add", input)).status, "tracked");
    });
  });

  it("JSON that is broken is an error without what was in it", () =>
    withDecisions(async ({ stateDir }) => {
      const attempt = (text) => runDecisionsCli(["add", "--json-stdin"], { root: stateDir, env: {}, stateDir, stdin: Readable.from([text]) });
      await assert.rejects(attempt('{"subject": "secret trip", '), (error) => /isn't valid JSON \(at character \d+\)\.$/.test(error.message) && !/secret/.test(error.message));
      await assert.rejects(attempt("[]"), /must be a JSON object/);
      await assert.rejects(attempt(""), /isn't valid JSON/);
    }));
});

describe("what decisions are open", () => {
  it("shows what waits for them, for others, and what rests, the soonest first", () =>
    withDecisions(async (chat) => {
      const never = await chat.track({ ...CHAMPIONSHIP, subject: "Winter league" });
      await chat.say(never, "Forget it");
      await chat.track(INSURANCE);
      await chat.track(CHAMPIONSHIP);
      await chat.track(ERIK);
      const broadband = await chat.track({ kind: "decision", subject: "Broadband", question: "Keep it?", deadline: "2027-03-31" });
      await chat.say(broadband, "Remind me in February");
      const { telegramText, decisions, settled } = await chat.run("list");
      assert.equal(
        telegramText,
        [
          "• Club championship: Sign up? Decide by Thu 31 Dec.",
          "• Car insurance: Renew or switch? Decide by Fri 12 Feb. I recommend: switch to Example.",
          "",
          "Waiting for an answer:",
          "• Erik: which dates suit. Needed by Mon 11 Jan.",
          "",
          "Resting until later:",
          "• Broadband: Mon 1 Feb",
        ].join("\n"),
      );
      assert.equal(decisions.length, 4);
      assert.equal(settled, undefined);
      const all = await chat.run("list --all");
      assert.deepEqual(all.settled.map(({ id }) => id), [never]);
      assert.equal(all.telegramText, `${telegramText}\n\nSettled:\n• Winter league: not to be brought up again`);
    }));

  it("this week: only what needs them within a week, and else what is next", () =>
    withDecisions(async (chat) => {
      assert.equal((await chat.run("list --week")).telegramText, "Nothing needs a decision from you this week.");
      await chat.track(INSURANCE);
      await chat.track(ERIK);
      const quiet = await chat.run("list --week");
      assert.deepEqual([quiet.decisions, quiet.telegramText], [[], "Nothing needs a decision from you this week. The next one is Car insurance, by Fri 12 Feb."]);
      await chat.track(CHAMPIONSHIP);
      assert.equal((await chat.run("list --week")).telegramText, "• Club championship: Sign up? Decide by Thu 31 Dec.");
      // One they put off is for the week it comes back in.
      assert.equal((await chat.on("2027-02-06").run("list --week")).telegramText, "• Car insurance: Renew or switch? Decide by Fri 12 Feb. I recommend: switch to Example.");
    }));

  it("what they wait for", () =>
    withDecisions(async (chat) => {
      assert.equal((await chat.run("list --waiting")).telegramText, "You're not waiting for anything I keep track of.");
      await chat.track(ERIK);
      await chat.track(INSURANCE);
      assert.equal((await chat.run("list --waiting")).telegramText, "You're waiting for:\n• Erik: which dates suit. Needed by Mon 11 Jan.");
    }));

  it("nothing open is said so, and what couldn't be read is not nothing", () => {
    assert.equal(formatDecisions([], { today: "2026-12-26" }), "No decisions are open.");
    assert.match(formatDecisions([], { today: "2026-12-26", unread: ["the calendar"] }), /something may be missing: the calendar\.$/);
  });

  it("a long list is cut, and says so", () =>
    withDecisions(async (chat) => {
      const names = "Boat Car Dishwasher Fence Garden Hallway Insurance Jacket Kitchen Lamp Mattress Oven Piano Roof".split(" ");
      for (const subject of names) await chat.track({ kind: "decision", subject, question: "Buy?" });
      assert.match((await chat.run("list")).telegramText, /\nAnd 2 more\.$/);
    }));
});

describe("in the user's language", () => {
  const talk = async (chat, replies) => {
    const texts = [];
    const add = async (input) => {
      const { decision, telegramText } = await chat.run("add", input);
      texts.push(telegramText);
      return decision.id;
    };
    const insurance = await add({ ...INSURANCE, subject: "A", question: "B?", recommendation: { choice: "C", why: "D" }, ifNothing: "E", options: ["F", "G"], evidence: [{ text: "H", basis: "verified" }, { text: "I", basis: "estimate" }], missing: ["J"] });
    const erik = await add({ ...ERIK, subject: "K", waitingFor: { who: "L", what: "M" } });
    await chat.say(await add({ ...CHAMPIONSHIP, subject: "O", question: "P?", options: [], deadline: "2027-02-20" }), replies.at(-1));
    await add({ ...CHAMPIONSHIP, subject: "Q", question: "R?", options: [] });
    chat.on("2027-01-02");
    for (const only of ["list", "list --all", "list --week", "list --waiting", `show --id ${insurance}`, `show --id ${erik}`]) texts.push((await chat.run(only)).telegramText);
    for (const reply of replies) texts.push((await chat.say(insurance, reply)).telegramText);
    texts.push((await chat.say(insurance, replies[0], { answer: "chosen", choice: "N" })).telegramText, (await chat.run("list")).telegramText, (await chat.run(`show --id ${insurance}`)).telegramText);
    return texts.filter(Boolean);
  };

  for (const [language, chatted, replies] of [
    ["sv", "Vad behöver jag bestämma?", ["Påminn mig nästa månad", "Påminn mig i mars", "Fortsätt bevaka det", "Jag fixar det själv", "Jag har redan fixat det", "Ta inte upp det igen"]],
    ["fi", "Mitä minun pitää päättää?", ["Muistuta ensi kuussa", "Muistuta maaliskuussa", "Seuraa sitä", "Hoidan sen itse", "Hoidin sen jo", "Älä ota sitä enää esille"]],
  ]) {
    it(`${language}: every text, with nothing left in English`, () =>
      withDecisions(async (chat) => {
        chatRecord(chat.stateDir, [[chatted]]);
        for (const text of await talk(chat, replies)) assert.deepEqual(englishIn(text), [], text);
      }));
  }

  it("an answer is answered in its own language, whatever the chat was in before", () =>
    withDecisions(async (chat) => {
      chatRecord(chat.stateDir, [["What decisions do I have open?"]]);
      const id = await chat.track(INSURANCE);
      assert.equal((await chat.say(id, "Jag har redan fixat det")).telegramText, "Bra, ”Car insurance” är klart. Jag tar inte upp det igen.");
    }));

  it("a Swedish and a Finnish overview read as they should", () =>
    withDecisions(async (chat) => {
      chatRecord(chat.stateDir, [["Vad behöver jag bestämma?"]]);
      await chat.track({ kind: "decision", subject: "Elavtalet", question: "Byta bolag?", deadline: "2027-02-15", recommendation: { choice: "byt till Exempel Energi" } });
      await chat.track({ kind: "commitment", subject: "Málagaresan", waitingFor: { who: "Erik", what: "vilka datum som passar" }, deadline: "2027-01-11" });
      assert.equal((await chat.run("list")).telegramText, "• Elavtalet: Byta bolag? Bestäm senast mån 15 februari. Jag rekommenderar: byt till Exempel Energi.\n\nVäntar på svar:\n• Erik: vilka datum som passar. Behövs senast mån 11 januari.");
      chatRecord(chat.stateDir, [["Mitä minun pitää päättää?"]]);
      assert.equal((await chat.run("list --waiting")).telegramText, "Odotat näitä:\n• Erik: vilka datum som passar. Tarvitaan viimeistään ma 11.1.");
    }));
});

describe("what the rest of the repository says about it", () => {
  const policy = JSON.parse(readFileSync("config/approval-policy.json", "utf8")).decisionRegister;

  it("the policy names what the code keeps, and for how long", async () => {
    const { KEPT_DAYS } = await import("../scripts/lib/decision-register.mjs");
    const { KINDS, NOT_A_DECISION } = await import("../scripts/lib/decision-record.mjs");
    assert.deepEqual(policy.tracks, [...KINDS]);
    assert.deepEqual(policy.neverTracks, Object.keys(NOT_A_DECISION));
    assert.deepEqual(policy.keptDaysWhenSettled, { ...KEPT_DAYS });
    assert.equal(policy.location, ".openclaw/state/decisions/register.json");
    assert.equal(policy.silenceIs, "never-approval");
  });
});
