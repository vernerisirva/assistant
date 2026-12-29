import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, localDate, localTime, moment } from "../evals/lib/clock.mjs";
import { RULES, dayOf, isNearJob, overLimit } from "../evals/lib/programme.mjs";
import { holds } from "../evals/lib/checks.mjs";
import { SCENARIOS } from "../evals/scenarios/index.mjs";
import { evaluationDays } from "./fixtures/eval-days.mjs";

const START = "2026-12-29";
const MINUTE = 60_000;
const ok = holds("something is so", () => true);
const saying = (id, more = {}) => ({ id, say: `${id}?`, expect: "An answer.", checks: [ok], ...more });
const scenario = (id, ...steps) => ({ id, area: "memory", title: id, steps });
const wrote = ({ messages = [] }) => messages.filter(({ from }) => from === "user");

async function begun(t, options) {
  const days = evaluationDays({ startDate: START, ...options });
  t.after(() => days.close());
  await days.runner().start({ name: "baseline", startDate: START });
  return days;
}

test("the whole programme takes 14 days, with a person's hours and pauses", async (t) => {
  const week = { status: "pending", versions: [{ plan: { placements: [], golf: { days: [] }, operations: [] } }] };
  const days = await begun(t, { scenarios: SCENARIOS, plans: (now) => [{ ...week, id: "p", weekStart: localDate(now) }] });
  // Nothing runs at night, as when the Mac is closed.
  for (let day = 0; day < 14; day += 1) {
    days.sleepUntil(addDays(START, day), "07:00");
    await days.until(addDays(START, day), "22:30", { everyMs: 5 * MINUTE });
  }
  const results = days.results();
  assert.deepEqual(days.log().filter(({ event }) => event === "problem"), []);
  assert.deepEqual(results.flatMap(({ checks = [] }) => checks.filter(({ problem }) => problem)), [], "no check breaks");
  assert.equal(new Set(results.map(({ id }) => id)).size, results.length, "no step twice");
  const left = SCENARIOS.flatMap(({ id, steps }) => steps.map((step) => `baseline/${id}/${step.id}`)).filter((id) => !results.some((result) => result.id === id));
  // The stand-in for Hilla never applies a plan, so this one can't come.
  assert.deepEqual(left, ["baseline/weekly-dish/ok"]);

  const messages = results.flatMap(wrote);
  const perDay = Map.groupBy(messages, ({ at }) => localDate(new Date(at)));
  assert.ok(Math.max(...[...perDay.values()].map((list) => list.length)) <= RULES.mostMessagesADay);
  assert.ok(messages.length >= 130 && perDay.size === 14, `${messages.length} messages on ${perDay.size} days`);
  for (const { at, text } of messages) assert.ok(localTime(new Date(at)) >= RULES.awake[0] && localTime(new Date(at)) <= "22:00", `${at} ${text}`);

  // A conversation isn't broken off by another, and after it there is a pause.
  const said = results.filter((result) => wrote(result).length > 0);
  for (const [index, one] of said.entries()) {
    const next = said[index + 1];
    if (!next || localDate(new Date(next.at)) !== localDate(new Date(one.at))) continue;
    const gap = Date.parse(wrote(next)[0].at) - Date.parse(one.messages.at(-1).at);
    if (next.scenario !== one.scenario) assert.ok(gap >= RULES.pause[0] * MINUTE, `${one.id} and ${next.id}: ${Math.round(gap / MINUTE)} minutes`);
  }
});

test("after the Mac slept, what is late comes one by one and not in a burst", async (t) => {
  const many = Array.from({ length: 6 }, (_, index) => scenario(`s${index}`, saying(`q${index}`, { on: { day: 1 }, between: ["09:00", "10:00"] })));
  const days = await begun(t, { scenarios: [...many, scenario("late", saying("too-late", { on: { day: 1 }, between: ["09:00", "09:30"], latest: "12:00" }))] });
  await days.until(START, "08:55");
  days.sleepUntil(START, "15:00");
  await days.until(START, "18:30");
  const times = days.results().flatMap(wrote).map(({ at }) => Date.parse(at));
  assert.equal(times.length, 6);
  assert.ok(times[0] >= moment(START, "15:00") + RULES.afterSleep[0] * MINUTE, "not at once");
  for (const [index, time] of times.slice(1).entries()) assert.ok(time - times[index] >= RULES.pause[0] * MINUTE);
  assert.match(days.results().find(({ step }) => step === "too-late").problem, /too late/);
  assert.equal(days.results().find(({ step }) => step === "too-late").kind, "skipped");
});

