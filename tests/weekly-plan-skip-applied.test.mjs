// Skipping a whole day, skipping one session and moving one, in a plan whose tasks exist: each changes exactly the tasks it
// is about. (weekly-plan-skip-scope.test.mjs has the same for a plan that waits.) Everything runs on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { DAYS, createWeek } from "./fixtures/applied-week.mjs";

const golf = (replyText, change) => ({ golf: { replyText, ...change } });
const ROUND_ON_FRIDAY = golf("18 holes on Friday", { rounds: [{ day: "friday", holes: 18 }] });

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const dayOf = (date) => DAYS[week.dates().indexOf(date)];
/** Asks for a change to the applied plan, approves it, and returns what it changed. */
async function make(change) {
  const proposal = await week.reconcile(change);
  if (proposal.status === "unchanged") return [];
  const changes = week.changes();
  assert.equal((await week.approve(proposal)).status, "applied");
  return changes;
}

describe("an applied plan: only the day, or only the session, they mean", () => {
  beforeEach(async () => {
    await week.apply();
    week.on("tue");
  });

  for (const [title, change, expected] of [
    ["skips Thursday's gym", { skip: [{ activity: "gym", day: "thursday" }] }, ["- gym:thu"]],
    ["skips both gym sessions", { skip: [{ activity: "gym", day: "saturday" }, { activity: "gym", day: "thursday" }] }, ["- gym:thu"]],
    ["skips Friday's stretching", { skip: [{ activity: "stretch", day: "friday" }] }, ["- stretch:fri"]],
    ["skips Friday's cooking, and its groceries", { skip: [{ activity: "mealPrep", day: "friday" }] }, ["- mealPrep:fri", "shopping:mon → shopping:tue"]],
    ["skips Friday's golf", golf("Skip Friday's golf", { skip: ["friday"] }), ["- golf:fri"]],
    ["skips the whole Friday", { skipDays: ["friday"] }, ["- golf:fri", "- mealPrep:fri", "- stretch:fri", "shopping:mon → shopping:tue"]],
    ["skips a trip", { skipDays: ["wednesday", "thursday", "friday"] }, ["- golf:fri", "- golf:thu", "- golf:wed", "- gym:thu", "- mealPrep:fri", "- stretch:fri", "- stretch:wed", "shopping:mon → shopping:tue"]],
    ["moves Thursday's gym", { moves: [{ activity: "gym", from: "thursday", to: "friday" }] }, ["gym:thu → gym:fri"]],
    ["adds a session", { add: [{ activity: "gym", day: "saturday" }] }, ["+ gym:sat"]],
    ["skips Friday but for its golf", { skipDays: [{ day: "friday", except: ["golf"] }] }, ["- mealPrep:fri", "- stretch:fri", "shopping:mon → shopping:tue"]],
    ["skips Friday but for its cooking", { skipDays: [{ day: "friday", except: ["mealPrep"] }] }, ["- golf:fri", "- stretch:fri"]],
    ["skips Thursday and moves its gym", { skipDays: ["thursday"], moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }, ["- golf:thu", "gym:thu → gym:sat"]],
    ["skips Friday and moves its golf", { skipDays: ["friday"], ...golf("Skip Friday, golf on Sunday instead", { moves: [{ from: "friday", to: "sunday" }] }) }, ["- mealPrep:fri", "- stretch:fri", "golf:fri → golf:sun", "shopping:mon → shopping:tue"]],
  ]) {
    it(title, async () => assert.deepEqual(await make(change), expected));
  }

  it("calls a round off with the day, with the golf, or when they can't play", async () => {
    assert.deepEqual(await make(ROUND_ON_FRIDAY), ["golf:fri"]);
    for (const change of [golf("I can't play on Friday after all", { unavailableDays: ["friday"] }), golf("Skip golf on Friday", { skip: ["friday"] })]) {
      assert.deepEqual(await make(change), ["- golf:fri"]);
      assert.deepEqual(await make(golf("18 holes on Friday after all", { addRounds: [{ day: "friday", holes: 18 }] })), ["+ golf:fri"]);
    }
    assert.deepEqual(await make({ dayLoads: { friday: "unavailable" } }), ["- golf:fri", "- mealPrep:fri", "- stretch:fri", "shopping:mon → shopping:tue"]);
  });

  it("moves a round off a skipped day, also onto a day with practice, and never puts golf on the skipped one", async () => {
    const instead = (day) => golf(`Play that round on ${day} instead`, { moves: [{ from: "friday", to: day }] });
    const holes = (opId) => week.task(opId).description + week.task(opId).content;
    await make(ROUND_ON_FRIDAY);
    // Saturday is practice: the round takes its place.
    assert.deepEqual(await make({ skipDays: ["friday"], ...instead("saturday") }), ["- golf:fri", "- mealPrep:fri", "- stretch:fri", "golf:sat", "shopping:mon → shopping:tue"]);
    assert.match(holes("golf:sat"), /18/);
    for (const day of ["sunday", "saturday"]) {
      week.cleanup();
      week = createWeek();
      await week.apply();
      week.on("tue");
      await make(ROUND_ON_FRIDAY);
      await make({ skipDays: ["friday"] });
      assert.deepEqual(await make(instead(day)), [day === "sunday" ? "+ golf:sun" : "golf:sat"]);
      assert.match(holes(`golf:${day.slice(0, 3)}`), /18/);
    }
  });

  it("doesn't trade a practice onto a day that is off", async () => {
    const made = week.todoist.mutations();
    for (const off of [{ skipDays: ["friday"] }, {}]) {
      const change = { ...off, ...golf("I can't golf on Friday, move it to Thursday", { ...(off.skipDays ? {} : { unavailableDays: ["friday"] }), moves: [{ from: "friday", to: "thursday" }] }) };
      await assert.rejects(week.reconcile(change), /Thursday already has golf practice, and Friday is off, so they can't trade places\. Pick a day without golf\./);
    }
    assert.equal(week.todoist.mutations(), made);
  });

  it("puts one thing back on a skipped day, and only that", async () => {
    await make({ skipDays: ["friday"] });
    assert.deepEqual(await make(golf("9 holes on Friday after all", { addRounds: [{ day: "friday", holes: 9 }] })), ["+ golf:fri"]);
    assert.deepEqual(await make({ add: [{ activity: "stretch", day: "friday" }] }), ["+ stretch:fri"]);
    assert.deepEqual(await make({ moves: [{ activity: "gym", from: "thursday", to: "friday" }] }), ["gym:thu → gym:fri"]);
    assert.deepEqual(await make({ unskipDays: ["friday"] }), []);
  });

  it("doesn't catch a skipped session up when the rest of the week is planned again", async () => {
    week.todoist.complete(week.task("gym:mon").id);
    await make({ skip: [{ activity: "gym", day: "thursday" }, { activity: "stretch", day: "friday" }] });
    await make(golf("Skip Friday's golf", { skip: ["friday"] }));
    week.on("wed");
    const again = await week.reconcile({ replan: "Re-plan the rest of the week" });
    const added = again.status === "unchanged" ? [] : week.changes().filter((change) => /^\+|→/.test(change));
    assert.deepEqual(added.filter((change) => /gym|stretch|golf/.test(change)), [], again.telegramText);
    // In one message too.
    const both = await week.reconcile({ skip: [{ activity: "stretch", day: "sunday" }], replan: "Skip Sunday's stretching and re-plan the rest of the week" });
    assert.deepEqual(week.changes().filter((change) => /stretch/.test(change)), ["- stretch:sun"], both.telegramText);
  });

  it("keeps a day free that had nothing left on it when the rest is planned again", async () => {
    for (const change of [{ skipDays: ["saturday"] }, { dayLoads: { sunday: "unavailable" } }]) await make(change);
    week.cleanup();
    week = createWeek();
    await week.apply({ revise: { targets: { stretch: 2 }, activityDays: { stretch: ["wednesday", "friday"] } } });
    week.on("wed");
    // Sunday has nothing, so this changes no task. Monday's gym was missed and needs a day.
    assert.equal((await week.reconcile({ skipDays: ["sunday"] })).status, "unchanged");
    const again = await week.reconcile({ replan: "Plan the rest of the week again" });
    assert.equal(again.status, "proposed", again.telegramText);
    assert.deepEqual(week.changes().filter((change) => /sun/.test(change)), []);
  });

  it("leaves a session alone that is done, passed or theirs by now", async () => {
    week.at("2026-10-29T18:00:00.000Z");
    assert.match((await week.reconcile({ skip: [{ activity: "gym", day: "monday" }] })).telegramText, /Mon has passed, so it stays as it is/);
    const task = week.task("gym:thu");
    task.content = "Gym med Lisa";
    const mine = await week.reconcile({ skip: [{ activity: "gym", day: "thursday" }] });
    assert.equal(mine.status, "unchanged");
    assert.match(mine.telegramText, /Gym med Lisa: changed in Todoist since the plan made it/);
    assert.ok(week.todoist.tasks.includes(task));
  });

  it("follows a conversation about one Friday", async () => {
    // "Olen perjantaina reissussa." · "Tai no, lauantain salin voin tehdä perjantaina hotellilla." · "Unohda se sali."
    assert.deepEqual(await make({ skipDays: ["friday"] }), ["- golf:fri", "- mealPrep:fri", "- stretch:fri", "shopping:mon → shopping:tue"]);
    assert.deepEqual(await make({ moves: [{ activity: "gym", from: "thursday", to: "friday" }] }), ["gym:thu → gym:fri"]);
    assert.deepEqual(await make({ skip: [{ activity: "gym", day: "friday" }] }), ["- gym:fri"]);
    const open = week.todoist.tasks.map((task) => dayOf(task.due.date));
    assert.ok(!open.includes("fri"));
  });
});

describe("an applied plan: what they say holds, also when it changes no task", () => {
  const skipGym = { skip: [{ activity: "gym", day: "thursday" }] };
  const EVERY_DAY = golf("Golf every day", { activeDays: 7 });
  const REPLAN = { replan: "Re-plan the rest of the week" };
  /** The user gives one of the plan's tasks a time of its own, so it is theirs. */
  const edit = (opId) => week.todoist.edit(week.task(opId).id, { due: { date: `${week.task(opId).due.date}T18:00:00`, string: "x" } });
  const nothing = async (change) => {
    const noted = await week.reconcile(change);
    assert.equal(noted.status, "unchanged", noted.telegramText);
    return noted;
  };
  beforeEach(async () => {
    await week.apply();
    week.on("tue");
  });

  it("keeps golf off a day they skipped after removing its task themselves", async () => {
    week.todoist.remove(week.task("golf:wed").id);
    await nothing(golf("Skip Wednesday's golf", { skip: ["wednesday"] }));
    for (const change of [golf("Focus on putting", { focus: ["Putting"] }), EVERY_DAY, REPLAN]) {
      const later = await week.reconcile(change);
      assert.deepEqual(week.changes().filter((entry) => /golf:wed/.test(entry)), [], later.telegramText);
      if (later.status === "proposed") await week.approve(later);
    }
  });

  it("keeps golf off a day that had none", async () => {
    await nothing(golf("Skip Sunday's golf", { skip: ["sunday"] }));
    await nothing(golf("Practice on Saturday and Friday", { practiceDays: ["saturday", "friday"] }));
    assert.match((await nothing(EVERY_DAY)).telegramText, /Golf: every day except Sun/);
  });

  it("keeps the gym off a day they skipped, whoever had removed, done or changed it", async () => {
    for (const act of [() => week.todoist.remove(week.task("gym:thu").id), () => week.todoist.complete(week.task("gym:thu").id), () => edit("gym:thu")]) {
      week.cleanup();
      week = createWeek();
      await week.apply();
      week.on("tue");
      act();
      await nothing(skipGym);
      for (const change of [{ targets: { gym: 3 } }, REPLAN]) {
        const later = await week.reconcile(change);
        assert.deepEqual(week.changes().filter((entry) => /gym:thu$/.test(entry)), [], later.telegramText);
      }
    }
  });

  it("doesn't bring back a move that couldn't be made", async () => {
    for (const [change, opId] of [
      [golf("Move Friday's golf to Sunday", { moves: [{ from: "friday", to: "sunday" }] }), "golf:fri"],
      [{ moves: [{ activity: "gym", from: "thursday", to: "sunday" }] }, "gym:thu"],
    ]) {
      week.cleanup();
      week = createWeek();
      await week.apply();
      week.on("tue");
      edit(opId);
      assert.match((await nothing(change)).telegramText, /changed in Todoist since the plan made it/);
      const later = await week.reconcile(REPLAN);
      assert.deepEqual(week.changes().filter((entry) => new RegExp(`${opId.split(":")[0]}:sun$`).test(entry)), [], later.telegramText);
    }
  });

  it("changes nothing more for a move that failed, until they ask again", async () => {
    const move = { skipDays: ["friday"], ...golf("Skip Friday, move the golf to Sunday", { moves: [{ from: "friday", to: "sunday" }] }) };
    week.todoist.failing.add(week.task("golf:fri").id);
    assert.equal((await week.approve(await week.reconcile(move))).status, "applied_with_errors");
    week.todoist.failing.clear();
    await nothing({ unskipDays: ["monday"] });
    assert.deepEqual(await make({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }), ["gym:thu → gym:sat"]);
    assert.deepEqual(await make(move), ["golf:fri → golf:sun"]);
  });

  it("keeps a proposal open that waits for their approval, and what it is based on", async () => {
    const waiting = await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] });
    await nothing({ excludeIngredients: ["kalkon"] });
    await nothing(golf("Skip Sunday's golf", { skip: ["sunday"] }));
    assert.equal((await week.approve(waiting)).status, "applied");
    // What they said while it waited holds after it too, and the move is in the plan.
    const cooking = await week.reconcile({ targets: { mealPrep: 4 } });
    assert.match(cooking.telegramText, /Chili con carne/);
    assert.doesNotMatch(cooking.telegramText, /kalkon/i);
    assert.match((await week.reconcile(EVERY_DAY)).telegramText, /Golf: every day except Sun/);
    assert.deepEqual(await make({ moves: [{ activity: "gym", from: "saturday", to: "sunday" }] }), ["gym:sat → gym:sun"]);
  });

  it("keeps both when what waits and what they said meanwhile are of the same kind", async () => {
    week.cleanup();
    week = createWeek();
    await week.apply({ revise: { activityDays: { stretch: ["wednesday", "friday"] } } });
    week.on("tue");
    const waiting = await week.reconcile({ skipDays: ["friday"], excludeIngredients: ["lax"] });
    assert.equal(waiting.status, "proposed", waiting.telegramText);
    await nothing({ skipDays: ["sunday"] });
    await nothing({ excludeIngredients: ["kalkon"] });
    assert.equal((await week.approve(waiting)).status, "applied");
    assert.match((await week.reconcile(EVERY_DAY)).telegramText, /Golf: every day except Fri(?:,| and) Sun/);
    const cooking = await week.reconcile({ targets: { mealPrep: 4 } });
    assert.doesNotMatch(cooking.telegramText, /lax|kalkon/i);
  });

  it("keeps a session skipped in what waits, and another skipped meanwhile", async () => {
    const waiting = await week.reconcile(skipGym);
    await nothing({ skip: [{ activity: "stretch", day: "tuesday" }] });
    assert.equal((await week.approve(waiting)).status, "applied");
    await week.reconcile({ targets: { gym: 7, stretch: 7 } });
    assert.deepEqual(week.changes(), ["+ gym:fri", "+ gym:sat", "+ gym:sun", "+ gym:tue", "+ gym:wed", "+ stretch:sat", "+ stretch:thu"]);
  });

  it("buys for a day that is off before it", async () => {
    week.todoist.complete(week.task("shopping:mon").id);
    await make({ skipDays: ["sunday"] });
    week.on("thu");
    assert.deepEqual(await make({ add: [{ activity: "mealPrep", day: "sunday" }] }), ["+ mealPrep:sun", "+ shopping:sat"]);
  });
});

