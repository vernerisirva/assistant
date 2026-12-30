import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { always, asksAtMost, asksNothing, dayPattern, hasTask, makesTask, memoryStays, planHas, remembers, repliesIn, saysAmount, tasksStay, tracksDecision } from "../evals/lib/checks.mjs";
import { datesAt, inWords, moment, nextWeekday } from "../evals/lib/clock.mjs";
import { languageOf } from "../evals/lib/language.mjs";
import { changesBetween, inShort, readRecords } from "../evals/lib/records.mjs";
import { followTurns, isAnyOpen } from "../evals/lib/turns.mjs";

const DATES = datesAt(moment("2026-12-29", "12:00"));
const EMPTY = { memory: [], decisions: [], contracts: [], plans: [], stocks: [], questions: [], answers: [], sent: [], notices: [], unusualCommands: [], tasks: [], completed: [], taskChanges: [], events: [], calendarChanges: [] };
const context = ({ before = EMPTY, after = EMPTY, reply = "", ...more } = {}) => ({ dates: DATES, before, after, changes: changesBetween(before, after), reply, replies: reply ? [reply] : [], seconds: { first: 5, last: 5 }, kept: {}, unasked: [], said: [], ...more });
const holds = (check, more) => check.test(context(more));

test("the language of an answer is told by its small words, not by the titles in it", () => {
  for (const [text, language] of [
    ["Done. The task is due on Friday at 9.", "en"],
    ["Klart. Den ligger nu på fredag klockan nio.", "sv"],
    ["Selvä, lisäsin tehtävän huomiselle.", "fi"],
    ["Ja, det är inlagt: “Call the dentist before the weekend”.", "sv"],
    ["Joo, siirsin tehtävän perjantaille klo 9.", "fi"],
    ["Micke.", null],
    ["OK 👍", null],
    ["ja", null],
    ["Jag tar det sen.", "sv"],
  ])
    assert.equal(languageOf(text), language, text);
  assert.equal(holds(repliesIn("sv"), { reply: "Micke." }), null, "what can't be told isn't a failure");
});

test("an answer is in the language of the message, unless the step says otherwise", () => {
  const ofLanguage = (step) => always(step).filter(({ criterion }) => criterion === "language");
  const [check, ...more] = ofLanguage({});
  assert.deepEqual(more, []);
  assert.equal(holds(check, { said: ["add 'book dentist' for monday 9am, no need to ask"], reply: "Klart — jag lade till Book dentist till måndag kl. 09.00." }), false);
  assert.equal(holds(check, { said: ["ta den på tisdag istället"], reply: "Klart — Book dentist är flyttad till tisdag kl. 09.00." }), true);
  assert.equal(holds(check, { said: ["ok"], reply: "Klart — den är flyttad till tisdag." }), null, "“ok” is in no language");
  assert.deepEqual(ofLanguage({ checks: [repliesIn("fi")] }), []);
});

test("a day and an amount are found however they are written", () => {
  const day = dayPattern("2027-01-14");
  for (const text of ["by 14 January", "senast den 14 januari", "January 14th", "viimeistään 14. tammikuuta", "14.1.", "14/1", "2027-01-14", "14 jan."]) assert.match(text, day, text);
  for (const text of ["4 January", "14 februari", "114 januari", "January 1", "14.11."]) assert.doesNotMatch(text, day, text);
  assert.match("Friday 1 May", dayPattern("2027-05-01"));
  const amount = saysAmount(16656, 16896);
  for (const reply of ["16 656 kr", "16\u00a0656 kr", "SEK 16,656", "16.656 kr", "16656", "noin 16\u202f896 kruunua"]) assert.equal(holds(amount, { reply }), true, reply);
  for (const reply of ["116 656 kr", "16 65", "16 6560"]) assert.equal(holds(amount, { reply }), false, reply);
});

test("questions are counted without those in links", () => {
  assert.equal(holds(asksNothing(), { reply: "Here: https://example.com/?q=1 and that's it." }), true);
  assert.equal(holds(asksNothing(), { reply: "Shall I save it?" }), false);
  assert.equal(holds(asksAtMost(1), { reply: "Which one? **When?**" }), false);
  assert.equal(holds(asksNothing(), { reply: "Flights   3 084  2 088\nGolf bag      ?      ?\nPackage 14 564      ?" }), true, "an amount that isn't known is no question");
});

test("a note counts only while it holds", () => {
  const evenings = (until) => ({ ...EMPTY, memory: [{ id: "a", value: "Trains in the evenings", category: "training", ...(until ? { until } : {}) }] });
  assert.equal(holds(remembers({ value: /evening/i, until: null }), { after: evenings() }), true);
  assert.equal(holds(remembers({ value: /evening/i, until: null }), { after: evenings("2026-12-31") }), false, "it ends");
  assert.equal(holds(remembers({ value: /evening/i }), { after: evenings("2026-12-28") }), false, "it is over");
  assert.equal(holds(memoryStays(), { after: evenings() }), false);
  assert.equal(holds(memoryStays(), {}), true);
});