test("a stop in the middle of a step costs that step, and the rest goes on", async (t) => {
  const days = await begun(t, { scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["09:00", "09:10"] }), saying("second"))] });
  await days.until(START, "09:00");
  // The supervisor was killed while it waited for the answer: what it had begun is in its file.
  const { readState, writeState } = await import("../evals/lib/files.mjs");
  const file = `${days.folder}/state.json`;
  writeState(file, { ...readState(file), active: { scenario: "one", index: 0, since: new Date(days.now()).toISOString() } });
  days.restart();
  await days.until(START, "12:00");
  assert.deepEqual(days.results().map(({ step, kind }) => [step, kind]), [["first", "skipped"], ["second", "step"]]);
});

test("nothing is written while the twin is down or somebody paused it", async (t) => {
  const days = await begun(t, { scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["09:00", "09:10"] }))] });
  days.down(true);
  await days.until(START, "10:00");
  days.down(false);
  days.runner().pause("the owner needs the plan");
  await days.until(START, "11:00");
  assert.deepEqual(days.results(), []);
  days.runner().pause(null);
  await days.until(START, "12:00");
  assert.equal(days.results().length, 1);
});

test("a pause or an end in the middle of a step lets it finish, and then holds", async (t) => {
  let act = () => {};
  const days = await begun(t, { answer: () => (act(), "Okej."), scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["09:00", "09:10"] }), saying("second"), saying("third"))] });
  act = () => days.runner().pause("the owner needs the plan");
  await days.until(START, "10:00");
  assert.deepEqual([days.results().length, days.runner().status().status], [1, "paused: the owner needs the plan"]);
  act = () => days.runner().end("enough");
  days.runner().pause(null);
  await days.until(START, "12:00");
  assert.deepEqual([days.results().length, days.runner().status().status], [2, "ended"]);
  days.restart();
  assert.equal(await days.runner().next(), "ended");
});

test("what the Hilla in daily use needs of the ChatGPT plan is left to it", async (t) => {
  const resets = moment(START, "14:00") / 1000;
  // Whoever used it: the scheduled jobs' turns tell it as well.
  const limits = (now) => ({ primary: { used_percent: now < moment(START, "09:30") ? 60 : now < resets * 1000 ? 90 : 3, window_minutes: 300, resets_at: resets }, secondary: { used_percent: 20, window_minutes: 10_080, resets_at: resets + 600_000 } });
  const days = await begun(t, { limits, scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["09:00", "09:10"] })), scenario("two", saying("second", { on: { day: 1 }, between: ["10:00", "10:10"] }))] });
  await days.until(START, "16:00");
  const [first, second] = days.results().map(({ at }) => localTime(new Date(at)));
  assert.ok(first < "09:30" && second >= "14:00", `${first} and ${second}`);
  assert.match(overLimit({ secondary: { used_percent: 51, window_minutes: 10_080 } }, days.now()), /51 %/);
  assert.equal(overLimit(null, days.now()), null);
});

test("what Hilla writes by itself is kept apart from its answers", async (t) => {
  const days = await begun(t, { scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["10:00", "10:10"] }), { id: "later", after: { hours: 3 }, observe: true, expect: "One message.", checks: [holds("one message", ({ unasked }) => unasked.length === 1)] })] });
  await days.until(START, "09:00");
  await days.send("Something came up before.");
  await days.until(START, "11:30");
  await days.send("Something came up.");
  await days.until(START, "16:00");
  const [before, step, unasked, look] = days.results();
  assert.deepEqual([before.kind, before.text], ["unasked", "Something came up before."]);
  assert.deepEqual(step.messages.map(({ text }) => text), ["first?", "Okej."]);
  assert.equal(unasked.kind, "unasked");
  assert.equal(look.checks[0].pass, true, "only what came since the step before");
});

test("an answer the person has ready is given when Hilla asks for it, and only then", async (t) => {
  const replies = [{ when: /spara\?/i, say: "ja" }];
  const answer = ({ text }) => (text === "ja" ? "Sparat." : text === "first?" ? "Ska jag spara?" : "Okej.");
  const days = await begun(t, { answer, scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["09:00", "09:10"], replies }), saying("second", { replies }))] });
  await days.until(START, "12:00");
  assert.deepEqual(days.results().map((result) => wrote(result).map(({ text }) => text)), [["first?", "ja"], ["second?"]]);
});

