import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TARGET_KEYS,
  WEEKLY_PLAN_AUTHORIZATION,
  addDays,
  applyClearWeeklyPlanChanges,
  applyWeeklyPlanChanges,
  buildInitialPlanInputs,
  buildWeeklyPlan,
  checkWeeklyPlanOperation,
  classifyExistingTask,
  computeReviewDeadline,
  digestPlan,
  formatLocalDateTime,
  isWeeklyPlanAcceptance,
  isoWeekId,
  nextWeekStart,
  operationRequestId,
  resolvePlanDay,
  weekdayIndex,
} from "../scripts/lib/weekly-plan.mjs";
import { applyGolfChanges, classifyGolfTitle, emptyGolfInputs } from "../scripts/lib/golf-week.mjs";
import { COMPETITION_ANSWER, GOLF_ANSWER } from "./fixtures/golf-answers.mjs";

const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
const food = JSON.parse(readFileSync("config/food-planning.json", "utf8"));
const policy = JSON.parse(readFileSync("config/approval-policy.json", "utf8"));
const WEEK = "2026-09-28";

/** `golf` is the user's golf answer; without one the plan has no golf week. */
function planFor(input = {}, { golf, today = null, ...options } = {}) {
  const inputs = buildInitialPlanInputs(input, { config, food, weekStart: WEEK, ...options });
  if (golf) {
    const answered = applyGolfChanges(emptyGolfInputs(config), golf, { weekStart: WEEK });
    assert.deepEqual(answered.problems, []);
    inputs.golf = answered.golf;
  }
  return { inputs, plan: buildWeeklyPlan(inputs, { config, food, today }) };
}

function datesOf(plan, activity) {
  return plan.placements.filter((entry) => entry.activity === activity).map((entry) => entry.date);
}

function opsOf(plan, activity) {
  return plan.operations.filter((operation) => operation.activity === activity);
}

function revise(previous, changes) {
  const { inputs, summary } = applyWeeklyPlanChanges(previous.inputs, previous.plan, changes, { config, food });
  return { inputs, summary, plan: buildWeeklyPlan(inputs, { config, food }) };
}

function everyText(plan) {
  return JSON.stringify({ food: plan.food, shopping: plan.shopping, operations: plan.operations }).toLowerCase();
}

describe("weekly plan dates", () => {
  it("plans the Monday-Sunday week after a Saturday in Europe/Stockholm", () => {
    assert.equal(nextWeekStart(new Date("2026-09-26T07:00:00Z")), "2026-09-28");
    // 23:30 UTC on Sunday is already Monday in Stockholm, so the plan is for the week after.
    assert.equal(nextWeekStart(new Date("2026-09-27T23:30:00Z")), "2026-10-05");
    assert.equal(isoWeekId("2026-09-28"), "2026-W40");
    assert.equal(isoWeekId("2026-12-28"), "2026-W53");
    assert.equal(isoWeekId("2027-01-04"), "2027-W01");
  });

  it("resolves weekday names and in-week dates, and rejects anything else", () => {
    assert.equal(resolvePlanDay("Friday", WEEK), "2026-10-02");
    assert.equal(resolvePlanDay("sun", WEEK), "2026-10-04");
    assert.equal(resolvePlanDay("2026-09-30", WEEK), "2026-09-30");
    assert.throws(() => resolvePlanDay("2026-10-05", WEEK), /not part of the plan week/);
    assert.throws(() => resolvePlanDay("someday", WEEK), /Unknown day/);
  });

  it("rejects dates that do not exist instead of rolling them over", () => {
    assert.throws(() => addDays("2026-02-30", 1), /Invalid date: 2026-02-30/);
    assert.throws(() => buildInitialPlanInputs({ weekStart: "2026-02-30" }, { config, weekStart: WEEK }), /Invalid date/);
    assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  });
});

