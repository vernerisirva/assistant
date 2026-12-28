// Mobility that goes with the gym: once the user says so for good, the next plan has it on every gym day and on no other,
// and a gym session takes its mobility along. Whole weeks on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DAYS, createWeek } from "./fixtures/applied-week.mjs";

const RULE = { replyText: "From now on, gym four times a week and mobility only on the gym days", gym: 4, stretch: "gym-days" };
/** What the Saturday job makes of older memories. */
const FROM_MEMORY = { targets: { gym: 4, stretch: 6 }, preferences: { stretch: { preferredDays: ["tuesday", "wednesday", "friday"], avoidDays: ["monday"] } } };
const move = (activity, from, to) => ({ moves: [{ activity, from, to }] });
const skip = (activity, day) => ({ skip: [{ activity, day }] });
const add = (activity, day) => ({ add: [{ activity, day }] });

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

/** "gym mon tue | mobility mon tue", of a list of `activity:day`. */
const both = (list) => ["gym", "stretch"].map((activity) => [activity === "gym" ? "gym" : "mobility", ...DAYS.filter((day) => list.includes(`${activity}:${day}`))].join(" ")).join(" | ");
const planned = () => both(week.planned());
const inTodoist = () => both(week.inTodoist());
const latest = () => week.plan().versions.at(-1);
const changesLine = (shown) => shown.telegramText.match(/^(?:Changes|Your change): (.*)$/m)?.[1];
const thisPlanOnly = (shown) => shown.telegramText.match(/^For this plan only: .*$/m)?.[0];
const NORMAL = "gym mon tue thu sun | mobility mon tue thu sun";

/** The rule as it was before this one: six sessions, never on Mondays. */
const sixWithoutMondays = () => week.apply({ saturday: "2026-12-26", revise: { usual: { replyText: "From now on, gym four times a week and stretching six times. From now on no stretching on Mondays.", gym: 4, stretch: 6, daysOff: { stretch: ["monday"] } } } });
/** A plan with the rule, shown and waiting. */
async function pending() {
  await week.propose({ usual: RULE }, { saturday: "2027-01-02", input: FROM_MEMORY });
  assert.equal(planned(), NORMAL);
}
/** The same week, applied, on its Monday morning. */
async function applied() {
  await week.apply({ saturday: "2027-01-02", input: FROM_MEMORY, revise: { usual: RULE } });
  week.on("mon");
  assert.equal(inTodoist(), NORMAL);
}

