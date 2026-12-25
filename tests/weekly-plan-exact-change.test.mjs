import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWeek } from "./fixtures/applied-week.mjs";

const golf = (replyText, changes) => ({ golf: { replyText, ...changes } });

describe("weekly plan: a change to an applied plan changes only what it says", () => {
  let week;
  beforeEach(() => {
    week = createWeek();
  });
  afterEach(() => week.cleanup());

  // The applied week: gym Mon and Thu, stretching Wed, Fri and Sun, cooking Tue and Fri with the shopping on Mon,
  // golf practice Mon–Sat, Sunday golf-free. Every change is asked for on Wednesday, with part of the week behind it.
  const EXACT = [
    ["a gym session to another day", { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }, ["gym:thu → gym:sat"]],
    ["one more stretching session", { targets: { stretch: 4 } }, ["+ stretch:sat"]],
    ["one more gym session", { targets: { gym: 3 } }, ["+ gym:sun"]],
    ["one gym session this week, with Monday's behind us", { targets: { gym: 1 } }, ["- gym:thu"]],
    ["gym on a named day", { activityDays: { gym: ["friday"] } }, ["gym:thu → gym:fri"]],
    ["a skipped day", { skipDays: ["friday"] }, ["- golf:fri", "- mealPrep:fri", "- stretch:fri"]],
    ["a day that can't be used", { dayLoads: { thursday: "unavailable" } }, ["- golf:thu", "- gym:thu"]],
    ["one more dish", { targets: { mealPrep: 3 } }, ["+ mealPrep:sun", "+ shopping:sat"]],
    ["an ingredient only the dish already cooked has", { excludeIngredients: ["kyckling"] }, []],
    ["an ingredient a dish still to cook has", { excludeIngredients: ["lax"] }, ["+ shopping:thu", "mealPrep:fri"]],
    ["more portions of the dish already cooked", { mealPortions: { kyckling: 6 } }, []],
    ["a round on a practice day", golf("I play 18 holes on Saturday", { addRounds: [{ day: "saturday", holes: 18 }] }), ["golf:sat"]],
    ["a competition on the golf-free day", golf("18 hole competition on Sunday", { addRounds: [{ day: "sunday", holes: 18, competition: true }] }), ["+ golf:sun"]],
    ["golf practice on the golf-free day too", golf("Practice on Sunday too", { practiceDays: ["sunday"] }), ["+ golf:sun"]],
    ["golf practice to the golf-free day", golf("Move Thursday's practice to Sunday", { moves: [{ from: "thursday", to: "sunday" }] }), ["golf:thu → golf:sun"]],
    ["golf practices that trade places", golf("Move Thursday's practice to Saturday", { moves: [{ from: "thursday", to: "saturday" }] }), ["golf:sat → golf:thu", "golf:thu → golf:sat"]],
    ["golf practices that move along", golf("Move Thursday's practice to Friday and Friday's to Sunday", { moves: [{ from: "thursday", to: "friday" }, { from: "friday", to: "sunday" }] }), ["golf:fri → golf:sun", "golf:thu → golf:fri"]],
    [
      "a round, and that day's practice to the golf-free day",
      golf("18 holes on Saturday, and move Saturday's practice to Sunday", { addRounds: [{ day: "saturday", holes: 18 }], moves: [{ from: "saturday", to: "sunday" }] }),
      ["+ golf:sat", "golf:sat → golf:sun"],
    ],
    ["another golf-free day", golf("Friday should be golf-free", { restDay: "friday" }), ["golf:fri → golf:sun"]],
    ["a day without golf", golf("No golf on Friday", { unavailableDays: ["friday"] }), ["- golf:fri"]],
    ["fewer golf days", golf("Only 5 golf days this week", { activeDays: 5 }), ["- golf:sat"]],
    ["golf every day", golf("Golf every day", { activeDays: 7 }), ["+ golf:sun"]],
    ["less time for one practice", golf("Only 30 minutes on Thursday", { minutes: { thursday: 30 } }), ["golf:thu"]],
    ["another golf focus, for the practice that is left", golf("Focus on putting", { focus: ["Putting"] }), ["golf:sat", "golf:thu", "golf:wed"]],
  ];
  for (const [name, change, expected] of EXACT) {
    it(`mid-week: ${name}`, async () => {
      await week.apply();
      week.on("wed");
      const before = structuredClone(week.todoist.tasks);
      const proposal = await week.reconcile(change);
      assert.deepEqual(week.changes(), expected);
      assert.equal(proposal.status, expected.length > 0 ? "proposed" : "unchanged");
      assert.deepEqual(week.todoist.tasks, before, "nothing changes before an approval");
      if (expected.length === 0) return;

      assert.equal((await week.approve(proposal)).status, "applied");
      const touched = new Set(week.plan().reconciliations.at(-1).changes.map((entry) => entry.taskId).filter(Boolean));
      const untouched = (tasks) => tasks.filter((task) => !touched.has(task.id) && before.some((entry) => entry.id === task.id));
      assert.deepEqual(untouched(week.todoist.tasks), untouched(before), "every other task is as it was, to the letter");
      assert.equal(week.todoist.tasks.length, before.length + expected.filter((entry) => entry.startsWith("+")).length - expected.filter((entry) => entry.startsWith("-")).length);
      assert.deepEqual(week.todoist.calls.forbidden, []);
    });
  }

  it("is as exact before the week has started", async () => {
    await week.apply();
    week.at("2026-10-25T10:00:00.000Z");
    for (const [change, expected] of [
      [{ moves: [{ activity: "gym", from: "monday", to: "tuesday" }] }, ["gym:mon → gym:tue"]],
      [{ skipDays: ["wednesday"] }, ["- golf:wed", "- stretch:wed"]],
      [golf("Focus on putting", { focus: ["Putting"] }), ["golf:fri", "golf:mon", "golf:sat", "golf:thu", "golf:tue", "golf:wed"]],
    ]) {
      await week.reconcile(change);
      assert.deepEqual(week.changes(), expected);
    }
  });

  it("leaves a day golf-free when its round is off, and makes the preparation for a competition that is off an ordinary practice", async () => {
    await week.apply({ revise: golf("18 holes on Wednesday, competition on Saturday", { addRounds: [{ day: "wednesday", holes: 18 }, { day: "saturday", competition: true }] }) });
    week.on("tue");
    const preparation = week.task("golf:fri");
    assert.match(preparation.content, /competition/i);
    await week.reconcile(golf("I'm not playing Wednesday after all", { removeRounds: ["wednesday"] }));
    assert.deepEqual(week.changes(), ["- golf:wed"]);
    await week.approve(await week.reconcile(golf("Saturday's competition is off", { removeRounds: ["saturday"] })));
    assert.deepEqual(week.changes(), ["- golf:sat", "golf:fri"]);
    assert.doesNotMatch(week.task("golf:fri").content, /competition/i);
    assert.equal(week.task("golf:fri").id, preparation.id);
  });

  it("moves a session with its own exercises: only the day in its title and its date change", async () => {
    await week.apply();
    const { id, description } = week.task("gym:thu");
    week.on("wed");
    await week.approve(await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }));
    assert.deepEqual(week.todoist.calls.updateTask, [{ id, fields: { content: "Gym – Helkropp B, lördag", due_string: "2026-10-31" } }]);
    assert.equal(week.task("gym:sat").description, description);
  });

  it("keeps them the day before a round too, with a set less for the legs, as the other session is a task already", async () => {
    await week.apply({ revise: golf("18 holes on Saturday", { addRounds: [{ day: "saturday", holes: 18 }] }) });
    const [monday, thursday] = [week.task("gym:mon"), week.task("gym:thu")].map(({ id, content, description }) => ({ id, content, description }));
    assert.match(monday.content, /Helkropp A/);
    week.on("tue");
    await week.approve(await week.reconcile({ moves: [{ activity: "gym", from: "monday", to: "friday" }] }));
    const moved = week.task("gym:fri");
    assert.deepEqual([moved.id, moved.content], [monday.id, "Gym – Helkropp A, fredag"]);
    assert.match(moved.description, /\nGolfrunda i morgon: benövningarna \(knäböj, rumänska marklyft med hantlar\) har ett set mindre/);
    assert.equal(week.task("gym:thu").description, thursday.description);
  });

  it("gives a new session exercises that differ from the ones next to it, without renaming those", async () => {
    await week.apply();
    week.on("tue");
    await week.approve(await week.reconcile({ activityDays: { gym: ["thursday", "saturday"] } }));
    assert.deepEqual(
      ["gym:mon", "gym:thu", "gym:sat"].map((opId) => week.task(opId).content),
      ["Gym – Helkropp A, måndag", "Gym – Helkropp B, torsdag", "Gym – Helkropp A, lördag"],
    );
  });

  it("leaves the sessions of a plan from before their exercises had links as they are, and gives them to the one that moves", async () => {
    const [config, food] = ["weekly-plan", "food-planning"].map((name) => JSON.parse(readFileSync(`config/${name}.json`, "utf8")));
    const before = JSON.parse(JSON.stringify(config, (key, value) => (key === "link" ? undefined : value)));
    let current = before;
    const older = createWeek({ loadPlanningConfig: () => ({ config: current, food }) });
    try {
      await older.apply();
      current = config;
      older.on("wed");
      const was = structuredClone(older.todoist.tasks);
      const proposal = await older.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] });
      assert.deepEqual(older.changes(), ["gym:thu → gym:sat"]);
      await older.approve(proposal);
      const moved = older.task("gym:sat");
      assert.match(moved.description, /\n1\. \[Stående axelpress med hantlar\]\(https:/);
      assert.deepEqual(older.todoist.tasks.filter((task) => task.id !== moved.id), was.filter((task) => task.id !== moved.id));
    } finally {
      older.cleanup();
    }
  });

  it("shows sessions by name in Telegram, never an exercise or a link to one", async () => {
    const { gym, stretch } = JSON.parse(readFileSync("config/weekly-plan.json", "utf8")).activities;
    const exercises = [...gym.sessions.flatMap((session) => session.exercises), ...stretch.routines.flatMap((routine) => routine.movements)];
    await week.apply({ revise: { add: [{ activity: "stretch", day: "tuesday" }] } });
    week.on("wed");
    const proposal = await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }], targets: { stretch: 5 } });
    const shown = [...week.sent, proposal.telegramText, (await week.approve(proposal)).telegramText, (await week.show()).telegramText].join("\n");
    assert.match(shown, /Gym \(Helkropp A\)/);
    assert.doesNotMatch(shown, /https?:|\]\(/);
    for (const { name, cue } of exercises) assert.ok(!shown.includes(name) && !shown.includes(cue), name);
    assert.match(week.task("gym:sat").description, /\]\(https:/, "the task has them");
  });

  it("moves sessions onto each other's days without mixing them up", async () => {
    await week.apply();
    week.on("tue");
    const [wednesday, friday] = [week.task("stretch:wed"), week.task("stretch:fri")].map((task) => structuredClone(task));
    const proposal = await week.reconcile({ moves: [{ activity: "stretch", from: "friday", to: "saturday" }, { activity: "stretch", from: "wednesday", to: "friday" }] });
    assert.deepEqual(week.changes(), ["stretch:fri → stretch:sat", "stretch:wed → stretch:fri"]);
    await week.approve(proposal);
    assert.deepEqual([week.task("stretch:fri").id, week.task("stretch:fri").description], [wednesday.id, wednesday.description]);
    assert.deepEqual([week.task("stretch:sat").id, week.task("stretch:sat").description], [friday.id, friday.description]);
    // The next change starts from there.
    await week.reconcile({ moves: [{ activity: "stretch", from: "friday", to: "thursday" }] });
    assert.deepEqual(week.changes(), ["stretch:fri → stretch:thu"]);
  });
});

