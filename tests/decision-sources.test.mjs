/**
 * The overview of open decisions with what has a record of its own elsewhere: contracts, the weekly plan, offers to the
 * holders of a stock, approved actions that failed, and clashes in the calendar. Told as conversations over invented data.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createWatchStore, acknowledgeAlert } from "../scripts/lib/contract-watch.mjs";
import { createContractStore, runContractAction } from "../scripts/lib/contracts.mjs";
import { contractAbout } from "../scripts/lib/decision-sources.mjs";
import { liveDecisions } from "../scripts/lib/open-questions.mjs";
import { createAlertStore, emptyAlertState } from "../scripts/lib/stock-alerts.mjs";
import { MONITOR_SCHEMA_VERSION, createMonitorStore } from "../scripts/lib/stock-monitor.mjs";
import { createWatchlistStore, runStockAction } from "../scripts/lib/stock-watchlist.mjs";
import { createWeeklyPlanStore, recordApplyHold } from "../scripts/lib/weekly-plan-store.mjs";
import { runWeeklyPlanCli } from "../scripts/weekly-plan.mjs";
import { chatRecord } from "./fixtures/chat-record.mjs";
import { CHAMPIONSHIP, INSURANCE, calendarEvent, withDecisions } from "./fixtures/decision-chat.mjs";
import { englishIn } from "./fixtures/english-left.mjs";
import { GOLF_ANSWER } from "./fixtures/golf-answers.mjs";
import { EXAMPLE } from "./fixtures/stock-world.mjs";

const sek = (amount) => ({ amount, currency: "SEK", period: "month" });
const ELECTRICITY = { category: "electricity", provider: "Exempel Energi", currentPrice: sek(399), nextPrice: sek(480), renewalDate: "2027-02-15", autoRenewal: "yes", cancellationDeadline: "2027-02-01", monitor: true };
const todayOf = (chat) => chat.now().toISOString().slice(0, 10);

/** Saves a contract as the user would, with their yes to the preview. */
function contract(chat, fields = ELECTRICITY) {
  const context = { store: createContractStore({ stateDir: chat.stateDir }), now: chat.now(), today: todayOf(chat) };
  const { digest } = runContractAction("add", fields, context);
  return runContractAction("add", { ...fields, approval: { digest, replyText: "yes" } }, context).contract.id;
}
const answerContract = (chat, input) => acknowledgeAlert({ store: createContractStore({ stateDir: chat.stateDir }), watchStore: createWatchStore({ stateDir: chat.stateDir }), input, today: todayOf(chat) });

/** What the user agreed to, and how it turned out, as the helper that did it notes it. */
const approved = (chat, action, outcome, at, proposal = "ok-abcd-0123456789abcdef") =>
  liveDecisions({ env: { ASSISTANT_MEMORY_PATH: join(chat.stateDir, "memory/preferences.json") }, stateDir: chat.stateDir }).add({ action, proposal, decision: "yes", outcome }, new Date(at));

const textOf = async (chat, command = "list") => (await chat.run(command)).telegramText;
const NOTHING = "No decisions are open.";
const DENTIST = calendarEvent("Dentist", "2027-01-05", "10:00", "11:00");
const GOLF = calendarEvent("Golf with Erik", "2027-01-05", "09:00", "14:00");

