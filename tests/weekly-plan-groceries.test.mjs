import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { DAYS, createWeek } from "./fixtures/applied-week.mjs";

/** The numbers of a full week: four gym sessions, stretching every day but Monday, two dishes. */
const FULL = { targets: { gym: 4, stretch: 6, mealPrep: 2 } };

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const operations = () => week.plan().versions.at(-1).plan.operations;
const dayOf = (date) => DAYS[week.dates().indexOf(date)];
const on = (activity) => operations().filter((operation) => operation.activity === activity).map((operation) => dayOf(operation.date));
const isList = (task) => /^Matinköp/.test(task.content);
const lists = () => week.todoist.tasks.filter(isList);
/** The dishes a grocery task is for, and the cooking tasks' own. */
const dishesOn = (list) => list.description.split("\n\n")[0].split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).split(" – ")[0]);
const cooked = (task) => task.content.replace("Matlagning – ", "");
const cooking = () => week.todoist.tasks.filter((task) => task.content.startsWith("Matlagning – ")).sort((a, b) => a.due.date.localeCompare(b.due.date));

describe("the week's groceries", () => {
  it("are one list, the day before the first cooking, for every dish of the week", async () => {
    for (const input of [{}, FULL, { targets: { gym: 5, stretch: 7, mealPrep: 3 } }, { targets: { gym: 0, stretch: 0, mealPrep: 1 } }]) {
      week.at("2026-10-24T07:01:00.000Z");
      const shown = await week.ask(input);
      const [first] = on("mealPrep");
      assert.deepEqual(on("shopping"), [DAYS[DAYS.indexOf(first) - 1]], JSON.stringify(input));
      const { payload } = operations().find((operation) => operation.activity === "shopping");
      assert.equal(dishesOn(payload).length, on("mealPrep").length);
      assert.match(shown.telegramText, new RegExp(`Shopping \\(${on("shopping")[0]}\\)`, "i"));
      await week.cancel();
    }
  });

  it("are bought before a cooking day the user chose, on the best day there is", async () => {
    const cook = (...days) => ({ activityDays: { mealPrep: days } });
    const competition = { golf: { replyText: "18-hole competition on Thursday", rounds: [{ day: "thursday", holes: 18, competition: true }] } };
    for (const [changes, day] of [
      [cook("friday"), "thu"],
      [cook("thursday", "sunday"), "wed"],
      // Off, busy and tournament days are left alone while an earlier one is good.
      [{ ...cook("friday"), skipDays: ["thursday"] }, "wed"],
      [{ ...cook("friday"), dayLoads: { thursday: "heavy", wednesday: "heavy" } }, "tue"],
      [{ ...cook("friday"), ...competition }, "wed"],
      [{ ...cook("wednesday"), dayLoads: { monday: "unavailable", tuesday: "heavy" } }, "wed"],
      // The week has no day before its first one.
      [cook("monday", "thursday"), "mon"],
    ]) {
      await week.propose(changes);
      assert.deepEqual(on("shopping"), [day], JSON.stringify(changes));
      await week.cancel();
    }
  });

  it("leave a day before the planner's own cooking, but the user's choice of Monday stands", async () => {
    await week.ask(FULL);
    assert.notEqual(on("mealPrep")[0], "mon");
    await week.cancel();
    await week.ask({ ...FULL, preferences: { mealPrep: { preferredDays: ["monday", "thursday"] } } });
    assert.deepEqual([on("mealPrep"), on("shopping")], [["mon", "thu"], ["mon"]]);
    assert.match(operations().find((operation) => operation.activity === "mealPrep").payload.description, /Handla först/);
    await week.cancel();
    // A plan for the days that are left starts with the shopping too.
    week.at("2026-10-28T08:00:00.000Z");
    const { planId } = await week.run(["propose", "--reply", "--input-json", JSON.stringify({ weekStart: "2026-10-26", targets: { gym: 1, stretch: 1, mealPrep: 1 } })]);
    const { operations: left } = week.store.readPlan(planId).versions[0].plan;
    assert.deepEqual(left.filter(({ activity }) => ["shopping", "mealPrep"].includes(activity)).map(({ activity, date }) => [activity, date]), [["shopping", "2026-10-28"], ["mealPrep", "2026-10-29"]]);
  });

  it("come once: a grocery task of the user's own is enough, and cooking comes after it", async () => {
    week.todoist.addOwn("Matinköp", "2026-10-28");
    const shown = await week.ask({ targets: { gym: 2, stretch: 2, mealPrep: 2 } });
    assert.deepEqual(on("shopping"), []);
    assert.match(shown.telegramText, /A grocery task is already in Todoist \(Matinköp\)/);
    assert.ok(on("mealPrep").every((day) => DAYS.indexOf(day) > DAYS.indexOf("wed")), on("mealPrep").join());
  });
});

