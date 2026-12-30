// The catalogue's dishes take turns from week to week: the one planned longest ago comes first, and what the user says about
// food before any of them. Whole weeks on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWeek } from "./fixtures/applied-week.mjs";

const CHICKEN = "chicken-rice-veg";
const SALMON = "salmon-potatoes-veg";
const CHILI = "beef-chili-rice";
const PASTA = "turkey-pasta";
const [FIRST, SECOND, THIRD, FOURTH] = ["2026-10-24", "2026-10-31", "2026-11-07", "2026-11-14"];
const OWN = {
  name: "Linsgryta",
  servings: 4,
  ingredients: [{ name: "röda linser", amount: 3, unit: "dl", section: "dry-goods" }],
  steps: ["Skölj linserna.", "Koka i 20 minuter."],
};

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const latest = () => week.plan().versions.at(-1);
/** What the shown plan cooks, by day. */
const dishes = () => [...latest().plan.food.prep].sort((a, b) => a.date.localeCompare(b.date)).map((session) => session.mealId);
/** The dishes of the plan that is sent and created on a Saturday. */
async function cooked(saturday, input = {}) {
  await week.apply({ saturday, input });
  return dishes();
}
/** On the week's Monday, with its tasks in Todoist, the user has one dish instead of another. */
async function swap(removed, added) {
  week.on("mon");
  const tasks = week.todoist.mutations();
  await week.approve(await week.reconcile({ removeMeals: [removed], addMeals: [added] }));
  assert.ok(week.todoist.mutations() > tasks);
}

describe("the dishes of the weekly plan take turns", () => {
  it("has each of the four dishes twice in four weeks", async () => {
    assert.deepEqual(await cooked(FIRST), [CHICKEN, SALMON]);
    assert.equal(latest().inputs.food.lastPlanned, undefined, "nothing was planned before the first week");
    const [chicken, salmon] = latest().plan.food.prep.map((session) => session.date);
    assert.deepEqual(await cooked(SECOND), [CHILI, PASTA]);
    assert.deepEqual(latest().inputs.food.lastPlanned, { [CHICKEN]: chicken, [SALMON]: salmon }, "what the choice went by is kept with the plan");
    assert.deepEqual(await cooked(THIRD), [CHICKEN, SALMON]);
    assert.deepEqual(await cooked(FOURTH), [CHILI, PASTA]);
  });

  it("goes round evenly with three cooking days a week, too", async () => {
    const three = { targets: { mealPrep: 3 } };
    assert.deepEqual(await cooked(FIRST, three), [CHICKEN, SALMON, CHILI]);
    assert.deepEqual(await cooked(SECOND, three), [PASTA, CHICKEN, SALMON]);
    assert.deepEqual(await cooked(THIRD, three), [CHILI, PASTA, CHICKEN]);
    assert.deepEqual(await cooked(FOURTH, three), [SALMON, CHILI, PASTA]);
  });

  it("passes over a dish with a food the user rules out, and has it first once it may be cooked again", async () => {
    await cooked(FIRST);
    assert.deepEqual(await cooked(SECOND, { food: { excludeIngredients: ["nötfärs"] } }), [PASTA, CHICKEN]);
    assert.deepEqual(await cooked(THIRD), [CHILI, SALMON]);
  });

  it("has what the user asks for first, then the others in their turn", async () => {
    await cooked(FIRST);
    await week.ask({ food: { addMeals: [SALMON] } }, { saturday: SECOND });
    assert.deepEqual(dishes(), [SALMON, CHILI]);
    await week.accept("OK", 1);
    assert.deepEqual(await cooked(THIRD, { food: { mealIds: [CHICKEN] } }), [CHICKEN, PASTA], "a dish they prefer, from a memory");
    assert.deepEqual(await cooked(FOURTH), [SALMON, CHILI]);
  });
});

describe("a plan the user has seen", () => {
  it("keeps its dishes when its gym or golf changes, and gives one session more the next dish in turn", async () => {
    await cooked(FIRST);
    await week.propose({ targets: { gym: 3 } }, { saturday: SECOND });
    assert.deepEqual(dishes(), [CHILI, PASTA]);
    await week.revise(2, { golf: { replyText: "18 holes on Wednesday and Saturday", addRounds: [{ day: "wednesday", holes: 18 }, { day: "saturday", holes: 18 }] } });
    assert.equal(week.plan().currentVersion, 3);
    assert.deepEqual(dishes(), [CHILI, PASTA]);
    await week.revise(3, { targets: { mealPrep: 3 } });
    assert.deepEqual([...dishes()].sort(), [CHILI, CHICKEN, PASTA].sort());
    await week.revise(4, { removeMeals: [CHILI] });
    assert.deepEqual([...dishes()].sort(), [CHICKEN, PASTA, SALMON].sort());
  });

  it("counts as it ended up, so a dish swapped after its task was created was not planned that week", async () => {
    await cooked(FIRST);
    await swap(SALMON, CHILI);
    assert.deepEqual(await cooked(SECOND), [SALMON, PASTA]);
    assert.deepEqual(await cooked(THIRD), [CHICKEN, CHILI]);
  });

  it("gives a recipe of the user's own no turn, only the dish it replaced", async () => {
    await cooked(FIRST);
    await swap(CHICKEN, OWN);
    assert.deepEqual(await cooked(SECOND), [CHICKEN, CHILI]);
    assert.deepEqual(Object.keys(latest().inputs.food.lastPlanned), [SALMON]);
  });

  it("counts as it was created when a change to it was stored without its week, as they once were", async () => {
    await cooked(FIRST);
    await swap(SALMON, CHILI);
    await week.store.mutatePlan(week.plan().planId, async (document) => ({ ...document, reconciliations: document.reconciliations.map(({ targetPlan, ...record }) => record) }));
    assert.deepEqual(await cooked(SECOND), [CHILI, PASTA]);
  });

  it("counts while it still waits for its tasks, for a plan of the week after", async () => {
    await week.ask({}, { saturday: FIRST });
    await week.ask({ weekStart: "2026-11-02" }, { saturday: FIRST });
    assert.deepEqual(dishes(), [CHILI, PASTA]);
  });

  it("doesn't count when it was cancelled, nor does one that never reached them", async () => {
    await cooked(FIRST);
    await week.ask({}, { saturday: SECOND });
    assert.deepEqual(dishes(), [CHILI, PASTA]);
    await week.cancel();
    week.telegram(false).at(`${THIRD}T07:01:00.000Z`);
    await assert.rejects(week.run(["propose", "--send"]), /It stays a draft/);
    week.telegram(true);
    await week.ask({}, { saturday: FOURTH });
    assert.deepEqual(dishes(), [CHILI, PASTA]);
  });
});