describe("weekly plan review window", () => {
  it("applies 12 hours after display: shown 09:00, applied 21:00 Stockholm time", () => {
    const deadline = computeReviewDeadline("2026-09-26T07:00:00.000Z");
    assert.equal(deadline, "2026-09-26T19:00:00.000Z");
    assert.equal(formatLocalDateTime(deadline), "21:00 on Saturday 26 Sep");
  });

  it("rounds up to the next apply check so the stated time is when it happens", () => {
    assert.equal(computeReviewDeadline("2026-09-26T07:02:00.000Z"), "2026-09-26T19:15:00.000Z");
    assert.equal(computeReviewDeadline("2026-09-26T07:15:00.000Z"), "2026-09-26T19:15:00.000Z");
  });

  it("counts elapsed hours across the autumn DST change, never fewer than 12", () => {
    // 20:30 CEST on Saturday 24 Oct; clocks go back one hour that night.
    const shown = "2026-10-24T18:30:00.000Z";
    const deadline = computeReviewDeadline(shown);
    assert.equal(Date.parse(deadline) - Date.parse(shown), 12 * 3_600_000);
    assert.equal(formatLocalDateTime(deadline), "07:30 on Sunday 25 Oct");
  });

  it("counts elapsed hours across the spring DST change, so the window is not shortened", () => {
    // 20:30 CET on Saturday 27 Mar 2027; clocks go forward one hour that night.
    const shown = "2027-03-27T19:30:00.000Z";
    const deadline = computeReviewDeadline(shown);
    assert.equal(Date.parse(deadline) - Date.parse(shown), 12 * 3_600_000);
    assert.equal(formatLocalDateTime(deadline), "09:30 on Sunday 28 Mar");
  });
});

