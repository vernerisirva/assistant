// A scheduled turn of the assistant that comes to nothing is told, once: what didn't come, why, and what helps.
// Simulated scheduler, Telegram, Todoist and clock throughout (fixtures/world.mjs).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runRoutineCli } from "../scripts/routine.mjs";
import { buildOpenClawConfig } from "../scripts/render-openclaw-config.mjs";
import { SIGNED_IN_AGAIN } from "../scripts/lib/live-cron.mjs";
import { createRoutineLog } from "../scripts/lib/routine-log.mjs";
import { WEEKLY_PLAN_APPLY_JOB, WEEKLY_PLAN_PROPOSE_JOB } from "../scripts/lib/weekly-plan-cron.mjs";
import { chatRecord } from "./fixtures/chat-record.mjs";
import { MINUTE, REVIEW_JOB, createWorld } from "./fixtures/world.mjs";

// In December Stockholm is an hour ahead of UTC.
const SATURDAY_9 = "2026-12-26T08:00:00.000Z";
const SUNDAY_19 = "2026-12-27T18:00:00.000Z";
const finding = (whatChanged) => ({ kind: "decision", whatChanged, whyItMatters: "The booking closes on Tuesday.", decision: "Keep the slot or give it back?", source: "Calendar" });

function worldTest(name, body) {
  it(name, async () => {
    const world = createWorld();
    try {
      await body(world);
    } finally {
      world.cleanup();
    }
  });
}
const propose = (world) => async () => ((await world.weeklyPlan(["propose", "--send"])).sent ? "NO_REPLY" : "Not sent.");

describe("Saturday's plan didn't come", () => {
  worldTest("because the sign-in has expired: told the same morning, with what helps, and only once", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    await world.checksUntil("2026-12-28T12:00:00.000Z");
    assert.deepEqual(world.chat, [
      [
        "Your weekly plan for 28 Dec–3 Jan didn't come: the turn that makes it failed at 09:00 on Saturday 26 Dec, because Hilla's sign-in to its model no longer works. Nothing was planned or created.",
        "I can't answer here either until that is fixed. On the computer, run: `~/.openclaw/bin/ai-assistant-launchd-wrapper models auth --agent personal login --provider openai --method oauth`",
        "After that, say “plan my next week” and I'll make it.",
      ].join("\n"),
    ]);
  });

  worldTest("for a passing reason: nothing is said while the scheduler still tries, nor when that works", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "overloaded");
    for (const again of ["08:00:36", "08:01:42", "08:06:48"]) {
      world.at(`2026-12-26T${again}.000Z`);
      await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "overloaded");
    }
    await world.checksUntil("2026-12-26T08:15:00.000Z");
    world.at("2026-12-26T08:21:54.000Z");
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "network");
    await world.checksUntil("2026-12-26T09:15:00.000Z");
    assert.deepEqual(world.chat, []);
    world.at("2026-12-26T09:22:00.000Z");
    await world.run(WEEKLY_PLAN_PROPOSE_JOB, propose(world));
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^Next week's plan · 28 Dec–3 Jan/);
  });

  worldTest("and the last try failed too: told after that, with the last reason", async (world) => {
    for (const at of ["08:00:00", "08:00:36", "08:01:42", "08:06:48", "08:21:54", "09:22:00"]) {
      world.at(`2026-12-26T${at}.000Z`);
      await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, at === "09:22:00" ? "timeout" : "overloaded");
    }
    await world.checksUntil("2026-12-26T16:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /failed at 10:22 on Saturday 26 Dec, because it took too long\. Nothing was planned or created\.\nSay “plan my next week” and I'll make it now\.$/);
  });

  worldTest("but the plan is there: a turn that fails after it was sent is no loss", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth", propose(world));
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^Next week's plan/);
  });

  worldTest("although the turn ended well: told too, unless its own words have reached the user", async (world) => {
    world.at(SATURDAY_9);
    await world.run(WEEKLY_PLAN_PROPOSE_JOB, async () => "NO_REPLY");
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /didn't come: the turn that makes it ended at 09:00 on Saturday 26 Dec without one\. Nothing was planned or created\.\nSay “plan my next week” and I'll make it now\.$/);

    const other = createWorld();
    try {
      other.at(SATURDAY_9);
      await other.run(WEEKLY_PLAN_PROPOSE_JOB, async () => "The weekly plan could not be prepared: Todoist refused.");
      await other.checksUntil("2026-12-26T12:00:00.000Z");
      assert.deepEqual(other.chat, ["The weekly plan could not be prepared: Todoist refused."]);
    } finally {
      other.cleanup();
    }
  });

  worldTest("in two weeks one after the other: told both times", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "billing");
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    // Six days on it is still the job's last run, and known.
    world.at("2027-01-01T08:50:00.000Z");
    await world.checksUntil("2027-01-01T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    world.at("2027-01-02T08:00:00.000Z");
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "billing");
    await world.checksUntil("2027-01-02T12:00:00.000Z");
    assert.deepEqual(world.chat.map((text) => /for (.+?) didn't come/.exec(text)[1]), ["28 Dec–3 Jan", "4 Jan–10 Jan"]);
    assert.match(world.chat[1], /because the model's account is out of credit or over its limit\. Nothing was planned or created\.\nI can't answer here either until that is fixed\.\nAfter that, say “plan my next week” and I'll make it\.$/);
  });

  worldTest("and the user has made one in the chat since: nothing to tell", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "server_error");
    world.at("2026-12-26T08:20:00.000Z");
    await world.weeklyPlan(["propose", "--reply"]);
    world.at("2026-12-26T09:30:00.000Z");
    for (let failures = 0; failures < 6; failures += 1) await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "server_error");
    await world.checksUntil("2026-12-26T13:00:00.000Z");
    assert.deepEqual(world.chat, []);
  });
});

