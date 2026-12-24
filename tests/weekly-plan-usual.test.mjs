// A number of sessions holds for the week it is said of. Only words that clearly say so make it the user's usual number,
// which every new week starts from. Whole weeks on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWeek } from "./fixtures/applied-week.mjs";

const USUAL = { gym: 2, stretch: 3, mealPrep: 2 };
const FOUR = { replyText: "From now on I want gym four times a week", gym: 4 };
const FOUR_DAYS = ["monday", "wednesday", "friday", "saturday"];

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const counts = () => week.plan().versions.at(-1).plan.targets;
const changesLine = (shown) => shown.telegramText.match(/^(?:Changes|Your change): (.*)$/m)?.[1];
/** The counts the plan sent on a later Saturday starts from. */
async function next(saturday = "2026-10-31") {
  await week.apply({ saturday });
  return week.plan().versions[0].plan.targets;
}

describe("a number of sessions said of one week", () => {
  it("holds for that week, says so, and leaves the next one as usual", async () => {
    const shown = await week.propose({ targets: { gym: 4 } });
    assert.match(shown.telegramText, /\nChanges: Gym 2 → 4\nFor this plan only: gym 4\. Your usual stays gym 2; say “from now on” to change it\.\n/);
    assert.deepEqual(counts(), { ...USUAL, gym: 4 });
    // A later change doesn't make it last either.
    assert.match((await week.revise(2, { excludeIngredients: ["lax"] })).telegramText, /\nFor this plan only: gym 4\./);
    await week.accept("OK", 3);
    assert.deepEqual(await next(), USUAL);
    assert.doesNotMatch(week.sent.at(-1), /For this plan only/);
  });

  for (const [how, start] of [
    ["named days", () => week.propose({ activityDays: { gym: FOUR_DAYS } })],
    ["a dish more, which needs its own cooking", () => week.propose({ addMeals: ["turkey-pasta"] })],
    ["a session more and one less", () => week.propose({ add: [{ activity: "stretch", day: "monday" }], skip: [{ activity: "gym", day: "thursday" }] })],
    ["the number they gave when they asked for the plan", () => week.ask({ targets: { gym: 5, stretch: 1 } })],
    ["what the Saturday job made of their calendar", () => week.apply({ input: { targets: { gym: 1 } } })],
  ]) {
    it(`stays that week's when it came from ${how}`, async () => {
      await start();
      assert.notDeepEqual(counts(), USUAL);
      if (week.plan().status === "pending") await week.accept("OK", week.plan().currentVersion);
      assert.deepEqual(await next(), USUAL);
    });
  }
});

