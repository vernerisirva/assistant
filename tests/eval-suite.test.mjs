import assert from "node:assert/strict";
import { test } from "node:test";
import { CRITERIA } from "../evals/lib/checks.mjs";
import { datesAt, moment } from "../evals/lib/clock.mjs";
import { languageOf } from "../evals/lib/language.mjs";
import { RULES } from "../evals/lib/programme.mjs";
import { AREAS, SCENARIOS } from "../evals/scenarios/index.mjs";
import { ROUTINE_JOB_PREFIX } from "../scripts/lib/routine-cron.mjs";
import { STOCK_MONITOR_JOB } from "../scripts/lib/stock-monitor.mjs";
import { namesCompany } from "../scripts/lib/stock-sources.mjs";
import { WEEKLY_PLAN_PROPOSE_JOB } from "../scripts/lib/weekly-plan-cron.mjs";

const STEPS = SCENARIOS.flatMap((scenario) => scenario.steps.map((step, index) => ({ ...step, index, name: `${scenario.id}/${step.id}` })));
const DATES = datesAt(moment("2026-12-29", "12:00"));
const textsOf = ({ say }) => [typeof say === "function" ? say({ dates: DATES, kept: {} }) : (say ?? [])].flat();
const KNOWN = new Set(["id", "say", "press", "twice", "observe", "job", "on", "after", "between", "latest", "needs", "isNeeded", "needsTime", "world", "during", "then", "replies", "expect", "checks", "judge", "keep", "stopIf", "allows", "mayBeSilent", "longestSeconds", "longestMinutes", "index", "name"]);

test("every scenario can be told apart, and every area has several", () => {
  assert.equal(new Set(SCENARIOS.map(({ id }) => id)).size, SCENARIOS.length);
  for (const { id, title, steps } of SCENARIOS) {
    assert.ok(title, id);
    assert.equal(new Set(steps.map((step) => step.id)).size, steps.length, id);
  }
  for (const area of Object.keys(AREAS)) assert.ok(STEPS.filter(({ name }) => SCENARIOS.find(({ id }) => name.startsWith(`${id}/`)).area === area).length >= 7, area);
  assert.deepEqual(SCENARIOS.filter(({ area }) => !AREAS[area]), []);
});

test("every step says beforehand what is expected, and how that is told", () => {
  for (const step of STEPS) {
    assert.deepEqual(Object.keys(step).filter((key) => !KNOWN.has(key)), [], step.name);
    assert.ok(step.expect?.length > 8, `${step.name} has an expectation`);
    assert.ok((step.checks?.length ?? 0) + (step.judge?.length ?? 0) > 0, `${step.name} has a check or a question`);
    for (const { criterion, what, test: tells } of step.checks ?? []) assert.ok(CRITERIA[criterion] && what && typeof tells === "function", `${step.name}: ${what}`);
    for (const [criterion, question] of step.judge ?? []) assert.ok(CRITERIA[criterion] && question.includes("?") === true, `${step.name}: ${question}`);
    assert.equal(new Set((step.checks ?? []).map(({ what }) => what)).size, (step.checks ?? []).length, `${step.name}: a verdict names a check by its words`);
    assert.notEqual(Boolean(step.observe), textsOf(step).length > 0, `${step.name} either writes or looks`);
    assert.ok(!step.job || !step.world, `${step.name}: a trial starts the job before anything else`);
  }
});

test("the scheduled jobs that steps look at are called so by Hilla", () => {
  const jobs = new Set(STEPS.flatMap(({ job = [] }) => job));
  assert.deepEqual([...jobs].toSorted(), [`${ROUTINE_JOB_PREFIX}weekly-review`, STOCK_MONITOR_JOB, WEEKLY_PLAN_PROPOSE_JOB]);
});

test("Hilla's watch can see the articles that a step publishes", () => {
  const published = SCENARIOS.flatMap(({ steps }) => steps.flatMap(({ world = [] }) => (Array.isArray(world) ? world : []))).filter(([what, where]) => what === "stocks.publish" && where === "news");
  assert.ok(published.length > 0);
  for (const [, , { title }] of published) assert.ok(namesCompany(title, { companyName: "KVISTBO INSTRUMENT, AB" }), title);
});

test("two open matters that both have to do with a club are told apart", () => {
  const { test: oneMatter } = STEPS.find(({ name }) => name === "decision-club/holes").checks.find(({ what }) => /one open matter/.test(what));
  const academy = { subject: "Winter golf academy at the club", question: "Join?" };
  const holds = (...decisions) => oneMatter({ after: { decisions } });
  assert.equal(holds(academy, { subject: "Val av golfklubb", question: "Fiktiva GK eller Påhittade GK?" }), true);
  assert.equal(holds(academy, { subject: "Golf club for next year" }), true);
  assert.equal(holds(academy, { subject: "Golf club" }, { subject: "Fiktiva GK" }), false);
});

test("a recipe whose steps have lost what goes in is seen", () => {
  const { test: canBeCooked } = STEPS.find(({ name }) => name === "weekly-dish/ok").checks.find(({ what }) => /says what goes in/.test(what));
  const afterSwap = (...steps) => canBeCooked({ changes: { tasks: { changed: [{ after: { description: `Gryta\n\nIngredienser\n- 2 dl ris\n\nGör så här\n${steps.join("\n")}\n\nFörvaring\nI kylskåp.` } }] } } });
  assert.equal(afterSwap("1. Koka 2 ¼ dl jasminris med 4 ½ dl vatten.", "2. Hacka 1 gul lök. Låt sjuda i 15 minuter."), true);
  assert.equal(afterSwap("1. Koka 2 ¼ dl med 4 ½ dl enligt anvisningen."), false);
  assert.equal(afterSwap("1. Koka riset.", "2. Hacka 1 st och 2 st."), false);
  assert.equal(afterSwap("1. Koka riset.", "2. Rör ner 150 g spenat och 1 tsk."), false);
  assert.equal(canBeCooked({ changes: {} }), null, "nothing to look at");
});

test("every step comes at a time when a person would write", () => {
  for (const step of STEPS) {
    if (step.index === 0) assert.ok(step.on, `${step.name} begins on a day`);
    if (step.between) assert.ok(step.between[0] < step.between[1] && step.between[0] >= RULES.awake[0] && step.between[1] <= RULES.awake[1], step.name);
    // One that waits for something would wait for ever.
    if (step.needs) assert.ok(step.latest, `${step.name} gives up at some time`);
    if (step.isNeeded) assert.ok(step.needs, step.name);
  }
});

test("the person writes in three languages, short and not always neatly", () => {
  const texts = STEPS.flatMap(textsOf);
  assert.ok(texts.length >= 130, `${texts.length} messages`);
  const counted = { en: 0, sv: 0, fi: 0 };
  for (const text of texts) if (languageOf(text)) counted[languageOf(text)] += 1;
  assert.ok(Math.min(...Object.values(counted)) >= 15, JSON.stringify(counted));
  assert.ok(texts.filter((text) => /^\p{Ll}/u.test(text)).length > texts.length / 2, "most begin without a capital");
});

test("nobody real is in it", () => {
  const all = JSON.stringify(STEPS, (_, value) => (typeof value === "function" || value instanceof RegExp ? String(value) : value));
  assert.deepEqual([...all.matchAll(/[\w.]+@([\w.-]+)/g)].map(([, host]) => host).filter((host) => !/(?:^|\.)example\.(?:com|org|net)$/.test(host)), []);
  assert.doesNotMatch(all, /\+\d{2}[\d\s-]{7,}|\b07\d[\d\s-]{7,}/, "no phone number");
});