describe("mobility on the gym days, said for good", () => {
  it("leaves the applied week as it is, and the next plan follows it instead of what was before", async () => {
    await sixWithoutMondays();
    week.on("mon");
    const kept = () => JSON.stringify([week.todoist.tasks, week.todoist.calls, week.plan().versions.map(({ plan, digest }) => [plan, digest]), week.plan().apply]);
    const before = kept();
    assert.equal(inTodoist(), "gym mon tue thu sun | mobility tue wed thu fri sat sun");

    const saved = await week.reconcile({ usual: { replyText: "Change my permanent mobility preference. Mobility must follow gym scheduling.", stretch: "gym-days" } });
    assert.equal(saved.status, "saved");
    assert.match(saved.telegramText, /^Saved: stretching on the gym days from now on, starting with the next plan\. The tasks for 28 Dec–3 Jan stay as they are;/);
    assert.equal(kept(), before);
    assert.match((await week.run(["guide"])).text, /\nTheir usual week, unless they say otherwise: gym 4, stretching on the gym days, meal prep 2\.\n/);

    await week.apply({ saturday: "2027-01-02", input: FROM_MEMORY });
    assert.equal(planned(), NORMAL, "on Mondays too");
    assert.equal(inTodoist(), NORMAL);
    assert.match(week.sent.at(-1), /\nGym 4 · Stretch 4 · Meal prep 2\nMon — Gym \(Helkropp A1\) · Stretch \(Baksida lår och axlar\)\n/);
    // And the one after it, and every later one.
    await week.apply({ saturday: "2027-01-09", input: FROM_MEMORY });
    assert.equal(planned(), NORMAL);
  });

  /** What the assistant reads about it, and the words it is told to know. */
  const guide = readFileSync("agents/personal/guides/weekly-plan.md", "utf8").split("\n").find((line) => line.includes('"stretch":"gym-days"'));
  const inGuide = ["Mobility only on gym days from now on", "Rörlighet bara på gymdagarna framöver", "Venyttelyä vain salipäivinä jatkossa"];

  it("is in the guide, with changes the planner takes as they stand there", async () => {
    for (const words of inGuide) assert.ok(guide.includes(`\`${words}\``), words);
    assert.match(guide, /Gym that moves, goes or is added takes its stretching along, so send only the gym\./);
    const [lasting, once] = [...guide.matchAll(/`(\{.+?\})`/g)].map(([, json]) => JSON.parse(json));
    assert.equal(changesLine(await week.propose(once)), "Stretching on the gym days");
    await week.cancel();
    assert.equal(changesLine(await week.propose(lasting)), "Stretching on the gym days from now on");
    const beside = JSON.parse(`{${guide.match(/`("add":\[.+?\])`/)[1]}}`);
    await week.revise(week.plan().currentVersion, { ...move("gym", "thursday", "saturday"), ...beside });
    assert.equal(planned(), "gym mon sat | mobility mon thu");
  });

  for (const replyText of [
    ...inGuide,
    "From now on, mobility only on gym days",
    "Always put my stretching on the days I go to the gym",
    "Från och med nu vill jag bara ha rörlighet på gymdagarna",
    "Tästä lähtien venyttelyä vain salipäivinä",
  ]) {
    it(`holds in a plan that waits and in the next one: ${replyText}`, async () => {
      const shown = await week.propose({ usual: { replyText, stretch: "gym-days" } });
      assert.equal(changesLine(shown), "Stretching on the gym days from now on");
      assert.equal(thisPlanOnly(shown), undefined);
      assert.equal(planned(), "gym mon thu | mobility mon thu");
      await week.apply({ saturday: "2026-10-31" });
      assert.equal(planned(), "gym mon thu | mobility mon thu");
    });
  }

  it("is for one week when their words say no more, and says how to make it last", async () => {
    const usual = { replyText: "Put my stretching on the gym days", stretch: "gym-days" };
    for (const change of [{ usual }, { targets: { stretch: "gym-days" } }]) {
      const shown = await week.propose(change);
      assert.equal(changesLine(shown), "Stretching on the gym days");
      assert.equal(thisPlanOnly(shown), "For this plan only: stretching on the gym days. Your usual stays stretch 3; say “from now on” to change it.");
      assert.equal(planned(), "gym mon thu | mobility mon thu");
      await week.cancel();
    }
    await week.apply({ saturday: "2026-10-31" });
    assert.equal(week.planned().filter((entry) => entry.startsWith("stretch")).length, 3);
  });

  it("isn't made up from words about only one of the two", async () => {
    for (const replyText of ["Stretching on Mondays from now on", "Gym on Mondays from now on"]) {
      await assert.rejects(week.propose({ usual: { replyText, stretch: "gym-days" } }), /don't put stretching on the gym days/);
      week.cleanup();
      week = createWeek();
    }
    await assert.rejects(week.propose({ usual: { replyText: "Gym on the days I stretch from now on", gym: "gym-days" } }), /gym/);
  });

  it("goes by the gym's new number, and ends with another number or with any day", async () => {
    await pending();
    const usual = () => {
      const { targets, daysOff, stretchOnGymDays } = latest().inputs.usual;
      return { ...targets, daysOff, stretchOnGymDays };
    };
    assert.deepEqual(usual(), { gym: 4, stretch: 4, mealPrep: 2, daysOff: undefined, stretchOnGymDays: true });
    const say = async (words) => week.revise(week.plan().currentVersion, { usual: words });
    await say({ replyText: "Gym three times a week from now on", gym: 3 });
    assert.deepEqual([usual(), planned()], [{ gym: 3, stretch: 3, mealPrep: 2, daysOff: undefined, stretchOnGymDays: true }, "gym mon tue thu | mobility mon tue thu"]);
    await say({ replyText: "Never stretching on Mondays", daysOff: { stretch: ["monday"] } });
    assert.deepEqual([usual(), planned()], [{ gym: 3, stretch: 3, mealPrep: 2, daysOff: { stretch: ["monday"] }, stretchOnGymDays: true }, "gym mon tue thu | mobility tue thu"]);
    await say({ replyText: "From now on stretching on the gym days, whatever day it is", stretch: "gym-days" });
    assert.deepEqual([usual(), planned()], [{ gym: 3, stretch: 3, mealPrep: 2, daysOff: undefined, stretchOnGymDays: true }, "gym mon tue thu | mobility mon tue thu"]);
    const more = await say({ replyText: "Stretching five times a week from now on", stretch: 5 });
    assert.equal(changesLine(more), "Stretch 3 → 5 from now on");
    assert.deepEqual(usual(), { gym: 3, stretch: 5, mealPrep: 2, daysOff: undefined, stretchOnGymDays: undefined });
    assert.equal(week.planned().filter((entry) => entry.startsWith("stretch")).length, 5);
    await say({ replyText: "From now on stretching on the gym days again", stretch: "gym-days" });
    assert.equal(planned(), "gym mon tue thu | mobility mon tue thu");
    await say({ replyText: "Stretching is fine on any day from now on", daysOff: { stretch: [] } });
    assert.equal(usual().stretchOnGymDays, undefined);
  });
});

describe("a week with mobility on the gym days", () => {
  for (const [gym, expected] of [
    [5, "gym mon tue thu fri sun | mobility mon tue thu fri sun"],
    [4, NORMAL],
    [3, "gym mon thu sun | mobility mon thu sun"],
    [2, "gym mon thu | mobility mon thu"],
    [1, "gym mon | mobility mon"],
    [0, "gym | mobility"],
  ]) {
    it(`has as many of both, on the same days: ${gym}`, async () => {
      await week.apply({ saturday: "2026-12-26", revise: { usual: RULE } });
      await week.apply({ saturday: "2027-01-02", input: { ...FROM_MEMORY, targets: { gym, stretch: 6 } } });
      assert.equal(planned(), expected);
      assert.equal(inTodoist(), expected);
      assert.equal(latest().plan.targets.stretch, gym);
    });
  }

  it("has it with the gym the user planned themself, and not twice where they have their own", async () => {
    await week.apply({ saturday: "2026-12-26", revise: { usual: RULE } });
    week.todoist.addOwn("Gym med Anna", "2027-01-06");
    week.todoist.addOwn("Rörlighet – mitt eget pass", "2027-01-04");
    await week.apply({ saturday: "2027-01-02", input: FROM_MEMORY });
    const gymDays = week.planned().filter((entry) => entry.startsWith("gym")).map((entry) => entry.slice(4));
    const mobility = week.planned().filter((entry) => entry.startsWith("stretch")).map((entry) => entry.slice(8));
    assert.equal(gymDays.length, 3, "their own session is one of the four");
    assert.deepEqual(new Set([...mobility, "mon"]), new Set([...gymDays, "wed"]));
    assert.ok(!mobility.includes("mon"));
    assert.equal(week.inTodoist().filter((entry) => entry === "stretch:mon").length, 1);
  });

  it("goes by the number and days they ask for when they want a plan in chat", async () => {
    await week.apply({ saturday: "2026-12-26", revise: { usual: RULE } });
    await week.ask({ targets: { gym: 2 } }, { saturday: "2027-01-02" });
    assert.equal(planned(), "gym mon thu | mobility mon thu");
    await week.cancel();
    await week.ask({ targets: { gym: 2, stretch: 5 } }, { saturday: "2027-01-02" });
    assert.equal(week.planned().filter((entry) => entry.startsWith("stretch")).length, 5);
  });

  it("can be asked for as the plan is made, by them or by the Saturday job, and is that week's alone", async () => {
    const shown = await week.ask({ targets: { gym: 3, stretch: "gym-days" }, preferences: { stretch: { avoidDays: ["monday"] } } }, { saturday: "2026-12-26" });
    assert.equal(planned(), "gym mon thu sun | mobility mon thu sun");
    assert.equal(latest().inputs.usual.stretchOnGymDays, undefined);
    await week.revise(1, { targets: { gym: 2 } });
    assert.equal(planned(), "gym mon thu | mobility mon thu");
    assert.equal(thisPlanOnly(await week.show()), "For this plan only: stretching on the gym days. Your usual stays stretch 3; say “from now on” to change it.");
    await week.cancel();
    assert.ok(shown.telegramText.includes("\nGym 3 · Stretch 3 · Meal prep 2\n"));

    await week.apply({ saturday: "2027-01-02", input: { targets: { stretch: "gym-days" } } });
    assert.equal(inTodoist(), "gym mon thu | mobility mon thu");
    await week.apply({ saturday: "2027-01-09" });
    assert.equal(week.planned().filter((entry) => entry.startsWith("stretch")).length, 3);
    // With the rule it says nothing new, and it is only for mobility.
    await week.apply({ saturday: "2027-01-16", revise: { usual: RULE } });
    await week.apply({ saturday: "2027-01-23", input: { targets: { gym: 4, stretch: "gym-days" } } });
    assert.equal(planned(), NORMAL);
    await assert.rejects(week.ask({ targets: { gym: "gym-days" } }, { saturday: "2027-01-30" }), /Target for gym must be an integer/);
  });

  it("leaves out a day they never want mobility on, also when it goes with the gym this week", async () => {
    const usual = { replyText: "Stretching five times a week from now on. From now on no stretching on Mondays", stretch: 5, daysOff: { stretch: ["monday"] } };
    await week.apply({ saturday: "2026-12-26", revise: { usual } });
    await week.ask({ targets: { stretch: "gym-days" } }, { saturday: "2027-01-02" });
    assert.equal(planned(), "gym mon thu | mobility thu");
    await week.cancel();
    await week.propose({ targets: { stretch: "gym-days" } }, { saturday: "2027-01-09" });
    assert.equal(planned(), "gym mon thu | mobility thu");
  });
});

const NO_SATURDAY = { dayLoads: { saturday: "unavailable" } };

describe("a plan that waits", () => {
  for (const [title, changes, expected, only] of [
    ["a gym session moves", [move("gym", "thursday", "saturday")], "gym mon tue sat sun | mobility mon tue sat sun"],
    ["two of them move", [{ moves: [...move("gym", "thursday", "friday").moves, ...move("gym", "tuesday", "thursday").moves] }], "gym mon thu fri sun | mobility mon thu fri sun"],
    ["one is skipped", [skip("gym", "thursday")], "gym mon tue sun | mobility mon tue sun"],
    ["there are fewer", [{ targets: { gym: 2 } }], "gym mon tue | mobility mon tue"],
    ["there is none", [{ targets: { gym: 0 } }], "gym | mobility"],
    ["one is added", [add("gym", "saturday")], "gym mon tue thu sat sun | mobility mon tue thu sat sun"],
    ["they name the gym days", [{ activityDays: { gym: ["monday", "wednesday", "friday"] } }], "gym mon wed fri | mobility mon wed fri"],
    ["a day is off", [{ skipDays: ["thursday"] }], "gym mon tue fri sun | mobility mon tue fri sun"],
    ["a day is off except for the gym", [{ skipDays: [{ day: "thursday", except: ["gym"] }] }], "gym mon tue thu sun | mobility mon tue sun"],
    ["it goes to a day they can't do otherwise", [NO_SATURDAY, move("gym", "thursday", "saturday")], "gym mon tue sat sun | mobility mon tue sat sun"],
    ["it goes there, and on to another day", [NO_SATURDAY, move("gym", "thursday", "saturday"), move("gym", "saturday", "friday")], "gym mon tue fri sun | mobility mon tue fri sun"],
    ["it goes there, and they skip the mobility", [NO_SATURDAY, move("gym", "thursday", "saturday"), skip("stretch", "saturday")], "gym mon tue sat sun | mobility mon tue sun"],
    ["one is added on a day that was off", [{ skipDays: ["saturday"] }, add("gym", "saturday")], "gym mon tue thu sat sun | mobility mon tue thu sat sun"],
    ["they name such a day for the gym", [{ skipDays: ["wednesday"] }, { activityDays: { gym: ["monday", "wednesday"] } }], "gym mon wed | mobility mon wed"],
    ["only the gym stays on a day that goes", [{ ...NO_SATURDAY, ...move("gym", "thursday", "saturday") }], "gym mon tue sat sun | mobility mon tue sun"],
    ["only the gym stays there, and they want mobility on the gym days again", [{ ...NO_SATURDAY, ...move("gym", "thursday", "saturday") }, { targets: { stretch: "gym-days" } }], "gym mon tue sat sun | mobility mon tue sat sun"],
    ["they skip one day's mobility", [skip("stretch", "thursday")], "gym mon tue thu sun | mobility mon tue sun"],
    ["they skip it, and its gym moves", [skip("stretch", "thursday"), move("gym", "thursday", "saturday")], "gym mon tue sat sun | mobility mon tue sun"],
    ["mobility goes to a day of its own, and its gym to another", [move("stretch", "thursday", "friday"), move("gym", "thursday", "saturday")], "gym mon tue sat sun | mobility mon tue fri sun"],
    ["the gym moves and its mobility stays", [{ ...move("gym", "thursday", "saturday"), ...add("stretch", "thursday") }], "gym mon tue sat sun | mobility mon tue thu sun"],
    ["they want mobility on one more day", [add("stretch", "wednesday")], "gym mon tue thu sun | mobility mon tue wed thu sun"],
    ["that day stays when there is less gym", [add("stretch", "wednesday"), { targets: { gym: 2 } }], "gym mon tue | mobility mon tue wed"],
    ["they want another number", [{ targets: { stretch: 2 } }], "gym mon tue thu sun | mobility mon tue", /^For this plan only: stretch 2\. Your usual stays stretching on the gym days; say/],
    ["the number is the gym's", [{ targets: { gym: 3, stretch: 3 } }], "gym mon tue thu | mobility mon tue thu", /^For this plan only: gym 3\. Your usual stays gym 4; say/],
    ["they want none", [{ targets: { stretch: 0 } }], "gym mon tue thu sun | mobility", /^For this plan only: stretch 0\./],
    ["another number, then the gym days again", [{ targets: { stretch: 2 } }, { targets: { stretch: "gym-days" } }], NORMAL],
    ["a round is added", [{ golf: { replyText: "18 holes on Friday", rounds: [{ day: "friday", holes: 18 }] } }], NORMAL],
  ]) {
    it(`keeps mobility with the gym when ${title}`, async () => {
      await pending();
      let shown;
      for (const change of changes) shown = await week.revise(week.plan().currentVersion, change);
      assert.equal(planned(), expected);
      assert.equal(latest().plan.targets.stretch, expected.split("mobility")[1].trim().split(" ").filter(Boolean).length);
      if (only) assert.match(thisPlanOnly(shown), only);
    });
  }

  it("is created as shown, and says nothing about the week after", async () => {
    await pending();
    for (const change of [move("gym", "thursday", "saturday"), skip("stretch", "monday"), { targets: { gym: 3 } }]) await week.revise(week.plan().currentVersion, change);
    const shown = planned();
    await week.accept("OK", week.plan().currentVersion);
    assert.equal(inTodoist(), shown);
    await week.apply({ saturday: "2027-01-09", input: FROM_MEMORY });
    assert.equal(planned(), NORMAL);
  });

  it("gives each session the mobility that suits it, also on another day", async () => {
    await week.apply({ saturday: "2026-12-26", revise: { usual: RULE } });
    await week.propose(move("gym", "thursday", "saturday"), { saturday: "2027-01-02", input: FROM_MEMORY });
    const on = (activity, day) => latest().plan.operations.find((operation) => operation.opId === `${activity}:${week.dates()[DAYS.indexOf(day)]}`)?.payload;
    const pairs = Object.fromEntries(["mon", "tue", "sat", "sun"].map((day) => [on("gym", day).content, on("stretch", day).description.split(" · ")[0]]));
    assert.deepEqual(pairs, {
      "Gym – Helkropp A1": "Baksida lår och axlar",
      "Gym – Helkropp B1": "Höfter och bröstrygg",
      "Gym – Helkropp A2": "Höftrotation och vrister",
      "Gym – Helkropp B2": "Rygg och sidor",
    });
    assert.equal(on("stretch", "sat").content, "Rörlighet – Lördag, 15 minuter");
    assert.match(on("stretch", "sat").description, /^Höftrotation och vrister · 15 minuter\nGärna direkt efter gympasset, annars senare samma dag\n\n1\. /);
    // On a day without gym, it says nothing of it.
    await week.revise(week.plan().currentVersion, add("stretch", "wednesday"));
    assert.doesNotMatch(on("stretch", "wed").description, /gympasset/);
  });
});

describe("an applied plan", () => {
  const byHand = {
    done: (opId) => () => week.todoist.complete(week.task(opId).id),
    removed: (opId) => () => week.todoist.remove(week.task(opId).id),
    edited: (opId) => () => week.todoist.edit(week.task(opId).id, { description: "Mitt eget upplägg" }),
    moved: (opId, day) => () => week.move(opId, day),
    own: (title, day) => () => week.todoist.addOwn(title, week.dates()[DAYS.indexOf(day)]),
  };
  const THU_TO_SAT = move("gym", "thursday", "saturday");
  const REPLAN = { replan: "Re-plan the rest of the week" };
  for (const [title, steps, changes, expected] of [
    ["a gym session moves", [THU_TO_SAT], ["gym:thu → gym:sat", "stretch:thu → stretch:sat"], "gym mon tue sat sun | mobility mon tue sat sun"],
    ["it moves back", [THU_TO_SAT, move("gym", "saturday", "thursday")], ["gym:sat → gym:thu", "stretch:sat → stretch:thu"], NORMAL],
    ["one goes where another was", [{ moves: [...move("gym", "thursday", "friday").moves, ...move("gym", "tuesday", "thursday").moves] }], ["gym:thu → gym:fri", "gym:tue → gym:thu", "stretch:thu → stretch:fri", "stretch:tue → stretch:thu"], "gym mon thu fri sun | mobility mon thu fri sun"],
    ["they name the gym days", [{ activityDays: { gym: ["monday", "wednesday", "friday"] } }], ["- gym:sun", "- stretch:sun", "gym:thu → gym:fri", "gym:tue → gym:wed", "stretch:thu → stretch:fri", "stretch:tue → stretch:wed"], "gym mon wed fri | mobility mon wed fri"],
    ["one is skipped", [skip("gym", "thursday")], ["- gym:thu", "- stretch:thu"], "gym mon tue sun | mobility mon tue sun"],
    ["one is skipped and wanted after all", [skip("gym", "thursday"), add("gym", "thursday")], ["+ gym:thu", "+ stretch:thu"], NORMAL],
    ["there are fewer", [{ targets: { gym: 2 } }], ["- gym:sun", "- gym:thu", "- stretch:sun", "- stretch:thu"], "gym mon tue | mobility mon tue"],
    ["there is none", [{ targets: { gym: 0 } }], ["- gym:mon", "- gym:sun", "- gym:thu", "- gym:tue", "- stretch:mon", "- stretch:sun", "- stretch:thu", "- stretch:tue"], "gym | mobility"],
    ["one is added", [add("gym", "saturday")], ["+ gym:sat", "+ stretch:sat"], "gym mon tue thu sat sun | mobility mon tue thu sat sun"],
    ["it goes to a day they can't do otherwise", [NO_SATURDAY, THU_TO_SAT], ["gym:thu → gym:sat", "stretch:thu → stretch:sat"], "gym mon tue sat sun | mobility mon tue sat sun"],
    ["it goes there and back", [NO_SATURDAY, THU_TO_SAT, move("gym", "saturday", "thursday")], ["gym:sat → gym:thu", "stretch:sat → stretch:thu"], NORMAL],
    ["one is added on such a day", [NO_SATURDAY, add("gym", "saturday")], ["+ gym:sat", "+ stretch:sat"], "gym mon tue thu sat sun | mobility mon tue thu sat sun"],
    ["only its mobility is skipped, and then it moves", [skip("stretch", "thursday"), THU_TO_SAT], ["gym:thu → gym:sat"], "gym mon tue sat sun | mobility mon tue sun"],
    ["its mobility has a day of its own", [move("stretch", "thursday", "friday"), THU_TO_SAT], ["gym:thu → gym:sat"], "gym mon tue sat sun | mobility mon tue fri sun"],
    ["both move, to different days", [{ moves: [...THU_TO_SAT.moves, ...move("stretch", "thursday", "friday").moves] }], ["gym:thu → gym:sat", "stretch:thu → stretch:fri"], "gym mon tue sat sun | mobility mon tue fri sun"],
    // What stays without its gym no longer says that it comes after it.
    ["it moves and its mobility stays", [{ ...THU_TO_SAT, ...add("stretch", "thursday") }], ["gym:thu → gym:sat", "stretch:thu"], "gym mon tue sat sun | mobility mon tue thu sun"],
    ["it moves, its mobility stays, and the rest is planned again", [{ ...THU_TO_SAT, ...add("stretch", "thursday"), ...REPLAN }], ["gym:thu → gym:sat", "gym:tue → gym:wed", "mealPrep:sat → mealPrep:fri", "mealPrep:wed → mealPrep:tue", "shopping:tue → shopping:mon", "stretch:thu", "stretch:tue → stretch:wed"], "gym mon wed sat sun | mobility mon wed thu sun"],
    ["there are fewer, and the rest is planned again", [{ targets: { gym: 2 }, ...REPLAN }], ["- gym:sun", "- gym:tue", "- stretch:sun", "- stretch:tue"], "gym mon thu | mobility mon thu"],
    ["they want more mobility this week", [{ targets: { stretch: 6 } }, THU_TO_SAT], ["gym:thu → gym:sat", "stretch:thu"], "gym mon tue sat sun | mobility mon tue wed thu fri sun"],
    // What the user did in Todoist is left as it is.
    ["its mobility is done", [byHand.done("stretch:thu"), THU_TO_SAT], ["gym:thu → gym:sat"], "gym mon tue sat sun | mobility mon tue sun"],
    ["its mobility was removed", [byHand.removed("stretch:thu"), THU_TO_SAT], ["gym:thu → gym:sat"], "gym mon tue sat sun | mobility mon tue sun"],
    ["its mobility was edited", [byHand.edited("stretch:thu"), THU_TO_SAT], ["gym:thu → gym:sat"], "gym mon tue sat sun | mobility mon tue thu sun"],
    ["its mobility was moved", [byHand.moved("stretch:thu", "fri"), THU_TO_SAT], ["gym:thu → gym:sat"], "gym mon tue sat sun | mobility mon tue fri sun"],
    ["it is skipped, and its mobility was edited", [byHand.edited("stretch:thu"), skip("gym", "thursday")], ["- gym:thu"], "gym mon tue sun | mobility mon tue thu sun"],
    ["the session itself was edited, so it can't move", [byHand.edited("gym:thu"), THU_TO_SAT], [], NORMAL],
    ["the session itself is done", [byHand.done("gym:thu"), skip("gym", "thursday")], [], "gym mon tue sun | mobility mon tue thu sun"],
    ["the session itself was edited, so it stays", [byHand.edited("gym:thu"), skip("gym", "thursday")], [], NORMAL],
    ["the session itself is done, and the whole day goes", [byHand.done("gym:thu"), { skipDays: ["thursday"] }], ["- golf:thu", "- stretch:thu"], "gym mon tue sun | mobility mon tue sun"],
    ["the new day has their own mobility", [byHand.own("Rörlighet – mitt pass", "sat"), THU_TO_SAT], ["- stretch:thu", "gym:thu → gym:sat"], "gym mon tue sat sun | mobility mon tue sat sun"],
    ["the new day has their own mobility, and another session comes", [byHand.own("Rörlighet – mitt pass", "sat"), { moves: [...THU_TO_SAT.moves, ...move("gym", "tuesday", "thursday").moves] }], ["- stretch:tue", "gym:thu → gym:sat", "gym:tue → gym:thu"], "gym mon thu sat sun | mobility mon thu sat sun"],
    ["the new day has their own gym session", [byHand.own("Gym med Anna", "sat"), THU_TO_SAT], [], "gym mon tue thu sat sun | mobility mon tue thu sun"],
    ["the session itself was removed, and is skipped", [byHand.removed("gym:thu"), skip("gym", "thursday")], ["- stretch:thu"], "gym mon tue sun | mobility mon tue sun"],
    ["the session itself was removed, and is wanted on another day", [byHand.removed("gym:thu"), THU_TO_SAT], ["+ gym:sat", "stretch:thu → stretch:sat"], "gym mon tue sat sun | mobility mon tue sat sun"],
    ["the session itself was moved, and is skipped", [byHand.moved("gym:thu", "sat"), skip("gym", "thursday")], [], "gym mon tue sat sun | mobility mon tue thu sun"],
    ["it couldn't move, and is skipped instead", [byHand.own("Gym med Anna", "sat"), THU_TO_SAT, skip("gym", "thursday")], ["- gym:thu", "- stretch:thu"], "gym mon tue sat sun | mobility mon tue sun"],
  ]) {
    it(`takes mobility along only as far as it goes: ${title}`, async () => {
      await applied();
      const theirs = () => week.todoist.tasks.filter((task) => task.description === "Mitt eget upplägg" || /mitt pass|med Anna/.test(task.content)).map((task) => JSON.stringify(task));
      for (const [index, step] of steps.entries()) {
        if (typeof step === "function") {
          step();
          continue;
        }
        const [before, own] = [week.inTodoist(), theirs()];
        const proposal = await week.reconcile(step);
        // Nothing changes in Todoist before the user approves it.
        assert.deepEqual(week.inTodoist(), before);
        if (index === steps.length - 1) assert.deepEqual(proposal.status === "proposed" ? week.changes() : [], changes);
        if (proposal.status === "proposed") assert.equal((await week.approve(proposal)).status, "applied");
        assert.deepEqual(theirs(), own, "their own tasks are untouched");
      }
      assert.equal(inTodoist(), expected);
      const titles = week.todoist.tasks.map((task) => `${task.due.date} ${task.content}`);
      assert.equal(new Set(titles).size, titles.length, "nothing twice");
    });
  }

  it("no longer says that mobility comes after the gym once it stays without it", async () => {
    await applied();
    const afterGym = () => DAYS.filter((day) => week.task(`stretch:${day}`)?.description.includes("Gärna direkt efter gympasset"));
    assert.deepEqual(afterGym(), ["mon", "tue", "thu", "sun"]);
    const own = structuredClone(week.task("stretch:tue"));
    const proposal = await week.reconcile({ skip: [{ activity: "gym", day: "tuesday" }], ...THU_TO_SAT, add: ["tuesday", "thursday"].map((day) => ({ activity: "stretch", day })) });
    assert.match(proposal.telegramText, /\n• Thu 7 Jan — Rörlighet – Torsdag, 15 minuter \(details\), without “Gärna direkt efter gympasset, annars senare samma dag”\n/);
    await week.approve(proposal);
    assert.deepEqual(afterGym(), ["mon", "sun"]);
    assert.equal(week.task("stretch:tue").description, own.description.replace("\nGärna direkt efter gympasset, annars senare samma dag", ""), "and nothing else changes in it");
  });

  it("keeps its routine then, also when a week made now would have another one that day", async () => {
    await applied();
    const own = structuredClone(week.task("stretch:sun"));
    await week.approve(await week.reconcile({ targets: { gym: 2, stretch: 3 }, add: [{ activity: "stretch", day: "sunday" }] }));
    assert.equal(inTodoist(), "gym mon tue | mobility mon tue sun");
    assert.equal(week.task("stretch:sun").description, own.description.replace("\nGärna direkt efter gympasset, annars senare samma dag", ""));
  });


  it("keeps the tasks as they are after a No", async () => {
    await applied();
    const before = JSON.stringify(week.todoist.tasks);
    const proposal = await week.reconcile(THU_TO_SAT);
    assert.match(proposal.telegramText, /\n• Sat 9 Jan — Gym – Helkropp A2 \(date, from Thu\)\n• Sat 9 Jan — Rörlighet – Torsdag, 15 minuter → Rörlighet – Lördag, 15 minuter \(title, date, from Thu\)\n/);
    await week.approve(proposal, "No");
    assert.equal(JSON.stringify(week.todoist.tasks), before);
  });

  it("brings a missed session's mobility along, and plans the rest of the week again with both", async () => {
    await applied();
    week.on("wed");
    for (const opId of ["gym:tue", "stretch:tue"]) byHand.done(opId)();
    await week.approve(await week.reconcile(move("gym", "monday", "friday")));
    assert.equal(inTodoist(), "gym thu fri sun | mobility thu fri sun");

    const again = await week.reconcile({ dayLoads: { friday: "unavailable" }, replan: "I can't do Friday, re-plan the rest of the week" });
    await week.approve(again);
    const [gymDays, mobility] = inTodoist().split(" | ").map((part) => part.split(" ").slice(1));
    assert.deepEqual(mobility, gymDays);
    assert.ok(gymDays.length === 3 && !gymDays.includes("fri"), String(gymDays));
  });

  it("leaves a plan from before the rule alone: its mobility has days of its own", async () => {
    await sixWithoutMondays();
    week.on("mon");
    await week.reconcile({ usual: { replyText: "Mobility only on my gym days from now on", stretch: "gym-days" } });
    const proposal = await week.reconcile(skip("gym", "thursday"));
    assert.deepEqual(week.changes(), ["- gym:thu"]);
    await week.approve(proposal);
    assert.equal(inTodoist(), "gym mon tue sun | mobility tue wed thu fri sat sun");
    // Unless they want it for this week too.
    const now = await week.reconcile({ targets: { stretch: "gym-days" } });
    assert.equal(changesLine(now), "Stretching on the gym days");
    await week.approve(now);
    assert.equal(inTodoist(), "gym mon tue sun | mobility mon tue sun");
  });
});
