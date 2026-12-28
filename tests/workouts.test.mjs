import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assignGymSessions,
  estimateGymMinutes,
  estimateStretchMinutes,
  gymTask,
  gymWeek,
  stretchTask,
  workoutConfigProblems,
} from "../scripts/lib/workouts.mjs";
import { applyWeeklyPlanChanges, buildInitialPlanInputs, buildWeeklyPlan } from "../scripts/lib/weekly-plan.mjs";
import { addDays } from "../scripts/lib/weekly-plan-dates.mjs";
import { applyGolfChanges, emptyGolfInputs } from "../scripts/lib/golf-week.mjs";
import { COMPETITION_ANSWER, GOLF_ANSWER } from "./fixtures/golf-answers.mjs";

const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
const food = JSON.parse(readFileSync("config/food-planning.json", "utf8"));
const { gym, stretch } = config.activities;
const WEEK = "2026-09-28";

/** Phrases that describe a session instead of prescribing it. */
const VAGUE = /\ba (push|pull)\b|presses, rows|full-body strength|squat or deadlift variation|stretch for \d+ min|work on mobility|full-body stretching|stretch hips and back|\d+ min mobility/i;
const EXERCISE_LINE = /^\d+\. \[[A-ZÅÄÖ][^\]]+\]\(https:\/\/[^\s()]+\) – \d+ × \d+( sek)?( per sida)?, vila \d+ (sek|min)\./;
const MOVEMENT_LINE = /^\d+\. \[[A-ZÅÄÖ0-9][^\]]+\]\(https:\/\/[^\s()]+\) – (\d+ × )?\d+ (sek|(långsamma )?repetitioner)( per sida)?\. \S/;

function planFor({ golf = GOLF_ANSWER, targets } = {}) {
  const inputs = buildInitialPlanInputs(targets ? { targets } : {}, { config, food, weekStart: WEEK });
  inputs.golf = applyGolfChanges(emptyGolfInputs(config), golf, { weekStart: WEEK }).golf;
  return { inputs, plan: buildWeeklyPlan(inputs, { config, food }) };
}

