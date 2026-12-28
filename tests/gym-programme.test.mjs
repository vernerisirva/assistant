// The gym programme: four related full-body sessions, whose exercises change a little from one block of weeks to the next, by
// the calendar alone. The work stays what it was before it. Whole weeks on a fake Todoist.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWeek } from "./fixtures/applied-week.mjs";
import { blockStarts, estimateGymMinutes, exerciseLine, gymTask, gymWeek, workoutConfigProblems } from "../scripts/lib/workouts.mjs";
import { addDays, weekDates } from "../scripts/lib/weekly-plan-dates.mjs";

const { activities } = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
const { gym } = activities;
const { programme } = gym;
const STARTS = programme.startsOn;
const BLOCKS = blockStarts(programme);
const NAMES = ["Helkropp A1", "Helkropp B1", "Helkropp A2", "Helkropp B2"];

/** What each exercise trains. One that isn't here has no place in the programme. */
const MOVEMENT = {
  "Knäböj": "knee",
  "Benpress": "knee",
  "Rumänska marklyft med hantlar": "hip hinge",
  "Hip thrust": "hip hinge",
  "Bulgarisk utfallsböj": "one leg",
  "Utfall bakåt med hantlar": "one leg",
  "Step-up med hantlar": "one leg",
  "Hantelpress på bänk": "press",
  "Lutande hantelpress": "press",
  "Sittande kabelrodd": "row",
  "Hantelrodd med bröststöd": "row",
  "Enarmsrodd med hantel": "row",
  "Stående axelpress med hantlar": "overhead press",
  "Sittande axelpress med hantlar": "overhead press",
  "Latsdrag": "pulldown",
  "Latsdrag med neutralt grepp": "pulldown",
  "Assisterade chins": "pulldown",
  "Pallof press": "anti-rotation",
  "Planka med axelklapp": "anti-rotation",
  "Dead bug": "anti-rotation",
  "Bird dog": "anti-rotation",
  "Kabelrotation": "rotation",
  "Kabelrotation uppifrån och ned": "rotation",
  "Kabelrotation nedifrån och upp": "rotation",
  "Sidoplanka": "side of the trunk",
  "Dynamisk sidoplanka": "side of the trunk",
};
const dose = ({ sets, reps, seconds, perSide = false, restSeconds, legs = false }) => ({ sets, reps, seconds, perSide, restSeconds, legs });
const names = (sessions) => sessions.flatMap((session) => session.exercises.map((exercise) => exercise.name));
/** Working sets a week, by what they train. */
function workload(sessions) {
  const sets = {};
  for (const { name, sets: count } of sessions.flatMap((session) => session.exercises)) sets[MOVEMENT[name] ?? name] = (sets[MOVEMENT[name] ?? name] ?? 0) + count;
  return sets;
}
const inBlock = (index) => gymWeek(gym, BLOCKS[index]).sessions;
const weekAfter = (weeks) => gymWeek(gym, addDays(STARTS, weeks * 7));

