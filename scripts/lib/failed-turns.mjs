/**
 * Scheduled turns of the assistant that came to nothing: the sign-in to its
 * model had expired, a limit was reached, or the network was gone for long.
 *
 * The Gateway's scheduler tries a turn again when the reason may pass
 * (`RETRY_AFTER_MINUTES`, live-cron.mjs). Else it waits for the job's next time,
 * for the weekly plan a week later, and a one-time reminder is over for good. It
 * tells nobody, and the assistant can't: it is what failed. So the weekly plan's
 * check, which needs no model, looks at the jobs and tells the user once what
 * didn't come, why, and what helps.
 *
 * What helps with a lost sign-in is a new one, and from August 2026 on the
 * scheduler refuses every turn that was planned before it. So the check lets
 * them all go on and starts the one that was refused, which had not begun.
 */
import { GATEWAY_WRAPPER_PATH } from "./launchd.mjs";
import { RETRY_AFTER_MINUTES, SIGNED_IN_AGAIN, safeReasonCode } from "./live-cron.mjs";
import { ROUTINE_JOB_PREFIX } from "./routine-cron.mjs";
import { localDateInTimeZone } from "./routine-skips.mjs";
import { WEEKLY_PLAN_PROPOSE_JOB } from "./weekly-plan-cron.mjs";
import { formatLocalDateTime, formatWeekLabel, nextWeekStart } from "./weekly-plan.mjs";
import { capital, inLanguage, retell, t } from "./wording.mjs";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
// What failed longer ago is no news.
const NEWS_MS = 7 * DAY_MS;
// The scheduler's longest pause before it tries again is an hour, and a turn takes minutes.
const TRIES_AGAIN_WITHIN_MS = 2 * HOUR_MS;
// All the tries of one time are over within this.
const ONE_TIME_MS = 3 * HOUR_MS;
// While it keeps failing, a daily job is told once a week, and a weekly one every time.
const STILL_FAILING_MS = 6 * DAY_MS;

const SIGN_IN = { because: t`Hilla's sign-in to its model no longer works`, short: "sign-in", fix: signIn };
// The scheduler's reasons that say something to the user, in the message and in short for the log.
const REASONS = {
  auth: SIGN_IN,
  auth_permanent: SIGN_IN,
  [SIGNED_IN_AGAIN]: { because: t`it still went by the old sign-in to the model`, short: "old sign-in" },
  billing: { because: t`the model's account is out of credit or over its limit`, short: "no credit", fix: () => t`I can't answer here either until that is fixed.` },
  rate_limit: { because: t`the model's usage limit was reached`, short: "usage limit" },
  overloaded: { because: t`the model's service was overloaded`, short: "model overloaded" },
  server_error: { because: t`the model's service had an error`, short: "model error" },
  network: { because: t`the model couldn't be reached`, short: "no connection" },
  timeout: { because: t`it took too long`, short: "took too long" },
  "no-plan": { short: "it made no plan" },
};
// Its codes for a reason it doesn't know. Any other code is technical, and given as it is.
const NOT_KNOWN = new Set([null, "other", "unknown", "unclassified", "no_error_details"]);

const ROUTINES = {
  "morning-brief": t`morning brief`,
  "midday-check-in": t`midday check in`,
  "workout-window": t`workout window`,
  "evening-review": t`evening review`,
  "weekly-review": t`weekly review`,
};

