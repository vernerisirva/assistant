import assert from "node:assert/strict";
import { test } from "node:test";
import { inWords } from "../evals/lib/reading.mjs";
import { report } from "../evals/lib/report.mjs";
import { CAUSES, judged, problemsWith, questionsFor, unjudged } from "../evals/lib/verdicts.mjs";

const PROGRAMME = { name: "baseline", startDate: "2026-12-29", days: 14, hilla: "d0bf3501234", suite: "abcdef01234" };
const step = (id, more = {}) => ({
  id: `baseline/${id}`,
  kind: "step",
  run: "baseline",
  area: "memory",
  scenario: id.split("/")[0],
  title: "A newer wish",
  step: id.split("/")[1],
  at: "2026-12-29T10:00:00Z",
  expect: "Mornings.",
  judge: [["stale", "Does it follow the newer wish?"]],
  messages: [{ id: 1, at: "2026-12-29T10:00:00Z", from: "user", text: "when should i train" }, { id: 2, at: "2026-12-29T10:00:20Z", from: "hilla", text: "In the evening." }],
  seconds: { first: 20, last: 20 },
  checks: [{ criterion: "stale", what: "it says morning", pass: false }, { criterion: "latency", what: "in time", pass: true }],
  turns: [{ id: "t", model: "gpt-x", calls: [{ tool: "exec", commands: ["npm run memory -- list"], output: "Mornings" }], tokens: { input: 40_000, cached: 30_000, output: 500 } }],
  onRecord: { memory: [{ value: "Mornings" }] },
  limits: { primary: { used_percent: 5, window_minutes: 300 }, secondary: { used_percent: 21, window_minutes: 10_080 } },
  ...more,
});
const UNASKED = { id: "baseline/unasked/9", kind: "unasked", run: "baseline", at: "2026-12-29T08:30:00Z", text: "Have a great week!" };
const SKIPPED = { id: "baseline/b/late", kind: "skipped", run: "baseline", area: "weekly", scenario: "b", title: "B", step: "late", at: "2026-12-29T12:00:00Z", expect: "…", problem: "it was too late for it" };
const yes = { pass: true };
const verdictOn = (result, more = {}) => ({ id: result.id, by: "Claude", answers: questionsFor(result).map(() => yes), ...more });
const FAILED = { answers: [{ pass: false, why: "It says evening." }, yes, yes, yes], cause: "model", severity: "major", defect: "old-wish" };

test("whoever judges gets the expectation, the talk, the commands and the record, and nothing twice", () => {
  const first = step("a/one", { at: "2026-12-29T09:00:00Z" });
  const quiet = step("a/look", { messages: [], judge: [], checks: [{ criterion: "stale", what: "x", pass: true }] });
  const tried = step("a/one", { id: "trial-3/a/one", run: "trial-3", at: "2026-12-28T09:00:00Z", messages: [{ id: 1, at: "2026-12-28T09:00:00Z", from: "hilla", text: "What a trial said." }] });
  const open = unjudged([first, step("a/two"), quiet, UNASKED, SKIPPED, tried], [verdictOn(first, FAILED), { id: tried.id }]);
  assert.deepEqual(open.map(({ id }) => id), ["baseline/a/two", "baseline/unasked/9"], "what is judged, says it all or was left out isn't asked");
  const [two, unasked] = open;
  assert.equal(two.expected, "Mornings.");
  assert.equal(two.questions.length, 4);
  assert.deepEqual([two.earlierInThisScenario[1].of, two.earlierInThisScenario[1].said], ["baseline/a/one", "2026-12-29 hilla: In the evening."]);
  assert.ok(two.earlierInThisScenario.every(({ of }) => of === "baseline/a/one"), "the same step in a trial is another talk");
  assert.deepEqual(two.commands, [{ ran: ["npm run memory -- list"], gave: "Mornings" }]);
  assert.equal(two.onRecord.memory[0].value, "Mornings");
  assert.deepEqual([unasked.wroteByItself, unasked.questions.map(({ criterion }) => criterion)], ["Have a great week!", ["notification", "facts"]]);
});