describe("weekly plan: a change to an applied plan leaves what has passed, is done or is the user's", () => {
  let week;
  beforeEach(async () => {
    week = createWeek();
    await week.apply();
    week.on("wed");
  });
  afterEach(() => week.cleanup());

  const move = (activity, from, to) => ({ moves: [{ activity, from, to }] });
  const unchanged = async (change, left) => {
    const before = structuredClone(week.todoist.tasks);
    const proposal = await week.reconcile(change);
    assert.equal(proposal.status, "unchanged", proposal.telegramText);
    assert.deepEqual(week.todoist.tasks, before);
    for (const line of [left].flat()) assert.match(proposal.telegramText, line);
  };

  it("moves a session missed on a day that has passed, as the same task", async () => {
    const missed = week.task("gym:mon").id;
    const proposal = await week.reconcile(move("gym", "monday", "friday"));
    assert.deepEqual(week.changes(), ["gym:mon → gym:fri"]);
    // The old day had passed already; only the new one can still pass.
    week.on("fri");
    assert.equal((await week.approve(proposal)).status, "applied");
    assert.equal(week.task("gym:fri").id, missed);
    assert.deepEqual(week.todoist.tasks.filter((task) => task.content.startsWith("Gym")).map((task) => task.content), ["Gym – Helkropp A, fredag", "Gym – Helkropp B, torsdag"]);
  });

  it("refuses to move a missed session once its new day has passed too", async () => {
    const proposal = await week.reconcile(move("gym", "monday", "friday"));
    week.on("sat");
    const result = await week.approve(proposal);
    assert.equal(result.status, "stale");
    assert.match(result.telegramText, /\n• Fri: that day has passed\.\n/);
    assert.deepEqual(week.todoist.calls.updateTask, []);
  });

  it("makes no second session when the one to move is done, or the user has changed it", async () => {
    week.todoist.complete(week.task("gym:mon").id);
    await unchanged(move("gym", "monday", "friday"), /\n• Mon 26 Oct — Gym – Helkropp A, måndag: already completed\n/);
    week.todoist.complete(week.task("gym:thu").id);
    await unchanged(move("gym", "thursday", "saturday"), /\n• Thu 29 Oct — Gym – Helkropp B, torsdag: already completed\n/);
    // The user moved it themselves, and gave another one a time.
    week.todoist.edit(week.task("stretch:fri").id, { due: { date: "2026-10-31", string: "31 oct" } });
    await unchanged(move("stretch", "friday", "saturday"), /\n• Sat 31 Oct — Rörlighet – Fredag, 15 minuter: changed in Todoist since the plan made it\n/);
    week.todoist.edit(week.task("golf:thu").id, { due: { date: "2026-10-29T18:00:00", string: "thu 18:00" } });
    await unchanged(golf("Move Thursday's practice to Sunday", { moves: [{ from: "thursday", to: "sunday" }] }), /\n• Thu 29 Oct — Golf practice — Long game: changed in Todoist since the plan made it\n/);
  });

  it("doesn't move a session to a day where the user already has one", async () => {
    week.todoist.addOwn("Gym med Anna", "2026-10-31");
    await unchanged(move("gym", "thursday", "saturday"), /\n• Thu 29 Oct — Gym – Helkropp B, torsdag: its new day already has this activity in Todoist, so it isn't moved\n/);
  });

  it("trades two golf days only as a pair", async () => {
    const trade = golf("Move Thursday's practice to Saturday", { moves: [{ from: "thursday", to: "saturday" }] });
    week.todoist.edit(week.task("golf:sat").id, { description: "Med Anna kl. 10" });
    await unchanged(trade, [
      /\n• Sat 31 Oct — Golf practice — On-course practice: changed in Todoist since the plan made it\n/,
      /\n• Thu 29 Oct — Golf practice — Long game: its new day already has this activity in Todoist, so it isn't moved\n/,
    ]);
  });

  it("says when the days left have no room for what was asked", async () => {
    week.on("sat");
    const proposal = await week.reconcile({ targets: { gym: 5 } });
    assert.deepEqual(week.changes(), ["+ gym:sat", "+ gym:sun"]);
    assert.match(proposal.telegramText, /\nYour change: Gym 2 → 5 · Only room for 4 of 5 gym sessions\.\n/);
  });

  it("moves nothing to make room for a golf practice that is already done", async () => {
    week.todoist.complete(week.task("golf:thu").id);
    await unchanged(golf("Move Thursday's practice to Saturday", { moves: [{ from: "thursday", to: "saturday" }] }), /\n• Thu 29 Oct — Golf practice — Long game: already completed\n/);
  });

  it("puts nothing on a day that has passed, and says so", async () => {
    const before = structuredClone(week.todoist.tasks);
    await assert.rejects(week.reconcile(move("gym", "thursday", "tuesday")), /^Error: Tuesday has already passed, so nothing can move there\.$/);
    await assert.rejects(week.reconcile({ activityDays: { gym: ["monday", "tuesday"] } }), /Monday and Tuesday have already passed/);
    await assert.rejects(week.reconcile(golf("Move Thursday's practice to Tuesday", { moves: [{ from: "thursday", to: "tuesday" }] })), /Tuesday has already passed/);
    await assert.rejects(week.reconcile(golf("Move Monday's practice to Friday", { moves: [{ from: "monday", to: "friday" }] })), /Friday already has golf practice, and Monday has passed, so they can't trade places/);
    await unchanged({ skipDays: ["monday"] }, /\nYour change: Mon has passed, so it stays as it is\n/);
    await unchanged(golf("Tuesday should have been golf-free", { restDay: "tuesday" }), /Tue has passed, so it stays as it is\n/);
    await unchanged(golf("Only 30 minutes on Monday", { minutes: { monday: 30 } }), /Mon has passed, so it stays as it is\n/);
    // What is left of a request still happens.
    await week.reconcile({ skipDays: ["tuesday", "friday"] });
    assert.deepEqual(week.changes(), ["- golf:fri", "- mealPrep:fri", "- stretch:fri"]);
    assert.deepEqual(week.todoist.tasks, before);
  });
});

describe("weekly plan: groceries follow a change to the cooking", () => {
  let week;
  beforeEach(async () => {
    week = createWeek();
    await week.apply();
  });
  afterEach(() => week.cleanup());

  const make = async (change) => week.approve(await week.reconcile(change));
  const lists = () => week.todoist.tasks.filter((task) => /^Matinköp/.test(task.content));

  it("updates the list in place while it can still change", async () => {
    week.on("mon");
    await make({ removeMeals: ["lax"] });
    assert.deepEqual(week.changes(), ["mealPrep:fri", "shopping:mon"]);
    assert.equal(lists().length, 1);
    assert.match(lists()[0].description, /Kycklingfilé[^]*Nötfärs/);
    assert.doesNotMatch(lists()[0].description, /[Ll]ax/);
  });

  it("puts only what is new on a small list of its own once the week's list is done", async () => {
    week.on("tue");
    week.todoist.complete(week.task("shopping:mon").id);
    week.on("wed");
    await make({ removeMeals: ["lax"] });
    assert.deepEqual(week.changes(), ["+ shopping:thu", "mealPrep:fri"]);
    assert.deepEqual(lists().map((task) => [task.content, task.due.date]), [["Matinköp – komplettering", "2026-10-29"]]);
    assert.match(lists()[0].description, /Nötfärs/);
    assert.doesNotMatch(lists()[0].description, /Kycklingfilé|[Ll]ax/, "nothing that was on the first list");

    // More for the same shopping goes on that list, and after it is done a new one has only the rest.
    await make({ addShopping: ["Kaffe"] });
    assert.deepEqual(week.changes(), ["shopping:thu"]);
    assert.match(lists()[0].description, /Nötfärs[^]*Kaffe/);
    week.on("thu");
    week.todoist.complete(week.task("shopping:thu").id);
    await make({ addShopping: ["Bröd"] });
    assert.deepEqual(week.changes(), ["+ shopping:thu:2"]);
    assert.deepEqual(lists().map((task) => task.description), ["Övrigt\n- Bröd"]);
  });

  it("adds only the extra portions, next to a list the user has edited", async () => {
    week.on("mon");
    const list = week.task("shopping:mon");
    week.todoist.edit(list.id, { description: `${list.description}\n- Blommor` });
    await make({ mealPortions: { kyckling: 6 } });
    assert.deepEqual(week.changes(), ["+ shopping:mon:2", "mealPrep:tue"]);
    assert.match(week.task("shopping:mon").description, /Blommor/, "the user's list stays theirs");
    const extra = lists().find((task) => task.content === "Matinköp – komplettering");
    assert.match(extra.description, /Kycklingfilé – 450 g/, "three more portions");
  });

  it("moves the list off a skipped day, to a day in time for the cooking", async () => {
    week.on("mon");
    await make({ skipDays: ["monday"] });
    assert.deepEqual(week.changes(), ["- golf:mon", "- gym:mon", "shopping:mon → shopping:tue"]);
    assert.match(lists()[0].description, /Kyckling[^]*[Ll]ax/);
  });

  it("keeps the list on its day when the first cooking is skipped, without what that needed", async () => {
    week.on("mon");
    await make({ skipDays: ["tuesday"] });
    assert.deepEqual(week.changes(), ["- golf:tue", "- mealPrep:tue", "shopping:mon"]);
    assert.doesNotMatch(lists()[0].description, /Kyckling/);
  });

  it("moves a list that still waits to be bought to today, when it changes, and removes it when nothing is cooked", async () => {
    week.on("tue");
    const [list] = lists();
    // Nothing about food: the list stays as it is, although its day has passed.
    await make({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] });
    assert.deepEqual(week.changes(), ["gym:thu → gym:sat"]);
    await make({ addShopping: ["Kaffe"] });
    assert.deepEqual(week.changes(), ["shopping:mon → shopping:tue"]);
    assert.deepEqual(lists().map((task) => [task.id, task.due.date]), [[list.id, "2026-10-27"]]);
    assert.match(lists()[0].description, /Kyckling[^]*[Ll]ax[^]*Kaffe/);

    const other = createWeek();
    try {
      await other.apply();
      other.on("tue");
      await other.approve(await other.reconcile({ targets: { mealPrep: 0 } }));
      assert.deepEqual(other.changes(), ["- mealPrep:fri", "- mealPrep:tue", "- shopping:mon"]);
      assert.ok(!other.todoist.tasks.some((task) => /^Matinköp/.test(task.content)));
    } finally {
      other.cleanup();
    }
  });

  it("changes no groceries when a dish that was shopped for is dropped", async () => {
    week.on("wed");
    await make({ targets: { mealPrep: 1 } });
    assert.deepEqual(week.changes(), ["- mealPrep:fri"]);
  });
});

describe("weekly plan: one change after another", () => {
  let week;
  beforeEach(() => {
    week = createWeek();
  });
  afterEach(() => week.cleanup());

  const toSaturday = { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] };

  it("starts each change from the one before, day after day", async () => {
    await week.apply();
    week.on("tue");
    const make = async (change, expected) => {
      const proposal = await week.reconcile(change);
      assert.deepEqual(week.changes(), expected);
      assert.equal((await week.approve(proposal)).status, "applied");
    };
    await make(toSaturday, ["gym:thu → gym:sat"]);
    await make(golf("18 holes on Saturday", { addRounds: [{ day: "saturday", holes: 18 }] }), ["golf:sat"]);
    week.on("thu");
    week.todoist.complete(week.task("golf:thu").id);
    await make(golf("The round moved to Sunday", { moves: [{ from: "saturday", to: "sunday" }] }), ["golf:sat → golf:sun"]);
    await make({ skipDays: ["friday"] }, ["- golf:fri", "- mealPrep:fri", "- stretch:fri"]);
    await make({ moves: [{ activity: "gym", from: "saturday", to: "friday" }] }, ["gym:sat → gym:fri"]);
    assert.deepEqual(
      week.todoist.tasks.filter((task) => task.due.date >= "2026-10-29").map((task) => `${task.due.date} ${task.content}`).sort(),
      ["2026-10-30 Gym – Helkropp B, fredag", "2026-11-01 Golf — 18-hole round", "2026-11-01 Rörlighet – Söndag, 15 minuter"],
    );
  });

  it("doesn't bring back a change that failed, but makes it when asked again", async () => {
    await week.apply();
    week.on("wed");
    // Of a gym move and a skipped Friday, only the cooking's removal goes through.
    week.todoist.failing.add(week.task("gym:thu").id);
    const { deleteTask } = week.todoist;
    const kept = [week.task("stretch:fri").id, week.task("golf:fri").id];
    week.todoist.deleteTask = async (id) => {
      if (kept.includes(id)) throw new Error("Todoist API request failed: 500 Internal error");
      return deleteTask(id);
    };
    const partly = await week.approve(await week.reconcile({ ...toSaturday, skipDays: ["friday"] }));
    assert.equal(partly.status, "applied_with_errors");
    week.todoist.failing.clear();
    week.todoist.deleteTask = deleteTask;

    await week.reconcile({ targets: { stretch: 4 } });
    assert.deepEqual(week.changes(), ["+ stretch:sat"], "another change is only that change");
    await week.reconcile(toSaturday);
    assert.deepEqual(week.changes(), ["gym:thu → gym:sat"]);
    await week.reconcile({ skipDays: ["friday"] });
    assert.deepEqual(week.changes(), ["- golf:fri", "- stretch:fri"]);
  });

  it("keeps a dish whose replacement failed until the menu is changed again", async () => {
    await week.apply();
    week.on("mon");
    const salmon = week.task("mealPrep:fri");
    const proposal = await week.reconcile({ excludeIngredients: ["lax"] });
    assert.deepEqual(week.changes(), ["mealPrep:fri", "shopping:mon"]);
    week.todoist.failing.add(salmon.id);
    assert.equal((await week.approve(proposal)).status, "applied_with_errors");
    week.todoist.failing.clear();

    for (const change of [toSaturday, golf("Focus on putting", { focus: ["Putting"] }), { targets: { stretch: 4 } }]) {
      await week.reconcile(change);
      assert.ok(!week.changes().some((entry) => /mealPrep|shopping/.test(entry)), week.changes().join(", "));
    }
    await week.reconcile({ excludeIngredients: ["lax"] });
    assert.deepEqual(week.changes(), ["mealPrep:fri"]);
  });

  it("forgets a task the user removed once the plan has it on another day, or no longer has it", async () => {
    await week.apply();
    week.on("tue");
    week.todoist.remove(week.task("gym:thu").id);
    week.todoist.remove(week.task("mealPrep:fri").id);
    await week.approve(await week.reconcile({ moves: [...toSaturday.moves, { activity: "mealPrep", from: "friday", to: "sunday" }] }));
    // The grocery list says which day each dish is for, and Tuesday's cooking still waits for it.
    assert.deepEqual(week.changes(), ["+ gym:sat", "+ mealPrep:sun", "shopping:mon → shopping:tue"]);
    const next = await week.reconcile(golf("Competition on Sunday", { addRounds: [{ day: "sunday", competition: true }] }));
    assert.deepEqual(week.changes(), ["+ golf:sun"]);
    assert.doesNotMatch(next.telegramText, /removed from Todoist/, "nothing is said about tasks that were replaced");
    // One the plan still wants stays removed, and that is still said.
    week.todoist.remove(week.task("stretch:fri").id);
    for (const change of [{ targets: { gym: 3 } }, { addShopping: ["Kaffe"] }]) {
      const proposal = await week.reconcile(change);
      assert.match(proposal.telegramText, /\n• Fri 30 Oct — Rörlighet – Fredag, 15 minuter: removed from Todoist, so not added back\n/);
      await week.approve(proposal);
    }
  });

  it("finds a dish for what is left when only one can still be cooked, and cooks none twice", async () => {
    await week.apply();
    week.on("wed");
    // Tuesday's chicken is cooked; only the turkey is left for Friday.
    await week.approve(await week.reconcile({ excludeIngredients: ["lax", "kyckling", "nötfärs"] }));
    assert.deepEqual(week.changes(), ["+ shopping:thu", "mealPrep:fri"]);
    assert.match(week.task("mealPrep:fri").content, /[Kk]alkon/);
    week.on("sat");
    const again = await week.reconcile({ addMeals: ["turkey-pasta"] });
    assert.equal(again.status, "unchanged", week.changes().join(", "));
  });

  it("loses track of neither task when only one of two could trade places", async () => {
    await week.apply();
    week.on("wed");
    const [thursday, saturday] = [week.task("golf:thu").id, week.task("golf:sat").id];
    const proposal = await week.reconcile(golf("Move Thursday's practice to Saturday", { moves: [{ from: "thursday", to: "saturday" }] }));
    week.todoist.failing.add(thursday);
    const partly = await week.approve(proposal);
    assert.equal(partly.status, "applied_with_errors");
    week.todoist.failing.clear();
    const golfOn = (date) => week.todoist.tasks.filter((task) => task.due.date === date && /^Golf/.test(task.content)).map((task) => task.id).sort();
    assert.deepEqual([golfOn("2026-10-29"), golfOn("2026-10-31")], [[thursday, saturday].sort(), []]);

    // Nothing is repaired unasked, and both are still the plan's: the one that is on Saturday's place can go back there.
    await week.reconcile({ targets: { stretch: 4 } });
    assert.deepEqual(week.changes(), ["+ stretch:sat"]);
    await week.approve(await week.reconcile(golf("Move Thursday's practice to Saturday", { moves: [{ from: "thursday", to: "saturday" }] })));
    assert.deepEqual([golfOn("2026-10-29"), golfOn("2026-10-31")], [[thursday], [saturday]]);
    assert.deepEqual(Object.values(week.plan().reconciliations.at(-1).expected).filter((entry) => [thursday, saturday].includes(entry.taskId)).map((entry) => entry.owned), [true, true]);
  });

  it("doesn't add a task whose creation failed at the apply, unless the change names its day", async () => {
    week.todoist.failing.add("Gym – Helkropp B, torsdag");
    await week.apply();
    week.todoist.failing.clear();
    assert.equal(week.plan().status, "applied_with_errors");
    week.on("wed");
    await week.reconcile({ targets: { stretch: 4 } });
    assert.deepEqual(week.changes(), ["+ stretch:sat"]);
    await week.reconcile({ activityDays: { gym: ["thursday"] } });
    assert.deepEqual(week.changes(), ["+ gym:thu"]);
    await week.reconcile(toSaturday);
    assert.deepEqual(week.changes(), ["+ gym:sat"]);
  });

  it("starts from a change stored before the plan it left was kept with it", async () => {
    await week.apply();
    week.on("tue");
    await week.approve(await week.reconcile(golf("18 holes on Saturday", { addRounds: [{ day: "saturday", holes: 18 }] })));
    await week.store.mutatePlan(week.plan().planId, async (document) => ({
      ...document,
      reconciliations: document.reconciliations.map(({ targetPlan, ...record }) => record),
    }));
    week.on("thu");
    await week.reconcile(toSaturday);
    assert.deepEqual(week.changes(), ["gym:thu → gym:sat"]);
    await week.reconcile(golf("The round moved to Sunday", { moves: [{ from: "saturday", to: "sunday" }] }));
    assert.deepEqual(week.changes(), ["golf:sat → golf:sun"]);
  });

  it("works the same in a week that crosses the year", async () => {
    await week.apply({ saturday: "2026-12-26" });
    assert.equal(week.plan().weekStart, "2026-12-28");
    week.on("wed");
    await week.approve(await week.reconcile(toSaturday));
    assert.deepEqual(week.changes(), ["gym:thu → gym:sat"]);
    assert.deepEqual(
      week.todoist.tasks.filter((task) => task.content.startsWith("Gym")).map((task) => `${task.content}@${task.due.date}`),
      ["Gym – Helkropp A, måndag@2026-12-28", "Gym – Helkropp B, lördag@2027-01-02"],
    );
  });
});