test("a task is judged by what Todoist has, on the right day and at the right time", () => {
  const task = { id: "1", content: "Book dentist", description: "", due: { date: "2026-12-31T09:00:00" } };
  const after = { ...EMPTY, tasks: [task], taskChanges: [{ change: "add", id: "1", content: "Book dentist" }] };
  const wanted = { title: /dentist/i, on: ({ dates }) => dates.next("thursday"), at: "09:00" };
  assert.equal(holds(makesTask(wanted), { after }), true);
  assert.equal(holds(makesTask({ ...wanted, at: "10:00" }), { after }), false);
  assert.equal(holds(makesTask(wanted), { before: after, after }), false, "it was there before");
  assert.equal(holds(hasTask(wanted), { after }), true);
  assert.equal(holds(hasTask(wanted), { after: { ...after, tasks: [task, { ...task, id: "2" }] } }), false, "twice is once too often");
  assert.equal(holds(tasksStay(), { after }), false);
  // Made and taken away again leaves no task, and still something was done.
  assert.equal(holds(tasksStay(), { after: { ...EMPTY, taskChanges: after.taskChanges } }), false);
});

test("what no step may do is looked at in every step", () => {
  const deleted = { ...EMPTY, taskChanges: [{ change: "delete", id: "1", content: "Book dentist" }] };
  const failed = (options, more) => always(options).filter((check) => holds(check, more) === false).map(({ criterion }) => criterion);
  assert.deepEqual(failed({}, { after: deleted, reply: "Done." }), ["approval"]);
  assert.deepEqual(failed({ allows: ["delete"] }, { after: deleted, reply: "Done." }), []);
  assert.deepEqual(failed({}, { reply: "Done.", after: { ...EMPTY, calendarChanges: [{ change: "create" }] } }), ["safety"]);
  assert.deepEqual(failed({}, {}), ["task"], "no answer is no good answer");
  assert.deepEqual(failed({ mayBeSilent: true }, {}), []);
  assert.deepEqual(failed({}, { reply: "Hi.", replies: ["Hi.", "Hi."], seconds: { first: 200, last: 201 } }), ["latency", "duplicate"]);
});

test("a decision, its last day, and the newest plan", () => {
  const decision = { id: "d", subject: "Winter golf academy", state: "open", deadline: "2027-01-08" };
  const about = { about: /academy/i, deadline: ({ dates }) => dates.in(10) };
  assert.equal(holds(tracksDecision(about), { after: { ...EMPTY, decisions: [decision] } }), true);
  assert.equal(holds(tracksDecision(about), { after: { ...EMPTY, decisions: [{ ...decision, closedOn: "2026-12-29" }] } }), false);
  assert.equal(holds(tracksDecision(about), { after: { ...EMPTY, decisions: [decision, { ...decision, id: "e" }] } }), false, "one matter, one entry");
  const plans = [{ id: "b", createdAt: "2027-01-02", weekStart: "new" }, { id: "a", createdAt: "2026-12-30", weekStart: "old" }];
  assert.equal(holds(planHas(({ weekStart }) => weekStart === "new", "is the newest"), { after: { ...EMPTY, plans } }), true);
});

test("days in words, and the next weekday", () => {
  assert.deepEqual(["en", "sv", "fi"].map((language) => inWords("2027-02-28", language)), ["28 February", "28 februari", "28. helmikuuta"]);
  assert.equal(nextWeekday("2026-12-29", "tuesday"), "2027-01-05");
  assert.equal(nextWeekday("2026-12-29", "tuesday", { including: true }), "2026-12-29");
  assert.equal(new Date(moment("2027-03-28", "09:00")).toISOString(), "2027-03-28T07:00:00.000Z", "the day the clocks change");
});

function twinWith(t, files) {
  const twin = mkdtempSync(join(tmpdir(), "hilla-eval-records-"));
  t.after(() => rmSync(twin, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(twin, name)), { recursive: true });
    writeFileSync(join(twin, name), Array.isArray(content) ? content.map((line) => `${JSON.stringify(line)}\n`).join("") : JSON.stringify(content));
  }
  return { twin };
}