describe("Saturday's plan is late news", () => {
  worldTest("when the week has begun, there is no next week's plan to offer", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    world.at("2026-12-27T22:50:00.000Z");
    await world.checksUntil("2026-12-28T09:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /for 28 Dec–3 Jan didn't come/);
    assert.doesNotMatch(world.chat[0], /plan my next week/);
  });

  worldTest("while it is being made after all, nothing is said", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    world.running = WEEKLY_PLAN_PROPOSE_JOB;
    await world.checksUntil("2026-12-26T09:00:00.000Z");
    world.running = null;
    await world.run(WEEKLY_PLAN_PROPOSE_JOB, propose(world));
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^Next week's plan/);
  });
});

describe("another scheduled turn failed", () => {
  worldTest("the weekly review: told, unless it had handed in what it found", async (world) => {
    world.at("2026-12-20T18:00:00.000Z");
    await world.run(REVIEW_JOB, () => world.handIn([]));
    world.at(SUNDAY_19);
    await world.turnFails(REVIEW_JOB, "context_overflow");
    await world.checksUntil("2026-12-28T12:00:00.000Z");
    assert.deepEqual(world.chat, ["The weekly review didn't happen: it failed at 19:00 on Sunday 27 Dec, for a technical reason (context_overflow).\nAsk for the weekly review and I'll do it now."]);

    const other = createWorld();
    try {
      other.at(SUNDAY_19);
      await other.turnFails(REVIEW_JOB, "auth", () => other.handIn([finding("The physio moved Thursday's appointment.")]));
      await other.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(other.chat.length, 1);
      assert.match(other.chat[0], /The physio moved Thursday's appointment\./);
    } finally {
      other.cleanup();
    }
  });

  worldTest("a try that handed in its findings counts, also when a later one failed before that", async (world) => {
    world.at(SUNDAY_19);
    await world.turnFails(REVIEW_JOB, "timeout", () => world.handIn([finding("The physio moved Thursday's appointment.")]));
    world.at("2026-12-27T18:10:00.000Z");
    await world.turnFails(REVIEW_JOB, "auth");
    await world.checksUntil("2026-12-28T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /The physio moved/);
  });

  worldTest("late in the evening: told in the morning", async (world) => {
    world.at("2026-12-27T21:40:00.000Z");
    await world.turnFails(REVIEW_JOB, "billing");
    await world.checksUntil("2026-12-28T05:45:00.000Z");
    assert.deepEqual(world.chat, []);
    assert.equal(world.listed, 0);
    await world.checksUntil("2026-12-28T06:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^The weekly review didn't happen: it failed at 22:40 on Sunday 27 Dec, because the model's account is out of credit or over its limit\./);
  });

  worldTest("a reminder the user set: named, since it is over for good", async (world) => {
    world.oneTime.push("Renew the parking permit");
    world.at("2026-12-29T07:00:00.000Z");
    await world.turnFails("Renew the parking permit", "auth");
    await world.checksUntil("2026-12-30T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^“Renew the parking permit” was due at 08:00 on Tuesday 29 Dec and didn't come, because Hilla's sign-in to its model no longer works\. It isn't tried again\.\nI can't answer here either until that is fixed\./);
  });

  worldTest("a reminder that comes with a later try: only the reminder", async (world) => {
    world.oneTime.push("Renew the parking permit");
    world.at("2026-12-29T07:30:00.000Z");
    for (let failures = 0; failures < 5; failures += 1) await world.turnFails("Renew the parking permit", "network");
    await world.checksUntil("2026-12-29T08:15:00.000Z");
    await world.run("Renew the parking permit", async () => "Renew the parking permit today.");
    await world.checksUntil("2026-12-29T12:00:00.000Z");
    assert.deepEqual(world.chat, ["Renew the parking permit today."]);
  });

  worldTest("a job of the user's own that comes again: named, with nothing to ask for", async (world) => {
    world.times["Water the plants"] = "0 8 * * 2";
    world.at("2026-12-29T07:00:00.000Z");
    await world.turnFails("Water the plants", "format");
    await world.checksUntil("2026-12-29T12:00:00.000Z");
    assert.deepEqual(world.chat, ["“Water the plants” didn't come: it failed at 08:00 on Tuesday 29 Dec, for a technical reason (format)."]);
  });

  worldTest("without a reason that can be told: says that it isn't known", async (world) => {
    world.oneTime.push("Renew the parking permit");
    world.at("2026-12-29T07:00:00.000Z");
    await world.turnFails("Renew the parking permit", "");
    await world.turnFails(REVIEW_JOB, "unclassified");
    await world.checksUntil("2026-12-29T12:00:00.000Z");
    assert.match(world.chat[0], /The weekly review didn't happen: it failed at 08:00 on Tuesday 29 Dec, for an unknown reason\./);
    assert.match(world.chat[0], /“Renew the parking permit” was due at 08:00 on Tuesday 29 Dec and didn't come, for an unknown reason\. It isn't tried again\./);
  });

  worldTest("a daily one that keeps failing: told once a week, and again once it has worked in between", async (world) => {
    world.times["Water the plants"] = "0 8 * * *";
    for (let day = 1; day <= 8; day += 1) {
      world.at(`2027-01-0${day}T07:00:00.000Z`);
      await world.turnFails("Water the plants", "format");
      await world.checksUntil(`2027-01-0${day}T12:00:00.000Z`);
    }
    assert.deepEqual(world.chat.map((text) => /at 08:00 on (.+?),/.exec(text)[1]), ["Friday 1 Jan", "Thursday 7 Jan"]);
    world.at("2027-01-09T07:00:00.000Z");
    await world.run("Water the plants", async () => "The plants need water.");
    world.at("2027-01-10T07:00:00.000Z");
    await world.turnFails("Water the plants", "format");
    await world.checksUntil("2027-01-10T12:00:00.000Z");
    assert.match(world.chat.at(-1), /it failed at 08:00 on Sunday 10 Jan/);
  });

  worldTest("one that runs every hour: told when it keeps failing, not for a few times that pass", async (world) => {
    const name = "Look for tee times";
    world.times[name] = "5 * * * *";
    world.every[name] = 60 * MINUTE;
    const failFrom = async (day, hours) => {
      for (const hour of hours) {
        world.at(`2026-12-${day}T${hour}:05:00.000Z`);
        await world.turnFails(name, "auth");
        await world.checksUntil(new Date(Date.parse(`2026-12-${day}T${hour}:00:00.000Z`) + 60 * MINUTE).toISOString());
      }
    };
    await failFrom(29, ["07", "08", "09", "10", "11"]);
    world.at("2026-12-29T13:05:00.000Z");
    await world.run(name, async () => "NO_REPLY");
    await failFrom(30, ["07", "08", "09", "10", "11"]);
    assert.equal(world.listed, 10);
    assert.deepEqual(world.chat, []);
    await failFrom(30, ["13", "15", "17"]);
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^“Look for tee times” didn't come: it failed at 14:05 on Wednesday 30 Dec, because Hilla's sign-in to its model no longer works\.\n/);
  });

  worldTest("a try right after one that had handed in its findings: they are told once", async (world) => {
    const physio = finding("The physio moved Thursday's appointment.");
    world.at(SUNDAY_19);
    await world.turnFails(REVIEW_JOB, "timeout", () => world.handIn([physio]));
    world.at("2026-12-27T18:02:00.000Z");
    await world.run(REVIEW_JOB, () => world.handIn([physio]));
    await world.checksUntil("2026-12-28T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /The physio moved/);
  });

  worldTest("a later try tells nothing twice, and what is new it does tell", async (world) => {
    const physio = finding("The physio moved Thursday's appointment.");
    world.at(SUNDAY_19);
    await world.turnFails(REVIEW_JOB, "timeout", () => world.handIn([physio]));
    await world.checksUntil("2026-12-27T18:15:00.000Z");
    assert.equal(world.chat.length, 1);
    world.at("2026-12-27T18:22:00.000Z");
    await world.turnFails(REVIEW_JOB, "timeout", () => world.handIn([physio]));
    world.at("2026-12-27T18:24:00.000Z");
    await world.run(REVIEW_JOB, () => world.handIn([physio, finding("The course closes from Monday.")]));
    await world.checksUntil("2026-12-28T12:00:00.000Z");
    assert.equal(world.chat.length, 2);
    assert.match(world.chat[1], /The course closes from Monday\./);
    assert.doesNotMatch(world.chat[1], /physio/);
    // Next week it is still known that both were told.
    world.at("2027-01-03T18:00:00.000Z");
    await world.run(REVIEW_JOB, () => world.handIn([physio, finding("The course closes from Monday.")]));
    assert.equal(world.chat.length, 2);
  });
});

describe("the user has signed in to the model again since", () => {
  worldTest("what was refused is done at the next look, and nothing is said about it", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, SIGNED_IN_AGAIN);
    await world.checksUntil("2026-12-26T09:00:00.000Z");
    assert.deepEqual([world.toldToGoOn, world.started, world.chat], [1, [WEEKLY_PLAN_PROPOSE_JOB], []]);
    await world.run(WEEKLY_PLAN_PROPOSE_JOB, propose(world));
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    assert.equal(world.toldToGoOn, 1);
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^Next week's plan/);
  });

  worldTest("a reminder that the scheduler has given up comes after all", async (world) => {
    world.oneTime.push("Renew the parking permit");
    world.at("2026-12-29T07:20:00.000Z");
    await world.turnFails("Renew the parking permit", SIGNED_IN_AGAIN);
    await world.checksUntil("2026-12-29T08:00:00.000Z");
    assert.deepEqual([world.started, world.chat], [["Renew the parking permit"], []]);
  });

  worldTest("what is too late to do now is told in the morning, and the others can go on", async (world) => {
    world.at("2026-12-27T21:40:00.000Z");
    await world.turnFails(REVIEW_JOB, SIGNED_IN_AGAIN);
    await world.checksUntil("2026-12-28T12:00:00.000Z");
    assert.deepEqual([world.toldToGoOn, world.started], [1, []]);
    assert.deepEqual(world.chat, [
      "The weekly review didn't happen: it failed at 22:40 on Sunday 27 Dec, because it still went by the old sign-in to the model.\nAsk for the weekly review and I'll do it now.",
    ]);
  });

  worldTest("while the scheduler doesn't take it, it is tried every hour, and then told", async (world) => {
    world.at("2026-12-29T07:00:00.000Z");
    await world.turnFails(REVIEW_JOB, SIGNED_IN_AGAIN);
    world.takesNewSignIn = false;
    await world.checksUntil("2026-12-29T09:45:00.000Z");
    assert.deepEqual([world.toldToGoOn, world.started, world.chat], [2, [], []]);
    await world.checksUntil("2026-12-29T14:00:00.000Z");
    assert.deepEqual([world.toldToGoOn, world.started, world.chat.length], [3, [], 1]);
    assert.match(world.chat[0], /because it still went by the old sign-in to the model\./);
  });
});

describe("what is no news", () => {
  worldTest("a job that was switched off, and a command, which says itself what is wrong", async (world) => {
    world.at("2026-12-29T08:00:00.000Z");
    await world.turnFails(REVIEW_JOB, "auth");
    world.switchedOff.push(REVIEW_JOB);
    world.at("2026-12-29T08:50:00.000Z");
    await world.run(WEEKLY_PLAN_APPLY_JOB, async () => "NO_REPLY", { exitCode: () => 1 });
    await world.checksUntil("2026-12-29T12:00:00.000Z");
    assert.ok(world.listed > 0);
    assert.deepEqual(world.chat, []);
  });

  worldTest("a failure of more than a week ago", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    world.at("2027-01-02T08:05:00.000Z");
    await world.checksUntil("2027-01-02T12:00:00.000Z");
    assert.deepEqual(world.chat, []);
  });

  worldTest("the scheduler is asked once an hour, and a check it doesn't answer loses nothing", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    await world.checksUntil("2026-12-26T08:45:00.000Z");
    assert.equal(world.listed, 0);
    world.schedulerAnswers = false;
    await world.checksUntil("2026-12-26T09:45:00.000Z");
    assert.deepEqual(world.chat, []);
    world.schedulerAnswers = true;
    await world.checksUntil("2026-12-26T12:45:00.000Z");
    assert.equal(world.listed, 3);
    assert.equal(world.chat.length, 1);
  });
});

describe("telling it", () => {
  worldTest("is done in the language of the chat: Swedish", async (world) => {
    chatRecord(world.stateDir, [["Vad händer på lördag?"]]);
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    world.at(SUNDAY_19);
    await world.turnFails(REVIEW_JOB, "context_overflow");
    await world.checksUntil("2026-12-28T12:00:00.000Z");
    assert.deepEqual(world.chat, [
      [
        "Din veckoplan för 28 december–3 januari kom inte: körningen som gör den misslyckades lördag 26 december kl. 09.00, eftersom Hillas inloggning till sin modell inte längre fungerar. Inget planerades eller skapades.",
        "Jag kan inte svara här heller förrän det är åtgärdat. Kör detta på datorn: `~/.openclaw/bin/ai-assistant-launchd-wrapper models auth --agent personal login --provider openai --method oauth`",
        "Säg sedan ”planera min nästa vecka” så gör jag den.",
      ].join("\n"),
      "Veckogenomgången blev inte av: den misslyckades söndag 27 december kl. 19.00, av en teknisk orsak (context_overflow).\nBe om veckogenomgången så gör jag den nu.",
    ]);
  });

  worldTest("is done in the language of the chat: Finnish, and when it comes late, that is said in it too", async (world) => {
    chatRecord(world.stateDir, [["Mitä lauantaina tapahtuu?"]]);
    world.oneTime.push("Renew the parking permit");
    world.at("2026-12-29T07:00:00.000Z");
    await world.turnFails("Renew the parking permit", "");
    await world.turnFails(REVIEW_JOB, "billing");
    world.telegram = false;
    await world.checksUntil("2026-12-29T08:15:00.000Z");
    world.telegram = true;
    world.at("2026-12-29T10:00:00.000Z");
    await world.checksUntil("2026-12-29T12:00:00.000Z");
    const late = "Lähetetty myöhässä: tämä oli valmis tiistaina 29.12. klo 09.00.\n\n";
    assert.deepEqual(world.chat.toSorted(), [
      `${late}Viikkokatsaus jäi tekemättä: se epäonnistui tiistaina 29.12. klo 08.00, koska mallin tilillä ei ole saldoa tai sen raja on täynnä.\nEn voi vastata täälläkään, ennen kuin se on korjattu.\nPyydä sen jälkeen viikkokatsaus, niin teen sen.`,
      `${late}”Renew the parking permit” oli määrä tulla tiistaina 29.12. klo 08.00, mutta se ei tullut, tuntemattomasta syystä. Sitä ei yritetä uudelleen.`,
    ]);
  });

  worldTest("waits for Telegram like every other message", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    world.telegram = false;
    await world.checksUntil("2026-12-26T11:00:00.000Z");
    world.telegram = true;
    await world.checksUntil("2026-12-26T18:00:00.000Z");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /Your weekly plan for 28 Dec–3 Jan didn't come/);
  });

  worldTest("is told once a day when it can't be noted down", async (world) => {
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    // A folder that can't be made: a file has its name.
    writeFileSync(join(world.stateDir, "routines"), "");
    await world.checksUntil("2026-12-27T07:00:00.000Z");
    assert.equal(world.chat.length, 1);
    await world.checksUntil("2026-12-27T12:00:00.000Z");
    assert.equal(world.chat.length, 2);
    rmSync(join(world.stateDir, "routines"));
    await world.checksUntil("2026-12-29T12:00:00.000Z");
    assert.equal(world.chat.length, 3);
  });

  worldTest("answers “why didn't you tell me?”, without the name of a reminder in the log", async (world) => {
    world.oneTime.push("Renew the parking permit");
    world.at(SATURDAY_9);
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    for (let failures = 0; failures < 6; failures += 1) await world.turnFails("Renew the parking permit", "overloaded");
    await world.turnFails(REVIEW_JOB, "refused: the text of a private message");
    await world.checksUntil("2026-12-26T12:00:00.000Z");
    assert.equal(world.chat.length, 1);
    const log = createRoutineLog({ stateDir: world.stateDir });
    const { telegramText } = await runRoutineCli(["notices"], { now: world.now().toISOString(), log, outbox: world.outbox });
    assert.equal(telegramText, "2026-12-26, weekly-review: it failed (other), and you were told.\n2026-12-26, one-time reminder: it failed (model overloaded), and you were told.\n2026-12-26, weekly plan: it failed (sign-in), and you were told.");
    assert.doesNotMatch(readFileSync(log.file, "utf8"), /parking|private/);

    // Two months later only what happened since is still there.
    world.at("2027-02-27T08:00:00.000Z");
    await world.turnFails(WEEKLY_PLAN_PROPOSE_JOB, "auth");
    await world.checksUntil("2027-02-27T09:00:00.000Z");
    assert.deepEqual(log.read().failures.map(({ what, ranAt }) => [what, ranAt]), [["weekly plan", "2027-02-27T08:00:00.000Z"]]);
  });
});

describe("the scheduler's own retries", () => {
  it("go on for a good hour, with the same first pauses as before", () => {
    const { cron } = buildOpenClawConfig({ TELEGRAM_USER_ID: "1000000001", PRIMARY_MODEL: "openai/test" });
    assert.deepEqual(cron, { retry: { maxAttempts: 5, backoffMs: [30_000, 60_000, 300_000, 900_000, 3_600_000] } });
  });
});
