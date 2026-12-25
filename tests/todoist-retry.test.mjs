import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readDue } from "../scripts/lib/todoist-due.mjs";
import { printResult, runTodoistCli } from "../scripts/todoist.mjs";

// Monday, in Stockholm. Todoist keeps the day and its own short text for it, not the words it was given.
const NOW = new Date("2026-12-21T09:00:00Z");
const STORED = {
  tomorrow: ["2026-12-22", "22 Dec"], imorgon: ["2026-12-22", "22 dec"], huomenna: ["2026-12-22", "22 joulu"],
  "friday 15:00": ["2026-12-25T15:00:00", "25 Dec 15:00"], "in 4 days": ["2026-12-25", "25 Dec"], "every friday": ["2026-12-25", "every friday"],
};

/** Todoist as it is: what it was sent is there, whether or not the answer comes through. */
function todoist({ tasks = [], failure = null, reaches = true } = {}) {
  let failing = failure;
  const client = {
    tasks,
    sent: 0,
    getTasks: async () => structuredClone(tasks),
    getProjects: async () => [],
    async addTask(payload) {
      client.sent += 1;
      const [date, string] = STORED[payload.due_string?.toLowerCase()] ?? [null, null];
      const task = { id: `n${client.sent}`, content: payload.content, checked: false, added_at: NOW.toISOString(), due: date && { date, string, timezone: null, is_recurring: /every/.test(payload.due_string) } };
      if (!failing || reaches) tasks.push(task);
      if (failing) {
        const error = failing;
        failing = null;
        throw error;
      }
      return structuredClone(task);
    },
  };
  return client;
}
const add = (client, fields, now = NOW) => runTodoistCli(["add", "--task-json", JSON.stringify(fields)], { env: {}, client, now });
const later = (minutes) => new Date(NOW.getTime() + minutes * 60_000);
const existing = (due, more = {}) => ({ id: "1", content: "Call dad", checked: false, added_at: "2026-12-01T08:00:00Z", due: due && { timezone: null, is_recurring: false, ...due }, ...more });

describe("a create that Todoist didn't answer", () => {
  for (const [title, failure] of [
    ["a server error", new Error("Todoist API request failed: 503 Service unavailable")],
    ["no answer in time", Object.assign(new Error("Todoist didn't answer within 30 seconds, so it isn't known whether the change was made."), { name: "TimeoutError" })],
    ["a lost connection", Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })],
  ]) {
    it(`says after ${title} that it may have got through, and what to do`, async () => {
      const client = todoist({ failure });
      await assert.rejects(add(client, { content: "Call dad", dueString: "tomorrow" }), (error) => {
        assert.ok(error.message.startsWith(failure.message), "with what went wrong");
        assert.match(error.message, / The task may have been created all the same\. Run the same command once more: a task that got through is found, never made twice\.$/);
        return true;
      });
      const retry = await add(client, { content: "Call dad", dueString: "tomorrow" }, later(1));
      assert.equal(client.tasks.length, 1);
      assert.equal(retry.duplicateCheck.status, "duplicate");
      assert.match(retry.reason, /^This task is on the list already, added 1 minute ago, most likely by an earlier try of this request, so nothing was created now\. Tell the user it's there; don't ask about a second one\.$/);
    });
  }

  it("is created by the next try when it hadn't got through", async () => {
    const client = todoist({ failure: new Error("Todoist API request failed: 502"), reaches: false });
    await assert.rejects(add(client, { content: "Call dad", dueString: "tomorrow" }), /may have been created all the same/);
    assert.equal((await add(client, { content: "Call dad", dueString: "tomorrow" }, later(1))).task.content, "Call dad");
    assert.deepEqual([client.tasks.length, client.sent], [1, 2]);
  });

  it("wasn't made when Todoist refused it, and that isn't called unknown", async () => {
    const client = todoist({ failure: new Error('Todoist API request failed: 400 {"error":"Invalid date"}'), reaches: false });
    await assert.rejects(add(client, { content: "Call dad", dueString: "someday maybe" }), (error) => !/may have been created/.test(error.message) && /400/.test(error.message));
  });
});