describe("an applied plan: a session named on a day the plan has it", () => {
  const GYM_THURSDAY = { add: [{ activity: "gym", day: "thursday" }] };
  const start = async (options) => {
    await week.apply(options);
    week.on("tue");
  };

  it("is made when that failed before, and only when it is named", async () => {
    await start({ failing: /^Gym .*torsdag/ });
    assert.equal(week.task("gym:thu"), undefined);
    assert.deepEqual(await make({ skip: [{ activity: "stretch", day: "friday" }] }), ["- stretch:fri"], "not by another change");
    assert.deepEqual(await make(GYM_THURSDAY), ["+ gym:thu"]);
    assert.deepEqual(await make(GYM_THURSDAY), []);
  });

  it("is made again when they had removed it", async () => {
    await start();
    week.todoist.remove(week.task("gym:thu").id);
    assert.deepEqual(await make(GYM_THURSDAY), ["+ gym:thu"]);
  });

  it("is left as it is when it is there, done or theirs", async () => {
    await start();
    assert.deepEqual(await make(GYM_THURSDAY), []);
    const task = week.task("gym:thu");
    week.todoist.edit(task.id, { content: "Gym med Lisa" });
    assert.deepEqual(await make(GYM_THURSDAY), []);
    week.todoist.complete(task.id);
    assert.deepEqual(await make(GYM_THURSDAY), []);
    week.todoist.addOwn("Gym med Lisa", week.dates()[4]);
    const covered = await week.reconcile({ add: [{ activity: "gym", day: "friday" }] });
    assert.equal(covered.status, "unchanged");
    assert.match(covered.telegramText, /Gym med Lisa: that day already has this activity in Todoist/);
  });

  it("is made in place of their own task when that is gone", async () => {
    const own = week.todoist.addOwn("Gym med Lisa", "2026-10-28");
    await start();
    assert.deepEqual(await make({ add: [{ activity: "gym", day: "wednesday" }] }), []);
    week.todoist.remove(own.id);
    assert.deepEqual(await make({ add: [{ activity: "gym", day: "wednesday" }] }), ["+ gym:wed"]);
    assert.equal(week.todoist.tasks.filter((task) => /^Gym/.test(task.content)).length, 2);
  });
});
