// Skipping a whole day, skipping one session and moving one are three different requests, and each changes exactly its own
// part of the week, golf included. Here the plan waits for its review; weekly-plan-skip-applied.test.mjs has the same for
// one whose tasks exist. Everything runs on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyGolfChanges, emptyGolfInputs } from "../scripts/lib/golf-week.mjs";
import { resolvePlanDay } from "../scripts/lib/weekly-plan-dates.mjs";
import { DAYS, createWeek } from "./fixtures/applied-week.mjs";

const NO_GOLF = new Set(["rest", "off"]);
const DAY_NAMES = { mon: "monday", tue: "tuesday", wed: "wednesday", thu: "thursday", fri: "friday", sat: "saturday", sun: "sunday" };
const golf = (replyText, change) => ({ golf: { replyText, ...change } });
const ROUND_ON_FRIDAY = golf("18 holes on Friday", { rounds: [{ day: "friday", holes: 18 }] });

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const latest = () => week.plan().versions.at(-1);
const dayOf = (date) => DAYS[week.dates().indexOf(date)];
/** The days each activity is on in the plan that waits: { gym: "mon thu", … }, a round or lesson with a mark. */
function days() {
  const { plan } = latest();
  const marks = { round: "(round)", competition: "(competition)", lesson: "(lesson)" };
  const on = (activity) => plan.placements.filter((entry) => entry.activity === activity).map((entry) => dayOf(entry.date)).join(" ");
  return {
    golf: plan.golf.days.filter((day) => !NO_GOLF.has(day.role)).map((day) => dayOf(day.date) + (marks[day.role] ?? "")).join(" "),
    gym: on("gym"),
    stretch: on("stretch"),
    mealPrep: on("mealPrep"),
  };
}
const changesLine = (shown) => shown.telegramText.match(/^Changes: (.*)$/m)?.[1];
/** Says each thing in turn about the plan that waits, and returns the last reply. */
async function say(...turns) {
  let shown = await week.propose(turns[0]);
  for (const turn of turns.slice(1)) shown = await week.revise(shown.version, turn);
  return shown;
}
const DEFAULT = { golf: "mon tue wed thu fri sat", gym: "mon thu", stretch: "wed fri sun", mealPrep: "tue fri" };