describe("a number of sessions that should last", () => {
  it("is this plan's and every later one's", async () => {
    const shown = await week.propose({ usual: FOUR });
    assert.equal(changesLine(shown), "Gym 2 → 4 from now on");
    assert.doesNotMatch(shown.telegramText, /For this plan only/);
    assert.deepEqual(counts(), { ...USUAL, gym: 4 });
    await week.accept("OK", 2);
    assert.deepEqual(await next(), { ...USUAL, gym: 4 });
    // One quieter week in between changes nothing, and a new word for another activity leaves this one.
    await week.propose({ targets: { gym: 1 }, usual: { replyText: "Gym once next week. Stretching every week five times.", stretch: 5 } }, { saturday: "2026-11-07" });
    assert.deepEqual(counts(), { gym: 1, stretch: 5, mealPrep: 2 });
    await week.accept("OK", 2);
    assert.deepEqual(await next("2026-11-14"), { gym: 4, stretch: 5, mealPrep: 2 });
  });

  it("goes with the days they name for this week alone", async () => {
    const replyText = "Lägg in fyra gympass varje vecka framöver. Den här gången måndag, onsdag, fredag och lördag.";
    const shown = await week.propose({ activityDays: { gym: FOUR_DAYS }, usual: { replyText, gym: 4 } });
    assert.equal(changesLine(shown), "Gym 4 from now on · Gym Mon, Wed, Fri, Sat");
    assert.deepEqual(week.planned().filter((entry) => entry.startsWith("gym")), ["gym:fri", "gym:mon", "gym:sat", "gym:wed"]);
    await week.accept("OK", 2);
    assert.equal((await next()).gym, 4);
  });

  it("leaves this week the other number they give for it", async () => {
    const shown = await week.propose({ targets: { gym: 1 }, usual: { replyText: "Gym only once this week, but four times every week after that", gym: 4 } });
    assert.match(shown.telegramText, /\nChanges: Gym 2 → 1 · Gym 4 from now on\nFor this plan only: gym 1\. Your usual stays gym 4; /);
    await week.accept("OK", 2);
    assert.equal((await next()).gym, 4);
  });

  for (const answer of ["Approve", "No"]) {
    it(`is saved after the plan was applied too, and this week's tasks wait for their own answer: ${answer}`, async () => {
      await week.apply();
      week.on("mon");
      const before = week.inTodoist();
      const replyText = "One more thing: four gym sessions every week from now on. This time on Monday, Wednesday, Friday and Saturday.";
      const proposal = await week.reconcile({ activityDays: { gym: FOUR_DAYS }, usual: { replyText, gym: 4 } });
      assert.equal(proposal.status, "proposed");
      assert.equal(changesLine(proposal), "Saved for the weeks after: gym 4 · Gym Mon, Wed, Fri, Sat");
      assert.deepEqual(week.inTodoist(), before);
      await week.approve(proposal, answer);
      assert.equal(week.inTodoist().filter((entry) => entry.startsWith("gym")).length, answer === "Approve" ? 4 : 2);
      assert.equal((await next()).gym, 4);
    });
  }

  it("changes no task by itself once the plan was applied", async () => {
    await week.apply();
    week.on("wed");
    const before = [week.inTodoist(), week.todoist.calls];
    const saved = await week.reconcile({ usual: { replyText: "Tästä lähtien sali kolme kertaa viikossa", gym: 3 } });
    assert.deepEqual([saved.status, week.plan().reconciliations ?? []], ["saved", []]);
    assert.equal(saved.telegramText, "Saved: gym 3 a week from now on, starting with the next plan. The tasks for 26 Oct–1 Nov stay as they are; tell me if you want those changed too.");
    assert.deepEqual([week.inTodoist(), week.todoist.calls], before);
    assert.match((await week.run(["guide"])).text, /\nTheir usual week, unless they say otherwise: gym 3, stretch 3, meal prep 2\.\n/);
    assert.equal((await next()).gym, 3);
  });

  it("is saved when it leaves this week's tasks as they are", async () => {
    await week.apply({ revise: { targets: { gym: 4 } } });
    week.on("mon");
    const same = await week.reconcile({ targets: { gym: 4 }, usual: FOUR });
    assert.deepEqual([same.status, changesLine(same)], ["unchanged", "Saved for the weeks after: gym 4"]);
    assert.equal((await next()).gym, 4);
  });

  it("waits with a question about the rest of the change, and goes when they keep the plan", async () => {
    const asked = await week.propose({ usual: FOUR, ask: "Which day should be free?" });
    assert.match(asked.telegramText, /^Got it: Gym 2 → 4 from now on\./);
    await week.keep(1);
    week.at("2026-10-24T19:15:30.000Z");
    await week.applyDue();
    assert.deepEqual(await next(), USUAL);

    await week.propose({ usual: FOUR, ask: "Which day should be free?" }, { saturday: "2026-11-07" });
    await week.revise(1, { skipDays: ["friday"] });
    assert.deepEqual(counts(), { ...USUAL, gym: 4 });
    await week.accept("OK", 2);
    assert.equal((await next("2026-11-14")).gym, 4);
  });

  it("outlives a week they skip", async () => {
    await week.propose({ usual: FOUR });
    await week.cancel();
    // The same week after all, and the one after it.
    assert.equal((await week.ask({})).status, "pending");
    assert.equal(counts().gym, 4);
    await week.cancel();
    assert.equal((await next()).gym, 4);
  });

  it("can be none at all", async () => {
    await week.propose({ usual: { replyText: "Ei enää salia jatkossa", gym: 0 } });
    assert.equal(counts().gym, 0);
    await week.accept("OK", 2);
    assert.equal((await next()).gym, 0);
  });

  it("goes into the plan that is still open, not past it", async () => {
    await week.apply();
    week.at("2026-10-31T07:01:00.000Z");
    const { planId } = await week.run(["propose", "--send"]);
    await assert.rejects(week.reconcile({ targets: { gym: 4 }, usual: FOUR }), /The plan for 2 Nov–8 Nov is still open, and what should hold from now on starts with it: run revise --expect-version 1 with usual\./);
    assert.deepEqual(week.store.readPlan(planId).versions.at(-1).inputs.usual.targets, USUAL);
  });
});