describe("weekly plan generation", () => {
  it("covers food, shopping, gym, stretching and a six-day golf week", () => {
    const { plan } = planFor({}, { golf: GOLF_ANSWER });

    assert.equal(opsOf(plan, "golf").length, 6, "one task per golf day");
    assert.equal(plan.golf.activeDays, 6);
    assert.equal(plan.golf.restDays, 1);
    for (const activity of TARGET_KEYS) {
      assert.equal(datesOf(plan, activity).length, config.defaultTargets[activity], activity);
      assert.equal(opsOf(plan, activity).length, config.defaultTargets[activity], activity);
    }
    assert.equal(plan.food.prep.length, config.defaultTargets.mealPrep);
    assert.ok(plan.food.prep.every((session) => session.mealId && session.portions > 0));
    assert.equal(plan.food.breakfast, undefined, "no automatic breakfast");
    assert.equal(plan.food.backup, undefined, "no automatic backup meal");
    assert.ok(plan.shopping.itemCount > 0);
    assert.equal(opsOf(plan, "shopping").length, 1);
    assert.equal(opsOf(plan, "shopping")[0].payload.content, "Matinköp för veckan");
  });

  it("honours configurable counts for every activity", () => {
    const targets = { gym: 4, stretch: 5, mealPrep: 3 };
    const { plan } = planFor({ targets });

    for (const [activity, count] of Object.entries(targets)) {
      assert.equal(opsOf(plan, activity).length, count, activity);
      assert.equal(new Set(datesOf(plan, activity)).size, count, `${activity} is at most once per day`);
    }
  });

  it("accepts the old golf counts from the Saturday job without planning golf from them", () => {
    const { plan } = planFor({ targets: { gym: 2, golfRound: 2, golfPractice: 3 }, golfPracticeFocus: ["Driver"], preferences: { golfRound: { preferredDays: ["sunday"] } } });

    assert.deepEqual(Object.keys(plan.targets).sort(), ["gym", "mealPrep", "stretch"]);
    assert.equal(plan.golf, undefined, "golf comes only from the user's answers");
    assert.equal(opsOf(plan, "golf").length, 0);
    assert.doesNotMatch(JSON.stringify(plan.operations), /driver/i);
  });

  it("accepts zero for every optional activity", () => {
    const { plan } = planFor({ targets: { gym: 0, stretch: 0, mealPrep: 0 } });

    assert.equal(plan.placements.length, 0);
    assert.deepEqual(plan.food.prep, []);
    // Nothing is cooked, so nothing is bought: no grocery task at all.
    assert.deepEqual(plan.operations, []);
    assert.equal(plan.shopping.itemCount, 0);
  });

  it("rejects counts outside 0-7 and unknown activities", () => {
    assert.throws(() => planFor({ targets: { gym: 8 } }), /from 0 to 7/);
    assert.throws(() => planFor({ targets: { gym: -1 } }), /from 0 to 7/);
    assert.throws(() => planFor({ targets: { swimming: 1 } }), /Unknown activity/);
    assert.throws(() => planFor({ surprise: true }), /Unknown field/);
  });

  it("keeps unavailable days free and demanding sessions off heavy days", () => {
    const { plan } = planFor(
      { days: { wednesday: "unavailable", thursday: { load: "heavy", note: "Work trip" } } },
      { golf: { replyText: "18 holes Saturday, focus on putting", addRounds: [{ day: "saturday", holes: 18 }], focus: ["Putting"] } },
    );

    assert.ok(plan.placements.every((entry) => entry.date !== "2026-09-30"));
    assert.equal(plan.golf.days.find((day) => day.date === "2026-09-30").role, "off");
    for (const activity of ["gym", "mealPrep"]) {
      assert.ok(!datesOf(plan, activity).includes("2026-10-01"), `${activity} avoids the heavy day`);
    }
    const thursday = plan.golf.days.find((day) => day.date === "2026-10-01");
    assert.ok(thursday.role === "rest" || thursday.intensity === "light", "golf on a heavy day is light or none");
  });

  it("treats golf as physical load: no gym on a round day or the day before a competition", () => {
    const { plan } = planFor({ targets: { gym: 2 } }, { golf: COMPETITION_ANSWER });
    const gyms = datesOf(plan, "gym");

    assert.equal(gyms.length, 2);
    for (const gym of gyms) {
      assert.ok(!["2026-09-30", "2026-10-03"].includes(gym), `gym on ${gym} is a round day`);
      assert.notEqual(gym, "2026-10-02", "no gym the day before the competition");
    }
  });

  it("spreads gym sessions instead of stacking them on adjacent days", () => {
    const { plan } = planFor({ targets: { gym: 3 } });
    const indexes = datesOf(plan, "gym").map(weekdayIndex).sort();

    for (let index = 1; index < indexes.length; index += 1) {
      assert.ok(indexes[index] - indexes[index - 1] >= 2, `gyms at ${indexes.join(",")}`);
    }
  });

  it("puts rounds only on the days the user named and respects avoided days", () => {
    const { plan } = planFor({ preferences: { gym: { avoidDays: ["monday", "tuesday"] } } }, { golf: GOLF_ANSWER });

    const rounds = plan.golf.days.filter((day) => day.role === "round").map((day) => day.date);
    assert.deepEqual(rounds, ["2026-09-30", "2026-10-03"]);
    assert.ok(datesOf(plan, "gym").every((date) => !["2026-09-28", "2026-09-29"].includes(date)));
  });

  it("counts existing Todoist activities toward targets without duplicating or changing them", () => {
    const existingTasks = [
      { id: "1", content: "Gym", due: { date: "2026-09-29" } },
      { id: "2", content: "Golf round: Bro Hof", due: { date: "2026-10-03T10:00:00" } },
      { id: "3", content: "Buy a new gym card", due: { date: "2026-09-30" } },
      { id: "4", content: "Gym", due: { date: "2026-10-06" } },
    ];
    const snapshot = structuredClone(existingTasks);
    const { plan } = planFor({ existingTasks }, { golf: GOLF_ANSWER });

    assert.deepEqual(existingTasks, snapshot);
    assert.equal(opsOf(plan, "gym").length, 1);
    assert.ok(opsOf(plan, "gym").every((operation) => operation.date !== "2026-09-29"));
    // Saturday's round is already in Todoist: it counts as that golf day.
    assert.equal(opsOf(plan, "golf").length, 5);
    assert.ok(opsOf(plan, "golf").every((operation) => operation.date !== "2026-10-03"));
    assert.equal(plan.golf.activeDays, 6);
    const tuesday = plan.schedule.find((day) => day.date === "2026-09-29");
    assert.deepEqual(tuesday.activities.find((activity) => activity.activity === "gym"), {
      activity: "gym",
      status: "existing",
      title: "Gym",
    });
    // Only creation operations exist; nothing refers to an existing task id.
    assert.ok(plan.operations.every((operation) => operation.kind === "create-task"));
  });

  it("classifies existing tasks conservatively", () => {
    assert.equal(classifyExistingTask("Gym — Tuesday"), "gym");
    assert.equal(classifyExistingTask("Golf round: Sunday"), "golf");
    assert.equal(classifyExistingTask("Golf practice: wedges"), "golf");
    assert.equal(classifyExistingTask("Golf Monday: range"), "golf");
    assert.equal(classifyExistingTask("Golf — Competition"), "golf");
    assert.equal(classifyExistingTask("18 holes with Anna"), "golf");
    assert.equal(classifyGolfTitle("Golf round: Sunday"), "round");
    assert.equal(classifyGolfTitle("Golf — 18-hole round"), "round");
    assert.equal(classifyGolfTitle("Golf — Competition"), "competition");
    assert.equal(classifyGolfTitle("Golf — Lesson"), "lesson");
    assert.equal(classifyGolfTitle("Golf practice — Wedges 50–100 m"), "practice");
    assert.equal(classifyGolfTitle("Golf Monday: range"), "practice");
    assert.equal(classifyGolfTitle("Golf with Anna"), "golf");
    assert.equal(classifyExistingTask("Stretch 15 min"), "stretch");
    assert.equal(classifyExistingTask("Meal prep"), "mealPrep");
    assert.equal(classifyExistingTask("Grocery shopping for next week"), "shopping");
    assert.equal(classifyExistingTask("Buy a new gym card"), null);
    assert.equal(classifyExistingTask("Call the golf club about membership"), null);
  });

  it("builds a shopping list that matches the food plan, with quantities", () => {
    const { plan } = planFor();
    const items = plan.shopping.sections.flatMap((section) => section.items);
    const chicken = items.find((item) => item.name === "Kycklingfilé");

    assert.equal(chicken.quantity, "450 g");
    assert.equal(plan.shopping.date, addDays(plan.food.prep[0].date, -1), "the day before the first cooking");
    const description = opsOf(plan, "shopping")[0].payload.description;
    assert.match(description, /^Till veckans matlagning\n- Kyckling med ris och grönsaker – 3 portioner \(tisdag\)\n/);
    assert.match(description, /\n\nKött, fågel och fisk\n- Kycklingfilé – 450 g\n/);
  });

  it("writes concrete stretch and training details through the Todoist pipeline", () => {
    const { plan } = planFor();
    const stretch = opsOf(plan, "stretch")[0].payload;
    const gym = opsOf(plan, "gym")[0].payload;

    assert.match(stretch.content, /^Rörlighet – (Måndag|Tisdag|Onsdag|Torsdag|Fredag|Lördag|Söndag), 15 minuter$/);
    assert.match(stretch.description, /^.+ · 15 minuter\n\n1\. .+ – /);
    assert.ok(stretch.description.split("\n").filter((line) => /^\d+\. /.test(line)).length >= 5);
    assert.match(gym.content, /^Gym – Helkropp [AB], (måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)$/);
    assert.equal(gym.due_string, opsOf(plan, "gym")[0].date);
    assert.deepEqual(Object.keys(gym).sort(), ["content", "description", "due_string"]);
  });

  it("is deterministic and digests identical plans identically", () => {
    assert.equal(digestPlan(planFor().plan), digestPlan(planFor().plan));
    assert.notEqual(digestPlan(planFor().plan), digestPlan(planFor({ targets: { gym: 3 } }).plan));
    assert.equal(operationRequestId("wp-2026-W40-abc", 2, "gym:2026-09-28").length, 36);
    assert.equal(
      operationRequestId("wp-2026-W40-abc", 2, "gym:2026-09-28"),
      operationRequestId("wp-2026-W40-abc", 2, "gym:2026-09-28"),
    );
  });

  it("uses the usual counts when the agent supplies none, and explicit ones otherwise", () => {
    // An old plan may still carry the golf counts; they are dropped.
    const usual = { targets: { gym: 3, golfRound: 2, golfPractice: 2, stretch: 4, mealPrep: 1 }, since: null };
    assert.deepEqual(planFor({}, { usual }).plan.targets, { gym: 3, stretch: 4, mealPrep: 1 });
    assert.equal(planFor({ targets: { gym: 1 } }, { usual }).plan.targets.gym, 1);
  });
});