/** OpenClaw's own command, with the settings of this project: without them it knows none of the agents. */
function signIn(job) {
  return t`I can't answer here either until that is fixed. On the computer, run: ${`\`~/${GATEWAY_WRAPPER_PATH} models auth --agent ${job.agentId ?? "personal"} login --provider openai --method oauth\``}`;
}

/** Why a turn failed, to go on with after a sentence's last word. */
function why(reason) {
  const { because } = REASONS[reason] ?? {};
  if (because) return t`, because ${retell(because)}`;
  return NOT_KNOWN.has(reason) ? t`, for an unknown reason` : t`, for a technical reason (${reason})`;
}

/** A failure as the log has it (routine-log.mjs), in a few words. */
export function describeFailure({ what, reason }) {
  const short = REASONS[reason]?.short ?? reason;
  return `${what}: it failed${short ? ` (${short})` : ""}, and you were told.`;
}

/**
 * The turns that came to nothing and that the user doesn't know about, as `{ text, failure }`: the message, and what the
 * log keeps of it. Those that only a new sign-in stopped a short while ago are started again and not among them. Fails when
 * the scheduler doesn't answer.
 *
 * @param jobs the scheduler's jobs and their runs (`createJobLookup`, live-cron.mjs)
 * @param log what the routines handed in and what the user was told, from routine-log.mjs
 * @param hasPlan `(weekStart)`, whether there is a plan for that week, whatever became of it
 * @param language the one the user reads
 */
export async function untoldFailures({ jobs, log, hasPlan, now, timezone, language }) {
  const { failures, checks } = log.read();
  const toldOf = (job) => failures.filter((failure) => failure.job === job.id).at(-1);
  const all = await jobs.list();
  // Afterwards the scheduler still has the refusal as the job's last run, until its next one.
  const refused = all.filter((job) => job.lastStatus === "error" && job.lastErrorReason === SIGNED_IN_AGAIN && toldOf(job)?.ranAt !== job.lastRunAt);
  const goOn = refused.length > 0 && (await jobs.goOnAfterSignIn().then(() => true, () => false));
  const untold = [];
  for (const job of all) {
    if (!isOver(job, now)) continue;
    if (refused.includes(job) && now.getTime() - Date.parse(job.lastRunAt) < ONE_TIME_MS) {
      // What doesn't work now is tried at the next check, and told when it is late for the job.
      if (goOn) await jobs.start(job.id).catch(() => {});
      continue;
    }
    const loss = inLanguage(language, () => lossOf(job, { checks, hasPlan, now, timezone }));
    const told = toldOf(job);
    if (!loss || told?.ranAt === job.lastRunAt) continue;

    const runs = await jobs.runsOf(job.name);
    const hasSaidSo = runs.some(({ runAtMs, reached }) => runAtMs === Date.parse(job.lastRunAt) && reached);
    const hasWorkedSince = runs.some(({ runAtMs, status }) => status === "ok" && runAtMs > Date.parse(told?.ranAt));
    if (hasSaidSo || (told && !hasWorkedSince && now.getTime() - Date.parse(told.at) < STILL_FAILING_MS)) continue;

    const { fix } = REASONS[loss.reason] ?? {};
    const lines = [loss.text, fix && inLanguage(language, () => fix(job)), fix ? loss.askAfter : loss.askNow].filter(Boolean);
    untold.push({ text: lines.join("\n"), failure: { job: job.id, what: loss.what, reason: loss.reason, ranAt: job.lastRunAt } });
  }
  return untold;
}

/** Whether the job's last turn is over and done with: it ended well, or failed and isn't tried again. */
function isOver(job, now) {
  const { payload, schedule, status, enabled, lastRunAt, nextRunAt, lastStatus, failuresInARow } = job;
  if (payload.kind !== "agentTurn" || !lastRunAt || status === "running") return false;
  if (now.getTime() - Date.parse(lastRunAt) > NEWS_MS) return false;
  // The scheduler switches a one-time job off when it gives up. One the user switches off between two tries looks the same:
  // then a message too many is better than a reminder that is lost. Any other job that is off was switched off by the user.
  if (schedule.kind === "at") return lastStatus === "error" && !enabled && nextRunAt === null;
  if (!enabled) return false;
  if (lastStatus !== "error") return lastStatus === "ok";
  if (nextRunAt === null || Date.parse(nextRunAt) - Date.parse(lastRunAt) > TRIES_AGAIN_WITHIN_MS) return true;
  // One that runs this often by itself is over when it has failed more often than the scheduler tries.
  return failuresInARow > RETRY_AFTER_MINUTES.length;
}

/** What the user missed with the job's last turn, or null when it did its job, ended well, or did it in an earlier try. */
function lossOf(job, { checks, hasPlan, now, timezone }) {
  const ranAt = new Date(job.lastRunAt);
  const at = formatLocalDateTime(job.lastRunAt, timezone);
  const failed = job.lastStatus === "error";
  const reason = failed ? safeReasonCode(job.lastErrorReason) : null;

  if (job.name === WEEKLY_PLAN_PROPOSE_JOB) {
    const weekStart = nextWeekStart(ranAt, timezone);
    if (hasPlan(weekStart)) return null;
    const week = formatWeekLabel(weekStart);
    return {
      what: "weekly plan",
      reason: failed ? reason : "no-plan",
      text: failed
        ? t`Your weekly plan for ${week} didn't come: the turn that makes it failed at ${at}${why(reason)}. Nothing was planned or created.`
        : t`Your weekly plan for ${week} didn't come: the turn that makes it ended at ${at} without one. Nothing was planned or created.`,
      ...(localDateInTimeZone(now, timezone) < weekStart
        ? { askNow: t`Say “plan my next week” and I'll make it now.`, askAfter: t`After that, say “plan my next week” and I'll make it.` }
        : {}),
    };
  }
  if (!failed) return null;
  if (job.name.startsWith(ROUTINE_JOB_PREFIX)) {
    const routineId = job.name.slice(ROUTINE_JOB_PREFIX.length);
    // What it handed in is kept until it arrives (outbox.mjs), so nothing is lost with the turn.
    if (checks.some((check) => check.routineId === routineId && Date.parse(check.at) > ranAt.getTime() - ONE_TIME_MS)) return null;
    const name = retell(ROUTINES[routineId] ?? routineId.replaceAll("-", " "));
    return {
      what: routineId,
      reason,
      text: capital(t`The ${name} didn't happen: it failed at ${at}${why(reason)}.`),
      askNow: t`Ask for the ${name} and I'll do it now.`,
      askAfter: t`After that, ask for the ${name} and I'll do it.`,
    };
  }
  if (job.schedule.kind === "at") {
    const due = formatLocalDateTime(job.schedule.at, timezone);
    return { what: "one-time reminder", reason, text: t`“${job.name}” was due at ${due} and didn't come${why(reason)}. It isn't tried again.` };
  }
  return { what: "scheduled message", reason, text: t`“${job.name}” didn't come: it failed at ${at}${why(reason)}.` };
}
