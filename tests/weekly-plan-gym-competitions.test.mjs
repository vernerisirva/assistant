// Gym keeps off golf competitions: it goes to another day of the same week and takes its mobility along, with little leg work close
// to a competition and one day a week left free. An ordinary round changes nothing, and a day or number the user asks for stands.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DAYS, createWeek } from "./fixtures/applied-week.mjs";
import { applyWeeklyPlanChanges, buildInitialPlanInputs, buildWeeklyPlan } from "../scripts/lib/weekly-plan.mjs";
import { applyGolfChanges, emptyGolfInputs } from "../scripts/lib/golf-week.mjs";
import { addDays, weekDates } from "../scripts/lib/weekly-plan-dates.mjs";

const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
const food = JSON.parse(readFileSync("config/food-planning.json", "utf8"));
/** The first week of the gym programme, for someone with four gym days a week and mobility on those. A1 and A2 have the most leg work. */
const WEEK = "2027-01-04";
const DATES = weekDates(WEEK);
const USUAL = { targets: { gym: 4, stretch: 4, mealPrep: 2 }, stretchOnGymDays: true, since: "2026-12-28T16:00:00.000Z" };
const GYM_DAYS = { preferredDays: ["tuesday", "thursday", "sunday"], avoidDays: [] };
const NORMAL = "A1 B1 – A2 – – B2";

const full = (day) => ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"][DAYS.indexOf(day)];
const dateOf = (day) => DATES[DAYS.indexOf(day)];
/** Golf as the user says it: `golf("competition", "sat", "sun")`, `golf(9, "tue")`. */
const golf = (kind, ...days) => ({
  golf: {
    replyText: days.map((day) => (kind === "competition" ? `Competition on ${full(day)}` : `${kind} holes on ${full(day)}`)).join(" and "),
    addRounds: days.map((day) => ({ day: full(day), ...(kind === "competition" ? { competition: true } : { holes: kind }) })),
  },
});
const noCompetition = (day) => ({ golf: { replyText: `No competition on ${full(day)} after all`, skip: [full(day)] } });
const load = (kind, ...days) => ({ days: Object.fromEntries(days.map((day) => [full(day), kind])) });
const move = (activity, from, to) => ({ moves: [{ activity, from: full(from), to: full(to) }] });

const planOf = (inputs) => ({ inputs, plan: buildWeeklyPlan(inputs, { config, food }) });
/** A new plan, with golf it knows from the start. */
function newWeek(known = null, input = {}, options = {}) {
  const inputs = buildInitialPlanInputs({ weekStart: WEEK, preferences: { gym: GYM_DAYS }, ...input }, { config, food, weekStart: WEEK, usual: USUAL, ...options });
  inputs.golf = known ? applyGolfChanges(emptyGolfInputs(config), known.golf, { weekStart: WEEK }).golf : emptyGolfInputs(config);
  return planOf(inputs);
}
/** A plan the user has seen and that waits, after each of their changes. */
const tell = (week, ...changes) =>
  changes.reduce((state, change) => {
    const { inputs, summary } = applyWeeklyPlanChanges(state.inputs, state.plan, change, { config, food, usual: USUAL, now: new Date("2027-01-02T10:00:00.000Z"), golfContext: { today: "2027-01-02" } });
    return { ...planOf(inputs), summary };
  }, week);
/** What the user reads about gym, but for the days themselves. */
const said = ({ summary = [], plan }) => [...summary, ...plan.notes].filter((line) => /gym/i.test(line)).join(" · ");
const days = ({ plan }, activity) => plan.operations.filter((operation) => operation.activity === activity).map((operation) => operation.date);
const sessionOn = ({ plan }, date) => plan.operations.find((operation) => operation.opId === `gym:${date}`)?.payload.content.replace("Gym – Helkropp ", "");
const playsOn = ({ plan }, date) => ({ competition: "C", round: "o" })[plan.golf.days.find((day) => day.date === date)?.role];
/** Monday to Sunday: gym by its session, C for a competition and o for an ordinary round. Mobility is on the gym days and on no others. */
function picture(week) {
  assert.deepEqual(days(week, "stretch"), days(week, "gym"), "mobility follows the gym");
  return DATES.map((date) => [playsOn(week, date), sessionOn(week, date)].filter(Boolean).join("+") || "–").join(" ");
}