describe("weekly plan modifications", () => {
  it('"Gym 3 times" adds a session and keeps the existing ones where they were', () => {
    const before = planFor();
    const after = revise(before, { targets: { gym: 3 } });

    assert.equal(opsOf(after.plan, "gym").length, 3);
    for (const date of datesOf(before.plan, "gym")) assert.ok(datesOf(after.plan, "gym").includes(date));
    assert.deepEqual(after.summary, ["Gym 2 → 3"]);
  });

  it('"No golf next week" removes every golf task and keeps the rest of the week', () => {
    const before = planFor({}, { golf: GOLF_ANSWER });
    const after = revise(before, { golf: { replyText: "No golf next week", activeDays: 0 } });
    assert.equal(opsOf(after.plan, "golf").length, 0);
    assert.equal(after.plan.golf.targetDays, 0);
    assert.equal(opsOf(after.plan, "gym").length, opsOf(before.plan, "gym").length);
    assert.deepEqual(after.summary, ["No golf this week"]);
  });

  it("refuses the old golf counts as changes, pointing to golf changes instead", () => {
    assert.throws(() => revise(planFor({}, { golf: GOLF_ANSWER }), { targets: { golfRound: 0 } }), /Golf is planned as a golf week/);
    assert.throws(() => revise(planFor({}, { golf: GOLF_ANSWER }), { targets: { golfPractice: 2 } }), /Golf is planned as a golf week/);
  });

  it('"Stretch four times" changes that count', () => {
    const after = revise(planFor(), { targets: { stretch: 4 } });
    assert.equal(opsOf(after.plan, "stretch").length, 4);
  });

  it('"Move Friday gym to Sunday" moves exactly that session', () => {
    const before = planFor({ preferences: { gym: { preferredDays: ["tuesday", "friday"] } } });
    assert.ok(datesOf(before.plan, "gym").includes("2026-10-02"));

    const after = revise(before, { moves: [{ activity: "gym", from: "friday", to: "sunday" }] });
    assert.ok(!datesOf(after.plan, "gym").includes("2026-10-02"));
    assert.ok(datesOf(after.plan, "gym").includes("2026-10-04"));
    assert.ok(datesOf(after.plan, "gym").includes("2026-09-29"));
    assert.deepEqual(after.summary, ["Gym Fri → Sun"]);
  });

  it("refuses to move an existing Todoist task or a session that is not planned", () => {
    const before = planFor({ existingTasks: [{ content: "Gym", due: { date: "2026-10-02" } }] });
    assert.throws(
      () => revise(before, { moves: [{ activity: "gym", from: "friday", to: "sunday" }] }),
      /existing Todoist task; the weekly plan does not move existing tasks/,
    );
    const plain = planFor();
    const free = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].find(
      (day, index) => !datesOf(plain.plan, "gym").includes(addDays(WEEK, index)),
    );
    assert.throws(
      () => revise(plain, { moves: [{ activity: "gym", from: free, to: "sunday" }] }),
      /no planned gym on/,
    );
    assert.throws(() => revise(planFor(), { moves: [{ activity: "golfRound", from: "monday", to: "tuesday" }] }), /Golf is planned as a golf week/);
  });

  it('"No salmon" removes salmon from the food plan, the shopping list and every task', () => {
    const before = planFor();
    assert.match(everyText(before.plan), /salmon/);
    assert.match(everyText(before.plan), /laxfilé/);

    const after = revise(before, { excludeIngredients: ["Salmon"] });
    assert.doesNotMatch(everyText(after.plan), /salmon|lax/);
    assert.equal(after.plan.food.prep.length, 2);
    assert.ok(after.plan.food.prep.every((session) => session.mealId));
  });

  it('"Add bananas" adds them to the shopping list and the shopping task', () => {
    const after = revise(planFor(), { addShopping: [{ name: "bananer", section: "fruit" }] });
    const produce = after.plan.shopping.sections.find((section) => section.id === "produce");

    assert.ok(produce.items.some((item) => item.name === "Bananer" && item.user));
    assert.match(opsOf(after.plan, "shopping")[0].payload.description, /\n- Bananer\n/);
  });

  it("refuses a recipe with too many ingredients instead of dropping some", () => {
    const steps = ["Hacka allt och lägg det i en gryta med lite vatten.", "Låt det koka under lock i 30 minuter och rör om då och då."];
    const ingredients = Array.from({ length: 26 }, (_, index) => ({ name: `ingrediens ${index + 1}`, amount: 1, unit: "dl", section: "other" }));
    assert.throws(() => revise(planFor(), { addMeals: [{ name: "Stor gryta", servings: 2, ingredients, steps }] }), /26 ingredients; the limit is 25/);
    const all = revise(planFor(), { addMeals: [{ name: "Stor gryta", servings: 2, ingredients: ingredients.slice(0, 25), steps }] });
    assert.match(everyText(all.plan), /ingrediens 25/);
  });

  it('"Add pasta" cooks the pasta in a session of its own, with its recipe and ingredients', () => {
    const after = revise(planFor(), { addMeals: ["turkey-pasta"] });
    assert.ok(after.plan.food.prep.some((session) => session.mealId === "turkey-pasta"));
    assert.deepEqual(after.summary, ["Added Pasta med kalkonfärs och tomatsås", "Meal prep 2 → 3"]);
    assert.ok(opsOf(after.plan, "mealPrep").some((operation) => operation.payload.content === "Matlagning – Pasta med kalkonfärs och tomatsås"));
    assert.match(everyText(after.plan), /kalkonfärs/);
  });

  it('"Meal prep once" leaves one session and a matching shopping list', () => {
    const after = revise(planFor(), { targets: { mealPrep: 1 } });

    assert.equal(opsOf(after.plan, "mealPrep").length, 1);
    assert.equal(after.plan.food.prep.length, 1);
    assert.doesNotMatch(everyText(after.plan), /salmon|lax/);
  });

  it('"Skip Saturday completely" keeps new activities, golf included, off Saturday', () => {
    const after = revise(planFor({}, { golf: GOLF_ANSWER }), { skipDays: ["saturday"] });
    assert.ok(after.plan.placements.every((entry) => entry.date !== "2026-10-03"));
    assert.ok(after.plan.operations.every((operation) => operation.date !== "2026-10-03"));
    assert.deepEqual(after.summary, ["Nothing planned on Sat (18 holes off)"]);
  });

  it("rejects empty or unknown changes instead of guessing", () => {
    assert.throws(() => revise(planFor(), {}), /at least one change/);
    assert.throws(() => revise(planFor(), { note: "just a note" }), /at least one change/);
    assert.throws(() => revise(planFor(), { makeItBetter: true }), /Unknown field/);
  });

  it('"Gym on Tuesday and Thursday" puts the sessions exactly there, beside golf, whatever the planner chose', () => {
    const before = planFor({}, { golf: GOLF_ANSWER });
    assert.notDeepEqual(datesOf(before.plan, "gym"), ["2026-09-29", "2026-10-01"]);
    const after = revise(before, { activityDays: { gym: ["tuesday", "thursday"] } });
    assert.deepEqual(after.summary, ["Gym Tue, Thu"]);
    assert.deepEqual(datesOf(after.plan, "gym"), ["2026-09-29", "2026-10-01"]);
    assert.equal(after.plan.targets.gym, 2);
    assert.ok(after.plan.golf.days.filter((day) => ["2026-09-29", "2026-10-01"].includes(day.date)).every((day) => day.role !== "rest"), "golf stays on those days too");
    // Three named days are three sessions; the rest of the week keeps its places.
    const three = revise(before, { activityDays: { gym: ["monday", "wednesday", "friday"] } });
    assert.deepEqual([three.plan.targets.gym, datesOf(three.plan, "gym")], [3, ["2026-09-28", "2026-09-30", "2026-10-02"]]);
    assert.deepEqual(datesOf(three.plan, "mealPrep"), datesOf(before.plan, "mealPrep"));
    assert.throws(() => revise(before, { activityDays: { golf: ["monday"] } }), /Golf is planned as a golf week/);
    assert.throws(() => revise(before, { activityDays: { gym: [] } }), /needs at least one day/);
  });

  it("counts a session already in Todoist on another day when gym days are named", () => {
    const before = planFor({ existingTasks: [{ title: "Gym with Ola", date: "2026-10-03" }] });
    const after = revise(before, { activityDays: { gym: ["tuesday", "thursday"] } });
    assert.equal(after.plan.targets.gym, 3, "two named days plus Saturday's own session");
    assert.deepEqual(datesOf(after.plan, "gym"), ["2026-09-29", "2026-10-01"]);
    assert.deepEqual(opsOf(after.plan, "gym").map((operation) => operation.date), ["2026-09-29", "2026-10-01"]);
  });
});

