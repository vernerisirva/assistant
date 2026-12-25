// A day the user never wants something on holds for every week from the words that say so. A number or a day they ask for
// in one week still comes first. Whole weeks on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { saysDaysOffLast } from "../scripts/lib/lasting-words.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const EVERY_DAY = { replyText: "Stretching every day from now on, seven times a week", stretch: 7 };
const NOT_MONDAYS = { replyText: "No stretching on Mondays", daysOff: { stretch: ["monday"] } };

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const latest = () => week.plan().versions.at(-1);
const on = (activity) => latest().plan.placements.filter((entry) => entry.activity === activity).map((entry) => entry.date);
const isMonday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay() === 1;
const changesLine = (shown) => shown.telegramText.match(/^(?:Changes|Your change): (.*)$/m)?.[1];
/** A later Saturday's plan, however its job filled in the days. */
const next = (saturday, input = {}) => week.apply({ saturday, input });

describe("a day off that should last", () => {
  it("holds for this plan and every later one, whatever the Saturday job passes on", async () => {
    await week.propose({ usual: EVERY_DAY });
    assert.equal(on("stretch").length, 7);
    const shown = await week.revise(2, { usual: NOT_MONDAYS });
    assert.equal(changesLine(shown), "No stretching on Mondays from now on · Stretch 7 → 6 from now on");
    assert.equal(on("stretch").length, 6);
    assert.ok(!on("stretch").some(isMonday));
    assert.doesNotMatch(shown.telegramText, /Only room for|usually avoid/);
    await week.accept("OK", 3);

    for (const [saturday, preferences] of [
      ["2026-10-31", undefined],
      ["2026-11-07", { stretch: { preferredDays: ["monday", "tuesday"], avoidDays: [] } }],
      ["2026-11-14", { stretch: { preferredDays: [], avoidDays: ["sunday"] } }],
    ]) {
      await next(saturday, preferences ? { preferences } : {});
      assert.ok(!on("stretch").some(isMonday), saturday);
      assert.equal(on("stretch").length, preferences?.stretch.avoidDays.length ? 5 : 6, saturday);
      assert.deepEqual(latest().inputs.usual.daysOff, { stretch: ["monday"] }, saturday);
    }
  });

  it("is the newest word on that day: a session or a number they asked for before gives way", async () => {
    await week.propose({ add: [{ activity: "stretch", day: "monday" }] });
    assert.ok(on("stretch").some(isMonday));
    await week.revise(2, { usual: NOT_MONDAYS });
    assert.ok(!on("stretch").some(isMonday));
    await week.accept("OK", 3);

    // With Friday off as well, seven sessions would need the Monday.
    await week.propose({ targets: { stretch: 7 }, skipDays: ["friday"] }, { saturday: "2026-10-31" });
    assert.ok(on("stretch").some(isMonday));
    await week.revise(2, { usual: NOT_MONDAYS });
    assert.ok(!on("stretch").some(isMonday));
    assert.equal(on("stretch").length, 5);
  });

  it("leaves room for what the user asks for in one week, and is back the week after", async () => {
    await week.propose({ usual: { ...EVERY_DAY, ...NOT_MONDAYS, replyText: "Stretching every day from now on, but not on Mondays" } });
    await week.accept("OK", 2);

    // A session on that day, by name.
    await week.propose({ add: [{ activity: "stretch", day: "monday" }] }, { saturday: "2026-10-31" });
    assert.equal(on("stretch").filter(isMonday).length, 1);
    assert.equal(on("stretch").length, 7);
    await week.accept("OK", 2);
    await next("2026-11-07");
    assert.ok(!on("stretch").some(isMonday));

    // A number that needs the day.
    const shown = await week.propose({ targets: { stretch: 7 } }, { saturday: "2026-11-14" });
    assert.equal(on("stretch").filter(isMonday).length, 1);
    assert.match(shown.telegramText, /Stretch is on Mon too, which you usually avoid/);
    await week.accept("OK", 2);
    await next("2026-11-21");
    assert.ok(!on("stretch").some(isMonday));
  });

  it("gives way to what the same message says of this week", async () => {
    const usual = { ...NOT_MONDAYS, replyText: "No stretching on Mondays from now on, but this week every day" };
    for (const [saturday, thisWeek] of [["2026-10-24", { targets: { stretch: 7 } }], ["2026-10-31", { activityDays: { stretch: ["monday", "tuesday"] } }]]) {
      const shown = await week.propose({ usual, ...thisWeek }, { saturday });
      assert.ok(on("stretch").some(isMonday), saturday);
      assert.equal(on("stretch").length, thisWeek.targets?.stretch ?? 2, saturday);
      assert.match(changesLine(shown), /No stretching on Mondays from now on/, saturday);
      await week.accept("OK", 2);
    }
    await next("2026-11-07");
    assert.ok(!on("stretch").some(isMonday));
  });

  it("ends when the user says so, or wants a number that needs the day", async () => {
    await week.propose({ usual: NOT_MONDAYS });
    const version = () => week.plan().currentVersion;
    const again = await week.revise(version(), { usual: { replyText: "Stretching on Mondays is fine again from now on", daysOff: { stretch: [] } } });
    assert.match(again.telegramText, /Stretching on any day from now on/);
    assert.deepEqual(latest().inputs.usual.daysOff ?? {}, {});
    assert.deepEqual(latest().inputs.preferences.stretch.avoidDays, []);

    await week.revise(version(), { usual: NOT_MONDAYS });
    const all = await week.revise(version(), { usual: EVERY_DAY });
    assert.match(all.telegramText, /Stretch 3 → 7 from now on, Mondays too/);
    assert.deepEqual(latest().inputs.usual.daysOff ?? {}, {});
    assert.equal(on("stretch").length, 7);
  });

  it("can be said once the plan was applied, and changes none of its tasks", async () => {
    await week.apply();
    week.on("tue");
    const before = week.inTodoist();
    const saved = await week.reconcile({ usual: { replyText: "Ei venyttelyä maanantaisin", daysOff: { stretch: ["monday"] } } });
    assert.equal(saved.status, "saved");
    assert.match(saved.telegramText, /^Saved: no stretching on Mondays from now on, starting with the next plan\. The tasks for 26 Oct–1 Nov stay as they are/);
    assert.deepEqual(week.inTodoist(), before);
    // The Saturday job's own number leaves the day out, without a word about it.
    const { telegramText } = await next("2026-10-31", { targets: { stretch: 7 } });
    assert.doesNotMatch(telegramText ?? week.sent.at(-1), /Only room for/);
    assert.equal(on("stretch").length, 6);
    assert.ok(!on("stretch").some(isMonday));
    assert.match((await week.run(["guide"])).text, /Their usual week, unless they say otherwise: gym 2, stretch 3, meal prep 2, no stretching on Mondays\./);
  });

  it("can be several days, for gym and cooking too", async () => {
    await week.propose({ usual: { replyText: "No gym on weekends and no cooking on Wednesdays, ever", daysOff: { gym: ["saturday", "sunday"], mealPrep: ["wednesday"] } } });
    assert.deepEqual(latest().inputs.usual.daysOff, { gym: ["saturday", "sunday"], mealPrep: ["wednesday"] });
    const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
    assert.ok(on("gym").every((date) => ![0, 6].includes(weekday(date))));
    assert.ok(on("mealPrep").every((date) => weekday(date) !== 3));
  });
});