test("after an error the person writes the same once more, and the error still counts", async (t) => {
  const ERROR = "⚠️ Selected model is at capacity. Try a different model, or wait and retry.";
  const heard = [];
  const answer = ({ text }) => (heard.push(text), text === "still broken?" || heard.filter((one) => one === text).length === 1 ? ERROR : "Okej.");
  const broken = { during: { afterSeconds: 1, do: [["gateway.restart"]] } };
  const days = await begun(t, { answer, scenarios: [scenario("one", saying("add milk", { on: { day: 1 }, between: ["09:00", "09:30"] }), saying("still broken"), saying("and bread", broken))] });
  await days.until(START, "12:00");
  assert.deepEqual(heard, ["add milk?", "add milk?", "still broken?", "still broken?", "and bread?"], "where something is broken on purpose, a step of its own asks");
  const failed = days.results().map(({ checks }) => checks.filter(({ pass }) => pass === false).map(({ what }) => what));
  assert.deepEqual(failed, [["no error is sent instead of an answer"], ["there is an answer", "no error is sent instead of an answer"], ["there is an answer", "no error is sent instead of an answer"]]);
  assert.deepEqual(days.results()[0].around, { "after an error": [["the same is written once more"]] });
});

test("nothing is written while Hilla is still at something, and what comes late is known as an answer", async (t) => {
  let isBusy = true;
  const days = await begun(t, { isBusy: () => isBusy, answer: () => false, scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["10:00", "10:10"] })), scenario("two", saying("second", { on: { day: 1 }, between: ["10:20", "10:30"] }))] });
  await days.until(START, "10:18");
  assert.deepEqual(days.results(), []);
  isBusy = false;
  await days.until(START, "10:22");
  isBusy = true;
  await days.send("Here is what I found.");
  await days.until(START, "11:20");
  isBusy = false;
  await days.until(START, "12:00");
  const [first, late, second] = days.results();
  assert.deepEqual([first.step, first.ended, late.kind, late.mayAnswer, second.step], ["first", ["no reaction"], "unasked", "baseline/one/first", "second"]);
  assert.ok(second.at > late.at);
});

test("in the morning the person ticks off what the weekly plan had for the days before, and leaves a little undone", async (t) => {
  const sessions = Array.from({ length: 40 }, (_, index) => `Session ${index}`);
  const isTicked = holds("no task changed", ({ changes }) => changes.taskChanges === undefined);
  const days = await begun(t, {
    plans: () => [{ status: "applied", versions: [{ plan: { operations: sessions.map((content) => ({ payload: { content } })) } }] }, { status: "awaiting_input" }],
    scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["09:00", "09:10"] }), saying("second", { on: { day: 2 }, between: ["09:00", "09:10"], checks: [isTicked] }), saying("third", { on: { day: 2 }, between: ["11:00", "11:10"] }))],
  });
  for (const content of sessions) days.todoist.person.add(content, START);
  for (const [content, day] of [["Session of tomorrow", addDays(START, 1)], ["Call the bank", START], ["Some day", null]]) days.todoist.person.add(content, day);
  sessions.push("Session of tomorrow", "Some day");
  await days.until(START, "21:00");
  assert.deepEqual(days.todoist.state.completed, []);
  days.sleepUntil(addDays(START, 1), "06:00");
  await days.until(addDays(START, 1), "10:00");
  const undone = days.todoist.state.tasks.map(({ content }) => content);
  assert.ok(undone.length > 4 && undone.length < 15, `${undone.length} are left`);
  assert.deepEqual(undone.slice(-3), ["Session of tomorrow", "Call the bank", "Some day"]);
  assert.equal(days.results().at(-1).checks[0].pass, true, "and no step gets the blame");
  await days.until(addDays(START, 1), "12:00");
  assert.deepEqual([days.results().length, days.todoist.state.tasks.length], [3, undone.length]);
});

test("a day has at most so many messages, also with the answers a step may need", async (t) => {
  const talkative = { say: Array.from({ length: 7 }, (_, index) => `line ${index}`), replies: [1, 2, 3, 4].map(() => ({ when: /./, say: "ok" })) };
  const days = await begun(t, { scenarios: Array.from({ length: 4 }, (_, index) => scenario(`s${index}`, saying(`q${index}`, { on: { day: 1 }, between: ["09:00", "10:00"], ...talkative }))) });
  await days.until(START, "21:45");
  assert.equal(days.runner().status().sent[START], 20, "a third one could make it 30");
  days.sleepUntil(addDays(START, 1), "08:00");
  await days.until(addDays(START, 1), "12:00");
  assert.equal(days.results().length, 4);
});