describe("gym sessions", () => {
  it("are fully specified in config: named exercises, sets, repetitions or time, rest, warm-up and load", () => {
    assert.deepEqual(workoutConfigProblems(config.activities), []);
  });

  it("lead from every exercise and movement to a page that shows it, never to a search", () => {
    const named = [...gym.sessions.flatMap((session) => session.exercises), ...stretch.routines.flatMap((routine) => routine.movements)];
    const links = new Map();
    for (const { name, link } of named) {
      assert.match(link, /^https:\/\/[^\s()]+$/, name);
      assert.ok(!links.has(name) || links.get(name) === link, `${name} has one page`);
      links.set(name, link);
    }
    // What to do when the equipment is busy: another exercise has a page as well, the same one with a band hasn't.
    for (const { name, alternative, alternativeLink } of named.filter((entry) => entry.alternative)) {
      if (/^gummiband/.test(alternative)) continue;
      assert.match(alternativeLink ?? "", /^https:\/\/[^\s()]+$/, `${name}: ${alternative}`);
      links.set(alternative, alternativeLink);
    }
    assert.equal(links.size, 35);
    assert.equal(new Set(links.values()).size, links.size, "a page of its own each");
    const broken = (link) => workoutConfigProblems({ ...config.activities, gym: { ...gym, sessions: [{ ...gym.sessions[0], exercises: gym.sessions[0].exercises.map((exercise, index) => (index === 0 ? { ...exercise, link } : exercise)) }] } });
    for (const link of [undefined, "", "http://example.com/knaboj", "knäböj", "https://www.google.com/search?q=kn%C3%A4b%C3%B6j", "https://www.youtube.com/results?search_query=squat", "https://example.com/sok?query=squat", "https://example.com/squat (video)"]) {
      assert.deepEqual(broken(link), ["gym Knäböj: no page that shows it"], String(link));
    }
    assert.deepEqual(broken("https://example.com/exercises/squat"), []);
    const searched = gym.sessions.map((session) => ({ ...session, exercises: session.exercises.map((exercise) => (exercise.name === "Latsdrag" ? { ...exercise, alternativeLink: "https://example.com/?s=chins" } : exercise)) }));
    assert.deepEqual(workoutConfigProblems({ ...config.activities, gym: { ...gym, sessions: searched } }), ["gym Latsdrag: its alternative's page doesn't show it"]);
    const [routine, ...others] = stretch.routines;
    const unlinked = { ...routine, movements: routine.movements.map((movement, index) => (index === 3 ? { ...movement, link: undefined } : movement)) };
    assert.deepEqual(workoutConfigProblems({ ...config.activities, stretch: { ...stretch, routines: [unlinked, ...others] } }), ["stretch Katt–ko: no page that shows it"]);
  });

  it("render every exercise with its sets × repetitions and rest, a warm-up, a length and load guidance", () => {
    for (const [index, session] of gym.sessions.entries()) {
      const task = gymTask(session, gym, { weekdayIndex: index });
      const lines = task.description.split("\n");
      const exercises = lines.filter((line) => /^\d+\. /.test(line));

      assert.match(task.content, /^Gym – Helkropp [AB], (måndag|tisdag)$/);
      assert.match(lines[0], new RegExp(`^${session.name} – .+ · cirka \\d+ minuter$`));
      assert.match(task.description, /\nUppvärmning – \d+ minuter\n- /);
      assert.equal(exercises.length, session.exercises.length);
      assert.ok(exercises.length >= 4);
      for (const line of exercises) assert.match(line, EXERCISE_LINE);
      assert.match(task.description, /\nBelastning: .*repetitioner kvar i reserv/);
      assert.match(task.description, /\nMål: Utför alla set med kontrollerad teknik\.$/);
      assert.doesNotMatch(task.description, VAGUE);
      assert.doesNotMatch(task.description, /\d+\s?kg\b/, "no invented weights");
    }
  });

  it("gives alternatives only where equipment may be busy, and states per-side work", () => {
    const task = gymTask(gym.sessions[0], gym, { weekdayIndex: 0 });
    assert.match(task.description, /\n1\. \[Knäböj\]\(\S+\) – 3 × 8, vila 2 min\. .+ Alternativ: \[goblet squat med hantel\]\(https:\S+\)\.\n/);
    assert.match(task.description, /\n5\. \[Pallof press\]\(\S+\) – 3 × 12 per sida, vila 45 sek\./);
    assert.doesNotMatch(task.description, /\n3\. \[Hantelpress på bänk\].*Alternativ/);
  });

  it("estimates the session length from its work and rest", () => {
    assert.equal(estimateGymMinutes(gym.sessions[0]), 50);
    assert.equal(estimateGymMinutes(gym.sessions[0], { beforeGolf: true }), 45);
    assert.equal(estimateGymMinutes(gym.sessions[1]), 50);
  });

  it("the day before a round or competition, cuts a set from each leg exercise and says why", () => {
    const round = gymTask(gym.sessions[0], gym, { weekdayIndex: 1, beforeGolf: "round" });
    assert.match(round.description, /\nGolfrunda i morgon: benövningarna \(knäböj, rumänska marklyft med hantlar\) har ett set mindre/);
    assert.match(round.description, /\n1\. \[Knäböj\]\(\S+\) – 2 × 8, vila 2 min\./);
    assert.match(round.description, /\n2\. \[Rumänska marklyft med hantlar\]\(\S+\) – 2 × 10, vila 90 sek\./);
    assert.match(round.description, /\n3\. \[Hantelpress på bänk\]\(\S+\) – 3 × 10, vila 90 sek\./);
    const competition = gymTask(gym.sessions[1], gym, { weekdayIndex: 4, beforeGolf: "competition" });
    assert.match(competition.description, /\nTävling i morgon: benövningarna \(bulgarisk utfallsböj\)/);
    assert.match(competition.description, /\n3\. \[Bulgarisk utfallsböj\]\(\S+\) – 2 × 8 per sida/);
  });

  it("puts the session with less leg work on the day before golf", () => {
    const [legs, upper] = gym.sessions;
    const before = (dates) => (date) => (dates.includes(date) ? "round" : null);
    // Monday's alternating session would be the leg session; Tuesday is a round.
    const swapped = assignGymSessions(["2026-09-28", "2026-10-01"], gym.sessions, { golfNear: before(["2026-09-28"]) });
    assert.equal(swapped.get("2026-09-28"), upper);
    assert.equal(swapped.get("2026-10-01"), legs);
    const only = assignGymSessions(["2026-09-29"], gym.sessions, { golfNear: before(["2026-09-29"]) });
    assert.equal(only.get("2026-09-29"), upper);
    const free = assignGymSessions(["2026-09-28", "2026-10-01"], gym.sessions, { golfNear: () => null });
    assert.deepEqual([...free.values()], [legs, upper]);
  });

  /** The sessions of gym days in the programme, Monday to Sunday being 1 to 7, with golf near some of them. */
  const days = (dates, golf, shown, { isTask = false, kind = "round" } = {}) => {
    const sessions = gymWeek(gym, gym.programme.startsOn).sessions;
    const dayOf = (day) => addDays(gym.programme.startsOn, day - 1);
    const kept = shown && new Map(Object.entries(shown).map(([day, name]) => [dayOf(Number(day)), `Helkropp ${name}`]));
    const assigned = assignGymSessions(dates.map(dayOf), sessions, { golfNear: (date) => (golf.map(dayOf).includes(date) ? kind : null), kept, isFixed: () => isTask });
    return dates.map((day) => assigned.get(dayOf(day)).name.replace("Helkropp ", "")).join(" ");
  };

  it("spreads the leg sessions when one goes from the day before golf", () => {
    // In turn, when no golf is near.
    assert.equal(days([1, 2, 4, 6], []), "A1 B1 A2 B2");
    // The leg session of the day before a round trades places with the one that keeps it furthest from the other. Sunday is beside Monday.
    assert.equal(days([1, 2, 4, 6], [4]), "A1 B1 B2 A2");
    assert.equal(days([1, 3, 5, 7], [1]), "B1 A1 A2 B2");
    // Two rounds: each day before one has less leg work, one of them with a session the week has as it is.
    assert.equal(days([1, 2, 4, 6], [1, 4]), "B1 A1 B2 A2");
    // That alone would leave Monday's and Tuesday's leg sessions side by side, or Friday's and Saturday's. A new week spreads them, each kind in its own order.
    assert.equal(days([1, 2, 4, 7], [4]), "B1 A1 B2 A2");
    assert.equal(days([1, 5, 6, 7], [1, 2, 3]), "B1 A1 B2 A2");
    // In a week they have seen, only two trade places, and none that is a task.
    assert.equal(days([1, 2, 4, 7], [4], { 1: "A1", 2: "B1", 4: "A2", 7: "B2" }), "A1 A2 B1 B2");
    assert.equal(days([1, 2, 4, 7], [4], { 1: "A1", 2: "B1", 4: "A2", 7: "B2" }, { isTask: true }), "A1 B1 A2 B2");
    // With no day to trade with, it is one the week doesn't have yet.
    assert.equal(days([1], [1]), "B1");
    assert.equal(days([2, 4], [2, 4]), "B1 B2");
    // One more session beside a leg session isn't one too, when the week has neither yet.
    assert.equal(days([2, 3, 5], [], { 2: "A1", 5: "B1" }), "A1 B2 B1");
    assert.equal(days([2, 4, 5], [], { 2: "A1", 5: "B1" }), "A1 A2 B1");
  });

  it("near a competition, rather has a leg session less than two side by side", () => {
    const near = { kind: "competition" };
    // Of two that keep the leg sessions as far apart, the one after the competition gets this one.
    const week = { 1: "A1", 2: "B1", 4: "A2", 7: "B2" };
    assert.deepEqual([days([1, 2, 4, 7], [4], week), days([1, 2, 4, 7], [4], week, near)], ["A1 A2 B1 B2", "A1 B1 B2 A2"]);
    // Tuesday could only have it beside Monday's: the week gets the light session it doesn't have instead.
    const three = { 1: "A1", 2: "B1", 4: "A2" };
    assert.deepEqual([days([1, 2, 4], [4], three), days([1, 2, 4], [4], three, near)], ["A1 A2 B1", "A1 B1 B2"]);
    // So does a leg session the week has twice.
    const five = { 1: "A1", 2: "B1", 3: "A2", 4: "B2", 7: "A1" };
    assert.equal(days([1, 2, 3, 4, 7], [7], five, near), "A1 B1 A2 B2 B1");
    // Nothing changes for one that is light already, or a task that can't change.
    assert.equal(days([1, 2, 4, 7], [2, 7], week, near), "A1 B1 A2 B2");
    assert.equal(days([1, 2, 4, 7], [4], week, { ...near, isTask: true }), "A1 B1 A2 B2");
  });

  it("in a real week, never puts the leg session before a round and keeps no gym on round days", () => {
    for (const golf of [GOLF_ANSWER, COMPETITION_ANSWER]) {
      const { plan } = planFor({ golf, targets: { gym: 3 } });
      const rounds = plan.golf.days.filter((day) => ["round", "competition"].includes(day.role)).map((day) => day.date);
      for (const operation of plan.operations.filter((candidate) => candidate.activity === "gym")) {
        assert.ok(!rounds.includes(operation.date), `gym on round day ${operation.date}`);
        const tomorrow = new Date(Date.parse(`${operation.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        if (rounds.includes(tomorrow)) {
          assert.match(operation.payload.content, /Helkropp B/, operation.payload.content);
          assert.match(operation.payload.description, /(Golfrunda|Tävling) i morgon:/);
        }
      }
    }
  });

  it("when the user moves gym to the day before the competition, the task lightens the legs", () => {
    const { inputs, plan } = planFor({ golf: COMPETITION_ANSWER });
    const from = plan.placements.find((entry) => entry.activity === "gym").date;
    const fromDay = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"][(Date.parse(`${from}T00:00:00Z`) - Date.parse(`${WEEK}T00:00:00Z`)) / 86_400_000];
    const changed = applyWeeklyPlanChanges(inputs, plan, { moves: [{ activity: "gym", from: fromDay, to: "friday" }] }, { config, food });
    const revised = buildWeeklyPlan(changed.inputs, { config, food });
    const friday = revised.operations.find((operation) => operation.activity === "gym" && operation.date === "2026-10-02");
    assert.match(friday.payload.description, /\nTävling i morgon: benövningarna/);
  });
});

describe("stretching sessions", () => {
  it("are complete 15-minute routines of named movements with doses, sides and cues", () => {
    assert.equal(stretch.minutes, 15);
    assert.ok(stretch.routines.length >= 3);
    for (const routine of stretch.routines) {
      assert.ok(Math.abs(estimateStretchMinutes(routine) - 15) <= 2, `${routine.name}: ${estimateStretchMinutes(routine)} min`);
      const task = stretchTask(routine, stretch, { weekdayIndex: 1 });
      const lines = task.description.split("\n");
      const movements = lines.filter((line) => /^\d+\. /.test(line));

      assert.equal(task.content, "Rörlighet – Tisdag, 15 minuter");
      assert.equal(lines[0], `${routine.name} · 15 minuter`);
      assert.equal(movements.length, routine.movements.length);
      assert.ok(movements.length >= 5);
      for (const line of movements) assert.match(line, MOVEMENT_LINE);
      for (const movement of routine.movements.filter((candidate) => candidate.perSide)) {
        assert.ok(movements.some((line) => line.includes(movement.name) && line.includes("per sida")), movement.name);
      }
      assert.doesNotMatch(task.description, VAGUE);
    }
  });

  it("writes the example movements the way the user asked for them", () => {
    const task = stretchTask(stretch.routines[0], stretch, { weekdayIndex: 1 });
    assert.match(task.description, /\n1\. \[Höftböjarstretch i utfallsställning\]\(\S+\) – 2 × 45 sek per sida\. Håll bäckenet neutralt/);
    assert.match(task.description, /\n2\. \[Bröstryggsrotation på alla fyra\]\(\S+\) – 10 repetitioner per sida\./);
    assert.match(task.description, /\n4\. \[Katt–ko\]\(\S+\) – 10 långsamma repetitioner\./);
    assert.match(task.description, /\n5\. \[Bröststretch i dörröppning\]\(\S+\) – 2 × 30 sek per sida\./);
  });

  it("rotates the routines through a week of daily stretching", () => {
    const { plan } = planFor({ targets: { stretch: 7 } });
    const stretches = plan.operations.filter((operation) => operation.activity === "stretch");
    assert.equal(stretches.length, 7);
    const routines = new Set(stretches.map((operation) => operation.payload.description.split("\n")[0]));
    assert.equal(routines.size, stretch.routines.length);
    for (const operation of stretches) assert.match(operation.payload.content, /^Rörlighet – (Måndag|Tisdag|Onsdag|Torsdag|Fredag|Lördag|Söndag), 15 minuter$/);
  });
});