describe("one competition in the week", () => {
  // Every day of the week: a plan that knows of it from the start, and one that was shown first, with what is said of the change.
  for (const [day, known, told, line] of [
    ["mon", "C A1 – B1 A2 – B2", "C B1 – A2 – A1 B2", "Gym Mon → Sat"],
    ["tue", "B1 C – B2 A1 – A2", "B2 C – A2 B1 – A1", "Gym Tue → Fri"],
    ["wed", "A1 – C B1 A2 – B2", "A1 B1 C A2 – – B2", ""],
    ["thu", "A1 B1 – C A2 – B2", "A1 B1 – C A2 – B2", "Gym Thu → Fri"],
    ["fri", "B1 A1 – B2 C – A2", "A1 B1 – B2 C – A2", ""],
    ["sat", "A1 B1 – A2 – C B2", "A1 B1 – A2 – C B2", ""],
    ["sun", "A1 B1 – A2 B2 – C", "A1 B1 – A2 B2 – C", "Gym Sun → Fri"],
  ]) {
    it(`on ${full(day)} leaves four sessions around it`, () => {
      const fromTheStart = newWeek(golf("competition", day));
      assert.equal(picture(fromTheStart), known);
      assert.equal(said(fromTheStart), "");
      const later = tell(newWeek(), golf("competition", day));
      assert.equal(picture(later), told);
      assert.equal(said(later), line);
    });
  }

  it("counts one that is a golf task of theirs in Todoist, also when they only say how many holes", () => {
    const inTodoist = (content) => ({ existingTasks: [{ content, due: { date: dateOf("sun") } }] });
    for (const content of ["Golf — Competition", "Golf – tävling"]) {
      assert.equal(picture(newWeek(null, inTodoist(content))), "A1 B1 – A2 B2 – –", content);
      assert.equal(picture(newWeek(golf(18, "sun"), inTodoist(content))), "A1 B1 – A2 – B2 –", content);
    }
    assert.equal(picture(newWeek(null, inTodoist("Golf med Anna"))), NORMAL);
  });

  it("moves nothing for one they only might play, until they do", () => {
    const maybe = tell(newWeek(), { golf: { replyText: "Maybe a competition on Sunday", addRounds: [{ day: "sunday", competition: true, tentative: true }] } });
    assert.equal(picture(maybe), NORMAL);
    assert.equal(picture(tell(maybe, golf("competition", "sun"))), "A1 B1 – A2 B2 – C");
  });

  it("moves gym once a round they named becomes one", () => {
    const round = tell(newWeek(), golf(18, "sun"));
    assert.equal(picture(round), "A1 B1 – A2 – – o+B2");
    const competition = tell(round, golf("competition", "sun"));
    assert.equal(picture(competition), "A1 B1 – A2 B2 – C");
    assert.equal(said(competition), "Gym Sun → Fri");
  });

  it("moves nothing back when it is off, and moves gym again when it changes days", () => {
    const moved = tell(newWeek(), golf("competition", "sun"));
    assert.equal(picture(tell(moved, noCompetition("sun"))), "A1 B1 – A2 B2 – –");
    const toFriday = tell(moved, { golf: { replyText: "The competition is on Friday, not on Sunday", moves: [{ from: "sunday", to: "friday" }] } });
    assert.equal(picture(toFriday), "A1 B1 – B2 C – A2");
    assert.equal(said(toFriday), "Gym Fri → Sun");
  });

  it("lets a session that moves keep its exercises and its mobility routine", () => {
    const shown = newWeek();
    const routine = (week, date) => week.plan.operations.find((operation) => operation.opId === `stretch:${date}`).payload.description;
    const moved = tell(shown, golf("competition", "sun"));
    const text = (week, date) => week.plan.operations.find((operation) => operation.opId === `gym:${date}`).payload;
    assert.deepEqual(text(moved, dateOf("fri")), { ...text(shown, dateOf("sun")), due_string: dateOf("fri") });
    assert.equal(routine(moved, dateOf("fri")), routine(shown, dateOf("sun")));
  });
});