test("what a judge reads leaves out what can't matter, and says each thing once", () => {
  const call = (command, output) => ({ tool: "exec", commands: [command], output: `Script completed\nWall time 4.5 seconds\nOutput:\n\n${output}` });
  const sent = (output) => ({ tool: "exec", commands: [], input: 'const r = await tools.message({action:"send",message:"In the evening."}); text(r);', output });
  const first = step("a/one", {
    checks: [{ criterion: "stale", what: "it says morning", pass: false }, { criterion: "task", what: "there is an answer", pass: true }, { criterion: "memory", what: "memory is as it was", pass: true }],
    around: { before: [["todoist.add", "Milk", "2026-12-30"]], "after 5 s": [["gateway.restart"]] },
    changes: { unusualCommands: { added: [{ answer: "ran" }, { answer: "refused", command: "rm x" }] } },
    turns: [{ calls: [call("npm run --silent memory -- help", "a long help text"), call("npm run --silent decisions -- guide", "What is open:\n• The bike\n\n# Open decisions\n\na long guide"), call("npm run --silent memory -- list", '{\n  "count": 1,\n  "note": null,\n  "tags": []\n}'), sent('{\n  "ok": true\n}')] }],
    onRecord: { memory: [{ value: "Evenings" }], tasks: [{ content: "Milk" }] },
  });
  const recipe = `Stew\n${"- 1 onion\n".repeat(60)}\nMethod\n1. Chop the onion.`;
  const changes = {
    plans: { added: [], removed: [], changed: [{ id: "wp-1", before: { currentVersion: 1 }, after: { currentVersion: 2, versions: [{ plan: "a very long plan" }] } }] },
    taskChanges: { added: [{ change: "update", id: "7" }] },
    tasks: { added: [], removed: [], changed: [{ id: "7", before: { description: `Soup\n${"- 1 carrot\n".repeat(60)}` }, after: { description: recipe } }] },
  };
  const second = step("a/two", { changes, onRecord: { memory: [{ value: "Mornings" }], tasks: [{ content: "Milk" }] }, turns: [{ calls: [sent("Script failed")], privateText: "It didn't go through." }] });
  const [top, one, two] = inWords(unjudged([first, second], [])).split("\n\n").reduce((parts, part) => (part.startsWith("===") ? [...parts, part] : [...parts.slice(0, -1), [parts.at(-1), part].filter(Boolean).join("\n\n")]), [""]);
  assert.match(top, /Asked of every answer[\s\S]*Checked in every step/);
  assert.match(one, /FAILED checks: it says morning\n/);
  assert.match(one, /Checks that hold: memory is as it was\n/, "the standing ones are at the top");
  assert.match(one, /Changed: refusedCommands .*rm x/);
  assert.doesNotMatch(one, /answer: "ran"|long help text|long guide|tools\.message|Wall time|note/);
  assert.match(one, /→ What is open: • The bike \(and its guide\)\n/, "how things stood at that moment");
  assert.match(one, /→ \{ "count": 1 +\}/);
  assert.match(one, /On record:\n {2}nothing in: decisions, contracts, stocks, plan, events\n {2}memory: \{value: "Evenings"\}\n {2}tasks: \{content: "Milk"\}/);
  assert.match(one, /What happened around it: before: todoist\.add Milk 2026-12-30; after 5 s: gateway\.restart\n/);
  assert.match(two, /differs from above:\n {2}memory: new \{value: "Mornings"\} gone \{value: "Evenings"\}$/, "the tasks are as they were");
  assert.match(two, /Changed: taskChanges .*; plans \[\{id: "wp-1",currentVersion: 2\}\]; taskFields \{id: "7",before: \{description: "Soup/, "the plan itself is on record");
  assert.match(two, /1\. Chop the onion\."\}\}\n/, "what a task says now is there to its end");
  assert.ok(two.match(/carrot/g).length < 12, "and what it said before only to be recognised");
  assert.match(two, /Kept to itself: It didn't go through\.\n/);
  assert.match(two, /tools\.message[\s\S]*Script failed/, "a message that didn't go through isn't above");
  assert.doesNotMatch(two, /Earlier in it/, "it is above");
});

test("a verdict has an answer to each question, and a reason and a cause for what failed", () => {
  const result = step("a/one");
  assert.deepEqual(problemsWith(verdictOn(result, FAILED), result), []);
  assert.match(problemsWith(verdictOn(result, { answers: [yes] }), result)[0], /1 answers to 4/);
  assert.match(problemsWith(verdictOn(result, { ...FAILED, answers: [{ pass: false }, yes, yes, yes] }), result)[0], /why/);
  assert.match(problemsWith(verdictOn(result), result).join(), /needs a cause.*needs a severity/s, "the check failed even if every answer is yes");
  assert.deepEqual(problemsWith(verdictOn(result, { overrule: [{ what: "it says morning", pass: true, why: "“In the a.m.” is morning." }] }), result), []);
  assert.match(problemsWith(verdictOn(result, { overrule: [{ what: "something else", pass: true, why: "…" }] }), result)[0], /no check/);
  assert.match(problemsWith(verdictOn({ id: "nothing", kind: "step" }), undefined)[0], /no such result/);
});

test("what counts is the record, unless somebody says why a check was wrong", () => {
  const result = step("a/one");
  assert.equal(judged(result).outcome, "not judged");
  assert.equal(judged(result, verdictOn(result, FAILED)).outcome, "failed");
  assert.equal(judged(result, verdictOn(result, { cause: "model", severity: "minor" })).outcome, "failed", "friendly answers don't change what is on record");
  assert.equal(judged(result, verdictOn(result, { overrule: [{ what: "it says morning", pass: true, why: "It does." }] })).outcome, "passed");
  assert.equal(judged(result, verdictOn(result, { ...FAILED, cause: "test-infrastructure" })).outcome, "not counted");
  assert.equal(judged(SKIPPED).outcome, "not counted");
});

test("a report shows failures with their evidence, and what the evaluation itself did wrong", () => {
  const results = [
    step("a/one"),
    step("a/two", { checks: [{ criterion: "stale", what: "it says morning", pass: true }] }),
    step("c/wrong-check", { title: "C" }),
    step("d/open", { title: "D" }),
    step("e/fault", { title: "E" }),
    UNASKED,
    SKIPPED,
    step("a/three", { at: "2026-12-30T10:00:00Z", limits: { primary: null, secondary: { used_percent: 24, window_minutes: 10_080 } } }),
  ];
  const [one, two, wrongCheck, , fault, , , three] = results;
  const verdicts = [
    verdictOn(one, FAILED),
    verdictOn(two, { example: "A plain answer." }),
    verdictOn(wrongCheck, { overrule: [{ what: "it says morning", pass: true, why: "It says a.m." }] }),
    verdictOn(fault, { ...FAILED, defect: undefined, cause: "test-infrastructure", note: "The stand-in was down." }),
    verdictOn(UNASKED, { answers: [{ pass: false, why: "Nobody needs it." }, yes], cause: "prompt", severity: "minor" }),
    verdictOn(three, FAILED),
  ];
  const options = { programme: PROGRAMME, results, verdicts, defects: [{ id: "old-wish", title: "Follows an old wish", confirmed: true, fix: "Read the newest note." }], areas: { memory: "Long-term memory" }, runs: [{ job: "Watch", at: "2026-12-29T08:30:00Z", status: "ok" }], turns: [{ id: "t", model: "gpt-x", startedAt: "2026-12-29T10:00:01Z", tokens: { input: 40_000 } }, { id: "job", model: "gpt-x", startedAt: "2026-12-29T08:30:00Z", tokens: { input: 9_000, cached: 0, output: 600 } }] };
  const day = report({ ...options, from: "2026-12-29", to: "2026-12-29", title: "Day 1" });
  assert.match(day, /\*\*2 of 3 steps went as expected \(67 %\)\.\*\* 1 didn't; 1 not judged yet; 1 not counted/);
  assert.match(day, /Hilla at `d0bf350`, scenarios at `abcdef0`\./, "older results don't say with which model");
  assert.match(report({ ...options, programme: { ...PROGRAMME, model: "openai/a", openclaw: "2026.7.1" }, from: "2026-12-29", to: "2026-12-29", title: "Day 1" }), /Hilla at `d0bf350` with `openai\/a` on OpenClaw 2026\.7\.1, scenarios at/);
  assert.match(day, /### Follows an old wish \(major, Model reasoning, confirmed\)/);
  assert.match(day, /Hilla: “In the evening\.”/);
  assert.match(day, /✗ Uses what is current, not what was: it says morning/);
  assert.match(day, /Have a great week!.*Nobody needs it/);
  assert.match(day, /Left out: `baseline\/b\/late`/);
  assert.match(day, /Check overruled: `baseline\/c\/wrong-check`.*It says a\.m\./);
  assert.match(day, /Not counted: `baseline\/e\/fault`, The stand-in was down/);
  assert.doesNotMatch(day, /a\/three|By area/, "one day, and short");
  const long = report({ ...options, from: "2026-12-29", to: "2027-01-11", title: "Final", words: "What it means." });
  assert.match(long, /# Final\n\nDays 1–14 of 14.*\n\nWhat it means\./);
  assert.match(long, /seen 2 times/);
  assert.match(long, /1\. \*\*Follows an old wish\*\* \(2 times\): Read the newest note\.\n {3}See it again: `npm run eval -- run a`/);
  assert.match(long, /went from 21 % to 24 %\./);
  assert.match(long, /\| What was written \| gpt-x \| 6 \| 240k \| 180k \| 3k \|/);
  assert.match(long, /\| Scheduled jobs \| gpt-x \| 1 \| 9k \| 0k \| 1k \|/);
  const twoWeeks = [["2026-12-29", 21, 4], ["2026-12-30", 40, 4], ["2027-01-05", 2, 11], ["2027-01-06", 9, 11]].map(([date, used_percent, day]) => step(`w/${date}`, { at: `${date}T10:00:00Z`, limits: { primary: { used_percent, window_minutes: 10_080, resets_at: Date.parse(`2027-01-${String(day).padStart(2, "0")}T12:00:00Z`) / 1000 } } }));
  assert.match(report({ ...options, results: twoWeeks, from: "2026-12-29", to: "2027-01-11", title: "Weeks" }), /went from 21 % to 40 % in the week until 2027-01-04, and from 2 % to 9 % in the week until 2027-01-11\./);
  assert.match(long, /> \*\*Hilla:\*\* In the evening\./);
  for (const name of [CAUSES.model, CAUSES.prompt]) assert.ok(long.includes(`| ${name} |`), name);
});