describe("the four sessions", () => {
  it("are A1, B1, A2 and B2, with complete exercises, pages and mobility in every block", () => {
    assert.deepEqual(workoutConfigProblems(activities), []);
    for (const index of BLOCKS.keys()) assert.deepEqual(inBlock(index).map((session) => session.name), NAMES);
  });

  it("are as much work as the two sessions were twice a week, exercise for exercise, in every block", () => {
    const before = [...gym.sessions, ...gym.sessions];
    assert.deepEqual(workload(before), { "knee": 6, "hip hinge": 6, "press": 6, "row": 12, "anti-rotation": 6, "overhead press": 6, "pulldown": 6, "one leg": 6, "rotation": 6, "side of the trunk": 4 });
    for (const index of BLOCKS.keys()) {
      const sessions = inBlock(index);
      assert.deepEqual(workload(sessions), workload(before), `block ${index + 1}`);
      for (const [place, session] of sessions.entries()) {
        assert.deepEqual(session.exercises.map(dose), before[place].exercises.map(dose), session.name);
        for (const beforeGolf of [false, true]) assert.equal(estimateGymMinutes(session, { beforeGolf }), estimateGymMinutes(before[place], { beforeGolf }), session.name);
        assert.equal(estimateGymMinutes(session), 50);
      }
    }
  });

  it("differ from each other: no two have the same exercises, and most of the week's are its only ones of the kind", () => {
    for (const index of BLOCKS.keys()) {
      const sessions = inBlock(index);
      for (const [one, other] of [[0, 2], [1, 3]]) {
        const shared = names([sessions[one]]).filter((name) => names([sessions[other]]).includes(name));
        assert.ok(shared.length <= 2, `${sessions[one].name} and ${sessions[other].name} share ${shared}`);
      }
      assert.ok(new Set(names(sessions)).size >= 18, `block ${index + 1}`);
    }
  });

  it("change a fifth to a third of the exercises between blocks, two a session at most, and never the first session's lifts", () => {
    for (const [index, next] of [[0, 1], [1, 2], [2, 0]]) {
      const changed = inBlock(index).map((session, place) => session.exercises.filter((exercise, position) => exercise.name !== inBlock(next)[place].exercises[position].name).length);
      const share = changed.reduce((total, count) => total + count, 0) / names(inBlock(index)).length;
      assert.ok(share >= 0.2 && share <= 0.3, `block ${index + 1} to ${next + 1}: ${share}`);
      assert.ok(Math.max(...changed) <= 2, String(changed));
    }
    for (const place of [0, 1]) {
      const lifts = (index) => inBlock(index)[place].exercises.filter((exercise) => !["anti-rotation", "side of the trunk"].includes(MOVEMENT[exercise.name])).map((exercise) => exercise.name);
      for (const index of BLOCKS.keys()) assert.deepEqual(lifts(index), lifts(0), NAMES[place]);
    }
  });

  it("link each exercise to one page of its own, the one it had where it isn't new", () => {
    const links = new Map();
    const everything = [...gym.sessions.flatMap((session) => session.exercises), ...Object.values(programme.exercises)];
    const pages = everything.flatMap(({ name, link, alternative, alternativeLink }) => [[name, link], ...(alternativeLink ? [[alternative, alternativeLink]] : [])]);
    for (const [name, link] of pages) {
      const key = name.toLowerCase();
      assert.match(link, /^https:\/\/[^\s()]+$/, name);
      assert.equal(links.get(key) ?? link, link, `${name} has one page`);
      links.set(key, link);
    }
    assert.equal(new Set(links.values()).size, links.size, "a page of its own each");
    for (const exercise of Object.values(programme.exercises)) assert.ok(MOVEMENT[exercise.name], exercise.name);
    // Every exercise is used, and each has a cue to do it by.
    const used = new Set(BLOCKS.flatMap((_, index) => names(inBlock(index))));
    for (const { name, cue } of Object.values(programme.exercises)) assert.ok(used.has(name) && cue?.length > 20, name);
  });

  it("are checked: a block without its exercise, an unknown one, no mobility or another first day would be reported", () => {
    const broken = (over) => workoutConfigProblems({ ...activities, gym: { ...gym, programme: { ...programme, ...over } } });
    const [first, ...others] = programme.sessions;
    const withFirst = (exercise) => ({ sessions: [{ ...first, exercises: [{ ...first.exercises[0], exercise }, ...first.exercises.slice(1)] }, ...others] });
    assert.deepEqual(broken({ startsOn: "2027-01-05" }), ["gym programme: it doesn't start on a Monday"]);
    assert.deepEqual(broken({ sessions: [{ ...first, mobility: "yoga" }, ...others] }), ["gym Helkropp A1: no mobility routine"]);
    assert.ok(broken(withFirst(["knaboj", "benpress"])).includes("gym Helkropp A1: knaboj, benpress for 3 blocks"));
    assert.ok(broken(withFirst("frontboj")).includes("gym Helkropp A1: no exercise frontboj"));
    assert.ok(broken({ progression: "" }).includes("gym programme: a text is missing"));
  });
});

