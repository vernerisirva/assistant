// A golf session that moves goes to exactly the day the user says, and only the two days it is about change. In a week
// with several golf-free days the planner used to choose which of them stayed free, the new day included, so a move was
// announced and not made. The plan here waits for its review. Everything runs on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWeek } from "./fixtures/applied-week.mjs";

const DAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const golf = (replyText, change) => ({ golf: { replyText, ...change } });
const move = (from, to) => golf(`Move the golf from ${from} to ${to}`, { moves: [{ from, to }] });
const golfDays = (activeDays) => golf(`${activeDays} golf days`, { activeDays });
const ROUND = golf("18 holes on Tuesday", { addRounds: [{ day: "tuesday", holes: 18 }] });
const LESSON = golf("Lesson on Wednesday", { addLessons: [{ day: "wednesday" }] });

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const latest = () => week.plan().versions.at(-1);
/** What golf each day has: { monday: "practice wedges", tuesday: "round", wednesday: "free", … }. */
const golfWeek = () =>
  Object.fromEntries(latest().plan.golf.days.map(({ date, role, kind }) => [DAY_NAMES[week.dates().indexOf(date)], ["rest", "off"].includes(role) ? "free" : role === "practice" ? `practice ${kind}` : role]));
async function say(...turns) {
  let shown = await week.propose(turns[0]);
  for (const turn of turns.slice(1)) shown = await week.revise(shown.version, turn);
  return shown;
}
const freeDays = () => DAY_NAMES.filter((day) => golfWeek()[day] === "free");

describe("golf moves to the day they say, and the rest of the week stays", () => {
  for (const [title, setup, from, to] of [
    ["practice to the last of two golf-free days", [golfDays(5)], "friday", "sunday"],
    ["practice to the first of two golf-free days", [golfDays(5)], "friday", "saturday"],
    ["practice to each of four golf-free days", [golfDays(3)], "monday", "thursday"],
    ["practice to each of four golf-free days", [golfDays(3)], "monday", "saturday"],
    ["practice to the golf-free day after a round", [golfDays(5), ROUND], "friday", "wednesday"],
    ["a round to the only golf-free day", [ROUND], "tuesday", "wednesday"],
    ["a round to one of two golf-free days", [golfDays(5), ROUND], "tuesday", "sunday"],
    ["a lesson to a golf-free day", [golfDays(4), LESSON], "wednesday", "saturday"],
    ["practice when a golf-free day of their own stays", [golfDays(5), golf("Wednesday golf-free", { restDay: "wednesday" })], "friday", "sunday"],
    ["practice to a day they had skipped", [golfDays(5), { skipDays: ["sunday"] }], "friday", "sunday"],
    ["practice to a day with practice, so the two trade places", [golfDays(5)], "monday", "thursday"],
  ]) {
    it(`${title}: ${from} → ${to}`, async () => {
      await say(...setup);
      const before = golfWeek();
      assert.notEqual(before[from], "free");
      const shown = await week.revise(latest().version, move(from, to));
      const short = (day) => day[0].toUpperCase() + day.slice(1, 3);
      assert.match(shown.telegramText, new RegExp(`^Changes: Golf: .* ${short(from)} → ${short(to)}$`, "m"));
      const after = golfWeek();
      assert.deepEqual(after, { ...before, [from]: before[to], [to]: before[from] });
    });
  }

  it("stays there when the week changes afterwards", async () => {
    await say(golfDays(5), move("friday", "sunday"), golf("Focus on putting", { focus: ["Putting"] }), { targets: { gym: 3 } });
    assert.deepEqual(freeDays(), ["friday", "saturday"]);
    await week.revise(latest().version, golf("9 holes on Monday", { addRounds: [{ day: "monday", holes: 9 }] }));
    assert.notEqual(golfWeek().sunday, "free");
  });

  it("can be moved again, and back", async () => {
    await say(golfDays(5), move("friday", "sunday"), move("sunday", "saturday"));
    assert.deepEqual(freeDays(), ["friday", "sunday"]);
    await week.revise(latest().version, move("saturday", "friday"));
    assert.deepEqual(freeDays(), ["saturday", "sunday"]);
  });
});

describe("a golf-free day they name", () => {
  it("calls off what they had there before, and says so", async () => {
    for (const [plays, off] of [[golf("18 holes on Thursday", { addRounds: [{ day: "thursday", holes: 18 }] }), "18 holes"], [golf("Lesson on Thursday", { addLessons: [{ day: "thursday" }] }), "lesson"]]) {
      week.cleanup();
      week = createWeek();
      await say(plays);
      assert.notEqual(golfWeek().thursday, "free");
      const shown = await week.revise(2, golf("Make Thursday golf-free after all", { restDay: "thursday" }));
      assert.match(shown.telegramText, new RegExp(`^Changes: Golf: rest day Thu \\(${off} off\\)$`, "m"));
      assert.equal(golfWeek().thursday, "free");
    }
  });

  it("does the same to an applied plan, and changes nothing else", async () => {
    await week.apply();
    week.on("tue");
    await week.approve(await week.reconcile(golf("18 holes on Thursday", { addRounds: [{ day: "thursday", holes: 18 }] })));
    const free = await week.reconcile(golf("Thursday golf-free after all", { restDay: "thursday" }));
    assert.match(free.telegramText, /Your change: Golf: rest day Thu \(18 holes off\)/);
    assert.deepEqual(week.changes(), ["- golf:thu"]);
  });

  for (const [what, first] of [
    ["practice", { note: "x", skip: [{ activity: "gym", day: "saturday" }] }],
    ["round", golf("18 holes on Thursday", { addRounds: [{ day: "thursday", holes: 18 }] })],
    ["lesson", golf("Lesson on Thursday", { addLessons: [{ day: "thursday" }] })],
  ]) {
    it(`takes a ${what} that moves off it, and the practice there gets the old golf-free day`, async () => {
      const change = golf(`Move Thursday's ${what} to Saturday and keep Thursday golf-free`, { moves: [{ from: "thursday", to: "saturday" }], restDay: "thursday" });
      const shown = await say(first, change);
      assert.equal(shown.status, "pending", shown.telegramText);
      assert.deepEqual(freeDays(), ["thursday"]);
      assert.match(golfWeek().saturday, new RegExp(`^${what}`));

      for (const [setup, expected] of [
        [undefined, ["golf:sat → golf:sun", "golf:thu → golf:sat"]],
        // No golf-free day to give it: the session that comes takes its place.
        [golfDays(7), ["- golf:thu", "golf:sat"]],
      ]) {
        week.cleanup();
        week = createWeek();
        await week.apply({ revise: setup });
        week.on("tue");
        const set = await week.reconcile(first);
        if (set.status === "proposed") await week.approve(set);
        const moved = await week.reconcile(change);
        assert.equal(moved.status, "proposed", moved.telegramText);
        assert.deepEqual(week.changes(), expected);
      }
    });
  }

  it("is still asked about when the same message has golf there", async () => {
    const asked = await say(golf("18 holes on Thursday, and Thursday golf-free", { rounds: [{ day: "thursday", holes: 18 }], restDay: "thursday" }));
    assert.equal(asked.status, "clarify");
    assert.match(asked.telegramText, /You're playing on Thursday\. Which day should be golf-free\?/);
  });
});