describe("several competitions in the week", () => {
  const FULL = (count, on) => `Only ${count} of 4 gym sessions: you compete on ${on}, and one day stays free for recovery.`;
  for (const [title, on, known, told, line, note = ""] of [
    ["a weekend of two leaves four sessions and a free Friday", ["sat", "sun"], "A1 B1 A2 B2 – C C", "A1 B1 B2 A2 – C C", "Gym Sun → Wed"],
    ["Friday and Saturday leave four", ["fri", "sat"], "B1 A1 – B2 C C A2", "A1 B1 – B2 C C A2", ""],
    ["Wednesday and Sunday leave four", ["wed", "sun"], "A1 B1 C A2 B2 – C", "A1 B1 C A2 B2 – C", "Gym Sun → Fri"],
    ["leg work goes after them rather than between two", ["tue", "thu", "fri"], "B1 C – C C B2 A1", "B1 C – C C A2 B2", "Gym Thu → Sat", FULL(3, "Tue, Thu, Fri")],
    ["three days from Friday leave three, and a free day", ["fri", "sat", "sun"], "A1 B1 A2 – C C C", "A1 B1 – B2 C C C", "", FULL(3, "Fri, Sat, Sun")],
    ["four days from Thursday leave two", ["thu", "fri", "sat", "sun"], "A1 B1 – C C C C", "A1 B1 – C C C C", "", FULL(2, "Thu, Fri, Sat, Sun")],
    ["a whole week of them leaves none", DAYS, "C C C C C C C", "C C C C C C C", "", FULL(0, "Mon, Tue, Wed, Thu, Fri, Sat, Sun")],
  ]) {
    it(title, () => {
      const fromTheStart = newWeek(golf("competition", ...on));
      assert.equal(picture(fromTheStart), known);
      assert.equal(said(fromTheStart), note);
      const later = tell(newWeek(), golf("competition", ...on));
      assert.equal(picture(later), told);
      assert.equal(said(later), [line, note].filter(Boolean).join(" · "));
    });
  }

  it("moves gym again for one they tell of later, and has a session back that didn't fit", () => {
    const second = tell(newWeek(), golf("competition", "sun"), golf("competition", "fri"));
    assert.equal(picture(second), "A1 A2 – B1 C B2 C");
    assert.equal(said(second), "Gym Fri → Sat");
    const three = tell(newWeek(), golf("competition", "fri", "sat", "sun"));
    assert.equal(days(three, "gym").length, 3);
    const back = tell(three, noCompetition("fri"));
    assert.equal(picture(back), "A1 B1 A2 B2 – C C");
    assert.equal(said(back), "");
  });

  it("in any week of them: no gym then, little leg work the day before, a free day, and four sessions when they fit", () => {
    const shown = newWeek();
    for (let bits = 1; bits < 128; bits += 1) {
      const on = DAYS.filter((_, index) => bits & (1 << index));
      const competitions = on.map(dateOf);
      const most = Math.max(0, Math.min(4, 6 - on.length));
      for (const [how, week] of [["known", newWeek(golf("competition", ...on))], ["told", tell(shown, golf("competition", ...on))]]) {
        const label = `${how}: ${picture(week)}`;
        const gym = days(week, "gym");
        assert.ok(!gym.some((date) => competitions.includes(date)), label);
        assert.ok(!gym.some((date) => competitions.includes(addDays(date, 1)) && /^A/.test(sessionOn(week, date))), label);
        // A session they have seen never goes for the free day's sake alone.
        if (how === "known") assert.equal(gym.length, most, label);
        else assert.ok(gym.length >= most && days(shown, "gym").every((date) => gym.includes(date) || competitions.includes(date)), label);
        assert.equal(said(week).split("Only ").length - 1, gym.length < 4 ? 1 : 0, `${label} ${said(week)}`);
      }
    }
  });
});