describe("a plan that waits: skipping a day, skipping one session and moving one", () => {
  it("starts from the default week", async () => {
    await week.propose({ note: "x", skip: [{ activity: "gym", day: "saturday" }] });
    assert.deepEqual(days(), DEFAULT);
  });

  for (const [title, change, line, expected] of [
    ["skips Thursday's gym and nothing else", { skip: [{ activity: "gym", day: "thursday" }] }, "Gym Thu skipped", { ...DEFAULT, gym: "mon" }],
    ["skips Friday's stretching", { skip: [{ activity: "stretch", day: "friday" }] }, "Stretch Fri skipped", { ...DEFAULT, stretch: "wed sun" }],
    ["skips Friday's cooking", { skip: [{ activity: "mealPrep", day: "friday" }] }, "Meal prep Fri skipped", { ...DEFAULT, mealPrep: "tue" }],
    ["skips Friday's golf, and gives it to no other day", golf("Skip Friday's golf", { skip: ["friday"] }), "Golf: Fri skipped", { ...DEFAULT, golf: "mon tue wed thu sat" }],
    ["skips two sessions of one day", { skip: [{ activity: "stretch", day: "friday" }, { activity: "mealPrep", day: "friday" }] }, "Stretch Fri skipped · Meal prep Fri skipped", { ...DEFAULT, stretch: "wed sun", mealPrep: "tue" }],
    ["skips every session of one activity it names", { skip: [{ activity: "gym", day: "monday" }, { activity: "gym", day: "thursday" }] }, "Gym Mon skipped · Gym Thu skipped", { ...DEFAULT, gym: "" }],
    ["moves Thursday's gym", { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }, "Gym Thu → Sat", { ...DEFAULT, gym: "mon sat" }],
    ["adds one session", { add: [{ activity: "stretch", day: "tuesday" }] }, "Stretch Tue added", { ...DEFAULT, stretch: "tue wed fri sun" }],
    ["clears the whole Friday, golf included, and plans around it", { skipDays: ["friday"] }, "Nothing planned on Fri", { golf: "mon tue wed thu sat sun", gym: "mon thu", stretch: "mon wed sun", mealPrep: "tue sat" }],
    ["does the same for a day they can't", { dayLoads: { friday: "unavailable" } }, "Fri: unavailable", { golf: "mon tue wed thu sat sun", gym: "mon thu", stretch: "mon wed sun", mealPrep: "tue sat" }],
    ["clears Friday but for its stretching", { skipDays: [{ day: "friday", except: ["stretch"] }] }, "Nothing planned on Fri except stretch", { golf: "mon tue wed thu sat sun", gym: "mon thu", stretch: "wed fri sun", mealPrep: "tue sat" }],
    ["clears Friday but for its golf", { skipDays: [{ day: "friday", except: ["golf"] }] }, "Nothing planned on Fri except golf", { golf: "mon tue wed thu fri sat", gym: "mon thu", stretch: "mon wed sun", mealPrep: "tue sat" }],
    ["clears Friday and puts gym there", { skipDays: ["friday"], add: [{ activity: "gym", day: "friday" }] }, "Gym Fri added · Nothing planned on Fri except gym", { golf: "mon tue wed thu sat sun", gym: "mon thu fri", stretch: "mon wed sun", mealPrep: "tue sat" }],
    ["clears Thursday and moves its gym", { skipDays: ["thursday"], moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }, "Gym Thu → Sat · Nothing planned on Thu", { golf: "mon tue wed fri sat sun", gym: "mon sat", stretch: "wed fri sun", mealPrep: "tue fri" }],
  ]) {
    it(title, async () => {
      assert.equal(changesLine(await say(change)), line);
      assert.deepEqual(days(), expected);
    });
  }

  it("keeps a trip free of everything, not just of golf", async () => {
    // "Ei venyttelyä ensi viikolla, olen matkoilla keskiviikosta perjantaihin."
    await say({ targets: { stretch: 0 }, skipDays: ["wednesday", "thursday", "friday"] });
    assert.deepEqual(days(), { golf: "mon tue sat sun", gym: "mon sat", stretch: "", mealPrep: "tue sun" });
    assert.deepEqual(latest().plan.operations.filter((operation) => ["wed", "thu", "fri"].includes(dayOf(operation.date))), []);
  });

  it("creates exactly what is left", async () => {
    await say({ skip: [{ activity: "gym", day: "thursday" }, { activity: "mealPrep", day: "friday" }] }, golf("Skip Friday's golf", { skip: ["friday"] }));
    assert.equal((await week.accept("OK", 3)).status, "applied");
    const made = week.todoist.tasks.map((task) => `${dayOf(task.due.date)} ${/^Gym|^Golf|^Rörlighet|^Matlagning|^Handla|^Inköp/.exec(task.content)?.[0] ?? task.content}`);
    assert.deepEqual(made.filter((entry) => /Gym/.test(entry)), ["mon Gym"]);
    assert.deepEqual(made.filter((entry) => /^fri/.test(entry)), ["fri Rörlighet"]);
  });
});

