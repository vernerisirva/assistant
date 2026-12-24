// A weekly plan whose tasks couldn't be created, all of them or some: the user gets them with a word, once, without losing
// what was created, what they changed themselves or what they asked for since. Simulated Todoist and Telegram throughout.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectPendingActions } from "../scripts/lib/pending.mjs";
import { asksToCreate } from "../scripts/lib/weekly-plan-recovery.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const SUNDAY = "2026-10-25T09:00:00.000Z";
const WEEK = ["golf:fri", "golf:mon", "golf:sat", "golf:thu", "golf:tue", "golf:wed", "gym:mon", "gym:thu", "mealPrep:fri", "mealPrep:tue", "shopping:tue", "stretch:fri", "stretch:sun", "stretch:wed"];
const without = (...ids) => WEEK.filter((id) => !ids.includes(id));
const twice = (ids) => ids.filter((id, index) => ids.indexOf(id) !== index);
const checksFor = (hours) => hours * 4;

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

/** The apply check, every quarter of an hour from `iso`. Returns what it told the user. */
async function check(iso, hours) {
  const told = [];
  for (let index = 0; index < checksFor(hours); index += 1) {
    week.at(new Date(Date.parse(iso) + index * 15 * 60_000).toISOString());
    told.push((await week.applyDue()).text);
  }
  return told.filter((text) => text !== "NO_REPLY");
}
const payloads = (version = 1) => week.plan().versions.find((entry) => entry.version === version).plan.operations.map((operation) => operation.payload);
const created = () => week.todoist.calls.addTask.length;
const byDate = (a, b) => a.due_string.localeCompare(b.due_string) || a.content.localeCompare(b.content);
const asPayload = (task) => ({ content: task.content, description: task.description, due_string: task.due.date });