describe("ordinary rounds", () => {
  it("of 9 and 18 holes share their day with gym", () => {
    for (const holes of [9, 18]) {
      const rounds = golf(holes, "thu", "sun");
      assert.equal(picture(newWeek(rounds)), "A1 B1 – o+A2 – – o+B2");
      assert.equal(picture(tell(newWeek(), rounds)), "A1 B1 – o+A2 – – o+B2");
    }
  });

  it("stay with their gym when another day of the week has a competition", () => {
    const week = tell(newWeek(), golf(18, "thu"), golf("competition", "sun"));
    assert.equal(picture(week), "A1 B1 – o+A2 – B2 C");
    assert.equal(said(week), "Gym Sun → Sat");
  });

  it("change nothing they didn't change before, in any week of them", () => {
    const without = ({ inputs: { gymOffCompetitions, ...inputs } }) => {
      assert.equal(gymOffCompetitions, true);
      return planOf(inputs);
    };
    const same = (week, before, label) => assert.equal(JSON.stringify([week.plan.operations, week.plan.notes]), JSON.stringify([before.plan.operations, before.plan.notes]), label);
    const shown = newWeek();
    const before = without(shown);
    for (let bits = 1; bits < 128; bits += 1) {
      const rounds = golf(bits % 2 ? 9 : 18, ...DAYS.filter((_, index) => bits & (1 << index)));
      const known = newWeek(rounds);
      same(known, without(known), picture(known));
      const told = tell(shown, rounds);
      same(told, tell(before, rounds), picture(told));
      assert.deepEqual(days(told, "gym"), days(shown, "gym"));
    }
  });
});

describe("a week with little room", () => {
  const room = (count, on) => `Only room for ${count} of 4 gym sessions, as you compete on ${on}.`;
  for (const [title, input, on, known, told, line, note = ""] of [
    ["uses a day that is heavy at work rather than leave a session out", load("heavy", "wed", "fri"), ["sun"], "A1 B1 – A2 – B2 C", "A1 B1 – A2 – B2 C", "Gym Sun → Sat"],
    ["has fewer when they are away from Wednesday to Friday", load("unavailable", "wed", "thu", "fri"), ["sun"], "A1 B1 – – – B2 C", "A1 B1 – – – B2 C", "", room(3, "Sun")],
    ["has fewer when two days off meet a weekend of competitions", load("unavailable", "tue", "wed"), ["sat", "sun"], "A1 – – A2 B1 C C", "A1 – – A2 B1 C C", "", room(3, "Sat, Sun")],
    ["leaves the days they avoid alone", { preferences: { gym: { ...GYM_DAYS, avoidDays: ["wednesday", "friday", "saturday"] } } }, ["sun"], "A1 B1 – A2 – – C", "A1 B1 – A2 – – C", "", room(3, "Sun")],
  ]) {
    it(title, () => {
      const fromTheStart = newWeek(golf("competition", ...on), input);
      assert.equal(picture(fromTheStart), known);
      assert.equal(said(fromTheStart), note);
      const later = tell(newWeek(null, input), golf("competition", ...on));
      assert.equal(picture(later), told);
      assert.equal(said(later), [line, note].filter(Boolean).join(" · "));
    });
  }

  it("doesn't use a day they skip gym on", () => {
    const week = tell(newWeek(), { skip: [{ activity: "gym", day: "friday" }] }, golf("competition", "sun"));
    assert.equal(picture(week), "A1 B1 – A2 – B2 C");
  });

  it("plans no gym because of a competition when they want none", () => {
    assert.equal(picture(tell(newWeek(), { targets: { gym: 0 } }, golf("competition", "sun"))), "– – – – – – C");
  });
});

describe("what the user says themselves", () => {
  const onSunday = golf("competition", "sun");
  const gymOn = (...on) => ({ activityDays: { gym: on.map(full) } });
  for (const [title, changes, expected, line] of [
    ["a gym day they chose before stays, and the plan says so", [gymOn("mon", "wed", "fri", "sun"), onSunday], "A1 – B1 – A2 – C+B2", "Gym stays on Sun, as you chose that day"],
    ["so does one they add in the same words", [{ ...onSunday, add: [{ activity: "gym", day: "sunday" }] }], "A1 B1 – A2 – – C+B2", "Gym Sun stays"],
    ["they can move gym onto the competition afterwards", [onSunday, move("gym", "fri", "sun")], "A1 B1 – A2 – – C+B2", "Gym Fri → Sun"],
    ["gym that is there on their word has little leg work too", [gymOn("mon", "thu", "sun"), golf("competition", "thu")], "A1 – – C+B1 – – B2", "Gym stays on Thu, as you chose that day"],
    ["fewer sessions in the same words leave out the one on the day", [{ ...golf("competition", "thu"), targets: { gym: 3 } }], "A1 B1 – C – – B2", "Gym 4 → 3"],
    ["a number they ask for uses the day that was to stay free", [golf("competition", "fri", "sat", "sun"), { targets: { gym: 4 } }], "A1 B1 A2 B2 C C C", ""],
    ["and a competition day when nothing else is left", [golf("competition", "fri", "sat", "sun"), { targets: { gym: 5 } }], "A1 B1 A2 B2 C C C+B1", "Gym 4 → 5 · Gym is on Sun too, although you compete then: 5 sessions don't fit otherwise."],
  ]) {
    it(title, () => {
      const week = tell(newWeek(), ...changes);
      assert.equal(picture(week), expected);
      assert.equal(said(week), line);
    });
  }

  it("comes from the assistant as the golf alone, with the number when they ask for one", () => {
    const guide = readFileSync("agents/personal/guides/weekly-plan.md", "utf8");
    assert.match(guide, /\n- Gym keeps off competition days by itself: send `Saturday is now a competition` as the golf change alone, and gym only when they say something about it\./);
    assert.match(guide, /\(`Gym 4 times anyway` → `targets`\)/);
  });

  it("holds for a plan they ask for in chat, with their number in it", () => {
    const week = newWeek(golf("competition", "fri", "sat", "sun"), { targets: { gym: 4 } }, { asked: true });
    assert.equal(picture(week), "A1 B1 A2 B2 C C C");
  });
});