describe("words that don't clearly say it should last", () => {
  const UNCLEAR = [
    "Gym four times a week",
    "Gym fyra gånger nästa vecka",
    "Maybe gym four times every week",
    "From now on golf three times a week. Gym four times this week.",
  ];

  it("change an open plan's own week, and the reply says how to make it last", async () => {
    for (const replyText of UNCLEAR) {
      const shown = await week.propose({ usual: { replyText, gym: 4 } });
      assert.match(shown.telegramText, /\nChanges: Gym 2 → 4\nFor this plan only: gym 4\. Your usual stays gym 2; say “from now on” to change it\.\n/, replyText);
      await week.cancel();
    }
    // Then they say so.
    await week.propose({ usual: { replyText: UNCLEAR[0], gym: 4 } });
    const { version, telegramText } = await week.revise(2, { usual: { replyText: "From now on", gym: 4 } });
    assert.match(telegramText, /^That doesn't change the plan \(still v2\), but it's noted: Gym 4 from now on\. /);
    assert.doesNotMatch((await week.show()).telegramText, /For this plan only/);
    await week.accept("OK", version);
    assert.deepEqual(await next(), { ...USUAL, gym: 4 });
  });

  it("save nothing and touch nothing once the plan was applied: the reply asks", async () => {
    await week.apply();
    week.on("mon");
    const before = [week.plan(), week.inTodoist()];
    for (const replyText of UNCLEAR) {
      const asked = await week.reconcile({ usual: { replyText, gym: 4 } });
      assert.equal(asked.status, "unclear", replyText);
      assert.equal(asked.telegramText, "Is it gym 4 every week from now on, or only for 26 Oct–1 Nov? Say “from now on” or “only this time”. Nothing is changed until then.");
    }
    assert.deepEqual([week.plan(), week.inTodoist()], before);
    // What is clear is saved, and only the rest is asked about.
    const both = await week.reconcile({ usual: { replyText: "Stretching five times every week, and gym four times this week", stretch: 5, gym: 4 } });
    assert.match(both.telegramText, /^Saved: stretch 5 a week from now on, starting with the next plan\.\nIs it gym 4 every week from now on, /);
    assert.deepEqual(await next(), { ...USUAL, stretch: 5 });
  });

  it("leave the usual number out of a change to this week's tasks, which says so", async () => {
    await week.apply();
    week.on("mon");
    const line = /\nYour usual stays gym 2; say “from now on” to change it\.\n/;
    const named = await week.reconcile({ activityDays: { gym: FOUR_DAYS }, usual: { replyText: "Gym four times: Monday, Wednesday, Friday, Saturday", gym: 4 } });
    assert.equal(changesLine(named), "Gym Mon, Wed, Fri, Sat");
    assert.match(named.telegramText, line);
    assert.match((await week.reconcile({ targets: { gym: 1 } })).telegramText, line);
    assert.doesNotMatch((await week.reconcile({ skipDays: ["friday"] })).telegramText, /usual/);
    assert.deepEqual(await next(), USUAL);
  });

  it("aren't needed for what can't be meant, which is refused", async () => {
    await week.apply();
    week.on("mon");
    for (const wrong of [{ gym: 4 }, { replyText: FOUR.replyText }, { ...FOUR, gym: 9 }, { ...FOUR, yoga: 2 }, { ...FOUR, golf: 3 }, "from now on"]) {
      await assert.rejects(week.reconcile({ usual: wrong }), Error, JSON.stringify(wrong));
    }
  });
});

describe("plans stored before the usual number was kept", () => {
  /** The plan's file as it was stored then. */
  const asBefore = (oneOffs) => {
    const document = week.plan();
    for (const { inputs } of document.versions) {
      delete inputs.usual;
      delete inputs.daysNamed;
      if (oneOffs) inputs.oneOffs = oneOffs;
    }
    week.store.writePlan(document);
  };

  it("start the next week as they did then, without what was skipped just once", async () => {
    await week.propose({ targets: { gym: 4 }, skip: [{ activity: "stretch", day: "friday" }] });
    assert.deepEqual(counts(), { gym: 4, stretch: 2, mealPrep: 2 });
    asBefore({ stretch: -1 });
    await week.accept("OK", 2);
    assert.deepEqual(await next(), { gym: 4, stretch: 3, mealPrep: 2 });
    // From then on it is kept, so the week after starts from it whatever this one gets.
    await week.propose({ targets: { gym: 1 } }, { saturday: "2026-11-07" });
    await week.accept("OK", 2);
    assert.deepEqual(await next("2026-11-14"), { gym: 4, stretch: 3, mealPrep: 2 });
  });

  it("keep one week's number to that week from the next change on", async () => {
    await week.propose({ targets: { gym: 3 } });
    asBefore();
    assert.match((await week.revise(2, { targets: { gym: 5 } })).telegramText, /\nFor this plan only: gym 5\. Your usual stays gym 3; /);
    await week.accept("OK", 3);
    assert.equal((await next()).gym, 3);
  });
});