describe("a contract", () => {
  it("is in the overview from two months before its deadline, with what it costs to do nothing", () =>
    withDecisions(async (chat) => {
      contract(chat);
      assert.equal(await textOf(chat.on("2026-12-02")), NOTHING);
      const { decisions, telegramText } = await chat.on("2026-12-03").run("list");
      assert.equal(telegramText, "• Electricity (Exempel Energi): The last day to cancel is 1 Feb 2027, in 60 days. You pay 399 SEK a month (4 788 SEK a year), then 480 SEK a month (5 760 SEK a year).");
      assert.deepEqual(decisions.map(({ kind, status, deadline, keptBy }) => [kind, status, deadline, keptBy]), [["decision", "waiting_for_response", "2027-02-01", "contract-renewals"]]);
      // Within the week it is what needs them.
      assert.match(await textOf(chat, "list --week"), /^Nothing needs a decision from you this week\. The next one is Electricity \(Exempel Energi\), by Mon 1 Feb\.$/);
      assert.match(await textOf(chat.on("2027-01-26"), "list --week"), /The last day to cancel is 1 Feb, in 6 days\./);
      assert.equal(await textOf(chat.on("2027-02-16")), NOTHING);
    }, { day: "2026-11-01" }));

  it("goes by what the user told the renewal watch", () =>
    withDecisions(async (chat) => {
      const id = contract(chat);
      assert.equal(answerContract(chat, { id, decision: "snooze", until: "2027-01-10", replyText: "Remind me in two weeks" }).ok, true);
      assert.equal(await textOf(chat), "Nothing waits for a decision from you.\n\nResting until later:\n• Electricity (Exempel Energi): Sun 10 Jan");
      assert.match(await textOf(chat.on("2027-01-10")), /The last day to cancel is 1 Feb, in 22 days\./);
      answerContract(chat, { id, decision: "keep", replyText: "I'll keep it" });
      assert.equal(await textOf(chat), NOTHING);
    }));

  it("is answered where it is kept, and never tracked a second time", () =>
    withDecisions(async (chat) => {
      const id = contract(chat);
      const answer = await chat.say(`contract:${id}`, "Remind me next month");
      assert.deepEqual([answer.status, answer.keptBy], ["kept_elsewhere", "contract-renewals"]);
      const { status, message } = await chat.run("add", { kind: "decision", subject: "Renew the electricity contract", question: "Switch?" });
      assert.equal(status, "kept_elsewhere");
      assert.match(message, new RegExp(`Electricity \\(Exempel Energi\\) \\(${id}\\)`));
      assert.throws(() => readFileSync(chat.file), /ENOENT/);
    }));

  it("is known by what the user calls it, and nothing else is taken for it", () =>
    withDecisions(async (chat) => {
      contract(chat);
      contract(chat, { ...ELECTRICITY, category: "car_insurance", provider: "Exempel Försäkring" });
      const about = (name) => contractAbout(name, { stateDir: chat.stateDir, today: "2026-12-26" })?.name ?? null;
      for (const name of ["Electricity", "Switch electricity", "Byta elavtal", "Elavtalet", "Sähkösopimus", "Sähkösopimuksen vaihto"]) assert.equal(about(name), "Electricity (Exempel Energi)", name);
      for (const name of ["Car insurance", "Renew the car insurance", "Säga upp bilförsäkringen", "Autovakuutuksen uusiminen", "Cancel Exempel Försäkring"]) assert.equal(about(name), "Car insurance (Exempel Försäkring)", name);
      for (const name of ["Club championship", "Renew passport", "New car", "Ny bil", "Bilen", "Uusi puhelin", "Electric bike", "Byta däck", "Exempel", "Switch", "Car insurance for Anna"]) assert.equal(about(name), null, name);
    }));

  it("that can't be read stops nothing else from being tracked", () =>
    withDecisions(async (chat) => {
      mkdirSync(chat.stateDir, { recursive: true });
      writeFileSync(join(chat.stateDir, "contracts"), "not a folder");
      assert.equal((await chat.run("add", INSURANCE)).status, "tracked");
      assert.deepEqual((await chat.run("list")).unread, ["your contracts"]);
    }));

  it("with no deadline ahead, a choice about it can be tracked", () =>
    withDecisions(async (chat) => {
      contract(chat, { category: "broadband", provider: "Exempel Bredband" });
      assert.equal((await chat.run("add", { kind: "decision", subject: "Broadband", question: "Switch to fibre?" })).status, "tracked");
    }));
});