describe("weekly plan changes with an unclear part", () => {
  it("applies what the user said and returns the rest, each with its question, never guessing", () => {
    const before = planFor({}, { golf: GOLF_ANSWER });
    const result = applyClearWeeklyPlanChanges(before.inputs, before.plan, {
      targets: { gym: 3 },
      golf: { replyText: "18 holes Sunday too", addRounds: [{ day: "sunday", holes: 18 }, { day: "friday", holes: 9 }], activeDays: 7 },
    }, { config, food });
    assert.deepEqual(result.summary, ["Gym 2 → 3", "Golf: + 18 holes Sun"]);
    assert.deepEqual(
      result.refused.map((problem) => problem.reason).sort(),
      ["9 holes is not in the user's words.", "Friday is not in the user's words.", "The user did not ask for golf every day."].sort(),
    );
    assert.ok(result.refused.every((problem) => problem.question));
    assert.equal(result.inputs.golf.activeDays, 6);
    assert.deepEqual(result.inputs.golf.rounds.map((round) => round.date), ["2026-09-30", "2026-10-03", "2026-10-04"]);

    // Nothing clear: the inputs stay as they were.
    const nothing = applyClearWeeklyPlanChanges(before.inputs, before.plan, { golf: { replyText: "Something else", addRounds: [{ day: "monday" }] } }, { config, food });
    assert.deepEqual([nothing.inputs, nothing.summary, nothing.refused.length], [before.inputs, [], 1]);
    // Other errors still stop the change.
    assert.throws(() => applyClearWeeklyPlanChanges(before.inputs, before.plan, { moves: [{ activity: "gym", from: "sunday", to: "monday" }] }, { config, food }), /no planned gym on Sunday/);
  });
});

