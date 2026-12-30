// A change to an applied weekly plan waits for the user's yes, sometimes for days and past a restart of the chat. Until
// they answer, everything that says what waits for them says so. Simulated Todoist and Telegram throughout.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectPendingActions, formatPendingActions } from "../scripts/lib/pending.mjs";
import { buildAssistantStatus } from "../scripts/lib/assistant-status.mjs";
import { formatAssistantStatus } from "../scripts/assistant-status.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const NOTHING = "Nothing is waiting on you right now.";
const MOVE = { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] };

let week;
beforeEach(() => {
  week = createWeek();
});
afterEach(() => week.cleanup());

const waiting = (iso) => formatPendingActions(collectPendingActions({ stateDir: week.stateDir, now: new Date(iso), decisions: { open: [], unread: [] } }));
const overview = (iso) => formatAssistantStatus(buildAssistantStatus({ weeklyPlans: week.store.listPlans(), isPlanBusy: week.store.isBusy, now: new Date(iso) })).match(/^Weekly plan: .*$/m)[0];
const states = () => week.plan().reconciliations.map((record) => record.status);
const answer = (reply, proposalId = "r1") => week.approve({ proposalId }, reply);
const inTodoist = () => week.inTodoist().filter((task) => task.startsWith("gym"));

describe("a change to an applied weekly plan that nobody has answered", () => {
  it("waits in the pending view, the plan's status and the assistant's status, also days later", async () => {
    await week.apply();
    week.on("mon");
    const proposal = await week.reconcile(MOVE);
    week.on("wed");
    const wednesday = "2026-10-28T09:00:00.000Z";

    assert.equal(
      waiting(wednesday),
      [
        "You're waiting on 1 thing:",
        "",
        "1. A change to the weekly plan for 26 Oct–1 Nov: Gym Thu → Sat",
        "   It has waited for your approval since 10:00 on Monday 26 Oct.",
        "   Reply Approve to make it, or No to leave the tasks as they are.",
      ].join("\n"),
    );
    const status = await week.status();
    assert.match(status.telegramText, /^A change to the weekly plan for 26 Oct–1 Nov: Gym Thu → Sat\. It has waited for your approval since 10:00 on Monday 26 Oct\. Reply Approve to make it, or No to leave the tasks as they are\.\nLast plan/);
    // Everything the assistant needs to show it again and to carry out the answer, in a chat that has forgotten it.
    assert.deepEqual(status.openChanges, [
      { planId: week.plan().planId, weekStart: "2026-10-26", proposalId: "r1", state: "waiting", since: "2026-10-26T09:00:00.000Z", proposalText: proposal.telegramText },
    ]);
    assert.match(status.guidance, /weekly-plan -- guide/);
    const { text: guide } = await week.run(["guide"]);
    assert.match(guide, /^Current weekly plan status:\nA change to the weekly plan .*\nLast plan .*\nTheir answer to that change goes to reconcile-apply --plan-id wp-2026-W44-abc123 --proposal-id r1\.\n/);
    assert.equal(overview(wednesday), "Weekly plan: none pending; last 2026-W44 applied; a change to 2026-W44 waits for your approval.");

    assert.equal((await answer("Joo, näyttää hyvältä", status.openChanges[0].proposalId)).status, "applied");
    assert.equal(waiting(wednesday), NOTHING);
    assert.match((await week.status()).telegramText, /^No weekly plan is pending\./);
  });

  it("is over once a day it touches has passed, since it can't be approved any more", async () => {
    await week.apply();
    week.on("mon");
    await week.reconcile(MOVE);
    week.on("fri");
    assert.equal(waiting("2026-10-30T09:00:00.000Z"), NOTHING);
    assert.equal((await week.status()).openChanges, undefined);
    assert.equal((await answer("Approve")).status, "stale");
    assert.deepEqual(inTodoist(), ["gym:mon", "gym:thu"]);
  });

  it("waits as the newest one when another took its place", async () => {
    await week.apply();
    week.on("mon");
    await week.reconcile(MOVE);
    await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "friday" }] });
    const lines = waiting("2026-10-26T10:00:00.000Z").split("\n").filter((line) => /^\d\. /.test(line));
    assert.deepEqual(lines, ["1. A change to the weekly plan for 26 Oct–1 Nov: Gym Thu → Fri"]);
  });
});