describe("a plan that waits: every session stays the one they saw", () => {
  /** The name of each gym session and stretching routine, by activity and day. */
  const sessions = () => new Map(latest().plan.operations.filter(({ activity }) => ["gym", "stretch"].includes(activity)).map(({ activity, date, payload }) => [`${activity}:${dayOf(date)}`, payload.description.split(/ [–·] /)[0]]));
  /** A week with four gym and six stretching sessions, as it was first shown. */
  const full = () => week.propose({ mealPortions: { kyckling: 5 } }, { input: { targets: { gym: 4, stretch: 6 } } });

  for (const [title, change, moved] of [
    ["one gym session is skipped", { skip: [{ activity: "gym", day: "monday" }] }],
    ["one stretching session is skipped", { skip: [{ activity: "stretch", day: "wednesday" }] }],
    ["a session goes to another day", { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }, ["gym:thu", "gym:sat"]],
    ["a whole day goes", { skipDays: ["friday"] }],
    ["there are fewer of them", { targets: { gym: 3, stretch: 5 } }],
    ["the menu changes", { excludeIngredients: ["lax"] }],
    ["a round comes that no session is the day before", golf("18 holes on Saturday", { rounds: [{ day: "saturday", holes: 18 }] })],
  ]) {
    it(`when ${title}`, async () => {
      const shown = await full();
      const before = sessions();
      assert.equal(before.size, 10);
      await week.revise(shown.version, change);
      for (const [day, name] of sessions()) if (before.has(day)) assert.equal(name, before.get(day), day);
      if (moved) assert.equal(sessions().get(moved[1]), before.get(moved[0]), "with its own exercises");
    });
  }

  it("but gym the day before a new round has less leg work, for which two sessions trade places", async () => {
    const shown = await full();
    const before = sessions();
    await week.revise(shown.version, golf("18 holes on Friday", { rounds: [{ day: "friday", holes: 18 }] }));
    const after = sessions();
    assert.deepEqual([before.get("gym:thu"), after.get("gym:thu")], ["Helkropp A", "Helkropp B"]);
    const other = [...after].filter(([day, name]) => day !== "gym:thu" && before.has(day) && before.get(day) !== name);
    assert.deepEqual(other, [["gym:tue", "Helkropp A"]]);
    assert.match(latest().plan.operations.find(({ opId }) => opId.startsWith("gym:") && opId.endsWith(week.dates()[3])).payload.description, /\nGolfrunda i morgon: /);
  });

  it("and what comes on top isn't the same as the day before or after", async () => {
    const shown = await say({ skip: [{ activity: "gym", day: "saturday" }] });
    const before = sessions();
    await week.revise(shown.version, { targets: { gym: 4, stretch: 7 } });
    const after = sessions();
    for (const [day, name] of before) assert.equal(after.get(day), name, day);
    for (const activity of ["gym", "stretch"]) {
      const names = DAYS.map((day) => after.get(`${activity}:${day}`));
      names.forEach((name, index) => name && assert.notEqual(name, names[index + 1], `${activity} on ${DAYS[index]} and the day after`));
    }
  });
});

describe("a plan that waits: groceries for a day that is off", () => {
  const shopping = () => latest().plan.operations.filter((operation) => operation.activity === "shopping").map((operation) => dayOf(operation.date));

  it("are bought before it when they only cook there", async () => {
    await say({ skipDays: ["sunday"] }, { activityDays: { mealPrep: ["sunday"] } });
    assert.deepEqual([days().mealPrep, ...shopping()], ["sun", "sat"]);
  });

  it("are bought that day when no earlier one is left", async () => {
    await say({ skipDays: ["monday"] }, { add: [{ activity: "mealPrep", day: "monday" }] });
    assert.deepEqual([days().mealPrep, ...shopping()], ["mon tue fri", "mon"]);
  });
});