describe("the same request once more", () => {
  for (const [content, dueString] of [["Call dad", "tomorrow"], ["Ring pappa", "imorgon"], ["Soita isälle", "huomenna"], ["Call dad", "friday 15:00"], ["Water the plants", "every friday"]]) {
    it(`is found when “${dueString}” is the day Todoist has`, async () => {
      const client = todoist();
      await add(client, { content, dueString });
      const again = await add(client, { content, dueString }, later(5));
      assert.deepEqual([again.duplicateCheck.status, again.task, client.tasks.length], ["duplicate", null, 1]);
    });
  }

  it("may be put in other words, as long as the day is the same", async () => {
    for (const dueString of ["22 dec", "2026-12-22", "tuesday", "tisdag", "tiistaina", "Tue 22 December", "22.12.", "i morgon"]) {
      const again = await add(todoist({ tasks: [existing({ date: "2026-12-22", string: "22 Dec" })] }), { content: "Call dad", dueString });
      assert.equal(again.duplicateCheck.status, "duplicate", dueString);
      assert.match(again.reason, /^A matching Todoist task already exists, so nothing was created\./, "an old one isn't called an earlier try");
    }
  });

  it("is a question when the day or the time is another", async () => {
    for (const [dueString, due] of [
      ["tomorrow", { date: "2026-12-25", string: "25 Dec" }],
      ["tomorrow 15:00", { date: "2026-12-22", string: "22 Dec" }],
      ["tomorrow", { date: "2026-12-22T15:00:00", string: "22 Dec 15:00" }],
      ["tomorrow 15:00", { date: "2026-12-22T16:00:00", string: "22 Dec 16:00" }],
    ]) {
      const client = todoist({ tasks: [existing(due)] });
      const asked = await add(client, { content: "Call dad", dueString });
      assert.deepEqual([asked.duplicateCheck.status, asked.duplicateCheck.matches[0].dueComparison, client.sent], ["uncertain", "due_text_differs", 0], dueString);
      assert.match(asked.reason, /its due date differs.*Confirm whether you want another one/);
    }
    // What the user changed since is theirs: the task they moved to another day is no copy of this one.
    const moved = todoist();
    await add(moved, { content: "Call dad", dueString: "tomorrow" });
    moved.tasks[0].due = { date: "2026-12-29", string: "29 Dec", timezone: null, is_recurring: false };
    assert.equal((await add(moved, { content: "Call dad", dueString: "tomorrow" }, later(5))).duplicateCheck.status, "uncertain");
  });

  it("reads a time with its own time zone on the user's clock", async () => {
    const zoned = { date: "2026-12-22T14:00:00Z", string: "22 Dec 15:00", timezone: "Europe/Stockholm" };
    assert.equal((await add(todoist({ tasks: [existing(zoned)] }), { content: "Call dad", dueString: "tomorrow at 15" })).duplicateCheck.status, "duplicate");
    assert.equal((await add(todoist({ tasks: [existing(zoned)] }), { content: "Call dad", dueString: "tomorrow at 14" })).duplicateCheck.status, "uncertain");
  });

  it("is said to be unclear when the words can't be read here, never called another day", async () => {
    const client = todoist({ tasks: [existing({ date: "2026-12-25", string: "25 Dec" })] });
    const { reason, duplicateCheck } = await add(client, { content: "Call dad", dueString: "in 4 days" });
    assert.deepEqual([duplicateCheck.status, duplicateCheck.matches[0].dueComparison, client.sent], ["uncertain", "due_unclear", 0]);
    assert.match(reason, /due 2026-12-25/);
    assert.match(reason, /can't be told here whether “in 4 days” is that day/);
    assert.match(reason, /If it is, this is the same task: say that it's on the list\. Otherwise ask/);
    assert.doesNotMatch(reason, /differs|earlier try/);
    // Made a moment ago, it is most likely this very request.
    const cutOff = todoist({ failure: new Error("Todoist API request failed: 503") });
    await assert.rejects(add(cutOff, { content: "Call dad", dueString: "in 4 days" }));
    assert.match((await add(cutOff, { content: "Call dad", dueString: "in 4 days" }, later(2))).reason, /It was added 2 minutes ago, so an earlier try of this request may have got through\./);
  });

  it("says in the readable preview too why nothing was created", async () => {
    const client = () => todoist({ tasks: [existing({ date: "2026-12-25", string: "25 Dec" })] });
    const preview = async (dueString) => printResult(await add(client(), { content: "Call dad", dueString }), { text: true });
    assert.match(await preview("in 4 days"), /^A Todoist task with this title already exists, due 2026-12-25, and it can't be told here[^\n]*\n- Title: Call dad\n[\s\S]*- Duplicate check: found 1 task with this title: Call dad \(due 25 Dec\)$/);
    assert.match(await preview("tomorrow"), /^A Todoist task with this title already exists but its due date differs[\s\S]*- Duplicate check: found 1 task with this title but a different due date: Call dad \(due 25 Dec\)$/);
  });

  it("never makes a recurring task and a single one the same", async () => {
    const client = todoist({ tasks: [existing({ date: "2026-12-22", string: "every tue", is_recurring: true })] });
    assert.equal((await add(client, { content: "Call dad", dueString: "tomorrow" })).duplicateCheck.matches[0].dueComparison, "recurring_existing");
  });
});

describe("what the agent is told about it", () => {
  it("is to try once more after a lost answer, and not to ask about its own earlier try", () => {
    const [personal, admin] = ["personal", "admin"].map((agent) => readFileSync(new URL(`../agents/${agent}/AGENTS.md`, import.meta.url), "utf8"));
    assert.match(personal, /ask whether they want a second copy, unless the result says it is an earlier try of the same request: then only say it's on the list\. Do not retry the create, and do not change the task that matched\./);
    assert.match(admin, /its error says the task may have been created all the same, run the same command once more: it finds the task or creates it, and never makes a second one\./);
    for (const prompt of [personal, admin]) assert.match(prompt, /`npm run --silent todoist -- help`.*`COMMAND --help`/);
  });
});

describe("the day a due text means", () => {
  const TODAY = "2026-12-21";
  it("is read in English, Swedish and Finnish", () => {
    for (const [date, ...texts] of [
      ["2026-12-21", "today", "idag", "i dag", "tänään", "Today"],
      ["2026-12-22", "tomorrow", "imorgon", "i morgon", "huomenna", "tue", "on tuesday", "på tisdag", "ti", "22 dec", "Dec 22", "22nd december", "22 december 2026", "22. joulukuuta", "den 22 december", "tisdag 22 december", "22.12.", "22.12.2026", "2026-12-22", "22/12", "22/12/2026"],
      ["2026-12-23", "day after tomorrow", "i övermorgon", "ylihuomenna", "keskiviikkona"],
      ["2026-12-27", "sunday", "söndag", "sunnuntaina", "su"],
      ["2027-01-05", "5 jan", "5 januari", "5. tammikuuta", "January 5th", "5.1."],
      ["2028-02-29", "29 february 2028"],
    ]) {
      for (const text of texts) assert.deepEqual(readDue(text, TODAY), { date, time: null }, text);
    }
  });

  it("has its time when one is given", () => {
    for (const [time, ...texts] of [
      ["15:00", "tomorrow 15:00", "tomorrow at 15", "tomorrow at 3pm", "tomorrow 3 pm", "imorgon kl 15", "imorgon kl. 15.00", "huomenna klo 15", "2026-12-22 15:00", "2026-12-22T15:00", "22 dec 15:00", "22.12. klo 15"],
      ["07:30", "tomorrow 7:30", "tomorrow at 7:30am", "imorgon 07:30"],
      ["00:00", "tomorrow 12am"], ["12:00", "tomorrow 12pm"],
    ]) {
      for (const text of texts) assert.deepEqual(readDue(text, TODAY), { date: "2026-12-22", time }, text);
    }
  });

  it("isn't guessed", () => {
    for (const text of ["", "monday", "måndag", "next friday", "nästa fredag", "ensi perjantaina", "in 3 days", "every friday", "varje fredag", "friday 15", "monday 22 december", "3/5", "31 february", "29 february 2027", "tomorrow 25:00", "tomorrow at 13pm", "this week", "call mum tomorrow", "15:00", "22 decimeters", "2026-13-01"]) {
      assert.equal(readDue(text, TODAY), null, text);
    }
  });
});