describe("a weekly plan that couldn't be created", () => {
  it("says what happened, what an OK does, and that nothing is tried again by itself", async () => {
    const notice = await week.fail();
    assert.match(notice, /^Weekly plan could not be applied · 26 Oct–1 Nov · v1\nCreated: 0 · /);
    assert.match(notice, /Reason: Todoist could not be reached after 8 checks: fetch failed/);
    assert.match(notice, /Nothing is tried again by itself\. Reply OK and I'll create it now, tell me what to change, or Skip this week\.$/);
    assert.deepEqual(await check("2026-10-25T00:00:00.000Z", 48), [], "Todoist is back, and still nothing happens without the user");
    assert.equal(created(), 0);
    assert.equal(week.plan().status, "failed");
  });

  for (const reply of ["OK", "Ja", "Joo", "Try again", "ok, try again", "Create them now please", "Försök igen", "Yritä uudelleen", "Todoist works again, create the tasks"]) {
    it(`is created exactly as shown on "${reply}", and only once`, async () => {
      await week.fail();
      week.at(SUNDAY);
      const result = await week.accept(reply, 1);
      assert.equal(result.status, "applied", JSON.stringify(result));
      assert.match(result.telegramText, /^Applied weekly plan · 26 Oct–1 Nov · v1\nCreated: 14 · Already existed: 0 · Failed: 0/);
      assert.deepEqual(week.todoist.tasks.map(asPayload).sort(byDate), payloads().sort(byDate));
      assert.equal(week.plan().currentVersion, 1);

      await week.accept(reply, 1).catch((error) => assert.match(error.message, /no pending weekly plan/));
      assert.deepEqual(await check("2026-10-25T10:00:00.000Z", 3), []);
      assert.deepEqual([created(), twice(week.inTodoist())], [14, []]);
    });
  }

  it("is created as shown on the Monday it starts too, and can be changed afterwards like any other week", async () => {
    await week.fail();
    week.on("mon");
    assert.equal((await week.accept("Create it", 1)).status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);
    await week.approve(await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }));
    assert.deepEqual(week.changes(), ["gym:thu → gym:sat"]);
    assert.deepEqual(twice(week.inTodoist()), []);
  });

  it("stays as it is while Todoist still can't be reached, and is created when it can", async () => {
    await week.fail({ error: "Todoist API request failed: 401 Unauthorized" });
    week.at(SUNDAY).down("Todoist API request failed: 401 Unauthorized");
    const before = week.plan();
    const still = await week.accept("OK", 1);
    assert.match(still.telegramText, /can't read Todoist.*401/);
    assert.equal(still.applied, false);
    assert.deepEqual(week.plan(), before);
    week.up();
    assert.equal((await week.accept("Försök igen nu", 1)).status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);
  });

  it("can fail again, and be tried again", async () => {
    await week.apply({ failing: /./ });
    assert.equal(week.plan().status, "failed");
    week.at(SUNDAY);
    for (const { content } of payloads()) week.todoist.failing.add(content);
    const again = await week.accept("Try again", 1);
    assert.equal(again.status, "failed");
    assert.match(again.telegramText, /Reply OK and I'll create it now/);
    week.todoist.failing.clear();
    assert.equal((await week.accept("OK", 1)).status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);
  });

  it("doesn't repeat an add that reached Todoist although its answer was lost, nor claims it as its own", async () => {
    week.at("2026-10-24T07:01:00.000Z");
    const { addTask } = week.todoist;
    // The first add lands; nothing answers any more after it, so even that one looks like a failure.
    week.todoist.addTask = async (payload) => {
      if (week.todoist.tasks.length === 0) await addTask(payload);
      week.down("Todoist API request failed: 503 Service unavailable");
      throw new Error("Todoist API request failed: 503 Service unavailable");
    };
    await week.apply();
    assert.deepEqual([week.plan().status, week.todoist.tasks.length], ["failed", 1]);
    week.up();
    week.todoist.addTask = addTask;
    week.at(SUNDAY);
    assert.equal((await week.accept("OK", 1)).status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);
    const [first] = week.todoist.tasks;
    const outcome = Object.values(week.plan().apply.outcomes).find((entry) => entry.taskId === first.id);
    assert.deepEqual([outcome.status, outcome.recovered], ["created", true], "unconfirmed, so no change ever touches it");
  });

  it("goes on after a stop in the middle, without a second task for anything", async () => {
    await week.fail();
    week.at(SUNDAY);
    const { addTask } = week.todoist;
    const { writePlan } = week.store;
    let adds = 0;
    week.todoist.addTask = async (...args) => {
      const task = await addTask(...args);
      // The process dies right after the fifth task reached Todoist.
      if ((adds += 1) === 5) throw Object.assign(new Error("killed"), { killed: true });
      return task;
    };
    const { applyWeeklyPlan } = await import("../scripts/lib/weekly-plan-apply.mjs");
    const dying = {
      ...week.store,
      writePlan: (document) => {
        if (adds >= 5) throw new Error("killed");
        return writePlan(document);
      },
    };
    await assert.rejects(applyWeeklyPlan({ store: dying, planId: week.plan().planId, trigger: "retry", expectedVersion: 1, todoist: week.todoist, now: () => new Date(SUNDAY), sleep: async () => {} }), /killed/);
    week.todoist.addTask = addTask;
    assert.equal(week.plan().status, "applying");
    const told = await check("2026-10-25T09:15:00.000Z", 1);
    assert.equal(told.length, 1);
    assert.deepEqual([week.plan().status, week.inTodoist()], ["applied", WEEK]);
  });

  it("counts what the user made themselves since, and shows that before creating anything", async () => {
    await week.fail();
    week.todoist.addOwn("Gym med Lisa", week.dates()[3]);
    week.at(SUNDAY);
    const shown = await week.accept("OK", 1);
    assert.deepEqual([shown.status, shown.version, shown.applied, created()], ["pending", 2, false, 0]);
    assert.match(shown.telegramText, /^Updated plan · 26 Oct–1 Nov · v2\nChanges: .*Counted 1 task already in Todoist/);
    assert.match(shown.telegramText, /Thu — .*Gym \(in Todoist\)/);
    assert.match(shown.telegramText, /Reply OK to create them now/);
    assert.equal((await week.accept("OK", 2)).status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);
    assert.ok(week.todoist.tasks.some((task) => task.content === "Gym med Lisa"));
  });

  it("is planned again for the days left when some have passed, and shown before anything is created", async () => {
    await week.fail();
    week.on("wed");
    const shown = await week.accept("OK, create them", 1);
    assert.deepEqual([shown.status, shown.version, shown.applied, created()], ["pending", 2, false, 0]);
    assert.match(shown.telegramText, /Changes: Mon and Tue have passed, so this is the plan for the days left/);
    const plan = week.plan().versions.at(-1).plan;
    assert.deepEqual(plan.operations.filter((operation) => operation.date < week.dates()[2]), [], "nothing on days that have passed");
    // What was on the days left stays there, and the groceries come before the cooking.
    for (const id of ["golf:wed", "golf:thu", "golf:fri", "golf:sat", "gym:thu", "stretch:wed", "stretch:fri", "stretch:sun", "mealPrep:fri"]) assert.ok(week.planned().includes(id), id);
    const [shopping, cooking] = ["shopping", "mealPrep"].map((activity) => plan.operations.filter((operation) => operation.activity === activity).map((operation) => operation.date).sort()[0]);
    assert.ok(shopping && shopping <= cooking, `${shopping} ${cooking}`);

    // An OK to the version that is over creates nothing; one to the shown one creates it.
    await assert.rejects(week.accept("OK", 1), /not the current displayed version/);
    assert.equal(created(), 0);
    assert.equal((await week.accept("OK", 2)).status, "applied");
    assert.deepEqual(week.inTodoist(), week.planned());
  });

  it("has a full review window of its own once it is shown again", async () => {
    await week.fail();
    week.on("tue");
    const shown = await week.accept("Try again", 1);
    assert.equal(shown.reviewDeadline, "2026-10-27T21:00:00.000Z");
    assert.deepEqual(await check("2026-10-27T09:15:00.000Z", 11), []);
    assert.equal(created(), 0);
    const told = await check("2026-10-27T21:00:00.000Z", 1);
    assert.equal(told.length, 1);
    assert.match(told[0], /^Applied weekly plan · 26 Oct–1 Nov · v2/);
    assert.deepEqual(twice(week.inTodoist()), []);
  });

  it("takes a change, which shows it as a new version", async () => {
    await week.fail();
    week.at(SUNDAY);
    const shown = await week.revise(1, { targets: { gym: 3 }, skipDays: ["friday"] });
    assert.deepEqual([shown.status, shown.version, created()], ["pending", 2, 0], JSON.stringify(shown));
    assert.match(shown.telegramText, /Changes: Gym 2 → 3 · Nothing planned on Fri/);
    assert.deepEqual([week.planned().filter((id) => id.startsWith("gym")).length, week.planned().filter((id) => id.endsWith("fri"))], [3, []]);
    assert.equal((await week.accept("OK", 2)).status, "applied");
    assert.deepEqual(week.inTodoist(), week.planned());
  });

  it("takes a change on a later day too, around what Todoist has by then", async () => {
    await week.fail();
    week.todoist.addOwn("Gym med Lisa", week.dates()[4]);
    week.on("tue");
    const shown = await week.revise(1, { excludeIngredients: ["salmon"] });
    assert.deepEqual([shown.version, created()], [2, 0]);
    assert.doesNotMatch(shown.telegramText, /lax/i);
    assert.ok(!week.planned().some((id) => id.endsWith("mon") || id === "gym:fri"), week.planned().join(" "));
    assert.equal(week.planned().filter((id) => id.startsWith("gym")).length, 1, "theirs is one of the two");
  });

  it("holds while a change to it needs an answer, and keeps what was clear", async () => {
    await week.fail();
    week.at(SUNDAY);
    const asked = await week.revise(1, { targets: { gym: 3 }, ask: "Which day is the round?" });
    assert.deepEqual([asked.status, asked.held, asked.understood], ["clarify", true, ["Gym 2 → 3"]]);
    assert.deepEqual(await check("2026-10-25T09:15:00.000Z", 30), [], "nothing is created, and there is nothing new to tell");
    assert.equal((await week.accept("OK", 1)).status, "not_accepted", "an OK would answer the question");
    week.at("2026-10-26T06:00:00.000Z");
    const shown = await week.revise(1, { golf: { replyText: "Saturday, 18 holes", addRounds: [{ day: "saturday", holes: 18 }] } });
    assert.deepEqual([shown.version, created()], [2, 0]);
    assert.match(shown.telegramText, /Gym 2 → 3.*(?:18|round)/i);
    assert.equal((await week.accept("Ser bra ut", 2)).status, "applied");
    assert.deepEqual(week.inTodoist(), week.planned());
  });

  it("is shown again, not created, when the user drops the change they had started", async () => {
    await week.fail();
    week.at(SUNDAY);
    await week.revise(1, { ask: "Which days should gym be on?" });
    const kept = await week.keep(1);
    assert.deepEqual([kept.status, kept.version, created()], ["pending", 1, 0]);
    assert.match(kept.telegramText, /plan · 26 Oct–1 Nov · v1[^]*I'll create 14 Todoist tasks at 22:00 on Sunday 25 Oct/);
    assert.equal(week.plan().revisionHold, null);
    assert.equal((await week.accept("OK", 1)).status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);

    const later = createWeek();
    await later.fail();
    later.on("thu");
    await later.revise(1, { ask: "Which days should gym be on?" });
    const left = await later.keep(1);
    assert.deepEqual([left.version, later.todoist.tasks.length], [2, 0]);
    assert.ok(!later.planned().some((id) => /mon|tue|wed/.test(id)), later.planned().join(" "));
    later.cleanup();
  });

  it("shows itself again when a change alters nothing, instead of being created at the old deadline", async () => {
    await week.fail();
    week.at(SUNDAY);
    const shown = await week.revise(1, { excludeIngredients: ["durian"] });
    assert.deepEqual([shown.status, shown.version], ["pending", 1]);
    assert.match(shown.telegramText, /durian[^]*I'll create 14 Todoist tasks at 22:00 on Sunday 25 Oct/);
    assert.deepEqual(await check("2026-10-25T09:15:00.000Z", 11), []);
    assert.equal(created(), 0);
  });

  it("is closed when they skip the week, and a new plan can be asked for", async () => {
    await week.fail();
    week.at(SUNDAY);
    const cancelled = await week.cancel();
    assert.equal(cancelled.status, "cancelled");
    assert.match(cancelled.telegramText, /^Cancelled the weekly plan for 26 Oct–1 Nov/);
    await assert.rejects(week.accept("OK", 1), /no pending weekly plan/);
    assert.equal(created(), 0);
    const fresh = await week.ask({ weekStart: "2026-10-26", targets: { gym: 1 } }, { saturday: "2026-10-25" });
    assert.equal(fresh.status, "pending");
    assert.equal(week.planned().filter((id) => id.startsWith("gym")).length, 1);
  });

  it("is shown again when they ask for that week's plan, and nothing they said along with it is lost", async () => {
    await week.fail();
    const { planId } = week.plan();
    week.at(SUNDAY);
    const shown = await week.run(["propose", "--reply", "--input-json", '{"weekStart":"2026-10-26"}']);
    assert.deepEqual([shown.status, shown.planId, shown.version, created()], ["pending", planId, 1, 0]);
    assert.match(shown.telegramText, /^Next week's plan · 26 Oct–1 Nov · v1/);

    const other = createWeek();
    await other.fail();
    other.at(SUNDAY);
    const pointed = await other.run(["propose", "--reply", "--input-json", '{"weekStart":"2026-10-26","days":{"friday":"unavailable"}}']);
    assert.deepEqual([pointed.status, pointed.telegramText, other.plan().status], ["exists", null, "failed"]);
    assert.match(pointed.message, /revise --expect-version 1/);
    other.cleanup();
  });

  it("is proposed again by the Saturday job when it is next week's, with its own window", async () => {
    // Asked for on the Thursday before, and failed that evening.
    week.at("2026-10-22T07:01:00.000Z");
    const asked = await week.ask({ weekStart: "2026-10-26" }, { saturday: "2026-10-22" });
    assert.equal(asked.status, "pending");
    week.down();
    assert.equal((await check("2026-10-22T19:15:00.000Z", 3)).length, 1);
    week.up();
    week.at("2026-10-24T07:01:00.000Z");
    const sent = await week.run(["propose", "--send"]);
    assert.deepEqual([sent.status, sent.sent, week.sent.length, created()], ["pending", true, 1, 0]);
    assert.match(week.sent[0], /^Next week's plan · 26 Oct–1 Nov · v1/);
    assert.equal((await week.run(["propose", "--send"])).status, "exists", "once");
    assert.equal((await check("2026-10-24T19:15:00.000Z", 1)).length, 1);
    assert.deepEqual(week.inTodoist(), WEEK);
  });

  it("is sent again later when the Saturday job can't reach Telegram", async () => {
    await week.fail({ saturday: "2026-10-22" });
    week.at("2026-10-24T07:01:00.000Z").telegram(false);
    const before = week.sent.length;
    await assert.rejects(week.run(["propose", "--send"]), /Could not send the weekly plan/);
    assert.equal(created(), 0);
    week.telegram(true);
    await check("2026-10-24T07:15:00.000Z", 1);
    assert.deepEqual([week.sent.length, week.plan().status], [before + 1, "pending"]);
  });

  it("is shown before anything is created when its file changed after it was shown", async () => {
    week.at("2026-10-24T07:01:00.000Z");
    await week.apply({ failing: /./ });
    const { planId } = week.plan();
    await week.store.mutatePlan(planId, async (document) => {
      const [first] = document.versions[0].plan.operations;
      first.payload.content = "Something never shown";
      return document;
    });
    week.at(SUNDAY);
    const shown = await week.accept("OK", 1);
    assert.deepEqual([shown.status, shown.applied, created() - 14 * 3], ["pending", false, 0]);
    assert.ok(!JSON.stringify(week.plan().versions.at(-1).plan).includes("Something never shown"));
    assert.equal((await week.accept("OK", shown.version)).status, "applied");
    assert.ok(!week.todoist.tasks.some((task) => task.content === "Something never shown"));
    assert.deepEqual(week.inTodoist(), WEEK);
  });

  it("counts Todoist's tasks when it was planned without being able to read them", async () => {
    week.at("2026-10-24T07:01:00.000Z").down();
    await week.ask({ weekStart: "2026-10-26" });
    assert.equal((await check("2026-10-24T19:15:00.000Z", 3)).length, 1);
    week.up();
    week.todoist.addOwn("Gym med Lisa", week.dates()[0]);
    week.at(SUNDAY);
    const shown = await week.accept("OK", 1);
    assert.deepEqual([shown.status, shown.version, created()], ["pending", 2, 0]);
    assert.doesNotMatch(shown.telegramText, /couldn't retrieve your Todoist tasks/);
    assert.ok(!week.planned().includes("gym:mon"));
  });

  it("isn't created by anything but a clear go-ahead to the version they saw", async () => {
    await week.fail();
    week.at(SUNDAY);
    const before = week.plan();
    for (const reply of ["No", "ok?", "Don't try again", "Create them but not the gym", "Maybe try again later", "Nej, inte nu", "Älä luo niitä", "Why did it fail?", "Try again on Tuesday"]) {
      const result = await week.accept(reply, 1);
      assert.deepEqual([result.status, result.telegramText], ["not_accepted", null], reply);
      assert.match(result.message, /revise/, reply);
    }
    await assert.rejects(week.accept("OK", 2), /v2/);
    assert.deepEqual(week.plan(), before);
    assert.equal(created(), 0);
  });

  it("is over when its week is", async () => {
    await week.fail();
    const { planId } = week.plan();
    week.at("2026-11-02T09:00:00.000Z");
    await assert.rejects(week.accept("OK", 1), /no pending weekly plan/);
    const direct = await week.run(["accept", "--plan-id", planId, "--version", "1", "--reply-text", "OK"]);
    assert.equal(direct.applied, false);
    assert.match(direct.telegramText, /week of 26 Oct–1 Nov is over/);
    assert.equal((await week.run(["revise", "--plan-id", planId, "--expect-version", "1", "--changes-json", '{"targets":{"gym":3}}'])).status, "failed");
    assert.equal(created(), 0);
  });

  it("doesn't get in the way of the next week's plan", async () => {
    await week.fail();
    const { planId } = week.plan();
    week.at("2026-10-31T08:01:00.000Z");
    const next = await week.run(["propose", "--send"]);
    assert.equal(next.status, "pending");
    assert.notEqual(next.planId, planId);
    // An OK is for the plan that waits for one; the failed one is named when it is meant.
    assert.equal((await week.run(["accept", "--version", "1", "--reply-text", "OK"])).planId, next.planId);
    assert.equal(week.store.readPlan(planId).status, "failed");
  });

  it("is something the user can see waits for them", async () => {
    await week.fail();
    week.at(SUNDAY);
    const status = await week.status();
    assert.match(status.telegramText, /^Weekly plan for 26 Oct–1 Nov \(v1\) couldn't be created at 23:00 on Saturday 24 Oct, so none of its 14 tasks exist\. .*Reply OK to create it now, tell me what to change, or skip the week\.\nReason: Todoist could not be reached/s);
    assert.doesNotMatch(status.telegramText, /No weekly plan is pending/);
    assert.match(status.guidance, /guide/);
    assert.match((await week.run(["guide"])).text, /^Current weekly plan status:\nWeekly plan for 26 Oct–1 Nov \(v1\) couldn't be created/);
    assert.match((await week.show()).telegramText, /Reply OK and I'll create it now/);

    const { items } = collectPendingActions({ stateDir: week.stateDir, now: new Date(SUNDAY) });
    assert.deepEqual(items.map((item) => [item.type, item.deadline]), [["weekly_plan", null]]);
    assert.match(items[0].detail, /couldn't be created/);
    assert.match(items[0].requiredAction, /Reply OK/);
    await week.accept("OK", 1);
    assert.deepEqual(collectPendingActions({ stateDir: week.stateDir, now: new Date(SUNDAY) }).items, []);
    assert.match((await week.status()).telegramText, /^No weekly plan is pending\.\nLast plan \(26 Oct–1 Nov\) was applied at/);
    assert.doesNotMatch((await week.status()).telegramText, /Reason|couldn't/);
  });

  it("tells a change for an applied week how to go on", async () => {
    await week.fail();
    week.at(SUNDAY);
    await assert.rejects(week.reconcile({ targets: { gym: 3 } }), /couldn't be created.*revise/);
  });
});

describe("a weekly plan only some of whose tasks were created", () => {
  const PARTLY = { failing: /Gym – Helkropp B|Matinköp/ };

  it("names what is missing and what an OK does", async () => {
    await week.apply(PARTLY);
    assert.deepEqual(week.inTodoist(), without("gym:thu", "shopping:tue"));
    const text = (await week.show()).telegramText;
    assert.match(text, /Created: 12 · Already existed: 0 · Failed: 2\n\nNot created:\n- Tue Matinköp för veckan\n- Thu Gym – Helkropp B, torsdag\nReason: Todoist API request failed: 500 Internal error\n\nNothing is tried again by itself\. Reply OK and I'll create the missing ones now\.$/);
    week.at(SUNDAY);
    assert.match((await week.status()).telegramText, /Last plan \(26 Oct–1 Nov\) was applied with errors at .*\nStill missing in Todoist: groceries Tue, gym Thu\. Say “create the missing ones” to get them\./);
    assert.equal(collectPendingActions({ stateDir: week.stateDir, now: new Date(SUNDAY) }).items.length, 1);
  });

  for (const reply of ["OK", "Create the missing ones", "skapa de som saknas", "Luo puuttuvat tehtävät", "Kan du skapa resten?", "Can you try again?"]) {
    it(`gets exactly the missing tasks on "${reply}", as they were shown, and only once`, async () => {
      await week.apply(PARTLY);
      const there = structuredClone(week.todoist.tasks);
      week.at(SUNDAY);
      week.todoist.calls.addTask.length = 0;
      const result = await week.accept(reply, 1);
      assert.equal(result.status, "applied", JSON.stringify(result));
      assert.match(result.telegramText, /^Created what was missing · 26 Oct–1 Nov · v1\nCreated: 2 · Already existed: 0 · Failed: 0\nThe plan's other 12 tasks stay as they are\.$/);
      assert.deepEqual(week.todoist.calls.addTask.sort(byDate), payloads().filter(({ content }) => PARTLY.failing.test(content)).sort(byDate));
      assert.deepEqual(week.todoist.tasks.slice(0, 12), there, "nothing that was there changed");
      assert.deepEqual([week.todoist.calls.updateTask, week.todoist.calls.deleteTask], [[], []]);

      await week.accept(reply, 1).catch((error) => assert.match(error.message, /no pending weekly plan/));
      assert.deepEqual(await check("2026-10-25T10:00:00.000Z", 3), []);
      assert.deepEqual(week.inTodoist(), WEEK);
      const status = (await week.status()).telegramText;
      assert.match(status, /was applied at/);
      assert.doesNotMatch(status, /with errors|missing/);
    });
  }

  it("never tries the missing ones by itself", async () => {
    await week.apply(PARTLY);
    assert.deepEqual(await check("2026-10-24T19:30:00.000Z", 48), []);
    assert.deepEqual(week.inTodoist(), without("gym:thu", "shopping:tue"));
  });

  it("leaves what the user did with the others: done, removed, moved and reworded", async () => {
    await week.apply({ failing: /Gym – Helkropp B/ });
    week.todoist.complete(week.task("golf:mon").id);
    week.todoist.remove(week.task("stretch:wed").id);
    week.todoist.edit(week.task("golf:tue").id, { content: "Golf med Pekka" });
    week.todoist.edit(week.task("stretch:fri").id, { due: { date: week.dates()[5], string: "x" } });
    const there = structuredClone(week.todoist.tasks);
    week.on("tue");
    assert.equal((await week.accept("Create the missing one", 1)).status, "applied");
    assert.deepEqual(week.todoist.tasks.slice(0, -1), there);
    assert.equal(week.todoist.tasks.at(-1).content, "Gym – Helkropp B, torsdag");
  });

  it("can go on failing for some of them, and be asked again", async () => {
    await week.apply(PARTLY);
    week.at(SUNDAY);
    week.todoist.failing.add("Matinköp för veckan");
    const still = await week.accept("OK", 1);
    assert.equal(still.status, "applied_with_errors");
    assert.match(still.telegramText, /^Created what was missing, but not all · 26 Oct–1 Nov · v1\nCreated: 1 · Already existed: 0 · Failed: 1\n[^]*Matinköp för veckan[^]*Reply OK and I'll create the missing one now\.$/);
    week.todoist.failing.clear();
    assert.equal((await week.accept("försök igen", 1)).status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);
  });

  it("stays as it is while Todoist can't be read", async () => {
    await week.apply(PARTLY);
    week.at(SUNDAY).down();
    const before = week.plan();
    assert.match((await week.accept("OK", 1)).telegramText, /can't read Todoist/);
    assert.deepEqual(week.plan(), before);
    week.up();
    assert.equal((await week.accept("OK", 1)).status, "applied");
  });

  it("finds an add whose answer was lost, instead of making it twice", async () => {
    week.todoist.landsThenFails.add("Matinköp för veckan");
    // Every look right after it fails too, so the apply can't tell.
    const { getTasks } = week.todoist;
    week.todoist.getTasks = async () => {
      if (week.todoist.tasks.some((task) => /^Matinköp/.test(task.content)) && week.plan().status === "applying") throw new Error("Todoist API request failed: 503 Service unavailable");
      return getTasks();
    };
    await week.apply();
    week.todoist.getTasks = getTasks;
    week.todoist.landsThenFails.clear();
    assert.equal(week.plan().status, "applied_with_errors");
    week.at(SUNDAY);
    const result = await week.accept("OK", 1);
    assert.equal(result.status, "applied");
    assert.deepEqual(week.inTodoist(), WEEK);
  });

  it("doesn't double an activity the user already has that day", async () => {
    await week.apply({ failing: /Gym – Helkropp B/ });
    week.todoist.addOwn("Gym med Lisa", week.dates()[3]);
    week.at(SUNDAY);
    const result = await week.accept("Create the missing ones", 1);
    assert.equal(result.applied, false);
    assert.match(result.telegramText, /nothing to change in Todoist[^]*Gym med Lisa: that day already has this activity/);
    assert.deepEqual(twice(week.inTodoist()), []);
    assert.equal(week.inTodoist().filter((id) => id.startsWith("gym")).length, 2);
  });

  it("counts one of the plan's own sessions they put on that day themselves", async () => {
    await week.apply({ failing: /Gym – Helkropp B/ });
    week.move("gym:mon", "thu");
    week.at(SUNDAY);
    const before = created();
    assert.match((await week.status()).telegramText, /missing in Todoist: gym Thu/);
    const result = await week.accept("Create the missing ones", 1);
    assert.deepEqual([result.applied, created()], [false, before]);
    assert.deepEqual(week.inTodoist().filter((id) => id.startsWith("gym")), ["gym:thu"]);
    assert.doesNotMatch((await week.status()).telegramText, /missing/, "Thursday has a gym session, so nothing more is offered");
  });

  it("isn't approved onto a day they have put one of the plan's sessions on since", async () => {
    await week.apply({ failing: /Gym – Helkropp B/ });
    week.todoist.addOwn("Gym med Lisa", week.dates()[2]);
    week.at(SUNDAY);
    const proposal = await week.accept("Create the missing ones", 1);
    assert.deepEqual(week.changes(), ["+ gym:thu"]);
    week.move("gym:mon", "thu");
    const before = created();
    const stale = await week.approve(proposal);
    assert.deepEqual([stale.status, created()], ["stale", before]);
    assert.match(stale.telegramText, /Thu: Gym – Helkropp A, måndag is in Todoist now/);
  });

  it("asks first when they made one on another day themselves", async () => {
    await week.apply({ failing: /Gym – Helkropp B/ });
    week.todoist.addOwn("Gym med Lisa", week.dates()[2]);
    week.at(SUNDAY);
    const before = created();
    const proposal = await week.accept("OK", 1);
    assert.deepEqual([proposal.status, week.changes(), created()], ["proposed", ["+ gym:thu"], before]);
    assert.match(proposal.telegramText, /Gym med Lisa/);
    assert.match(proposal.telegramText, /Reply Approve/);
    await week.approve(proposal);
    assert.deepEqual(week.inTodoist().filter((id) => id.startsWith("gym")), ["gym:mon", "gym:thu", "gym:wed"]);
  });

  it("gives groceries whose day has passed a new one, with approval, for the cooking that is left", async () => {
    await week.apply({ failing: /Matinköp/ });
    week.on("wed");
    const before = created();
    const proposal = await week.accept("Create the missing ones", 1);
    assert.deepEqual([proposal.status, proposal.applied, week.changes(), created()], ["proposed", false, ["+ shopping:fri"], before]);
    assert.match(proposal.message, /reconcile-apply/);
    await week.approve(proposal);
    const list = week.todoist.tasks.find((task) => /^Matinköp/.test(task.content));
    assert.match(list.description, /lax/i);
    assert.doesNotMatch(list.description, /kyckling/i, "Tuesday's cooking is over");
    assert.equal((await week.accept("Create the missing ones", 1).catch((error) => ({ telegramText: error.message }))).applied ?? false, false);
    assert.equal(week.todoist.tasks.filter((task) => /^Matinköp/.test(task.content)).length, 1);
  });

  it("doesn't miss groceries they took off their list, also when the add's answer was lost", async () => {
    for (const lost of [false, true]) {
      const other = createWeek();
      try {
        if (lost) other.todoist.landsThenFails.add("Matinköp för veckan");
        await other.apply();
        other.on("mon");
        other.todoist.remove(other.todoist.tasks.find((task) => task.content === "Matinköp för veckan").id);
        assert.equal((await other.approve(await other.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }))).status, "applied");
        assert.doesNotMatch((await other.status()).telegramText, /missing/, lost ? "answer lost" : "created");
      } finally {
        other.cleanup();
      }
    }
  });

  it("has nothing left to get when only days that have passed are missing", async () => {
    await week.apply({ failing: /^Gym .*måndag/ });
    week.on("wed");
    const before = created();
    const { planId } = week.plan();
    const result = await week.run(["accept", "--plan-id", planId, "--version", "1", "--reply-text", "Create the missing ones"]);
    assert.deepEqual([result.applied, created()], [false, before]);
    assert.match(result.telegramText, /Nothing is missing/);
    assert.doesNotMatch((await week.status()).telegramText, /missing/);
  });

  it("proposes the missing ones once the plan was changed since, and nothing else", async () => {
    await week.apply(PARTLY);
    week.at(SUNDAY);
    await week.approve(await week.reconcile({ moves: [{ activity: "stretch", from: "friday", to: "saturday" }] }));
    const proposal = await week.accept("Create the missing ones", 1);
    assert.equal(proposal.status, "proposed");
    assert.deepEqual(week.changes(), ["+ gym:thu", "+ shopping:tue"]);
    await week.approve(proposal);
    assert.deepEqual(week.inTodoist(), [...without("stretch:fri"), "stretch:sat"].sort());
    assert.equal(week.task("gym:thu").content, "Gym – Helkropp B, torsdag");
    assert.doesNotMatch((await week.status()).telegramText, /missing/);
  });

  it("respects a later skip or move of a session that was never created", async () => {
    await week.apply(PARTLY);
    week.at(SUNDAY);
    await week.approve(await week.reconcile({ skip: [{ activity: "stretch", day: "friday" }], skipDays: ["thursday"] }));
    await week.accept("Create the missing ones", 1);
    assert.deepEqual(week.changes(), ["+ shopping:tue"], "Thursday is off");

    const moved = createWeek();
    await moved.apply(PARTLY);
    moved.at(SUNDAY);
    await moved.approve(await moved.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }));
    assert.ok(moved.task("gym:sat"));
    await moved.accept("Create the missing ones", 1);
    assert.deepEqual(moved.changes(), ["+ shopping:tue"], "the gym session is on Saturday already");
    moved.cleanup();
  });

  it("leaves an exact change exact: the missing ones come only when they are asked for", async () => {
    await week.apply(PARTLY);
    week.on("mon");
    await week.reconcile({ targets: { stretch: 4 } });
    assert.deepEqual(week.changes(), ["+ stretch:mon"]);
    await week.reconcile({ add: [{ activity: "gym", day: "thursday" }] });
    assert.deepEqual(week.changes(), ["+ gym:thu"]);
  });

  it("closes a proposal that was made before the missing tasks came", async () => {
    await week.apply(PARTLY);
    week.at(SUNDAY);
    const earlier = await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] });
    assert.deepEqual(week.changes(), ["+ gym:sat"]);
    const proposal = await week.accept("Create the missing ones", 1);
    assert.equal(proposal.status, "proposed");
    assert.match((await week.approve(earlier)).telegramText, /no longer open/);
    await week.approve(proposal);
    assert.deepEqual(week.inTodoist(), WEEK);
  });

  it("is told apart from next week's plan by what the user says", async () => {
    await week.apply(PARTLY);
    const thisWeek = week.plan().planId;
    week.at("2026-10-31T08:01:00.000Z");
    const next = await week.run(["propose", "--send"]);
    week.at("2026-10-31T09:00:00.000Z");
    const about = async (reply) => (await week.run(["accept", "--version", "1", "--reply-text", reply])).planId;
    assert.equal(await about("Create the missing ones"), next.planId, "Thursday and the groceries are over, so there is only next week's plan");
    assert.equal(await about("OK"), next.planId);
    assert.equal(week.store.readPlan(thisWeek).status, "applied_with_errors");
  });

  it("goes to this week's plan while next week's waits, when that is what they ask for", async () => {
    await week.apply({ failing: /^Rörlighet .*[Ss]öndag/ });
    const thisWeek = week.plan().planId;
    assert.equal(week.plan().status, "applied_with_errors");
    week.at("2026-10-31T08:01:00.000Z");
    const next = await week.run(["propose", "--send"]);
    week.at("2026-10-31T09:00:00.000Z");
    for (const reply of ["Create the tasks now", "Yes, create them", "Try again"]) {
      const unclear = await week.run(["accept", "--version", "1", "--reply-text", reply]);
      assert.deepEqual([unclear.planId, unclear.status], [next.planId, "not_accepted"], `${reply}: it could be about either`);
    }
    assert.match((await week.run(["accept", "--version", "1", "--reply-text", "Yes, create them"])).message, /Ask which they mean, then run accept again with that plan's --plan-id/);
    const result = await week.run(["accept", "--version", "1", "--reply-text", "Create the missing ones"]);
    assert.deepEqual([result.planId, result.status], [thisWeek, "applied"]);
    assert.equal(week.store.readPlan(next.planId).status, "pending");
    assert.equal((await week.run(["accept", "--version", "1", "--reply-text", "OK"])).planId, next.planId);
  });

  it("is created on the same words once the user has said which week they meant", async () => {
    await week.apply({ failing: /^Rörlighet .*[Ss]öndag/ });
    week.at("2026-10-31T08:01:00.000Z");
    const next = await week.run(["propose", "--send"]);
    const said = (planId) => week.run(["accept", "--version", "1", "--plan-id", planId, "--reply-text", "Yes, create them"]);
    assert.equal((await said(next.planId)).status, "applied");
    assert.equal(week.plan().status, "applied_with_errors", "the other week waits for its own word");
    assert.equal((await said(week.plan().planId)).status, "applied");
  });
});

describe("an approved change whose groceries failed", () => {
  const pasta = { addMeals: ["turkey-pasta"] };
  const failGroceries = async (change) => {
    const proposal = await week.reconcile(change);
    for (const entry of week.plan().reconciliations.at(-1).changes) if (entry.activity === "shopping") week.todoist.failing.add(entry.action === "create" ? entry.payload.content : entry.taskId);
    assert.equal((await week.approve(proposal)).status, "applied_with_errors");
    week.todoist.failing.clear();
  };
  const groceries = () => week.todoist.tasks.filter((task) => /^Matinköp/.test(task.content)).map((task) => task.description).join("\n");

  for (const [name, day, change, wanted] of [
    ["a new dish", "wed", pasta, /kalkonfärs/i],
    ["a new dish before the shopping", "mon", pasta, /kalkonfärs/i],
    ["more portions", "mon", { mealPortions: { "salmon-potatoes-veg": 4 } }, /4 (?:port|×)|520 g|600 g|500 g/i],
    ["another dish", "mon", { removeMeals: ["salmon-potatoes-veg"], addMeals: ["beef-chili-rice"] }, /kidneybönor/i],
  ]) {
    it(`gets the groceries for ${name} when asked again, and only then`, async () => {
      await week.apply();
      week.on(day);
      await failGroceries(change);
      const before = groceries();
      assert.equal((await week.reconcile({ unskipDays: ["monday"] })).status, "unchanged", "nothing is repaired unasked");
      const again = await week.reconcile(change);
      assert.equal(again.status, "proposed", again.telegramText);
      assert.ok(week.changes().every((entry) => /shopping/.test(entry)), week.changes().join(" "));
      await week.approve(again);
      assert.notEqual(groceries(), before);
      assert.match(groceries(), wanted);
      assert.equal((await week.reconcile(change)).status, "unchanged", "it is there now");
    });
  }

  it("gets them when the rest of the week is planned again too", async () => {
    await week.apply();
    week.on("wed");
    await failGroceries(pasta);
    await week.approve(await week.reconcile({ replan: "Re-plan the rest of the week" }));
    assert.match(groceries(), /kalkonfärs/i);
    assert.doesNotMatch((await week.status()).telegramText, /missing/);
  });

  it("gets them on “create the missing ones”", async () => {
    await week.apply();
    week.on("wed");
    await failGroceries(pasta);
    assert.match((await week.status()).telegramText, /Still missing in Todoist: groceries/);
    const proposal = await week.accept("Create the missing ones", 1);
    assert.deepEqual([proposal.status, week.changes().length], ["proposed", 1]);
    assert.match(week.changes()[0], /^\+ shopping:/);
    await week.approve(proposal);
    assert.match(groceries(), /kalkonfärs/i);
    assert.doesNotMatch((await week.status()).telegramText, /missing/);
  });
});

describe("an approved change that failed", () => {
  const fails = async (changes) => {
    const proposal = await week.reconcile(changes);
    for (const change of week.plan().reconciliations.at(-1).changes) week.todoist.failing.add(change.taskId ?? change.payload.content);
    const result = await week.approve(proposal);
    week.todoist.failing.clear();
    return result;
  };

  for (const [name, changes, expected] of [
    ["an added session", { add: [{ activity: "gym", day: "saturday" }] }, ["+ gym:sat"]],
    ["a moved session", { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }, ["gym:thu → gym:sat"]],
    ["a new round", { golf: { replyText: "9 holes on Sunday", addRounds: [{ day: "sunday", holes: 9 }] } }, ["+ golf:sun"]],
  ]) {
    it(`gets ${name} with the same change again, and says so when they just ask to try again`, async () => {
      await week.apply();
      week.on("mon");
      const before = structuredClone(week.todoist.tasks);
      assert.equal((await fails(changes)).status, "failed");
      for (const reply of ["Try again", "OK"]) {
        const result = await week.accept(reply, 1);
        assert.deepEqual([result.applied, result.telegramText], [false, null], reply);
        assert.match(result.message, /run reconcile with the same change again/, reply);
      }
      assert.deepEqual(week.todoist.tasks, before, "nothing is tried again without a proposal");
      const proposal = await week.reconcile(changes);
      assert.deepEqual(week.changes(), expected);
      assert.equal((await week.approve(proposal)).status, "applied");
      await assert.rejects(week.accept("Try again", 1), /There is no pending weekly plan/, "nothing is left to try");
    });
  }
});

describe("an OK that couldn't reach Todoist", () => {
  it("keeps the plan waiting, and “try again” is then a go-ahead", async () => {
    await week.propose({ targets: { gym: 3 } });
    week.at("2026-10-24T08:00:00.000Z");
    assert.equal((await week.accept("Try again", 2)).status, "not_accepted", "nothing was tried yet, so this may ask for another plan");
    week.down();
    await assert.rejects(week.accept("OK", 2), /Could not reach Todoist, so nothing was created and the plan stays pending/);
    week.up();
    assert.equal(week.plan().status, "pending");
    assert.equal((await week.accept("Try again", 2)).status, "applied");
    assert.deepEqual(week.inTodoist(), week.planned());
  });
});

describe("what counts as asking for the tasks", () => {
  for (const reply of [
    "OK", "Yes", "Create them", "Go ahead", "OK 👍", "Ja", "Kör på", "Kyllä",
    "Try again", "Try again please", "Please try again", "Ok try it again now", "Retry", "Try once more", "Give it another go", "Yes, create the missing ones", "Create the rest", "Add the missing tasks", "Create the two missing ones", "Create what's missing",
    "Create the ones that failed", "Can you try again?", "Could you create the missing tasks please?", "Todoist works again, try again", "It should work now. Try again", "Create all of them", "Create the tasks again", "Hilla, try again",
    "Försök igen", "Försök en gång till", "Prova igen nu", "Testa igen tack", "Skapa de som saknas", "Skapa resten", "Lägg in de som saknas", "Lägg till de saknade uppgifterna", "Skapa uppgifterna igen", "Ja, skapa resten tack", "Kan du försöka igen?", "Kan du lägga in de som misslyckades?", "Gör om det", "Nu funkar Todoist, skapa dem",
    "Yritä uudelleen", "Yritä uudestaan", "Kokeile uudestaan", "Koita vielä kerran", "Luo puuttuvat", "Luo loput", "Lisää puuttuvat tehtävät", "Joo, luo ne nyt", "Voitko yrittää uudelleen?", "Voisitko luoda puuttuvat tehtävät?", "Luo ne jotka jäi puuttumaan", "Todoist toimii taas, yritä uudelleen",
  ]) {
    it(`"${reply}" does`, () => assert.equal(asksToCreate(reply), true));
  }

  for (const reply of [
    "", "No", "Stop", "OK?", "Create them?", "Is it created now?", "Did you try again?", "Why did it fail?", "What's missing?", "Maybe try again", "Try again later", "Try again tomorrow", "Try again if you can", "Don't create the missing ones", "Don't try again",
    "Create the missing ones but not the gym", "Create the missing ones except Thursday", "Create the rest on Friday", "Create the missing groceries only", "Create the missing ones and move gym to Friday", "Try another plan", "Try again with gym three times", "Create a new plan", "Create a reminder", "I tried again", "It failed again",
    "Never mind the missing ones", "Leave the missing ones", "Can you delete the rest?", "Create the missing ones… or not", "Should I try again?", "I'll create the rest myself", "Skip the missing ones", "The missing ones", "Again", "OK, but later", "Todoist works again",
    "Nej", "Försök inte igen", "Skapa inte resten", "Kanske försök igen", "Försök igen imorgon", "Ska jag försöka igen?", "Skapa resten utom gymmet", "Jag skapar resten själv", "Vad saknas?", "Strunta i de som saknas", "Skapa en ny plan",
    "Ei", "Älä yritä uudelleen", "Älä luo puuttuvia", "En halua niitä", "Ehkä yritä uudelleen", "Yritä huomenna uudelleen", "Luo loput paitsi sali", "Teen loput itse", "Mitkä puuttuvat?", "Miksi se epäonnistui?", "Luo uusi suunnitelma",
  ]) {
    it(`"${reply}" doesn't`, () => assert.equal(asksToCreate(reply), false));
  }
});

describe("an error in the middle of a sentence", () => {
  // Some of them are whole sentences with a full stop of their own.
  const ERROR = "Todoist didn't answer within 30 seconds.";
  const assertReadsWell = (text) => {
    assert.match(text, /didn't answer within 30 seconds/);
    assert.doesNotMatch(text, /\.\.|\.[),;]/);
  };

  it("a plan that couldn't be sent", async () => {
    week.at("2026-10-24T07:01:00.000Z");
    const sending = (error) => week.run(["propose", "--send"], { sendMessage: () => Promise.reject(new Error(error)) }).catch((failure) => failure);
    assertReadsWell((await sending(ERROR)).message);
    assertReadsWell((await week.status()).telegramText);
    // Only the full stop goes: a long error stays whole.
    const long = `${"x".repeat(300)}\nand its last line`;
    for (const end of [".", ". ", ".\n", ""]) assert.ok((await sending(long + end)).message.includes(`: ${long}. It stays`), JSON.stringify(end));
  });

  it("a plan that can't be created yet, or still not", async () => {
    await week.ask({});
    week.at("2026-10-24T19:15:30.000Z").down(ERROR);
    await week.applyDue();
    assertReadsWell((await week.status()).telegramText);
  });

  it("missing tasks and a change that can't be looked up", async () => {
    await week.fail({ error: ERROR });
    week.down(ERROR);
    assertReadsWell((await week.accept("Create the missing ones", 1)).telegramText);
    week.up();
    await week.accept("Create the missing ones", 1);
    week.down(ERROR);
    const failure = await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }).catch((error) => error);
    assertReadsWell(failure.message);
  });
});