describe("a plan that waits: the newest word about a day wins", () => {
  for (const [title, first, second, line] of [
    ["a round", ROUND_ON_FRIDAY, { skipDays: ["friday"] }, "Nothing planned on Fri (18 holes off)"],
    ["a round, on a day they can't", ROUND_ON_FRIDAY, { dayLoads: { friday: "unavailable" } }, "Fri: unavailable (18 holes off)"],
    ["a round, when they can't golf", ROUND_ON_FRIDAY, golf("I can't play on Friday after all", { unavailableDays: ["friday"] }), "Golf: no golf Fri (18 holes off)"],
    ["a round, when they skip golf", ROUND_ON_FRIDAY, golf("Hoppa över golfen på fredag", { skip: ["friday"] }), "Golf: Fri skipped (18 holes off)"],
    ["a competition", golf("Competition on Friday", { rounds: [{ day: "friday", competition: true }] }), { skipDays: ["friday"] }, "Nothing planned on Fri (competition off)"],
    ["a lesson", golf("Lesson on Friday", { lessons: ["friday"] }), { skipDays: ["friday"] }, "Nothing planned on Fri (lesson off)"],
    ["a round that was only possible", golf("Maybe 9 holes on Friday", { rounds: [{ day: "friday", holes: 9, tentative: true }] }), { skipDays: ["friday"] }, "Nothing planned on Fri (possible round off)"],
    ["practice they asked for", golf("Practice on Friday and Sunday", { practiceDays: ["friday", "sunday"] }), golf("No golf on Friday", { unavailableDays: ["friday"] }), "Golf: no golf Fri"],
  ]) {
    it(`takes ${title} off: ${line}`, async () => {
      assert.equal(changesLine(await say(first, second)), line);
      assert.doesNotMatch(days().golf, /fri/);
      const { golf: inputs } = latest().inputs;
      assert.deepEqual([...(inputs.rounds ?? []), ...(inputs.lessons ?? [])], []);
    });
  }

  for (const off of [{ skipDays: ["friday"] }, { dayLoads: { friday: "unavailable" } }]) {
    it(`takes gym they put on Friday off it, with ${JSON.stringify(off)}`, async () => {
      await say({ activityDays: { gym: ["tuesday", "friday"] } }, off);
      assert.equal(days().gym, "tue sat");
    });

    it(`lets what they put there afterwards stand by itself, with ${JSON.stringify(off)}`, async () => {
      for (const [change, activity, expected] of [
        [{ activityDays: { gym: ["monday", "friday"] } }, "gym", "mon fri"],
        [{ add: [{ activity: "gym", day: "friday" }] }, "gym", "mon thu fri"],
        [{ moves: [{ activity: "gym", from: "thursday", to: "friday" }] }, "gym", "mon fri"],
        [golf("9 holes on Friday after all", { addRounds: [{ day: "friday", holes: 9 }] }), "golf", "mon tue wed thu fri(round) sun"],
        [golf("Practice on Friday after all", { practiceDays: ["friday"] }), "golf", "mon tue wed thu fri sat"],
        [golf("Move Thursday's golf to Friday", { moves: [{ from: "thursday", to: "friday" }] }), "golf", "mon tue wed fri sat sun"],
      ]) {
        week.cleanup();
        week = createWeek();
        const { version } = await say(off, change);
        const others = (all) => Object.entries(all).filter(([key, on]) => key !== activity && /fri/.test(on));
        assert.equal(days()[activity], expected, JSON.stringify(change));
        assert.deepEqual(others(days()), [], "the rest of Friday stays free");
        // Also when something else changes later.
        await week.revise(version, { targets: { stretch: 5, mealPrep: 3 } });
        assert.deepEqual(others(days()), [], JSON.stringify(change));
        assert.match(days()[activity], /fri/);
      }
    });
  }

  it("leaves a round standing that the same message names", async () => {
    // "I'm away on Friday, but I play 18 holes there."
    await say({ skipDays: ["friday"], ...golf("I'm away on Friday, but I play 18 holes there", { addRounds: [{ day: "friday", holes: 18 }] }) });
    assert.deepEqual({ golf: days().golf, rest: Object.values(days()).slice(1).join(" ").includes("fri") }, { golf: "mon tue wed thu fri(round) sun", rest: false });
    const own = await week.revise(2, golf("No practice on Sunday, I play 9 holes then", { addRounds: [{ day: "sunday", holes: 9 }], unavailableDays: ["sunday"] }));
    assert.match(days().golf, /sun\(round\)/, own.telegramText);
  });

  for (const off of [{ skipDays: ["friday"] }, { dayLoads: { friday: "unavailable" } }, golf("I can't play on Friday, move the round to Saturday", { unavailableDays: ["friday"] })]) {
    it(`moves a round to another day, in the same message or later, with ${JSON.stringify(off)}`, async () => {
      const move = { moves: [{ from: "friday", to: "saturday" }] };
      const together = await say(ROUND_ON_FRIDAY, { ...off, golf: { replyText: "Friday is off, move the round to Saturday", ...off.golf, ...move } });
      assert.match(days().golf, /sat\(round\)/);
      assert.doesNotMatch(days().golf, /fri/);
      assert.doesNotMatch(changesLine(together), /18 holes off/);
      const saturday = days().golf;
      week.cleanup();
      week = createWeek();
      const later = await say(ROUND_ON_FRIDAY, off, golf("Play that round on Saturday instead", move));
      assert.equal(changesLine(later), "Golf: round Fri → Sat");
      assert.equal(days().golf, saturday);
      assert.match(later.telegramText, /18 holes/);
    });
  }

  it("keeps a round when only the rest of its day goes", async () => {
    await say(ROUND_ON_FRIDAY, { skipDays: [{ day: "friday", except: ["golf", "mealPrep"] }] }, { targets: { gym: 5 } });
    assert.match(days().golf, /fri\(round\)/);
    assert.equal(days().mealPrep, "tue fri");
    assert.doesNotMatch(`${days().gym} ${days().stretch}`, /fri/);
    assert.match((await week.show()).telegramText, /18 holes/);
  });

  it("gives a day back with its round, unless it has another by now", async () => {
    await say(ROUND_ON_FRIDAY, { skipDays: ["friday"] }, { unskipDays: ["friday"] });
    assert.match(days().golf, /fri\(round\)/);
    await week.revise(4, { dayLoads: { friday: "unavailable" } });
    await week.revise(5, { dayLoads: { friday: "normal" } });
    assert.match(days().golf, /fri\(round\)/);
    await week.revise(6, golf("Can't play on Friday", { unavailableDays: ["friday"] }));
    await week.revise(7, golf("Friday works after all", { availableDays: ["friday"] }));
    assert.match(days().golf, /fri\(round\)/);
    assert.match((await week.show()).telegramText, /18 holes/);
    // Named again in the meantime, or called off for good.
    await week.revise(8, { skipDays: ["friday"] });
    await week.revise(9, golf("9 holes on Friday", { addRounds: [{ day: "friday", holes: 9 }] }));
    await week.revise(10, { unskipDays: ["friday"] });
    assert.match((await week.show()).telegramText, /9 holes/);
    assert.doesNotMatch((await week.show()).telegramText, /18 holes/);
    await week.revise(latest().version, { skipDays: ["friday"] });
    await week.revise(latest().version, golf("Friday's round is cancelled", { removeRounds: ["friday"] }));
    await week.revise(latest().version, { unskipDays: ["friday"] });
    assert.doesNotMatch(days().golf, /round/);
  });

  it("says which days a week of golf every day leaves out", async () => {
    const shown = await say({ skipDays: ["friday"] }, golf("Golf joka ikinen päivä", { activeDays: 7 }));
    assert.equal(changesLine(shown), "Golf: every day except Fri");
    assert.match(shown.telegramText, /Golf every day except Fri, as you said\./);
    assert.equal(days().golf, "mon tue wed thu sat sun");
    const other = await week.revise(shown.version, { unskipDays: ["friday"] });
    assert.equal(days().golf, "mon tue wed thu fri sat sun", other.telegramText);
  });

  it("leaves skipped golf off when only the day is back", async () => {
    const lesson = golf("Lesson on Tuesday", { addLessons: [{ day: "tuesday" }] });
    const skipped = golf("Skip Tuesday's golf", { skip: ["tuesday"] });
    for (const turns of [
      [lesson, skipped, { skipDays: ["tuesday"] }, { unskipDays: ["tuesday"] }],
      [{ dayLoads: { tuesday: "unavailable" } }, lesson, skipped, { dayLoads: { tuesday: "normal" } }],
      [lesson, skipped, { dayLoads: { tuesday: "heavy" } }],
    ]) {
      week.cleanup();
      week = createWeek();
      await say(...turns);
      assert.doesNotMatch(days().golf, /tue/, JSON.stringify(turns));
    }
  });

  it("takes a day that is back to be about its golf when nothing else was off", async () => {
    // "I can't play on Friday" · "Friday works after all"
    await say(ROUND_ON_FRIDAY, golf("I can't play on Friday", { unavailableDays: ["friday"] }), { unskipDays: ["friday"] });
    assert.match(days().golf, /fri\(round\)/);
  });

  it("brings a skipped golf day back into the count when golf is there again", async () => {
    const skipped = golf("Skip Friday's golf", { skip: ["friday"] });
    for (const [back, expected] of [
      [golf("Friday works after all", { availableDays: ["friday"] }), "mon tue wed thu fri sat"],
      [golf("Practice on Friday after all", { practiceDays: ["friday"] }), "mon tue wed thu fri sat"],
      [golf("9 holes on Friday after all", { addRounds: [{ day: "friday", holes: 9 }] }), "mon tue wed thu fri(round) sun"],
      [golf("Move Thursday's golf to Friday", { moves: [{ from: "thursday", to: "friday" }] }), "mon tue wed fri sat"],
      [golf("Six golf days, but not Friday", { activeDays: 6 }), "mon tue wed thu sat sun"],
    ]) {
      week.cleanup();
      week = createWeek();
      await say(skipped, back);
      assert.equal(days().golf, expected, JSON.stringify(back));
    }
  });
});