describe("a gym task", () => {
  const EXERCISE_LINE = /^\d+\. \[[A-ZÅÄÖ][^\]]+\]\(https:\/\/[^\s()]+\) – \d+ × \d+( sek)?( per sida)?, vila \d+ (sek|min)\. \S/;

  it("names its session, block and week, and says how to do each exercise, how hard, and when to add weight", () => {
    for (const index of BLOCKS.keys()) {
      for (const week of [0, 3]) {
        const settings = weekAfter(index * programme.weeksPerBlock + week);
        for (const session of settings.sessions) {
          const { content, description } = gymTask(session, settings, { weekdayIndex: 3 });
          const lines = description.split("\n");
          assert.equal(content, `Gym – ${session.name}`);
          assert.equal(lines[0], `${session.name} – ${session.focus} · cirka 50 minuter`);
          assert.equal(lines[1], `Block ${index + 1} av 3 · vecka ${week + 1} av 6`);
          assert.match(description, /\n\nUppvärmning – 8 minuter\n- /);
          const exercises = lines.filter((line) => /^\d+\. /.test(line));
          assert.deepEqual(exercises, session.exercises.map((exercise, position) => `${position + 1}. ${exerciseLine(exercise)}`));
          for (const line of exercises) assert.match(line, EXERCISE_LINE);
          assert.match(description, /\n\nBelastning: .*cirka 2 repetitioner kvar i reserv.*\n(?:Nytt den här veckan: .*\n)?Progression: .*två gånger i rad, gå upp ett litet viktsteg.*\nMål: \S/);
          assert.doesNotMatch(description, /\d+\s?kg\b|undefined|\{/, "no invented weights, and nothing left out");
          assert.ok(description.length < 2600, `${session.name}: ${description.length} characters`);
        }
      }
    }
  });

  it("says what is new in a block's first week, and only there", () => {
    const fresh = (weeks, name) => {
      const settings = weekAfter(weeks);
      return gymTask(settings.sessions[NAMES.indexOf(name)], settings, { weekdayIndex: 0 }).description.match(/^Nytt den här veckan: (.*?)\. Börja lite lättare tills tekniken sitter\.$/m)?.[1];
    };
    assert.equal(fresh(0, "Helkropp A1"), undefined, "it is session A as it was");
    assert.equal(fresh(0, "Helkropp A2"), "lutande hantelpress, hantelrodd med bröststöd, dead bug");
    assert.equal(fresh(6, "Helkropp A2"), "benpress, bird dog");
    assert.equal(fresh(6, "Helkropp B1"), undefined);
    assert.equal(fresh(12, "Helkropp A2"), "hip thrust");
    for (const weeks of [1, 5, 7, 11, 13, 17]) for (const name of NAMES) assert.equal(fresh(weeks, name), undefined, `week ${weeks + 1}, ${name}`);
  });

  it("has less leg work the day before golf, whichever the block's leg exercises are", () => {
    for (const weeks of [0, 6, 12]) {
      const settings = weekAfter(weeks);
      for (const session of settings.sessions) {
        const { description } = gymTask(session, settings, { weekdayIndex: 4, beforeGolf: "competition" });
        const legs = session.exercises.filter((exercise) => exercise.legs);
        assert.match(description, new RegExp(`\\nTävling i morgon: benövningarna \\(${legs.map(({ name }) => name[0].toLowerCase() + name.slice(1)).join(", ")}\\) har ett set mindre`));
        for (const { name } of legs) assert.match(description, new RegExp(`\\[${name}\\]\\(\\S+\\) – 2 × `));
      }
    }
  });
});

