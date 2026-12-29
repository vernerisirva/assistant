import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { runRoutineCli } from "../../scripts/routine.mjs";
import { runWeeklyPlanCli } from "../../scripts/weekly-plan.mjs";
import { normalizeCronJob, normalizeCronRun } from "../../scripts/lib/live-cron.mjs";
import { createOutbox } from "../../scripts/lib/outbox.mjs";
import { routineJobName } from "../../scripts/lib/routine-cron.mjs";
import { createRoutineLog } from "../../scripts/lib/routine-log.mjs";
import { createWeeklyPlanStore } from "../../scripts/lib/weekly-plan-store.mjs";
import { WEEKLY_PLAN_APPLY_JOB, WEEKLY_PLAN_PROPOSE_JOB } from "../../scripts/lib/weekly-plan-cron.mjs";
import { fakeTodoist } from "./fake-todoist.mjs";

export const MINUTE = 60_000;
export const REVIEW_JOB = routineJobName("weekly-review");
export const TIMES = JSON.parse(readFileSync("config/schedules.json", "utf8"));

// How long the Gateway waits after the first, second ... failed run in a row, in minutes; an hour after the fifth.
const WAITS_AFTER_FAILURES = [0.5, 1, 5, 15, 60];
// It tries a job again before its next time only for these reasons, and only so many times in a row.
const PASSING_REASONS = ["timeout", "network", "overloaded", "rate_limit", "server_error"];
const RETRIES = 5;
const WEEK = 7 * 24 * 60 * MINUTE;

function failuresInARow(runs) {
  const succeeded = runs.findIndex((run) => run.status !== "error");
  return succeeded === -1 ? runs.length : succeeded;
}

/** The moment before which the scheduler starts no new run of a job whose last runs failed. */
function heldBackUntil(runs) {
  const failed = failuresInARow(runs);
  if (failed === 0) return 0;
  return runs[0].runAtMs + runs[0].durationMs + WAITS_AFTER_FAILURES[Math.min(failed, WAITS_AFTER_FAILURES.length) - 1] * MINUTE;
}

/** What the scheduler notes about a job after its last run, as `cron list` gives it. `every` is the time between two of its runs. */
function stateAfter(runs, { reason, isOneTime, every }) {
  const [{ runAtMs, durationMs, status }] = runs;
  const failed = failuresInARow(runs);
  const triesAgain = failed > 0 && failed <= RETRIES && PASSING_REASONS.includes(reason);
  const next = triesAgain ? heldBackUntil(runs) : isOneTime ? undefined : Math.max(runAtMs + every, heldBackUntil(runs));
  return { lastRunAtMs: runAtMs, lastStatus: status, lastDurationMs: durationMs, nextRunAtMs: next, consecutiveErrors: failed, ...(reason ? { lastErrorReason: reason } : {}) };
}

/**
 * The computer, its scheduler and Telegram. Like the Gateway, the scheduler
 * sends what a job prints, tries for half a minute, notes in the job's run
 * history whether that worked, and forgets the text. After failed runs in a
 * row it starts the job less often. A turn of the assistant that fails it
 * tries again, or gives up until the job's next time; a one-time job is then
 * over for good. Either way it says nothing about it.
 */