describe("no to a change of an applied weekly plan", () => {
  it("closes it: nothing changes, nothing waits, and a later yes carries nothing out", async () => {
    await week.apply();
    week.on("mon");
    for (const [index, reply] of ["No", "Nej tack, låt det vara", "Ei, anna olla"].entries()) {
      const { proposalId } = await week.reconcile(MOVE);
      const closed = await answer(reply, proposalId);
      assert.deepEqual([closed.status, closed.telegramText], ["declined", "OK, the tasks stay as they are."], reply);
      assert.equal(states()[index], "declined");
      assert.equal(waiting("2026-10-26T10:00:00.000Z"), NOTHING);
      const late = await answer("Approve", proposalId);
      assert.match(late.telegramText, /^That proposal for 26 Oct–1 Nov is no longer open \(you said no to it\), so nothing was changed\./);
    }
    assert.deepEqual(inTodoist(), ["gym:mon", "gym:thu"]);
  });

  it("is a no only when it is one: a question, a doubt or another wish leaves the change waiting", async () => {
    await week.apply();
    week.on("mon");
    await week.reconcile(MOVE);
    for (const reply of ["Is that everything?", "maybe", "not now", "No, make it Sunday", "Nej, ta söndag istället", "En tiedä", "no problem, go ahead"]) {
      assert.equal((await answer(reply)).status, "not_approved", reply);
      assert.deepEqual(states(), ["proposed"], reply);
    }
    assert.match(waiting("2026-10-26T10:00:00.000Z"), /Gym Thu → Sat/);
  });
});

describe("an approval that was cut off before everything was made", () => {
  /** Meal prep goes, and the run is gone after the first of three tasks, as after a restart. */
  const cutOff = async () => {
    await week.apply();
    week.on("mon");
    await week.reconcile({ targets: { mealPrep: 0 } });
    const document = week.plan();
    const [record] = document.reconciliations;
    const [first] = record.changes;
    await week.todoist.deleteTask(first.taskId);
    week.store.writePlan({ ...document, reconciliations: [{ ...record, status: "applying", approvedAt: "2026-10-26T09:05:00.000Z", outcomes: { [first.id]: { status: "done", taskId: first.taskId } } }] });
  };
  const monday = "2026-10-26T10:00:00.000Z";
  const cooking = () => week.inTodoist().filter((task) => /^(?:mealPrep|shopping)/.test(task)).length;

  it("waits like an unanswered one and says how far it came, until another yes makes the rest", async () => {
    await cutOff();
    assert.equal(
      waiting(monday),
      [
        "You're waiting on 1 thing:",
        "",
        "1. A change to the weekly plan for 26 Oct–1 Nov: Meal prep 2 → 0",
        "   You approved it at 10:05 on Monday 26 Oct, and it was cut off with 1 of 3 tasks done.",
        "   Reply Approve to make the rest, or No to leave it.",
      ].join("\n"),
    );
    const status = await week.status();
    assert.equal(status.openChanges[0].state, "cut_off");
    assert.match(status.telegramText, /cut off with 1 of 3 tasks done\. Reply Approve to make the rest, or No to leave it\.\n/);
    assert.equal(overview(monday), "Weekly plan: none pending; last 2026-W44 applied; a change to 2026-W44 was cut off and waits for your approval.");

    assert.equal((await answer("Ja, kör på")).status, "applied");
    assert.equal(cooking(), 0);
    assert.equal(waiting(monday), NOTHING);
  });

  it("leaves the rest after a no, and says what was made", async () => {
    await cutOff();
    const closed = await answer("No, leave it");
    assert.equal(closed.status, "declined");
    assert.match(closed.telegramText, /^OK, the rest stays as it is\.\n\nAlready made:\n• Mon Matinköp för veckan: removed$/);
    assert.equal(cooking(), 2);
    assert.equal(waiting(monday), NOTHING);
    // The next change starts from what was made: the plan has one meal-prep task less, and no approval of the rest.
    await week.reconcile(MOVE);
    assert.deepEqual(week.changes(), ["gym:thu → gym:sat"]);
  });

  it("isn't called cut off while it is being made", async () => {
    await cutOff();
    await week.store.withPlanLock(week.plan().planId, async () => {
      assert.equal(waiting(monday), "Nothing is waiting on you right now.\n\nA change to the weekly plan for 26 Oct–1 Nov. It is being made right now.");
      assert.match((await week.status()).telegramText, /^A change to the weekly plan for 26 Oct–1 Nov\. It is being made right now\.\n/);
      assert.equal(overview(monday), "Weekly plan: none pending; last 2026-W44 applied; a change to 2026-W44 is being made.");
    });
  });
});