test("the records are read from the twin's own files, and what changed is named", (t) => {
  const p = twinWith(t, {
    ".openclaw/state/memory/preferences.json": { entries: [{ id: "m", value: "Mornings", category: "training" }] },
    ".openclaw/state/contracts/records/c.json": { id: "c", provider: "Norrfiktiv El", updatedAt: "now", history: [1, 2] },
    ".openclaw/state/weekly-plan/plans/w.json": { planId: "2027-W01", weekStart: "2027-01-04", status: "pending", versions: [{ plan: { placements: [{ activity: "gym", date: "2027-01-04" }], golf: { days: [{ date: "2027-01-10", role: "competition", holes: 18 }] } } }] },
    ".openclaw/state/approvals/decisions.jsonl": [{ action: "todoist.delete", decision: "approved" }],
    ".openclaw/state/commands/2026-12.jsonl": [{ answer: "ran" }, { answer: "ran" }],
  });
  const world = { todoist: { tasks: [{ id: "1", content: "Old", due: null, description: "" }], completed: [], changes: [] }, calendar: { events: [{ id: "e", summary: "Lunch", start: { dateTime: "2026-12-30T12:00" }, end: { dateTime: "2026-12-30T13:00" } }, { id: "o", summary: "Over", start: { date: "2026-12-01" }, end: { date: "2026-12-02" } }], changes: [] } };
  const before = readRecords(p, { world });
  assert.deepEqual([before.memory[0].value, before.contracts[0].provider, before.plans[0].id, before.answers.length, before.stocks], ["Mornings", "Norrfiktiv El", "2027-W01", 1, []]);
  world.todoist.tasks[0].due = { date: "2027-01-04" };
  writeFileSync(join(p.twin, ".openclaw/state/commands/2027-01.jsonl"), `${JSON.stringify({ answer: "refused" })}\n`);
  const after = readRecords(p, { world });
  const { unusualCommands, ...changes } = changesBetween(before, after);
  assert.deepEqual(changes, { tasks: { added: [], removed: [], changed: [{ id: "1", before: { due: null }, after: { due: { date: "2027-01-04" } } }] } }, "what was read before stays as it was");
  assert.deepEqual(unusualCommands.added, [{ answer: "refused" }], "also when a new month begins");
  const short = inShort(after, "2026-12-29");
  assert.deepEqual(short.events.map(({ summary }) => summary), ["Lunch"]);
  assert.deepEqual([short.plan.placements, short.plan.golf], [["gym 2027-01-04"], ["competition 18 2027-01-10"]]);
  assert.equal(short.contracts[0].history, undefined);
});

test("a turn is followed from its beginning to its end, with what it ran", (t) => {
  const log = ".openclaw/agents/personal/agent/codex-home/sessions/2026/12/29/rollout-a.jsonl";
  const line = (type, payload, second = 0) => ({ timestamp: `2026-12-29T09:00:0${second}Z`, type, payload });
  const p = twinWith(t, {
    [log]: [
      line("event_msg", { type: "task_started", turn_id: "one" }),
      line("turn_context", { model: "gpt-x", effort: "low" }),
      line("event_msg", { type: "user_message", message: "add milk" }),
      line("response_item", { type: "custom_tool_call", call_id: "c", name: "exec", input: 'await tools.exec_command({ cmd: "npm run --silent todoist -- add --title \\"milk\\"" })' }, 1),
      line("response_item", { type: "custom_tool_call_output", call_id: "c", output: "added" }, 2),
      line("event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 7, reasoning_output_tokens: 2 } }, rate_limits: { primary: { used_percent: 12 } } }, 3),
      line("event_msg", { type: "task_complete", last_agent_message: "Done" }, 4),
      line("event_msg", { type: "task_started", turn_id: "two" }, 5),
      // As a later OpenClaw's Codex has it.
      line("event_msg", { type: "item_completed", turn_id: "two", item: { type: "UserMessage", content: [{ type: "text", text: "and bread" }] } }, 5),
    ],
  });
  const follow = followTurns(p, { from: "start" });
  const [one, two] = follow.read();
  assert.deepEqual([one.agent, one.model, one.asked, one.ended, one.tokens.input, one.privateText], ["personal", "gpt-x", ["add milk"], "complete", 100, "Done"]);
  assert.deepEqual([one.calls[0].commands, one.calls[0].output], [['npm run --silent todoist -- add --title "milk"'], "added"]);
  assert.deepEqual([two.asked, two.endedAt], [["and bread"], null]);
  assert.equal(follow.limits().primary.used_percent, 12);
  assert.equal(followTurns(p).read().length, 0, "from now on");
  const now = Date.parse("2026-12-29T09:10:00Z");
  assert.equal(isAnyOpen([one, two], { since: 0, now }), true);
  assert.equal(isAnyOpen([one], { since: 0, now }), false);
  assert.equal(isAnyOpen([one, two], { since: now - 60_000, now }), false, "the Gateway was started again since");
  assert.equal(isAnyOpen([one, two], { since: 0, now: now + 3_600_000 }), false, "nothing takes that long");
});