describe("weekly plan acceptance", () => {
  it('accepts explicit replies such as "OK", "Looks good", "Create it", "Yes" and "Go ahead"', () => {
    for (const reply of ["OK", "ok", "Looks good", "Create it", "create them", "Yes", "Go ahead", "Sounds good", "OK 👍", "Ok, go ahead!"]) {
      assert.equal(isWeeklyPlanAcceptance(reply), true, reply);
    }
  });

  it("accepts the same plain replies in Swedish and Finnish", () => {
    for (const reply of ["Ja", "Okej", "Kör", "Ser bra ut", "Låter bra", "Skapa dem", "Ja, skapa dem", "Joo", "Kyllä", "Luo ne"]) {
      assert.equal(isWeeklyPlanAcceptance(reply), true, reply);
    }
  });

  it("does not treat questions, hedges, denials or acceptance mixed with a change as acceptance", () => {
    for (const reply of [
      "ok?",
      "maybe ok",
      "is that ok?",
      "no",
      "don't create these",
      "skip this week",
      "ok but no salmon",
      "yes, gym 3 times",
      "",
      "create it?",
      "create them…",
      "Skapa dem?",
      "ok men utan lax",
      "kör men flytta gymmet",
      "joo mutta ei lohta",
    ]) {
      assert.equal(isWeeklyPlanAcceptance(reply), false, reply);
    }
  });

  it("does not let a question mark in another script, an ellipsis or an emoji pass as a plain OK", () => {
    for (const reply of ["ok？", "ok ❓", "yes ⁉\uFE0F", "ok…", "ok...", "ok 🤔", "ok 👎", "okay ❌", "sure 🙄", "ok :/", "👍"]) {
      assert.equal(isWeeklyPlanAcceptance(reply), false, reply);
    }
  });
});