export function createWorld() {
  const stateDir = mkdtempSync(join(tmpdir(), "hilla-world-"));
  let clock = new Date("2026-12-26T08:00:00.000Z");
  const history = new Map();
  const reasons = new Map();
  const ids = new Map();
  const idOf = (name) => ids.get(name) ?? ids.set(name, `job-${ids.size + 1}`).get(name);
  const world = {
    stateDir,
    chat: [],
    telegram: true,
    schedulerAnswers: true,
    /** How often the scheduler was asked for all its jobs. */
    listed: 0,
    /** The jobs' own times, as cron expressions. */
    times: { [WEEKLY_PLAN_PROPOSE_JOB]: "0 9 * * 6", [REVIEW_JOB]: "0 19 * * 0" },
    /** The time between two runs of a job, in milliseconds, when it isn't a week. */
    every: {},
    /** The names of one-time jobs, and of jobs that are switched off. */
    oneTime: [],
    switchedOff: [],
    /** The name of a job that is running just now. */
    running: null,
    /** How often the jobs were told to go on with a new sign-in, whether the scheduler takes that, and the jobs that were started. */
    toldToGoOn: 0,
    takesNewSignIn: true,
    started: [],
    asked: [],
    todoist: fakeTodoist(),
    outbox: createOutbox({ stateDir }),
    now: () => clock,
    at(iso) {
      clock = new Date(iso);
    },
    /** One run of a job. `turn` returns what the job prints, or for an agent its final answer. */
    async run(name, turn, { minutes = 0.1, exitCode = () => 0, fails = null } = {}) {
      const runAtMs = clock.getTime();
      const text = await turn();
      clock = new Date(Math.max(clock.getTime(), runAtMs + minutes * MINUTE));
      // What an agent said in a turn that fails goes nowhere.
      const reached = fails === null && text !== "NO_REPLY" && world.telegram;
      if (reached) world.chat.push(text);
      const failed = fails !== null || exitCode() !== 0;
      reasons.set(name, fails);
      const raw = {
        runAtMs,
        durationMs: clock.getTime() - runAtMs,
        status: failed ? "error" : "ok",
        delivered: reached && !failed,
        deliveryStatus: reached && !failed ? "delivered" : "not-delivered",
        ...(failed && fails === null ? { failureNotificationDelivery: { delivered: reached, status: reached ? "delivered" : "not-delivered" } } : {}),
      };
      history.set(name, [normalizeCronRun(raw), ...(history.get(name) ?? [])]);
    },
    /** A turn of the assistant that fails for a reason of the scheduler's, after `turn` has done its part. */
    turnFails: (name, reason, turn = async () => "") => world.run(name, turn, { fails: reason }),
    jobs: {
      async list() {
        if (!world.schedulerAnswers) throw new Error("The Gateway doesn't answer.");
        world.listed += 1;
        return [...Object.keys(world.times), WEEKLY_PLAN_APPLY_JOB, ...world.oneTime].map((name) => {
          const runs = history.get(name) ?? [];
          const isOneTime = world.oneTime.includes(name);
          const { nextRunAtMs = null, ...last } = runs.length > 0 ? stateAfter(runs, { reason: reasons.get(name), isOneTime, every: world.every[name] ?? WEEK }) : {};
          return normalizeCronJob({
            id: idOf(name),
            name,
            agentId: "personal",
            enabled: !world.switchedOff.includes(name) && !(isOneTime && runs.length > 0 && nextRunAtMs === null),
            schedule: isOneTime ? { kind: "at", at: new Date(runs.at(-1)?.runAtMs ?? clock).toISOString() } : { kind: "cron", expr: world.times[name] ?? "*/15 * * * *" },
            payload: { kind: name === WEEKLY_PLAN_APPLY_JOB ? "command" : "agentTurn" },
            state: { ...last, ...(nextRunAtMs === null ? {} : { nextRunAtMs }), ...(world.running === name ? { runningAtMs: clock.getTime() } : {}) },
          });
        });
      },
      async runsOf(name) {
        if (!world.schedulerAnswers) throw new Error("The Gateway doesn't answer.");
        return history.get(name) ?? [];
      },
      async cronOf(name) {
        if (!world.schedulerAnswers) throw new Error("The Gateway doesn't answer.");
        return world.times[name] ?? null;
      },
      async goOnAfterSignIn() {
        world.toldToGoOn += 1;
        if (!world.takesNewSignIn) throw new Error("The account isn't available.");
      },
      async start(id) {
        world.started.push([...ids].find(([, known]) => known === id)[0]);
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
        log: createRoutineLog({ stateDir }),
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
    async check(iso, extra) {
      if (iso) world.at(iso);
      const check = async () => {
        const result = await world.weeklyPlan(["apply-due"], extra);
        world.lastFailures = result.failures;
        return result.text;
      };
      await world.run(WEEKLY_PLAN_APPLY_JOB, check, { exitCode: () => (world.lastFailures > 0 ? 1 : 0) });
    },
    /** Every check the scheduler starts from now until `iso`, that one included. */
    async checksUntil(iso, extra) {
      const end = Date.parse(iso);
      let next = Math.ceil((clock.getTime() + 1) / (15 * MINUTE)) * 15 * MINUTE;
      for (; next <= end; next += 15 * MINUTE) {
        if (next < heldBackUntil(history.get(WEEKLY_PLAN_APPLY_JOB) ?? [])) continue;
        await world.check(new Date(next).toISOString(), extra);
      }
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
