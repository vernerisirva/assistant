import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { runRoutineCli } from "../scripts/routine.mjs";
import { runWeeklyPlanCli } from "../scripts/weekly-plan.mjs";
import { normalizeCronRun } from "../scripts/lib/live-cron.mjs";
import { createOutbox } from "../scripts/lib/outbox.mjs";
import { inQuietHours } from "../scripts/lib/quiet-hours.mjs";
import { routineJobName } from "../scripts/lib/routine-cron.mjs";
import { createRoutineLog } from "../scripts/lib/routine-log.mjs";
import { createWeeklyPlanStore } from "../scripts/lib/weekly-plan-store.mjs";
import { WEEKLY_PLAN_APPLY_JOB, WEEKLY_PLAN_PROPOSE_JOB } from "../scripts/lib/weekly-plan-cron.mjs";
import { fakeTodoist } from "./fixtures/fake-todoist.mjs";

const MINUTE = 60_000;
const REVIEW_JOB = routineJobName("weekly-review");
const TIMES = JSON.parse(readFileSync("config/schedules.json", "utf8"));

/**
 * The computer, its scheduler and Telegram. Like the Gateway, the scheduler
 * sends what a job prints, tries for half a minute, notes in the job's run
 * history whether that worked, and forgets the text.
 */
function createWorld() {
  const stateDir = mkdtempSync(join(tmpdir(), "messages-arrive-"));
  let clock = new Date("2026-12-26T08:00:00.000Z");
  const history = new Map();
  const world = {
    stateDir,
    chat: [],
    telegram: true,
    schedulerAnswers: true,
    /** The jobs' own times, as cron expressions. */
    times: { [WEEKLY_PLAN_PROPOSE_JOB]: "0 9 * * 6", [REVIEW_JOB]: "0 19 * * 0" },
    asked: [],
    todoist: fakeTodoist(),
    outbox: createOutbox({ stateDir }),
    now: () => clock,
    at(iso) {
      clock = new Date(iso);
    },
    /** One run of a job. `turn` returns what the job prints, or for an agent its final answer. */
    async run(name, turn, { minutes = 0.1, exitCode = 0 } = {}) {
      const runAtMs = clock.getTime();
      const text = await turn();
      clock = new Date(Math.max(clock.getTime(), runAtMs + minutes * MINUTE));
      const reached = text !== "NO_REPLY" && world.telegram;
      if (reached) world.chat.push(text);
      const failed = exitCode !== 0;
      const raw = {
        runAtMs,
        durationMs: clock.getTime() - runAtMs,
        status: failed ? "error" : "ok",
        delivered: reached && !failed,
        deliveryStatus: reached && !failed ? "delivered" : "not-delivered",
        ...(failed ? { failureNotificationDelivery: { delivered: reached, status: reached ? "delivered" : "not-delivered" } } : {}),
      };
      history.set(name, [normalizeCronRun(raw), ...(history.get(name) ?? [])]);
    },
    jobs: {
      async runsOf(name) {
        if (!world.schedulerAnswers) throw new Error("The Gateway doesn't answer.");
        return history.get(name) ?? [];
      },
      async cronOf(name) {
        if (!world.schedulerAnswers) throw new Error("The Gateway doesn't answer.");
        return world.times[name] ?? null;
      },
    },
    weeklyPlan: (argv, extra = {}) =>
      runWeeklyPlanCli(argv, {
        stateDir,
        env: { TELEGRAM_USER_ID: "1000000001" },
        schedules: TIMES,
        todoistClient: world.todoist,
        memoryPath: join(stateDir, "memory.json"),
        questions: { asked: (question) => world.asked.push({ key: question.key, at: question.now.toISOString() }), agreed() {}, refused() {}, problemWith: () => null },
        outbox: world.outbox,
        jobs: world.jobs,
        sendMessage: async (text) => {
          if (!world.telegram) throw new Error("Telegram unreachable");
          world.chat.push(text);
          return { messageId: world.chat.length };
        },
        now: () => clock,
        random: () => "abc123",
        sleep: async () => {},
        retryDelaysMs: [0, 0],
        ...extra,
      }),
    /** The check that runs every quarter of an hour. */
    async check(iso) {
      if (iso) world.at(iso);
      await world.run(WEEKLY_PLAN_APPLY_JOB, async () => {
        const result = await world.weeklyPlan(["apply-due"]);
        world.lastFailures = result.failures;
        return result.text;
      });
    },
    /** Every check from now until `iso`, that one included. */
    async checksUntil(iso) {
      const end = Date.parse(iso);
      let next = Math.ceil((clock.getTime() + 1) / (15 * MINUTE)) * 15 * MINUTE;
      for (; next <= end; next += 15 * MINUTE) await world.check(new Date(next).toISOString());
    },
    plan: () => createWeeklyPlanStore({ stateDir }).listPlans().at(-1),
    /** What a scheduled review hands in, and what the command prints for it. */
    async handIn(items) {
      const result = await runRoutineCli(["weekly-review", "--scheduled", "--findings-json-stdin"], {
        stdin: Readable.from([JSON.stringify({ items })]),
        now: clock.toISOString(),
        log: createRoutineLog({ stateDir }),
        outbox: world.outbox,
        jobs: world.jobs,
      });
      return result.text;
    },
    cleanup: () => rmSync(stateDir, { recursive: true, force: true }),
  };
  return world;
}