describe("the weekly plan", () => {
  const propose = (chat) => {
    const nobody = async () => [];
    const todoistClient = { getTasks: nobody, getProjects: nobody, getSections: nobody, addTask: () => assert.fail("nothing is created here") };
    return runWeeklyPlanCli(["propose", "--reply", "--input-json", JSON.stringify({ golf: GOLF_ANSWER })], { stateDir: chat.stateDir, env: {}, schedules: JSON.parse(readFileSync("config/schedules.json", "utf8")), todoistClient, now: chat.now, random: () => "abc123" });
  };

  it("is in it while it can be changed, and gone once its time is over", () =>
    withDecisions(async (chat) => {
      await propose(chat);
      assert.match(await textOf(chat), /^• Weekly plan for .+ \(v1\): I'll create the tasks at 22:00 on Saturday 26 Dec unless you change or cancel it\.$/);
      assert.equal((await chat.say((await chat.run("list")).decisions[0].id, "OK")).status, "kept_elsewhere");
      // For half an hour it is being created. After that something is wrong.
      assert.equal(await textOf(chat.on("2026-12-26", "21:15")), NOTHING);
      assert.match(await textOf(chat.on("2026-12-26", "21:45")), /^• Weekly plan for .+ \(v1\): Its tasks should have been created at 22:00 on Saturday 26 Dec, and that hasn't worked yet\. I keep trying\.$/);
    }));

  it("that waits for a yes is in it until the week is over", () =>
    withDecisions(async (chat) => {
      const { planId } = await propose(chat);
      const store = createWeeklyPlanStore({ stateDir: chat.stateDir });
      store.writePlan(recordApplyHold(store.readPlan(planId), { now: chat.now(), reason: "tasks" }));
      assert.match(await textOf(chat.on("2026-12-28"), "list --week"), /Weekly plan for .+ \(v1\): It waits for your OK: .+ Reply OK to create it as shown, ask for a change, or cancel it\.$/);
    }));
});

describe("a stock they follow", () => {
  const offer = (chat, { ownership = "owns", type = "rights_issue", ack, deadlines } = {}) => {
    const stores = { watch: createWatchlistStore({ stateDir: chat.stateDir }), monitor: createMonitorStore({ stateDir: chat.stateDir }), alerts: createAlertStore({ stateDir: chat.stateDir }) };
    const context = { store: stores.watch, now: chat.now() };
    const { digest } = runStockAction("add", { security: EXAMPLE, ownership }, context);
    const { security } = runStockAction("add", { security: EXAMPLE, ownership, approval: { digest, replyText: "yes" } }, context);
    const event = "ev-0123456789ab";
    stores.monitor.write({ schemaVersion: MONITOR_SCHEMA_VERSION, watchId: security.id, sources: {}, calendar: { entries: [] }, events: [{ id: event, type, title: "A rights issue", sources: [], keys: [] }] });
    const result = { deadlines: deadlines ?? [{ label: "Subscription period ends", date: "2027-01-19", source: { url: "https://example.com/release" } }, { label: "Record date", date: "2026-12-20", source: { url: "https://example.com/release" } }] };
    stores.alerts.write({ ...emptyAlertState(security.id), events: { [event]: { level: "critical", route: "alert", analysis: { status: "completed", result }, ...(ack ? { ack } : {}) } } });
  };

  it("with an offer to its holders is in it, with the next checked day and no advice", () =>
    withDecisions(async (chat) => {
      offer(chat);
      const { decisions, telegramText } = await chat.run("list");
      assert.equal(telegramText, "• Example AB (EXAM B, Nasdaq Stockholm): Subscription period ends, Tue 19 Jan.");
      assert.equal(decisions[0].keptBy, "stock-watch");
      assert.equal(await textOf(chat.on("2027-01-20")), NOTHING);
    }));

  for (const [what, fields] of [
    ["they don't own", { ownership: "does_not_own" }],
    ["whose alert they have answered", { ack: { decision: "seen" } }],
    ["with news that asks nothing of a holder", { type: "profit_warning" }],
    ["whose release names no day ahead", { deadlines: [{ label: "Record date", date: "2026-12-20" }] }],
  ]) it(`${what} isn't`, () => withDecisions(async (chat) => (offer(chat, fields), assert.equal(await textOf(chat), NOTHING))));
});

describe("something they approved", () => {
  it("that failed is in it for a week, until it worked or they let it go", () =>
    withDecisions(async (chat) => {
      approved(chat, "todoist.delete", "failed", "2026-12-24T10:00:00Z");
      const { decisions, telegramText } = await chat.run("list --week");
      assert.equal(telegramText, "• Deleting a Todoist task: you said yes to this on Thu 24 Dec, but it failed. Should I try again?");
      assert.equal(await textOf(chat.on("2026-12-31", "10:30")), NOTHING);
      // They say it on the day they see it, and it stays so.
      const { telegramText: reply } = await chat.on("2026-12-27").say(decisions[0].id, "Never mind, I've already done it myself");
      assert.equal(reply, "Good, “Deleting a Todoist task” is done. I won't bring it up again.");
      assert.equal(await textOf(chat), NOTHING);
    }));

  it("that worked on the next try is over, and one that worked a day later was another one", () =>
    withDecisions(async (chat) => {
      approved(chat, "todoist.delete", "failed", "2026-12-24T10:00:00Z");
      approved(chat, "todoist.delete", "done", "2026-12-25T10:01:00Z", "ok-abce-1123456789abcdef");
      assert.match(await textOf(chat), /Deleting a Todoist task/);
      approved(chat, "todoist.delete", "done", "2026-12-24T10:04:00Z", "ok-abcf-2123456789abcdef");
      assert.equal(await textOf(chat), NOTHING);
    }));

  it("that is tried again days later is over once that was seen to work", () =>
    withDecisions(async (chat) => {
      approved(chat, "todoist.delete", "failed", "2026-12-24T10:00:00Z");
      const { id } = (await chat.run("list")).decisions[0];
      const noted = await chat.run("outcome", { id, result: "done", how: "the task is gone from Todoist" });
      assert.deepEqual([noted.status, noted.decision.status], ["done", "completed"]);
      assert.equal(await textOf(chat), NOTHING);
    }));

  it("that failed twice is told once, as it was the last time", () =>
    withDecisions(async (chat) => {
      approved(chat, "todoist.delete", "failed", "2026-12-25T10:00:00Z", "ok-aaaa-0000000000000001");
      approved(chat, "todoist.delete", "unknown", "2026-12-25T10:10:00Z", "ok-aaaa-0000000000000002");
      assert.equal(await textOf(chat), "• Deleting a Todoist task: you said yes to this on Fri 25 Dec, and I don't know whether it went through. Should I try again?");
    }));

  it("says how much of it is known, and is silent about what was done, turned down or is told elsewhere", () =>
    withDecisions(async (chat) => {
      approved(chat, "todoist.update", "partly", "2026-12-25T10:00:00Z", "ok-aaaa-0000000000000001");
      approved(chat, "todoist.close", "unknown", "2026-12-25T10:05:00Z", "ok-aaaa-0000000000000002");
      for (const [index, [action, outcome]] of [["todoist.add", "done"], ["todoist.add", "not_done"], ["weekly-plan.create", "failed"], ["memory.remember", "failed"]].entries()) approved(chat, action, outcome, "2026-12-25T11:00:00Z", `ok-aaaa-000000000000001${index}`);
      assert.deepEqual((await textOf(chat)).split("\n"), [
        "• Changing a Todoist task: you said yes to this on Fri 25 Dec, but only a part of it was done. Should I try again?",
        "• Completing a Todoist task: you said yes to this on Fri 25 Dec, and I don't know whether it went through. Should I try again?",
      ]);
    }));
});

describe("a clash in the calendar", () => {
  const clash = async (chat) => (await chat.run("list")).decisions.find(({ id }) => id.startsWith("clash:"));

  it("is in it until one of the two is moved", () =>
    withDecisions(async (chat) => {
      chat.events = [GOLF, DENTIST];
      assert.equal(await textOf(chat), "• “Golf with Erik” and “Dentist” are at the same time, Tue 5 Jan, 10:00–11:00. Which one gives way?");
      chat.events = [GOLF, calendarEvent("Dentist", "2027-01-07", "10:00", "11:00")];
      assert.equal(await textOf(chat), NOTHING);
    }));

  it("says so when they haven't said yes to both", () =>
    withDecisions(async (chat) => {
      chat.events = [DENTIST, { ...GOLF, attendees: [{ self: true, responseStatus: "needsAction" }] }];
      assert.match(await textOf(chat), /Which one gives way\? You haven't said yes to both\.$/);
    }));

  it("once answered isn't asked again, and nothing of what it was about is written down", () =>
    withDecisions(async (chat) => {
      chat.events = [GOLF, DENTIST];
      const { id } = await clash(chat);
      assert.equal((await chat.say(id, "That's fine, don't bring it up again")).telegramText, "OK, I won't bring up “Calendar clash on Tue 5 Jan” again.");
      assert.equal(await textOf(chat), NOTHING);
      assert.doesNotMatch(readFileSync(chat.file, "utf8"), /Dentist|Golf|Erik|bring/);
      // Moved, it is something they haven't answered.
      chat.events = [GOLF, calendarEvent("Dentist", "2027-01-05", "12:00", "13:00")];
      assert.match(await textOf(chat), /12:00–13:00/);
    }));

  it("can be put off, and a decision about it shows until the calendar says it is done", () =>
    withDecisions(async (chat) => {
      chat.events = [GOLF, DENTIST];
      const { id } = await clash(chat);
      await chat.say(id, "Remind me on Friday");
      assert.equal(await textOf(chat), "Nothing waits for a decision from you.\n\nResting until later:\n• “Golf with Erik” and “Dentist”: Fri 1 Jan");
      assert.match(await textOf(chat.on("2027-01-01")), /Which one gives way\?$/);
      // What is private stays out of the note, as nobody asked them whether it may be kept.
      const chosen = (choice) => chat.say(id, "I'll move the dentist", { answer: "chosen", choice });
      assert.deepEqual((await chosen("move the dentist")).problems, ["choice: tells something private; say it without that"]);
      assert.equal((await chosen("move the one at 10:00")).telegramText, "Noted for “Calendar clash on Tue 5 Jan”: move the one at 10:00.");
      assert.equal(await textOf(chat), "Nothing waits for a decision from you.\n\nDecided, and not done as far as I know:\n• “Golf with Erik” and “Dentist”: move the one at 10:00");
      assert.equal(JSON.parse(readFileSync(chat.file, "utf8")).decisions.length, 1);
      chat.events = [GOLF];
      assert.equal(await textOf(chat), NOTHING);
    }));

  it("that comes back every week is answered for one week at a time, but never again is never again", () =>
    withDecisions(async (chat) => {
      const weekly = (summary, from, to) => ["2027-01-05", "2027-01-12", "2027-01-19"].map((day) => calendarEvent(summary, day, from, to, { id: `${summary}-${day}`, recurringEventId: summary }));
      chat.events = [...weekly("Team meeting", "16:00", "17:00"), ...weekly("Gym", "16:30", "17:30")];
      const { id } = await clash(chat);
      await chat.say(id, "I've sorted it");
      assert.equal(await textOf(chat), NOTHING);
      assert.match(await textOf(chat.on("2027-01-06")), /Tue 12 Jan/);
      await chat.say(id, "Don't bring this up again");
      assert.equal(await textOf(chat.on("2027-01-13")), NOTHING);
      assert.equal(JSON.parse(readFileSync(chat.file, "utf8")).decisions.length, 1);
    }));

  it("that is gone, or can't be looked up now, is no place to note an answer", () =>
    withDecisions(async (chat) => {
      chat.events = [GOLF, DENTIST];
      const { id } = await clash(chat);
      chat.events = [GOLF];
      assert.equal((await chat.say(id, "I've already handled it")).status, "not_found");
      chat.events = null;
      const answer = await chat.say(id, "I've already handled it");
      assert.deepEqual([answer.ok, answer.status, answer.unread], [false, "unavailable", ["your calendar"]]);
    }));
});

describe("a source that can't be read", () => {
  it("is named, and the others are shown", () =>
    withDecisions(async (chat) => {
      contract(chat);
      chat.events = null;
      const { unread, telegramText } = await chat.run("list");
      assert.deepEqual(unread, ["your calendar"]);
      assert.match(telegramText, /^• Electricity .+\n\nI couldn't read this now, so something may be missing: your calendar\.$/s);
      assert.equal(await textOf(chat.on("2027-02-16")), "No decisions are open.\n\nI couldn't read this now, so something may be missing: your calendar.");
    }));

  it("one damaged record is named as well, never taken for none", () =>
    withDecisions(async (chat) => {
      const id = contract(chat);
      writeFileSync(join(createContractStore({ stateDir: chat.stateDir }).recordsDir, `${id}.json`), "{");
      mkdirSync(join(chat.stateDir, "memory"), { recursive: true });
      mkdirSync(join(chat.stateDir, "memory/decisions.jsonl"));
      mkdirSync(dirname(createWatchlistStore({ stateDir: chat.stateDir }).recordsDir ?? join(chat.stateDir, "stock-watch/watchlist")), { recursive: true });
      const { unread } = await chat.run("list");
      assert.deepEqual(unread, ["your contracts", "what you approved"]);
    }));

  it("isn't looked at when nobody asked about it", () =>
    withDecisions(async (chat) => {
      chat.calendar.events = () => assert.fail("the calendar has nothing to do with this");
      await chat.track(CHAMPIONSHIP);
      assert.equal(await textOf(chat, "list --waiting"), "You're not waiting for anything I keep track of.");
      await chat.say(await chat.track(INSURANCE), "Remind me next month");
    }));
});

describe("a task for it in Todoist", () => {
  const withTasks = (run, tasks) =>
    withDecisions((chat) => {
      chat.fetchImpl = async (url) => {
        assert.match(String(url), /\/tasks\?/);
        return tasks ? new Response(JSON.stringify({ results: tasks, next_cursor: null }), { headers: { "content-type": "application/json" } }) : Promise.reject(new Error("offline"));
      };
      return run(chat);
    }, { env: { TODOIST_API_TOKEN: "a-test-token" } });

  it("is named when one is tracked, so that they aren't offered another", () =>
    withTasks(async (chat) => {
      const { decision, inTodoist, message, status } = await chat.run("add", INSURANCE);
      assert.equal(status, "tracked");
      assert.deepEqual(inTodoist, [{ id: "11", title: "Compare car insurance", due: "2027-02-01" }]);
      assert.match(message, /link it with update/);
      const linked = await chat.run("update", { id: decision.id, links: ["todoist:11"] });
      assert.deepEqual([linked.status, linked.decision.links], ["updated", ["todoist:11"]]);
    }, [{ id: "11", content: "Compare car insurance", due: { date: "2027-02-01" } }, { id: "12", content: "Wash the car" }, { id: "13", content: "Car insurance", checked: true }]));

  it("stops nothing when Todoist can't be read", () => withTasks(async (chat) => assert.deepEqual([(await chat.run("add", INSURANCE)).status, (await chat.run("add", CHAMPIONSHIP)).inTodoist], ["tracked", undefined]), null));
});

describe("in Swedish and Finnish", () => {
  for (const [language, chatted] of [["sv", "Vilka beslut har jag öppna?"], ["fi", "Mitä päätöksiä minulla on auki?"]]) {
    it(`${language}: nothing from elsewhere is left in English`, () =>
      withDecisions(async (chat) => {
        chatRecord(chat.stateDir, [[chatted]]);
        contract(chat);
        for (const [index, action] of ["add", "update", "comment", "close", "reopen", "delete"].entries()) approved(chat, `todoist.${action}`, ["failed", "partly", "unknown"][index % 3], "2026-12-25T10:00:00Z", `ok-aaaa-000000000000000${index}`);
        chat.events = [calendarEvent("A", "2027-01-05", "10:00", "11:00"), calendarEvent("", "2027-01-05", "10:00", "11:00", { status: "tentative" })];
        const texts = [await textOf(chat)];
        const { decisions } = await chat.run("list");
        for (const { id } of decisions.filter(({ keptBy }) => !keptBy)) texts.push((await chat.say(id, language === "sv" ? "Ta inte upp det igen" : "Älä ota sitä enää esille")).telegramText);
        chat.events = null;
        texts.push(await textOf(chat));
        for (const text of texts) assert.deepEqual(englishIn(text), [], text);
      }));
  }
});