describe("a week whose tasks are in Todoist", () => {
  let week;
  beforeEach(async () => {
    week = createWeek();
    await week.apply({ saturday: "2027-01-02", input: { targets: { gym: 4, stretch: "gym-days" }, preferences: { gym: GYM_DAYS } } });
    week.on("mon");
  });
  afterEach(() => week.cleanup());

  /** Monday to Sunday, as `picture`, of the gym tasks Todoist has now; then the days with mobility. */
  const inTodoist = () => {
    const on = (day, label) => week.todoist.tasks.filter((task) => task.due.date.slice(0, 10) === week.dates()[DAYS.indexOf(day)] && task.content.startsWith(label));
    const names = DAYS.map((day) => on(day, "Gym").map((task) => task.content.replace("Gym – Helkropp ", "")).join("+") || "–");
    return `${names.join(" ")} | ${DAYS.filter((day) => on(day, "Rörlighet").length > 0).join(" ")}`;
  };
  const line = (shown) => shown.telegramText.match(/^Your change: (.*)$/m)[1];
  const REPLAN = { replan: "Re-plan the rest of the week" };
  const RULE = { replyText: "From now on, gym four times a week and mobility only on the gym days", gym: 4, stretch: "gym-days" };
  const inGym = () => week.changes().filter((change) => /gym|stretch/.test(change));
  async function approved(change) {
    const before = JSON.stringify(week.todoist.tasks);
    const proposal = await week.reconcile(change);
    assert.equal(JSON.stringify(week.todoist.tasks), before, "nothing changes before their yes");
    assert.equal((await week.approve(proposal)).status, "applied");
    return proposal;
  }

  it("moves the gym task and its mobility, and nothing else, once they approve", async () => {
    assert.equal(inTodoist(), "A1 B1 – A2 – – B2 | mon tue thu sun");
    const gym = structuredClone(week.task("gym:sun"));
    const proposal = await approved(golf("competition", "sun"));
    assert.equal(line(proposal), "Golf: + Sun competition · Gym Sun → Fri");
    assert.deepEqual(week.changes(), ["+ golf:sun", "gym:sun → gym:fri", "stretch:sun → stretch:fri"]);
    assert.equal(inTodoist(), "A1 B1 – A2 B2 – – | mon tue thu fri");
    const moved = week.todoist.tasks.find((task) => task.id === gym.id);
    assert.deepEqual([moved.content, moved.description, moved.due.date], [gym.content, gym.description, dateOf("fri")], "the same session");
  });

  it("lets two sessions trade exercises in place for less leg work the day before", async () => {
    const proposal = await approved(golf("competition", "fri"));
    assert.equal(line(proposal), "Golf: + Fri competition · Less leg work in the gym on Thu, so close to a competition");
    assert.deepEqual(inGym(), ["gym:sun", "gym:thu"]);
    assert.match(proposal.telegramText, /\n• Thu 7 Jan — Gym – Helkropp A2 → Gym – Helkropp B2 \(title, details\), now Helkropp B2 – /);
    assert.equal(inTodoist(), "A1 B1 – B2 – – A2 | mon tue thu sun");
    assert.match(week.task("gym:thu").description, /\nTävling i morgon: /);
  });

  it("does so as well when the only days left are the day before one", async () => {
    const proposal = await approved(golf("competition", "thu", "sat"));
    assert.match(line(proposal), / · Gym Thu → Fri · Less leg work in the gym on Fri, so close to a competition$/);
    assert.deepEqual(inGym(), ["gym:sun", "gym:thu → gym:fri", "stretch:thu → stretch:fri"]);
    assert.equal(inTodoist(), "A1 B1 – – B2 – A2 | mon tue fri sun");
  });

  it("takes one away with its mobility when four don't fit, and says why", async () => {
    const proposal = await approved(golf("competition", "fri", "sat", "sun"));
    assert.match(line(proposal), / · Only 3 of 4 gym sessions: you compete on Fri, Sat, Sun, and one day stays free for recovery\. · /);
    assert.deepEqual(inGym(), ["- gym:sun", "- stretch:sun", "gym:thu"]);
    assert.equal(inTodoist(), "A1 B1 – B2 – – – | mon tue thu");
  });

  it("does so when four a week is what they usually want, but not when they ask for four this week", async () => {
    assert.equal((await week.reconcile({ usual: RULE })).status, "saved");
    const fewer = await week.propose(golf("competition", "fri", "sat", "sun"), { saturday: "2027-01-09", input: { preferences: { gym: GYM_DAYS } } });
    const gym = () => week.planned().filter((entry) => /^gym/.test(entry));
    assert.deepEqual(gym(), ["gym:mon", "gym:thu", "gym:tue"]);
    // The plan counts what the week has, and says why it isn't four.
    assert.match(fewer.telegramText, /\nGym 3 · Stretch 3 · Meal prep 2\n[^]*\nNote: Only 3 of 4 gym sessions: /);
    const asked = await week.revise(2, { targets: { gym: 4 } });
    assert.deepEqual(gym(), ["gym:mon", "gym:thu", "gym:tue", "gym:wed"]);
    assert.match(asked.telegramText, /\nGym 4 · Stretch 4 · Meal prep 2\n/);
  });

  it("has four again the week after competitions left fewer", async () => {
    await week.reconcile({ usual: RULE });
    await week.propose(golf("competition", "fri", "sat", "sun"), { saturday: "2027-01-09" });
    assert.equal((await week.accept("OK", 2)).status, "applied");
    const next = await week.propose(golf(18, "sat"), { saturday: "2027-01-16" });
    assert.match(next.telegramText, /\nGym 4 · Stretch 4 · Meal prep 2\n/);
  });

  it("uses only the days that are left", async () => {
    week.on("sat");
    assert.equal(line(await approved(golf("competition", "sun"))), "Golf: + Sun competition · Gym Sun → Sat");
    assert.equal(inTodoist(), "A1 B1 – A2 – B2 – | mon tue thu sat");
  });

  it("has none left on the day itself", async () => {
    week.on("sun");
    assert.equal(line(await approved(golf("competition", "sun"))), "Golf: + Sun competition · Only room for 3 of 4 gym sessions, as you compete on Sun.");
    assert.equal(inTodoist(), "A1 B1 – A2 – – – | mon tue thu");
  });

  // What is no longer the plan's stays where it is, and a new day is chosen around it.
  for (const [title, byHand, changes, expected] of [
    ["gym that is done stays done", () => week.todoist.complete(week.task("gym:sun").id), [], "A1 B1 – A2 – – – | mon tue thu sun"],
    ["gym they removed isn't added elsewhere", () => week.todoist.remove(week.task("gym:sun").id), [], "A1 B1 – A2 – – – | mon tue thu sun"],
    ["gym they rewrote stays on its day", () => week.todoist.edit(week.task("gym:sun").id, { description: "Mitt eget pass" }), [], "A1 B1 – A2 – – B2 | mon tue thu sun"],
    ["gym they moved themselves stays there", () => week.move("gym:sun", "sat"), [], "A1 B1 – A2 – B2 – | mon tue thu sun"],
    ["another session they moved to Friday counts there", () => week.move("gym:thu", "fri"), ["gym:sun → gym:wed", "stretch:sun → stretch:wed"], "A1 B1 B2 – A2 – – | mon tue wed thu"],
    ["gym of their own on Friday counts too", () => week.todoist.addOwn("Gym med Anna", dateOf("fri")), ["gym:sun → gym:wed", "stretch:sun → stretch:wed"], "A1 B1 B2 A2 Gym med Anna – – | mon tue wed thu"],
    ["mobility that is done isn't done twice", () => week.todoist.complete(week.task("stretch:sun").id), ["gym:sun → gym:fri"], "A1 B1 – A2 B2 – – | mon tue thu"],
    ["mobility of their own on the new day is enough", () => week.todoist.addOwn("Rörlighet hemma", dateOf("fri")), ["- stretch:sun", "gym:sun → gym:fri"], "A1 B1 – A2 B2 – – | mon tue thu fri"],
  ]) {
    it(title, async () => {
      byHand();
      await approved(golf("competition", "sun"));
      assert.deepEqual(inGym(), changes);
      assert.equal(inTodoist(), expected);
    });
  }

  // The day that stays free is counted from what Todoist has, not from what was planned.
  for (const [title, today, byHand, on, expected] of [
    ["moved", "mon", () => week.move("gym:thu", "fri"), ["sat", "sun"], "A1 B1 B2 – A2 – – | mon tue wed thu"],
    ["removed", "mon", () => week.todoist.remove(week.task("gym:thu").id), ["fri", "sat", "sun"], "A1 B1 B2 – – – – | mon tue wed thu"],
    ["missed", "wed", () => week.todoist.complete(week.task("gym:tue").id), ["fri", "sat", "sun"], "A1 – A2 B2 – – – | mon tue wed thu"],
  ]) {
    it(`finds a day for gym when a session they ${title} leaves one free`, async () => {
      week.on(today);
      byHand();
      const proposal = await approved(golf("competition", ...on));
      assert.match(line(proposal), / · Gym Sun → Wed/);
      assert.doesNotMatch(line(proposal), /Only/);
      assert.equal(inTodoist(), expected);
    });
  }

  it("leaves gym on a day they chose", async () => {
    await approved(move("gym", "thu", "sat"));
    const proposal = await approved(golf("competition", "sat"));
    // With little leg work, as it stays: two sessions trade exercises.
    assert.equal(line(proposal), "Golf: + Sat competition · Gym stays on Sat, as you chose that day · Less leg work in the gym on Sat, so close to a competition");
    assert.equal(inTodoist(), "A1 B1 – – – B2 A2 | mon tue sat sun");
  });

  it("keeps the number of sessions they asked for this week", async () => {
    await approved({ targets: { gym: 5 } });
    assert.equal(inTodoist(), "A1 B1 – A2 A1 – B2 | mon tue thu fri sun");
    const proposal = await approved(golf("competition", "fri", "sat", "sun"));
    assert.match(line(proposal), /Gym Fri → Wed · Gym is on Sun too, although you compete then: 5 sessions don't fit otherwise\./);
    assert.equal(week.inTodoist().filter((entry) => entry.startsWith("gym")).length, 5);
  });

  it("leaves gym in place when a session they ask for on top would need its day anyway", async () => {
    week.on("tue");
    const proposal = await approved({ ...golf("competition", "tue", "wed", "sat"), targets: { gym: 5 } });
    assert.match(line(proposal), / · Gym is on Tue too, although you compete then: 5 sessions don't fit otherwise\./);
    assert.deepEqual(inGym(), ["+ gym:fri", "+ stretch:fri"]);
    assert.equal(inTodoist(), "A1 B1 – A2 B1 – B2 | mon tue thu fri sun");
  });

  it("plans the rest of the week around it when they ask for that", async () => {
    week.on("tue");
    // Monday's gym was missed.
    await approved({ ...golf("competition", "sun"), ...REPLAN });
    assert.equal(inTodoist(), "– B1 A1 A2 B2 – – | tue wed thu fri");
  });

  it("keeps the day it chose away from a competition, also when the rest is planned again", async () => {
    const proposal = await approved({ ...golf("competition", "mon", "tue", "thu"), ...REPLAN });
    assert.match(line(proposal), / · Gym Mon → Sat · Gym Thu → Fri · /);
    assert.equal(inTodoist(), "– – – – A2 A1 B2 | fri sat sun");
  });

  it("with three competitions, too: gym that finds no other day stays where it was missed", async () => {
    week.on("wed");
    for (const opId of ["gym:tue", "stretch:tue"]) week.todoist.complete(week.task(opId).id);
    const proposal = await approved({ ...golf("competition", "fri", "sat", "sun"), ...REPLAN });
    assert.match(line(proposal), / · Gym Sun → Wed · .* · No day left for 1 missed gym session · /);
    assert.equal(inTodoist(), "A1 – A2 B2 – – – | mon wed thu");
  });

  it("keeps a session they added when the rest is planned again, also with no day left free", async () => {
    await approved(golf("competition", "fri", "sat", "sun"));
    await approved({ add: [{ activity: "gym", day: "wednesday" }] });
    const all = "A1 B1 A2 B2 – – – | mon tue wed thu";
    assert.equal(inTodoist(), all);
    await week.reconcile(REPLAN);
    assert.equal(inTodoist(), all);
    assert.deepEqual(inGym(), []);
  });

  it("says so when a number they ask for puts gym on a competition day, also when the rest is planned again", async () => {
    week.on("thu");
    for (const day of ["mon", "tue"]) for (const activity of ["gym", "stretch"]) week.todoist.complete(week.task(`${activity}:${day}`).id);
    assert.match(line(await approved(golf("competition", "thu", "fri", "sat", "sun"))), / · Only 2 of 4 gym sessions: /);
    for (const more of [{}, REPLAN]) {
      const proposal = await week.reconcile({ targets: { gym: 4 }, ...more });
      assert.match(line(proposal), /^Gym 2 → 4 · .*Gym is on Thu, Sun too, although you compete then: 4 sessions don't fit otherwise\./);
      await week.approve(proposal, "No");
    }
  });

  // Fewer sessions in the same message: gym on the competition day goes first, so what is left needn't move.
  for (const [title, byHand, on, { gym, ...more }, expected, changes, now] of [
    ["the one on the day goes", null, ["thu"], { gym: 3 }, "Gym 4 → 3 · Golf: + Thu competition", ["- gym:thu", "- stretch:thu"], "A1 B1 – – – – B2 | mon tue sun"],
    ["another on such a day moves", null, ["tue", "thu"], { gym: 3 }, /^Gym 4 → 3 · .* · Gym Tue → Fri · /, ["- gym:thu", "- stretch:thu", "gym:mon", "gym:tue → gym:fri", "stretch:tue → stretch:fri"], "B1 – – – A1 – B2 | mon fri sun"],
    ["not one they move in the same words", null, ["thu"], { gym: 3, moves: move("gym", "thu", "sat").moves }, "Gym 4 → 3 · Gym Thu → Sat · Golf: + Thu competition", ["- gym:sun", "- stretch:sun", "gym:thu → gym:sat", "stretch:thu → stretch:sat"], "A1 B1 – – – A2 – | mon tue sat"],
    ["one they rewrote is theirs, so another goes", () => week.todoist.edit(week.task("gym:thu").id, { description: "Mitt eget pass" }), ["thu"], { gym: 3 }, "Gym 4 → 3 · Golf: + Thu competition", ["- gym:sun", "- stretch:sun"], "A1 B1 – A2 – – – | mon tue thu"],
  ]) {
    it(`takes the competition day first when they want fewer: ${title}`, async () => {
      byHand?.();
      const proposal = await approved({ ...golf("competition", ...on), targets: { gym }, ...more });
      if (typeof expected === "string") assert.equal(line(proposal), expected);
      else assert.match(line(proposal), expected);
      assert.deepEqual(inGym(), changes);
      assert.equal(inTodoist(), now);
    });
  }

  it("changes no exercises when there is no competition", async () => {
    await approved({ targets: { gym: 3 }, skip: [{ activity: "gym", day: "thursday" }] });
    assert.deepEqual(inGym(), ["- gym:thu", "- stretch:thu"]);
    assert.equal(inTodoist(), "A1 B1 – – – – B2 | mon tue sun");
  });

  it("leaves a plan from before this rule as it was", async () => {
    const document = week.plan();
    for (const { inputs } of document.versions) delete inputs.gymOffCompetitions;
    week.store.writePlan(document);
    await approved(golf("competition", "sun"));
    assert.deepEqual(inGym(), []);
    assert.equal(inTodoist(), "A1 B1 – A2 – – B2 | mon tue thu sun");
  });
});