describe("the grocery list of a plan that is created late", () => {
  /** A plan for the week from 26 October, changed on Monday afternoon. */
  const changedOnMonday = async (changes = { targets: { gym: 3 } }, input = {}) => {
    await week.ask(input, { saturday: "2026-10-24" });
    week.at("2026-10-26T14:00:00.000Z");
    // The first version waits for an answer in the test's world: its window restarts with the change.
    return week.revise(1, changes);
  };

  it("moves to the next good day before the cooking that is left, and the message says so", async () => {
    const shown = await changedOnMonday();
    assert.deepEqual([on("shopping"), on("mealPrep")], [["mon"], ["tue", "fri"]]);
    assert.match(shown.telegramText, /Monday's tasks would be overdue by then, so they are only created if you reply OK before Monday ends\. The grocery list comes anyway, on Tuesday\./);

    week.at("2026-10-27T02:15:30.000Z");
    const { text } = await week.applyDue();
    assert.equal(lists().length, 1);
    assert.equal(lists()[0].due.date, "2026-10-27");
    assert.deepEqual(dishesOn(lists()[0]), cooking().map(cooked));
    assert.match(text, /The grocery list is on Tuesday, since Monday has passed\./);
    assert.doesNotMatch(text, /Not created/);
  });

  it("holds only what the days that are left need", async () => {
    await changedOnMonday();
    week.down().at("2026-10-29T02:15:30.000Z");
    week.up();
    await week.applyDue();
    assert.deepEqual([lists().length, lists()[0].due.date], [1, "2026-10-29"]);
    assert.deepEqual([dishesOn(lists()[0]), cooking().length], [cooking().map(cooked), 1]);
    const [dish] = cooking();
    const amounts = (task, heading) => task.description.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2)).filter((line) => line !== heading);
    assert.ok(amounts(lists()[0]).length < amounts(dish).length + 2, "nothing for Tuesday's dish");
  });

  it("comes with an OK after midnight as well, and with the user's own items when nothing is cooked any more", async () => {
    await changedOnMonday({ addShopping: ["Kaffe"] });
    week.at("2026-10-26T23:20:00.000Z");
    await week.accept("OK", 2);
    assert.deepEqual(lists().map((task) => task.due.date), ["2026-10-27"]);
    assert.match(lists()[0].description, /Kaffe/);

    const other = createWeek();
    try {
      await other.ask({ targets: { mealPrep: 1 } });
      other.at("2026-10-26T14:00:00.000Z");
      await other.revise(1, { addShopping: ["Kaffe"] });
      other.at("2026-10-29T08:00:00.000Z");
      await other.applyDue();
      const [list, ...more] = other.todoist.tasks.filter(isList);
      assert.deepEqual([list.due.date, more.length], ["2026-10-29", 0]);
      assert.deepEqual(list.description.split("\n").filter((line) => line.startsWith("- ")), ["- Kaffe"]);
    } finally {
      other.cleanup();
    }
  });

  it("is the plan's own list from then on: a later change keeps to it", async () => {
    await changedOnMonday();
    week.at("2026-10-27T02:15:30.000Z");
    await week.applyDue();
    const [list] = lists();
    week.on("tue");
    const proposal = await week.reconcile({ addShopping: ["Kaffe"] });
    assert.deepEqual(week.changes(), ["shopping:tue"]);
    await week.approve(proposal);
    assert.deepEqual(lists().map((task) => task.id), [list.id]);
    assert.match(lists()[0].description, /Kaffe/);

    // Bought: what comes on top is a list of its own, with that alone.
    week.todoist.complete(list.id);
    await week.reconcile({ addShopping: ["Te"] });
    assert.equal(week.changes().length, 1);
    assert.match(week.changes()[0], /^\+ shopping:/);
    const [change] = week.plan().reconciliations.at(-1).changes;
    assert.deepEqual(change.payload.description.split("\n").filter((line) => line.startsWith("- ")), ["- Te"]);
  });

  it("is never made twice", async () => {
    // Monday's own add got through, but the run was cut off before it was noted.
    await changedOnMonday();
    const { getTasks, addTask } = week.todoist;
    week.at("2026-10-26T15:00:00.000Z");
    week.todoist.addTask = async (payload, options) => {
      const task = await addTask(payload, options);
      if (isList(payload)) throw Object.assign(new Error("cut off"), { cutOff: true });
      return task;
    };
    week.todoist.getTasks = async () => {
      if (lists().length > 0) throw new Error("fetch failed");
      return getTasks();
    };
    await week.accept("OK", 2);
    Object.assign(week.todoist, { getTasks, addTask });
    assert.equal(lists().length, 1);
    assert.equal(week.plan().status, "applied_with_errors");

    week.on("tue");
    const { telegramText, applied } = await week.accept("OK", 2);
    assert.match(telegramText, /Nothing is missing/);
    assert.equal(applied, false);
    assert.deepEqual(lists().map((task) => task.due.date), ["2026-10-26"]);
    assert.equal(week.plan().status, "applied");
    await week.reconcile({ skip: [{ activity: "gym", day: "thursday" }] });
    assert.deepEqual(week.changes(), ["- gym:thu"]);
  });

  it("whose adding was cut off is known on the day after, too", async () => {
    await changedOnMonday();
    await week.accept("OK", 2);
    const [list] = lists();
    const document = week.plan();
    const outcomes = { ...document.apply.outcomes, "shopping:2026-10-26": { status: "in_progress", attempts: 1 } };
    week.store.writePlan({ ...document, status: "applying", apply: { ...document.apply, finishedAt: null, outcomes } });

    week.at("2026-10-26T23:15:30.000Z");
    await week.applyDue();
    assert.deepEqual([week.plan().status, lists().map((task) => task.id)], ["applied", [list.id]]);
    const { status, taskId, recovered } = week.plan().apply.outcomes["shopping:2026-10-26"];
    assert.deepEqual([status, taskId, recovered], ["created", list.id, true]);
  });

  it("can be asked for again when Todoist refused it", async () => {
    await changedOnMonday();
    week.at("2026-10-27T02:15:30.000Z");
    week.todoist.failing.add("Matinköp för veckan");
    const { text } = await week.applyDue();
    assert.match(text, /Tue Matinköp för veckan/);
    assert.equal(lists().length, 0);
    week.todoist.failing.clear();
    week.on("tue");
    await week.accept("OK", 2);
    assert.deepEqual(lists().map((task) => task.due.date), ["2026-10-27"]);
    assert.equal(week.plan().status, "applied");
  });

  it("isn't made when nothing is left to buy for, nor for a plan stored before this", async () => {
    await week.ask({ targets: { mealPrep: 1 } });
    week.at("2026-10-26T14:00:00.000Z");
    await week.revise(1, { targets: { gym: 3 } });
    week.at("2026-10-28T02:15:30.000Z");
    await week.applyDue();
    assert.equal(lists().length, 0);
  });
});