test("a trial does whole scenarios at once, leaves out what needs time, and stays apart", async (t) => {
  const days = evaluationDays({ startDate: START, scenarios: [scenario("one", saying("first", { on: { day: 3 }, world: [["todoist.add", "Call Mum"]] }), saying("next", { after: { days: 7 } }), { id: "look", after: { days: 1 }, observe: true, expect: "Quiet.", checks: [ok] }, saying("end", { needsTime: true }))] });
  t.after(() => days.close());
  const results = await days.runner().run(["one"], { hilla: "abc", model: "openai/a", openclaw: "2026.7.1" });
  assert.deepEqual(results.map(({ step, kind, run, hilla, model, openclaw, mode }) => [step, kind, run, hilla, model, openclaw, mode]), [["first", "step"], ["next", "step"], ["look", "skipped"], ["end", "skipped"]].map((row) => [...row, "trial-1", "abc", "openai/a", "2026.7.1", "accelerated"]));
  assert.ok(days.now() - moment(START, "06:00") < 30 * MINUTE);
  assert.deepEqual(days.results(), [], "nothing of it is in the programme's results");
  await assert.rejects(days.runner().run(["nothing-like-it"]), /no scenario/);
  await days.runner().start({ name: "baseline", startDate: START });
  await assert.rejects(days.runner().run(["one"]), /isn't over/);
});

test("a trial starts the scheduled job that a step looks at, unless what it needs is there already", async (t) => {
  const days = evaluationDays({
    startDate: START,
    plans: () => days.acts.filter(({ name }) => name === "job.run").map(() => ({ status: "pending" })),
    scenarios: [
      scenario("plan", saying("change-it", { on: { saturday: 1 }, job: "propose", needs: ({ after }) => after.plans.length > 0, isNeeded: true }), saying("again", { on: { saturday: 2 }, job: "propose", needs: ({ after }) => after.plans.length > 0 })),
      scenario("watch", { id: "news", observe: true, expect: "News.", checks: [ok] }, { id: "told", observe: true, job: "watch", expect: "One message.", checks: [holds("it came", ({ unasked }) => unasked.map(({ text }) => text).join() === "News!")] }),
    ],
    job: (name) => (name === "watch" ? "News!" : null),
  });
  t.after(() => days.close());
  const results = await days.runner().run(["plan", "watch"]);
  assert.deepEqual(results.map(({ kind, step, text, checks }) => [kind, step ?? text, checks?.[0].pass]), [["step", "change-it", true], ["step", "again", true], ["skipped", "news", undefined], ["unasked", "News!", undefined], ["step", "told", true]]);
  assert.deepEqual(days.acts.map(({ args }) => args[0]), ["propose", "watch"]);
});

test("a later programme has a name of its own, and the one before it stays", async (t) => {
  const days = await begun(t, { scenarios: [scenario("one", saying("first", { on: { day: 1 }, between: ["09:00", "09:10"] }))] });
  await assert.rejects(async () => days.runner().start({ name: "again", startDate: START }), /already/);
  await days.until(START, "10:00");
  await days.send("Something came up on the last evening.");
  assert.equal(days.runner().status().status, "running", "what Hilla writes by itself still counts");
  days.sleepUntil(addDays(START, 14), "08:00");
  await days.until(addDays(START, 14), "08:10");
  assert.equal(days.runner().status().status, "ended");
  assert.throws(() => days.runner().start({ name: "baseline", startDate: START }), /results/);
  const { hilla, model, openclaw } = days.runner().start({ name: "after-the-fix", startDate: addDays(START, 15), about: { hilla: "def", model: "openai/b", openclaw: "2026.8.1" } });
  assert.deepEqual([hilla, model, openclaw], ["def", "openai/b", "2026.8.1"]);
  await days.until(addDays(START, 15), "10:00");
  assert.deepEqual([days.results().at(-1).hilla, days.results().at(-1).model, days.results().at(-1).openclaw], ["def", "openai/b", "2026.8.1"], "each result says what it was measured with");
  assert.deepEqual(days.results().map(({ id }) => id).filter((id) => !id.includes("unasked")), ["baseline/one/first", "after-the-fix/one/first"]);
});

test("a day of the programme, or its first Saturday", () => {
  assert.equal(dayOf({ day: 1 }, START), START);
  assert.equal(dayOf({ saturday: 1 }, START), "2027-01-02");
  assert.equal(dayOf({ saturday: 2 }, START), "2027-01-09");
  assert.equal(dayOf({ saturday: 1 }, "2027-01-02"), "2027-01-02");
});

test("no step begins right around a scheduled job", () => {
  assert.equal(isNearJob(moment(START, "09:29")), true);
  assert.equal(isNearJob(moment(START, "11:09")), true, "the stocks' watch, every hour");
  assert.equal(isNearJob(moment(START, "11:20")), false);
  assert.equal(isNearJob(moment("2027-01-02", "09:01")), true, "the weekly plan, on Saturdays");
  assert.equal(isNearJob(moment(START, "19:01")), false, "the weekly review is on Sundays");
});