describe("a plan that waits: a skipped session stays skipped", () => {
  const SKIP_GYM = { skip: [{ activity: "gym", day: "thursday" }] };

  it("comes back with no other change", async () => {
    await say(SKIP_GYM, { excludeIngredients: ["salmon"] }, golf("9 holes on Saturday", { addRounds: [{ day: "saturday", holes: 9 }] }));
    assert.equal(days().gym, "mon");
  });

  it("isn't put on that day by a number either, and the plan says why", async () => {
    const shown = await say(SKIP_GYM, { targets: { gym: 7 } });
    assert.equal(days().gym, "mon tue wed fri sat sun");
    assert.match(shown.telegramText, /Only room for 6 of 7 gym sessions, as you skip Thu\./);
  });

  it("comes back when they say so", async () => {
    await say(SKIP_GYM, { add: [{ activity: "gym", day: "thursday" }] });
    assert.deepEqual(days(), DEFAULT);
    assert.deepEqual(latest().plan.targets, { gym: 2, stretch: 3, mealPrep: 2 });
  });

  it("stays on another day when they give the number as well", async () => {
    // "Gym twice, but not on Thursday."
    await say({ targets: { gym: 2 }, ...SKIP_GYM });
    assert.equal(days().gym.split(" ").length, 2);
    assert.doesNotMatch(days().gym, /thu/);
  });

  it("holds for a day that has nothing on it yet", async () => {
    const noted = await say({ skip: [{ activity: "gym", day: "wednesday" }] });
    assert.match(noted.telegramText, /^That doesn't change the plan \(still v1\), but it's noted: No gym Wed\./);
    await week.revise(1, { targets: { gym: 7 } });
    assert.doesNotMatch(days().gym, /wed/);
  });

  it("takes a dish they asked for with it", async () => {
    await say({ addMeals: ["turkey-pasta"] });
    const pasta = latest().plan.food.prep.find((entry) => entry.mealId === "turkey-pasta");
    await week.revise(2, { skip: [{ activity: "mealPrep", day: pasta.date }] });
    assert.deepEqual(latest().plan.food.prep.map((entry) => entry.mealId).sort(), ["chicken-rice-veg", "salmon-potatoes-veg"]);
    assert.doesNotMatch((await week.show()).telegramText, /kalkon/i);
  });

  it("isn't made up for on another day when they want more cooking than there are dishes", async () => {
    // Four dishes, so four of the seven sessions have one.
    await say({ targets: { mealPrep: 7 } });
    const cooking = days().mealPrep.split(" ");
    assert.equal(cooking.length, 4);
    await week.revise(2, { skip: [{ activity: "mealPrep", day: DAY_NAMES[cooking[1]] }] });
    assert.deepEqual(days().mealPrep.split(" "), cooking.filter((_, index) => index !== 1));
    // Seven was for this week: the next one starts from the usual two.
    assert.equal((await week.accept("OK", 3)).status, "applied");
    await week.propose({ note: "x", skip: [{ activity: "gym", day: "wednesday" }] }, { saturday: "2026-10-31" });
    assert.equal(week.plan().versions[0].plan.targets.mealPrep, 2);
  });

  it("says nothing about the next week", async () => {
    await say({ skip: [{ activity: "gym", day: "thursday" }, { activity: "stretch", day: "friday" }], add: [{ activity: "mealPrep", day: "sunday" }] });
    assert.deepEqual(latest().plan.targets, { gym: 1, stretch: 2, mealPrep: 3 });
    assert.equal((await week.accept("OK", 2)).status, "applied");
    await week.propose({ note: "x", skip: [{ activity: "gym", day: "wednesday" }] }, { saturday: "2026-10-31" });
    assert.deepEqual(week.plan().versions[0].plan.targets, { gym: 2, stretch: 3, mealPrep: 2 });
  });

  it("refuses what can't be skipped, and says why", async () => {
    week.todoist.addOwn("Gym med Lisa", "2026-10-28");
    await assert.rejects(say({ skip: [{ activity: "gym", day: "wednesday" }] }), /The gym on Wednesday is an existing Todoist task; the weekly plan does not remove existing tasks\./);
    await assert.rejects(week.revise(1, { skip: [{ activity: "golf", day: "friday" }] }), /Golf is planned as a golf week/);
    for (const wrong of [{ skip: [{ activity: "gym", from: "friday" }] }, { skip: [{ activity: "yoga", day: "friday" }] }, { skipDays: [{ day: "friday", except: "gym" }] }, { skipDays: [{ day: "friday", but: ["gym"] }] }, { skipDays: [{ day: "friday", except: ["yoga"] }] }, { add: ["gym"] }]) {
      await assert.rejects(week.revise(1, wrong), Error, JSON.stringify(wrong));
    }
  });

  it("adds nothing twice", async () => {
    week.todoist.addOwn("Gym med Lisa", "2026-10-28");
    const own = await say({ add: [{ activity: "gym", day: "wednesday" }] });
    assert.match(own.telegramText, /^That doesn't change the plan \(still v1\), but it's noted: Gym Wed is already in Todoist\./);
    const [first, ...others] = days().gym.split(" ");
    const again = await week.revise(1, { add: [{ activity: "gym", day: DAY_NAMES[first] }] });
    assert.match(again.telegramText, new RegExp(`noted: Gym ${first}(?:day)? stays`, "i"));
    assert.deepEqual(days().gym.split(" "), [first, ...others]);
  });

  it("asks when the day isn't in their words, and guesses nothing", async () => {
    const asked = await say(golf("Skip the golf then", { skip: ["friday"] }));
    assert.equal(asked.status, "clarify");
    assert.match(asked.telegramText, /Which day's golf should I skip\?/);
  });
});

describe("a plan that waits: being away is the whole day, not only its golf", () => {
  const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
  const WEEK = "2026-10-26";
  const golfOnly = (replyText, unavailableDays, context = {}) => applyGolfChanges(emptyGolfInputs(config), { replyText, unavailableDays }, { weekStart: WEEK, ...context });

  for (const [replyText, ...away] of [
    ["Ei venyttelyä ensi viikolla, olen matkoilla keskiviikosta perjantaihin.", "wednesday", "thursday", "friday"],
    ["Olen reissussa keskiviikkoon asti", "monday", "tuesday", "wednesday"],
    ["Oon työmatkalla maanantaista keskiviikkoon", "monday", "tuesday", "wednesday"],
    ["Perjantaina en ole kotona", "friday"],
    ["Ollaan ulkomailla viikonloppuna", "saturday", "sunday"],
    ["Golfia joka päivä, mutta perjantaina olen reissussa", "friday"],
    ["I'm away until Wednesday", "monday", "tuesday", "wednesday"],
    ["I'm travelling on Friday", "friday"],
    ["On a business trip Monday to Wednesday", "monday", "tuesday", "wednesday"],
    ["I'll be out of town on Saturday", "saturday"],
    ["Jag är bortrest på fredag", "friday"],
    ["Jag är borta torsdag och fredag", "thursday", "friday"],
    ["På tjänsteresa måndag till onsdag", "monday", "tuesday", "wednesday"],
    ["Vi är utomlands från torsdag till söndag", "thursday", "friday", "saturday", "sunday"],
  ]) {
    it(`"${replyText}"`, () => {
      assert.throws(() => golfOnly(replyText, away), /The user is away on \w+, so the whole day is off, not only its golf: .*put it in "skipDays"/);
      const daysOff = away.map((day) => resolvePlanDay(day, WEEK));
      assert.deepEqual(golfOnly(replyText, away, { daysOff }).problems, []);
    });
  }

  for (const [replyText, ...unavailable] of [
    ["No golf on Friday, I'm travelling", "friday"],
    ["We're away all weekend so I can't golf then", "saturday", "sunday"],
    ["Olen reissussa perjantaina, joten ei golfia silloin", "friday"],
    ["I'm busy on Friday", "friday"],
    ["Olen kipeä maanantaina", "monday"],
    ["I can't play golf on Thursday or Friday", "thursday", "friday"],
  ]) {
    it(`takes only the golf when golf is what they rule out, or they're there but busy: "${replyText}"`, () => {
      const { golf: inputs, problems } = golfOnly(replyText, unavailable);
      assert.deepEqual({ problems, off: inputs.unavailableDays }, { problems: [], off: unavailable.map((day) => resolvePlanDay(day, WEEK)) });
    });
  }

  for (const [replyText, change] of [
    ["I'm on a golf trip Thursday to Saturday", { practiceDays: ["thursday", "friday", "saturday"] }],
    ["Jag är på golfresa torsdag till lördag", { practiceDays: ["thursday", "friday", "saturday"] }],
    ["Olen golfreissussa torstaista lauantaihin", { practiceDays: ["thursday", "friday", "saturday"] }],
    ["18 holes on Friday right away", { addRounds: [{ day: "friday", holes: 18 }] }],
  ]) {
    it(`doesn't take golf away: "${replyText}"`, () => {
      assert.deepEqual(applyGolfChanges(emptyGolfInputs(config), { replyText, ...change }, { weekStart: WEEK }).problems, []);
    });
  }

  it("holds the plan when only golf was taken off, until the whole day is", async () => {
    const replyText = "Ei venyttelyä ensi viikolla, olen matkoilla keskiviikosta perjantaihin.";
    const away = ["wednesday", "thursday", "friday"];
    await assert.rejects(say({ targets: { stretch: 0 }, golf: { replyText, unavailableDays: away } }), /put it in "skipDays"/);
    week.at("2026-10-25T06:00:00.000Z");
    await week.applyDue();
    assert.equal(week.todoist.tasks.length, 0, "the plan they saw isn't created meanwhile");
    await week.revise(1, { targets: { stretch: 0 }, skipDays: away });
    assert.deepEqual(days(), { golf: "mon tue sat sun", gym: "mon sat", stretch: "", mealPrep: "tue sun" });
  });

  it("plans a week they ask for around the days they are away", async () => {
    const replyText = "Plan my next week: golf every day, but I'm away on Friday";
    await assert.rejects(week.ask(golf(replyText, { activeDays: 7, unavailableDays: ["friday"] })), /with propose: "days": \{"friday": "unavailable"\}/);
    const shown = await week.ask({ days: { friday: "unavailable" }, ...golf(replyText, { activeDays: 7 }) });
    assert.equal(shown.status, "pending", shown.telegramText);
    assert.equal(days().golf, "mon tue wed thu sat sun");
    assert.doesNotMatch(Object.values(days()).join(" "), /fri/);
  });

  for (const replyText of ["Golf every day, but I'm away on Friday", "Golf varje dag, men jag är bortrest på fredag", "Golfia joka ikinen päivä, mutta perjantaina olen reissussa"]) {
    it(`plans golf on every other day without a question: "${replyText}"`, async () => {
      const shown = await say({ skipDays: ["friday"], ...golf(replyText, { activeDays: 7 }) });
      assert.equal(changesLine(shown), "Nothing planned on Fri · Golf: every day except Fri");
      assert.equal(days().golf, "mon tue wed thu sat sun");
      assert.doesNotMatch(Object.values(days()).join(" "), /fri/);
    });
  }
});