describe("weekly plan authorization", () => {
  it("allows only creating a task with plain task fields", () => {
    const { plan } = planFor();
    for (const operation of plan.operations) assert.deepEqual(checkWeeklyPlanOperation(operation), { allowed: true, reason: null });
  });

  it("cannot delete, edit, complete, move, comment, touch Calendar or Gmail, book, buy, write memory or run shell", () => {
    const payload = { content: "Gym — Monday" };
    for (const kind of [
      "delete-task",
      "update-task",
      "complete-task",
      "close-task",
      "reopen-task",
      "move-task",
      "add-comment",
      "calendar-create-event",
      "calendar-edit-event",
      "gmail-send",
      "book-tee-time",
      "purchase",
      "memory-write",
      "shell-command",
    ]) {
      assert.equal(checkWeeklyPlanOperation({ kind, payload }).allowed, false, kind);
    }
  });

  it("refuses create payloads that carry fields beyond a plain personal task", () => {
    for (const extra of [{ assignee_id: "1" }, { parent_id: "2" }, { labels: ["x"] }, { id: "existing" }]) {
      assert.equal(
        checkWeeklyPlanOperation({ kind: "create-task", payload: { content: "Gym", ...extra } }).allowed,
        false,
        JSON.stringify(extra),
      );
    }
    assert.equal(checkWeeklyPlanOperation({ kind: "create-task", payload: { content: " " } }).allowed, false);
  });

  it("matches the trusted-routine entry in config/approval-policy.json", () => {
    const entry = policy.trustedRoutines.find((routine) => routine.id === "weekly-plan");

    assert.equal(entry.mode, "trusted-routine");
    assert.deepEqual(entry.allowedOperationKinds, [...WEEKLY_PLAN_AUTHORIZATION.allowedOperationKinds]);
    assert.deepEqual(entry.allowedTaskFields, [...WEEKLY_PLAN_AUTHORIZATION.allowedPayloadFields]);
    assert.equal(entry.reviewWindowHours, WEEKLY_PLAN_AUTHORIZATION.reviewWindowHours);
    // A change the user asked for holds the shown version until it is shown, kept or cancelled.
    assert.ok(entry.autoApplyRequires.includes("no-unfinished-change-requested-by-user"));
    // What couldn't be created is never tried again without the user.
    assert.equal(entry.retryAfterFailureRequires, "explicit-user-request-for-the-displayed-versions-missing-tasks");
    for (const forbidden of [
      "delete-todoist-task",
      "complete-todoist-task",
      "move-todoist-task",
      "modify-existing-todoist-task",
      "calendar-write",
      "gmail-write",
      "booking",
      "purchase",
      "browser-submission",
      "memory-write",
      "shell-mutation",
      "create-anything-not-in-displayed-proposal",
    ]) {
      assert.ok(entry.notAuthorized.includes(forbidden), forbidden);
    }
  });

  it("leaves general confirm-before-action untouched", () => {
    assert.equal(policy.initialTrustMode, "confirm-before-action");
    const todoist = policy.approvalRequired.find((domain) => domain.domain === "todoist").actions;
    for (const action of ["create-task", "edit-task", "complete-task", "delete-task", "move-task"]) {
      assert.ok(todoist.includes(action), action);
    }
    assert.equal(policy.trustedRoutines.length, 1);
  });
});