const FINDING = {
  kind: "decision",
  whatChanged: "The rental car offer ends on Tuesday",
  whyItMatters: "It is 40 euros cheaper than the next one.",
  decision: "Book it or let it go?",
  deadline: "2026-12-29",
  source: "Gmail, 26 Dec",
};

describe("messages that arrive", () => {
  let world;

  beforeEach(() => {
    world = createWorld();
  });
  afterEach(() => world.cleanup());

  const waiting = () => world.outbox.read().map(({ from, status }) => ({ from, status }));

  describe("what the check itself has to say", () => {
    /** Saturday 09:00, the plan is shown; at 21:00 it is created. */
    const planCreated = async () => {
      await world.weeklyPlan(["propose", "--send"]);
      world.chat = [];
      await world.checksUntil("2026-12-26T19:45:00.000Z");
    };

    it("is sent again when Telegram didn't take it, once, and says that it is late", async () => {
      await planCreated();
      world.telegram = false;
      await world.checksUntil("2026-12-26T20:15:00.000Z");
      assert.equal(world.plan().status, "applied");
      assert.deepEqual(world.chat, []);

      world.telegram = true;
      world.at("2026-12-27T08:00:00.000Z");
      await world.checksUntil("2026-12-27T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^Sent late: this was ready at 21:00 on Saturday 26 Dec\.\n\nApplied weekly plan · /);
      assert.deepEqual(waiting(), []);
    });

    it("comes without a remark when it is only minutes late", async () => {
      await planCreated();
      world.telegram = false;
      await world.check("2026-12-26T20:00:00.000Z");
      world.telegram = true;
      await world.checksUntil("2026-12-26T20:45:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^Applied weekly plan · /);
    });

    it("is not repeated when it arrived, and nothing of it stays behind", async () => {
      await planCreated();
      await world.checksUntil("2026-12-27T20:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.deepEqual(waiting(), []);
      assert.doesNotMatch(readFileSync(world.outbox.file, "utf8"), /weekly plan ·/i);
    });

    it("is neither repeated nor lost while the scheduler can't say whether it arrived", async () => {
      await planCreated();
      world.telegram = false;
      await world.check("2026-12-26T20:00:00.000Z");
      world.telegram = true;
      world.schedulerAnswers = false;
      await world.checksUntil("2026-12-28T08:00:00.000Z");
      assert.deepEqual(world.chat, [], "it could have arrived");
      world.schedulerAnswers = true;
      await world.checksUntil("2026-12-28T08:30:00.000Z");
      assert.equal(world.chat.length, 1);
    });

    it("is tried with growing pauses while Telegram stays out of reach", async () => {
      await planCreated();
      world.telegram = false;
      let tries = 0;
      const send = world.weeklyPlan;
      world.weeklyPlan = (argv) =>
        send(argv, {
          sendMessage: async () => {
            tries += 1;
            throw new Error("Telegram unreachable");
          },
        });
      await world.checksUntil("2026-12-28T20:00:00.000Z");
      assert.ok(tries >= 5 && tries <= 14, `${tries} tries in two days`);
      assert.equal(world.outbox.read().length, 1);
    });

    it("counts as arrived when the check also had a failure to report", () => {
      // The Gateway sends the text of a failed run as its failure message, and says so in another field.
      const raw = { runAtMs: 1, durationMs: 1, status: "error", delivered: false, deliveryStatus: "not-delivered", failureNotificationDelivery: { delivered: true, status: "delivered" } };
      assert.equal(normalizeCronRun(raw).reached, true);
      assert.equal(normalizeCronRun({ ...raw, failureNotificationDelivery: { delivered: false, status: "not-delivered" } }).reached, false);
      assert.equal(normalizeCronRun({ runAtMs: 1, durationMs: 1, status: "ok", delivered: true, deliveryStatus: "delivered" }).reached, true);
      assert.equal(normalizeCronRun({ runAtMs: 1, durationMs: 1, status: "error", deliveryStatus: "unknown" }).reached, false);
    });

    it("isn't lost when the check is stopped before it can say it", async () => {
      await planCreated();
      world.at("2026-12-26T20:00:00.000Z");
      // The scheduler stops a job that takes too long, here one that waits for the run history.
      world.outbox.keep({ from: "Another job", text: "Something", status: "printed", now: world.now() });
      const never = new Promise(() => {});
      await Promise.race([world.weeklyPlan(["apply-due"], { jobs: { runsOf: () => never } }), new Promise((resolve) => setTimeout(resolve, 200))]);
      assert.equal(world.plan().status, "applied");
      await world.checksUntil("2026-12-26T20:15:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^Applied weekly plan · /);
    });

    it("is printed all the same when it can't be kept", async () => {
      await planCreated();
      writeFileSync(join(world.stateDir, "outbox"), "a file where the folder should be");
      await world.checksUntil("2026-12-26T21:30:00.000Z");
      assert.equal(world.chat.length, 1);
    });
  });

  describe("at night", () => {
    it("a plan is created on time and says so in the morning, once", async () => {
      world.at("2026-12-26T13:00:00.000Z"); // 14:00 in Stockholm: the review window ends at 02:00
      await world.weeklyPlan(["propose", "--send"]);
      assert.equal(world.plan().reviewDeadline, "2026-12-27T01:00:00.000Z");
      world.chat = [];

      await world.checksUntil("2026-12-27T00:45:00.000Z");
      assert.equal(world.plan().status, "pending", "not a minute early");
      await world.checksUntil("2026-12-27T01:00:00.000Z");
      assert.equal(world.plan().status, "applied");
      await world.checksUntil("2026-12-27T05:45:00.000Z");
      assert.deepEqual(world.chat, [], "06:45 is still night");

      await world.checksUntil("2026-12-27T06:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^Applied weekly plan · /);
      await world.checksUntil("2026-12-27T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.deepEqual(waiting(), []);
    });

    it("a question counts as asked when the user gets it, not when it was ready", async () => {
      world.at("2026-12-26T13:00:00.000Z");
      await world.weeklyPlan(["propose", "--send"]);
      world.chat = [];
      world.asked = [];
      world.todoist.addTask = async () => {
        throw new Error("Todoist API request failed: 400 bad request");
      };
      await world.checksUntil("2026-12-27T05:45:00.000Z");
      assert.equal(world.plan().status, "failed");
      assert.deepEqual(world.asked, []);
      await world.checksUntil("2026-12-27T06:15:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /Reply OK and I'll create it now/);
      assert.deepEqual(world.asked, [{ key: `plan ${world.plan().planId} v1`, at: "2026-12-27T06:00:00.000Z" }]);
    });

    it("a proposal that comes late is shown in the morning, and has its twelve hours from then", async () => {
      world.at("2026-12-26T22:30:00.000Z"); // The computer was asleep all Saturday; 23:30 in Stockholm.
      const result = await world.weeklyPlan(["propose", "--send"]);
      assert.equal(result.sent, false);
      assert.equal(result.telegramText, null);
      assert.match(result.message, /NO_REPLY/);
      assert.equal(world.plan().status, "draft");
      await world.checksUntil("2026-12-27T05:45:00.000Z");
      assert.deepEqual(world.chat, []);
      const status = await world.weeklyPlan(["status"]);
      assert.match(status.telegramText, /ready.*in the morning/);

      await world.checksUntil("2026-12-27T06:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^Next week's plan · /);
      assert.equal(world.plan().displayedAt, "2026-12-27T06:00:00.000Z");
      assert.equal(world.plan().reviewDeadline, "2026-12-27T18:00:00.000Z");

      await world.checksUntil("2026-12-27T17:45:00.000Z");
      assert.equal(world.plan().status, "pending");
      assert.equal(world.todoist.tasks.length, 0);
      await world.checksUntil("2026-12-27T18:00:00.000Z");
      assert.equal(world.plan().status, "applied");
      assert.equal(world.plan().history.filter(({ event }) => event === "held-for-morning").length, 1);
    });

    it("a plan the user wants late in the evening comes then", async () => {
      world.times[WEEKLY_PLAN_PROPOSE_JOB] = "15 22 * * 6";
      world.at("2026-12-26T21:15:00.000Z");
      assert.equal((await world.weeklyPlan(["propose", "--send"])).sent, true);
      assert.equal(world.chat.length, 1);
    });

    it("a plan asked for in chat is shown at once, whatever the hour", async () => {
      world.at("2026-12-26T22:30:00.000Z");
      const result = await world.weeklyPlan(["propose", "--reply"]);
      assert.match(result.telegramText, /^Next week's plan · /);
      assert.equal(world.plan().status, "pending");
    });

    it("a draft that Telegram didn't take in the evening waits for the morning too", async () => {
      world.at("2026-12-26T20:50:00.000Z");
      world.telegram = false;
      await assert.rejects(world.weeklyPlan(["propose", "--send"]), /Could not send/);
      world.telegram = true;
      await world.checksUntil("2026-12-27T05:45:00.000Z");
      assert.deepEqual(world.chat, []);
      await world.checksUntil("2026-12-27T06:00:00.000Z");
      assert.equal(world.chat.length, 1);
    });

    it("runs from 22:00 to 07:00 on the user's clock, also when the clocks change", () => {
      const isNight = (iso) => inQuietHours(new Date(iso), { quietHours: TIMES.quietHours, timezone: TIMES.timezone });
      assert.deepEqual(["2026-12-26T20:59:00Z", "2026-12-26T21:00:00Z", "2026-12-27T05:59:00Z", "2026-12-27T06:00:00Z"].map(isNight), [false, true, true, false]);
      // Summer time begins on 28 March 2027 and ends on 25 October 2026.
      assert.deepEqual(["2027-03-28T04:59:00Z", "2027-03-28T05:00:00Z", "2026-10-25T05:59:00Z", "2026-10-25T06:00:00Z"].map(isNight), [true, false, true, false]);
    });
  });

  describe("what a scheduled routine found", () => {
    /** Sunday 19:00, and the review takes five minutes. */
    const review = (turn, options = {}) => {
      world.at("2026-12-27T18:00:00.000Z");
      return world.run(REVIEW_JOB, turn, { minutes: 5, ...options });
    };

    it("is sent by the check when Telegram didn't take it", async () => {
      world.telegram = false;
      await review(() => world.handIn([FINDING]));
      world.telegram = true;
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^What changed: The rental car offer ends on Tuesday/);
      assert.deepEqual(waiting(), []);
    });

    it("is not sent twice when it arrived", async () => {
      await review(() => world.handIn([FINDING]));
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.deepEqual(waiting(), []);
    });

    it("waits while the review is still running", async () => {
      world.at("2026-12-27T18:00:00.000Z");
      await world.run(
        REVIEW_JOB,
        async () => {
          world.at("2026-12-27T18:14:00.000Z");
          const text = await world.handIn([FINDING]);
          await world.check("2026-12-27T18:15:00.000Z");
          assert.deepEqual(world.chat, []);
          return text;
        },
        { minutes: 17 },
      );
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
    });

    it("is sent when the assistant's last word was that there is nothing", async () => {
      await review(async () => {
        await world.handIn([FINDING]);
        return "NO_REPLY";
      });
      await world.checksUntil("2026-12-27T18:30:00.000Z");
      assert.equal(world.chat.length, 1);
    });

    it("is sent as it is when it went back for a correction and the turn ended", async () => {
      const { deadline, ...rest } = FINDING;
      await review(async () => {
        await assert.rejects(world.handIn([{ ...rest, deadline: "5/1/2027" }]), /Nothing was sent yet/);
        return "NO_REPLY";
      });
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /The rental car offer ends on Tuesday/);
      assert.match(world.chat[0], /5\/1\/2027/);
    });

    it("comes once, corrected, when the correction worked", async () => {
      await review(async () => {
        await assert.rejects(world.handIn([{ ...FINDING, deadline: "5/1/2027" }]), /Nothing was sent yet/);
        return world.handIn([FINDING]);
      });
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.doesNotMatch(world.chat[0], /5\/1\/2027/);
    });

    it("is not sent when the assistant takes it back in the same run", async () => {
      await review(async () => {
        await assert.rejects(world.handIn([{ ...FINDING, deadline: "5/1/2027" }]), /Nothing was sent yet/);
        return world.handIn([]);
      });
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.deepEqual(world.chat, []);
      assert.deepEqual(waiting(), []);
    });

    it("leaves nothing behind when there was nothing to tell", async () => {
      await review(() => world.handIn([]));
      assert.equal(existsSync(world.outbox.file), false);
    });

    it("is not sent when somebody tried the command by hand", async () => {
      world.at("2026-12-27T14:00:00.000Z");
      await world.handIn([FINDING]);
      await world.checksUntil("2026-12-29T12:00:00.000Z");
      assert.deepEqual(world.chat, []);
      assert.deepEqual(waiting(), []);
    });

    it("comes in the morning when the review ran late, at night", async () => {
      world.at("2026-12-27T20:58:00.000Z"); // The computer was asleep since the afternoon.
      await world.run(
        REVIEW_JOB,
        () => {
          world.at("2026-12-27T21:01:00.000Z");
          return world.handIn([FINDING]);
        },
        { minutes: 4 },
      );
      await world.checksUntil("2026-12-28T05:45:00.000Z");
      assert.deepEqual(world.chat, []);
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^What changed: The rental car offer ends on Tuesday/);
      assert.deepEqual(waiting(), []);
    });

    it("comes at night when that is the time the user gave the review", async () => {
      world.times[REVIEW_JOB] = "30 22 * * 0";
      world.at("2026-12-27T21:30:00.000Z");
      await world.run(REVIEW_JOB, () => world.handIn([FINDING]), { minutes: 4 });
      assert.equal(world.chat.length, 1);
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 1);
    });

    it("waits for the morning when it could only be sent at night", async () => {
      world.telegram = false;
      await review(() => world.handIn([FINDING]));
      await world.checksUntil("2026-12-27T20:45:00.000Z");
      const { telegramText } = await runRoutineCli(["notices"], { now: world.now().toISOString(), outbox: world.outbox, log: createRoutineLog({ stateDir: world.stateDir }) });
      assert.equal(telegramText, "2026-12-27, weekly-review: 1 found, 1 sent.\nA message of 19:00 on Sunday 27 Dec from “Assistant routine: weekly-review” hasn't arrived yet (4 more tries). I keep trying.");
      world.telegram = true;
      await world.checksUntil("2026-12-28T05:45:00.000Z");
      assert.deepEqual(world.chat, []);
      await world.checksUntil("2026-12-28T08:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /^Sent late: this was ready at 19:00 on Sunday 27 Dec\./);
    });
  });

  describe("the file they wait in", () => {
    const entry = (more = {}) => ({ id: "out-1", from: REVIEW_JOB, by: REVIEW_JOB, at: "2026-12-26T07:00:00.000Z", printedAt: "2026-12-26T07:00:00.000Z", status: "printed", attempts: 0, questions: [], text: "One", ...more });
    const write = (content) => {
      mkdirSync(join(world.stateDir, "outbox"), { recursive: true });
      writeFileSync(world.outbox.file, typeof content === "string" ? content : JSON.stringify({ version: 1, messages: content }));
    };

    it("can be read only by its owner, and holds no credential", async () => {
      const token = ["ghp", "a1B2".repeat(9)].join("_");
      assert.equal(world.outbox.keep({ from: REVIEW_JOB, text: `The key ${token} was in the mail`, status: "printed", now: world.now() }), true);
      assert.equal(statSync(world.outbox.file).mode & 0o777, 0o600);
      assert.ok(!readFileSync(world.outbox.file, "utf8").includes(token));
    });

    it("holds every message of a check, also when the computer's clock was set back in between", () => {
      const keep = (text, at) => world.outbox.keep({ from: WEEKLY_PLAN_APPLY_JOB, text, status: "held", now: new Date(at) });
      keep("One", "2026-12-26T09:00:00.000Z");
      keep("Two", "2026-12-26T09:00:00.000Z");
      keep("Three", "2026-12-26T08:59:58.000Z");
      assert.deepEqual(world.outbox.read().map(({ text }) => text), ["One", "Two", "Three"]);
    });

    it("is put aside when it can't be read, and the next message is kept", async () => {
      write("{ not json");
      assert.deepEqual(world.outbox.read(), []);
      assert.equal(world.outbox.keep({ from: REVIEW_JOB, text: "Two", status: "printed", now: world.now() }), true);
      assert.deepEqual(world.outbox.read().map(({ text }) => text), ["Two"]);
      assert.ok(readdirSync(join(world.stateDir, "outbox")).includes("messages.json.damaged"));
    });

    it("passes over an entry in another shape, and sends the others", async () => {
      const failed = { status: "failed", nextAttemptAt: "2026-12-26T07:00:00.000Z" };
      write([null, "text", { status: "failed" }, entry({ id: "out-2", ...failed, nextAttemptAt: "soon" }), entry({ id: "out-3", ...failed, text: "Three" })]);
      await world.check("2026-12-26T07:15:00.000Z");
      assert.deepEqual(world.chat, ["Three"]);
    });

    it("lets one failing message not hold up the others for good", async () => {
      const failed = { status: "failed", nextAttemptAt: "2026-12-26T07:00:00.000Z" };
      write([entry({ id: "out-2", ...failed, text: "Telegram refuses this one" }), entry({ id: "out-3", ...failed, text: "Three" })]);
      const send = world.weeklyPlan;
      world.weeklyPlan = (argv) =>
        send(argv, {
          sendMessage: async (text) => {
            if (text.includes("refuses")) throw new Error("400 Bad Request");
            world.chat.push(text);
          },
        });
      await world.checksUntil("2026-12-26T09:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0], /Three$/);
    });

    it("sends a message once when two checks run at the same time", async () => {
      write([entry({ status: "failed", nextAttemptAt: "2026-12-26T07:00:00.000Z" })]);
      world.at("2026-12-26T07:15:00.000Z");
      await Promise.all([world.weeklyPlan(["apply-due"]), world.weeklyPlan(["apply-due"])]);
      assert.deepEqual(world.chat, ["One"]);
    });

    it("lets go of a message after five weeks", async () => {
      write([entry({ status: "failed", nextAttemptAt: "2026-12-26T07:00:00.000Z" })]);
      await world.check("2027-01-30T07:15:00.000Z");
      assert.deepEqual(world.chat, []);
      assert.deepEqual(waiting(), []);
    });
  });
});