describe("the blocks", () => {
  it("go by the calendar: six weeks each, then the next, then the first again, over new years too", () => {
    const at = (weekStart) => {
      const { block } = gymWeek(gym, weekStart);
      return block && `block ${block.number}, week ${block.week}`;
    };
    for (const [weekStart, expected] of [
      ["2026-10-26", undefined],
      ["2026-12-28", undefined],
      ["2027-01-04", "block 1, week 1"],
      ["2027-02-08", "block 1, week 6"],
      ["2027-02-15", "block 2, week 1"],
      ["2027-03-22", "block 2, week 6"],
      ["2027-03-29", "block 3, week 1"],
      ["2027-05-03", "block 3, week 6"],
      ["2027-05-10", "block 1, week 1"],
      ["2027-12-27", "block 3, week 4"],
      ["2028-01-03", "block 3, week 5"],
      ["2028-01-10", "block 3, week 6"],
      ["2028-01-17", "block 1, week 1"],
      ["2032-12-27", "block 2, week 1"],
      ["2033-01-03", "block 2, week 2"],
    ]) {
      assert.equal(at(weekStart), expected, weekStart);
    }
    // Every week of three years follows the one before it.
    for (let weeks = 1; weeks < 156; weeks += 1) {
      const [{ block: before }, { block }] = [weekAfter(weeks - 1), weekAfter(weeks)];
      const sameBlock = before.week < before.weeks;
      assert.deepEqual([block.number, block.week], sameBlock ? [before.number, before.week + 1] : [(before.number % before.of) + 1, 1]);
      if (sameBlock) assert.deepEqual(names(weekAfter(weeks).sessions), names(weekAfter(weeks - 1).sessions));
    }
  });

  it("leave the weeks before the programme with the sessions and words they had", () => {
    const { programme: _, ...before } = gym;
    assert.deepEqual(gymWeek(gym, "2026-12-28"), before);
    assert.deepEqual(gymWeek({ ...before }, "2027-06-07"), before, "and a config without a programme too");
    const { content, description } = gymTask(before.sessions[0], gymWeek(gym, "2026-12-28"), { weekdayIndex: 0 });
    assert.equal(content, "Gym – Helkropp A, måndag");
    assert.doesNotMatch(description, /Block|Progression|Nytt den här veckan/);
  });

  it("don't move when a plan is previewed, changed, cancelled, made again or created by another run", async () => {
    const week = createWeek();
    try {
      const blocks = () => [...new Set(week.plan().versions.at(-1).plan.operations.filter(({ activity }) => activity === "gym").map(({ payload }) => payload.description.split("\n")[1]))];
      week.at("2027-02-13T08:01:00.000Z");
      const previews = [];
      for (let time = 0; time < 7; time += 1) previews.push((await week.run(["propose"])).telegramText);
      assert.match(previews[0], /Gym \(Helkropp A1\)/);
      assert.deepEqual([new Set(previews).size, week.store.listPlans()], [1, []]);
      await week.propose({ targets: { gym: 4 } }, { saturday: "2027-02-13" });
      assert.deepEqual(blocks(), ["Block 2 av 3 · vecka 1 av 6"]);
      for (const [version, change] of [[2, { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }], [3, { targets: { gym: 1 } }], [4, { targets: { gym: 3 } }]]) {
        await week.revise(version, change);
        assert.deepEqual(blocks(), ["Block 2 av 3 · vecka 1 av 6"]);
      }
      // A week that is skipped is still one of the block's.
      await week.cancel();
      await week.apply({ saturday: "2027-02-20", input: { targets: { gym: 4 } } });
      assert.deepEqual(blocks(), ["Block 2 av 3 · vecka 2 av 6"]);
      assert.deepEqual(week.todoist.tasks.filter((task) => task.content.startsWith("Gym")).map((task) => task.content).sort(), NAMES.map((name) => `Gym – ${name}`).sort());
    } finally {
      week.cleanup();
    }
  });
});