describe("words for a day off", () => {
  const LASTING = [
    "No stretching on Mondays",
    "Keep Mondays free from stretching",
    "I never want to stretch on Mondays",
    "Every day except Monday, from now on",
    "Ingen stretching på måndagar",
    "Håll måndagarna fria från stretching",
    "Ei venyttelyä maanantaisin",
    "Pidä maanantait vapaina venyttelystä",
  ];
  const ONCE = ["No stretching on Monday", "No stretching next Monday", "Ingen stretching på måndag", "Ei venyttelyä maanantaina", "No stretching on Mondays this month", "No stretching on Mondays for the next two weeks", "Maybe no stretching on Mondays"];

  it("last when they are about such days in general", async () => {
    for (const replyText of LASTING) {
      const shown = await week.propose({ usual: { replyText, daysOff: { stretch: ["monday"] } } });
      assert.match(shown.telegramText, /No stretching on Mondays from now on/, replyText);
      await week.cancel();
    }
  });

  it("hold for one week otherwise, and the reply says how to make them last", async () => {
    for (const replyText of ONCE) {
      const shown = await week.propose({ usual: { replyText, daysOff: { stretch: ["monday"] } } });
      assert.ok(!on("stretch").some(isMonday), replyText);
      assert.equal(latest().inputs.usual.daysOff, undefined, replyText);
      assert.match(shown.telegramText, /For this plan only: no stretching on Monday\. Say “from now on” if that should hold every week\./, replyText);
      await week.cancel();
    }
    await week.apply({ saturday: "2026-10-31" });
    week.at("2026-11-03T09:00:00.000Z");
    const asked = await week.reconcile({ usual: { replyText: "No stretching on Monday", daysOff: { stretch: ["monday"] } } });
    assert.equal(asked.status, "unclear");
    assert.match(asked.telegramText, /^Is it no stretching on Mondays every week from now on, or only for /);
  });

  it("are told from words for a while in all three languages", () => {
    for (const [activity, texts] of Object.entries({
      stretch: ["Leave Mondays without stretching", "Stretch every day except Mondays", "No stretching every Monday", "Don’t schedule stretching on Mondays", "Aldrig stretching på måndagar", "Ingen stretching på måndagar tills vidare", "Maanantait ilman venyttelyä", "Älä laita venyttelyä maanantaisin", "Ei enää venyttelyä maanantaina, jatkossakaan"],
      gym: ["No gym on weekends", "Inga gympass på helger", "Ei salia viikonloppuisin"],
      mealPrep: ["Ingen matlagning på onsdagar", "En halua kokata keskiviikkoisin"],
    })) for (const text of texts) assert.ok(saysDaysOffLast(text, activity), text);

    for (const text of [
      ...["No stretching on Mondays in January", "No stretching on Mondays until February", "No stretching on Mondays for now", "No stretching on Mondays before the summer", "I used to skip stretching on Mondays", "Should I stretch on Mondays?"],
      ...["Ingen stretching på måndagar i januari", "Ingen stretching på måndagar till mars", "Ingen stretching på måndagar den här månaden"],
      ...["Ei venyttelyä maanantaisin tammikuussa", "Ei venyttelyä maanantaisin helmikuuhun asti", "Ei venyttelyä maanantaisin tällä kaudella", "Ei venyttelyä maanantaisin ennen kesää"],
    ]) assert.ok(!saysDaysOffLast(text, "stretch"), text);
  });

  it("have to name the day, and what can't be meant is refused", async () => {
    for (const [replyText, daysOff] of [
      ["No stretching on Mondays", { stretch: ["monday", "sunday"] }],
      ["Less stretching from now on", { stretch: ["monday"] }],
      ["No gym on Mondays", { stretch: ["monday"] }],
      ["Ei venyttelyä maanantaisin", { stretch: ["monday"], gym: ["monday"] }],
      ["Inget gym på måndagar", { mealPrep: ["monday"] }],
      ["No golf on Mondays", { gym: ["monday"] }],
      ["No stretching on Mondays", { stretch: ["someday"] }],
      ["No stretching on Mondays", { stretch: "monday" }],
      ["No golf on Mondays", { golf: ["monday"] }],
      ["No stretching on Mondays", {}],
      ["", { stretch: ["monday"] }],
    ]) {
      await assert.rejects(week.propose({ usual: { replyText, daysOff } }), Error, `${replyText} ${JSON.stringify(daysOff)}`);
      await week.cancel();
    }
    // An answer that names no activity is about the one that was talked about.
    await week.propose({ usual: { replyText: "Yes, keep Mondays free from now on", daysOff: { stretch: ["monday"], gym: ["monday"] } } });
    assert.deepEqual(latest().inputs.usual.daysOff, { stretch: ["monday"], gym: ["monday"] });
  });
});