describe("half a year of weeks", () => {
  /** What the user says of some of them; the others come as the Saturday job makes them. */
  const WEEKS = {
    2: { why: "away from Thursday", change: { skipDays: ["thursday", "friday", "saturday", "sunday"] }, sessions: 3 },
    4: { why: "a quieter week", change: { targets: { gym: 3 } }, sessions: 3 },
    7: { why: "ill, so no plan at all", cancelled: true },
    9: { why: "two sessions", change: { targets: { gym: 2 } }, sessions: 2 },
    12: { why: "Easter with Friday to Sunday off", change: { skipDays: ["friday", "saturday", "sunday"] } },
    15: { why: "a round on Saturday", change: { golf: { replyText: "I play 18 holes on Saturday", rounds: [{ day: "saturday", holes: 18 }] } } },
    17: { why: "a competition weekend", change: { golf: { replyText: "Competition Saturday and Sunday, 18 holes both days", rounds: ["saturday", "sunday"].map((day) => ({ day, holes: 18, competition: true })) } } },
    19: { why: "rounds on Wednesday and Friday", change: { golf: { replyText: "Playing 18 holes on Wednesday and Friday", rounds: ["wednesday", "friday"].map((day) => ({ day, holes: 18 })) } } },
    21: { why: "no gym", change: { targets: { gym: 0 } }, sessions: 0 },
    23: { why: "golf every day", change: { golf: { replyText: "Seven golf days", activeDays: 7 } } },
  };
  /** What that job makes of older memories, which the rule comes before. */
  const FROM_MEMORY = { targets: { gym: 4, stretch: 6 }, preferences: { gym: { preferredDays: ["tuesday", "thursday", "sunday"] }, stretch: { preferredDays: ["tuesday", "wednesday", "friday"], avoidDays: ["monday"] } } };
  const RULE = { replyText: "From now on, gym four times a week and mobility only on the gym days", gym: 4, stretch: "gym-days" };
  const week = createWeek();
  after(() => week.cleanup());

  it("keep the work, the length and mobility on the gym days, whatever single weeks bring", async () => {
    await week.apply({ saturday: "2026-12-26", revise: { usual: RULE } });
    const blocks = [];
    for (let index = 0; index < 26; index += 1) {
      const weekStart = addDays(STARTS, index * 7);
      const saturday = addDays(weekStart, -2);
      const { why = "a normal week", change, cancelled, sessions = 4 } = WEEKS[index] ?? {};
      const label = `${weekStart}, ${why}`;
      if (cancelled) {
        await week.propose({ targets: { gym: 1 } }, { saturday, input: FROM_MEMORY });
        await week.cancel();
        continue;
      }
      await week.apply({ saturday, input: FROM_MEMORY, revise: change });
      const { plan } = week.plan().versions.at(-1);
      assert.deepEqual([week.plan().status, plan.weekStart], ["applied", weekStart], label);
      const dates = weekDates(weekStart);
      const on = (activity, date) => plan.operations.find((operation) => operation.activity === activity && operation.date === date)?.payload;
      const gymDays = dates.filter((date) => on("gym", date));
      assert.equal(gymDays.length, sessions, label);

      // Mobility on every gym day and no other, one each.
      assert.deepEqual(dates.filter((date) => on("stretch", date)), gymDays, label);
      assert.equal(plan.operations.filter(({ activity }) => activity === "stretch").length, plan.targets.stretch, label);
      for (const date of gymDays) assert.match(on("stretch", date).description, /^.+ · 15 minuter\nGärna direkt efter gympasset, annars senare samma dag\n\n1\. /, label);

      // A session of its own on each, and the same four in a full week, so the same work and length.
      const settings = gymWeek(gym, weekStart);
      const did = gymDays.map((date) => settings.sessions.find((session) => on("gym", date).content === `Gym – ${session.name}`));
      assert.equal(new Set(did).size, sessions, label);
      if (sessions === 4) assert.deepEqual(workload(did), workload([...gym.sessions, ...gym.sessions]), label);
      const block = `Block ${settings.block.number} av 3 · vecka ${settings.block.week} av 6`;
      for (const date of gymDays) assert.ok(on("gym", date).description.includes(`\n${block}\n`), `${label}: ${block}`);
      blocks.push(settings.block.number);

      // Never the sessions with most leg work two days in a row or the day before a round or competition.
      const legs = (date) => /Helkropp A/.test(on("gym", date)?.content ?? "");
      const plays = (date) => ["round", "competition"].includes(plan.golf.days.find((day) => day.date === date)?.role);
      for (const date of dates.filter(legs)) {
        assert.ok(sessions < 4 || !legs(addDays(date, 1)), `${label}: legs on ${date} and the day after`);
        assert.ok(!plays(addDays(date, 1)), `${label}: legs on ${date}, before golf`);
      }
    }
    assert.deepEqual([...new Set(blocks)], [1, 2, 3]);
    assert.deepEqual([blocks[0], blocks.at(-1)], [1, 2], "the first block's exercises are back after the third");
  });

  it("have every task once in Todoist, and the week before the programme as it was", () => {
    const seen = week.todoist.tasks.filter((task) => /^(?:Gym|Rörlighet)/.test(task.content)).map((task) => `${task.due.date} ${task.content.split(" ")[0]}`);
    assert.equal(new Set(seen).size, seen.length);
    const before = week.todoist.tasks.filter((task) => task.due.date < STARTS && task.content.startsWith("Gym")).map((task) => task.content);
    assert.equal(before.length, 4);
    for (const title of before) assert.match(title, /^Gym – Helkropp [AB], \p{L}+dag$/u);
  });
});
