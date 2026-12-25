/**
 * Applies a stored weekly plan. Deterministic orchestration only: it reads the
 * persisted operations of the displayed version and creates exactly those
 * Todoist tasks. It never plans, rewrites or regenerates anything, and it has
 * no access to a model.
 *
 * Idempotency does not depend on title matching alone. Every operation has a
 * stable id and outcome in the plan file, finished operations are never
 * repeated, an interrupted operation is re-checked against Todoist before it
 * is attempted again, and each create carries a deterministic request id.
 */
import { findTodoistDuplicates } from "./todoist-duplicates.mjs";
import { canComeFrom, getTasksWithOwner } from "./todoist-own.mjs";
import { localDateInTimeZone } from "./routine-skips.mjs";
import { inLanguage, t } from "./wording.mjs";
import {
  WEEKLY_PLAN_TIMEZONE,
  checkWeeklyPlanOperation,
  formatApplyHold,
  formatApplySummary,
  lateGroceries,
  normalizeExistingTasks,
  operationRequestId,
} from "./weekly-plan.mjs";
import {
  FINAL_STATUSES,
  abandonApply,
  asMade,
  assertUnchangedSinceDisplay,
  beginApply,
  beginRetry,
  finishApply,
  isOutcomeDone,
  isPlanDue,
  recordAcceptanceFailure,
  recordApplyDeferral,
  recordApplyHold,
  recordOutcome,
  versionEntry,
} from "./weekly-plan-store.mjs";

export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([2_000, 5_000]);
/**
 * If Todoist cannot be reached at the deadline (offline laptop, outage), or
 * something else goes wrong, the plan waits for the next check instead of
 * failing, at most this many times (two hours of 15-minute checks). Then it
 * fails once, with one message.
 */
export const MAX_APPLY_DEFERRALS = 8;

/**
 * The only Todoist capabilities the weekly-plan authorization covers: reading
 * open tasks, and whose they are, and creating a task. There is no update,
 * complete, reopen, move, comment or delete here to call by mistake.
 */
export function createWeeklyPlanTodoistGateway(client) {
  return Object.freeze({
    getTasks: () => getTasksWithOwner(client),
    addTask: (payload, options) => client.addTask(payload, options),
  });
}

/**
 * @param trigger "deadline" (review window elapsed), "accepted" (explicit OK
 *   for `expectedVersion`) or "retry" (the user asked for the tasks of
 *   `expectedVersion` that couldn't be created: only those are tried again,
 *   and when Todoist still can't be read the plan stays as it was). A plan
 *   left in `applying` by a crash is resumed by any of them. While a change
 *   the user asked for is open (`revisionHold`) none applies the shown
 *   version: an OK then most likely answers the open question, so it comes
 *   back as `change-open`.
 * @param lockWaitMs how long an OK in chat waits for a check that holds the plan
 * @param language the one the user reads, for `summary`; what the plan keeps is in English
 * @returns `{ applied, reason, document, summary }`
 */
export async function applyWeeklyPlan({
  store,
  planId,
  trigger,
  expectedVersion,
  todoist,
  now = () => new Date(),
  sleep = defaultSleep,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  maxDeferrals = MAX_APPLY_DEFERRALS,
  timezone = WEEKLY_PLAN_TIMEZONE,
  lockWaitMs = 0,
  language = "en",
}) {
  if (!["deadline", "accepted", "retry"].includes(trigger)) throw new Error(`Unknown apply trigger: ${trigger}`);

  return store.withPlanLock(planId, async () => {
    let document = store.readPlan(planId);
    const retry = trigger === "retry" && ["failed", "applied_with_errors"].includes(document.status);

    if (retry) {
      if (expectedVersion !== document.apply.version) throw new Error(`Version v${document.apply.version} is the one whose tasks couldn't be created, not v${expectedVersion}; nothing was created.`);
      assertUnchangedSinceDisplay(document, expectedVersion);
    } else if (FINAL_STATUSES.includes(document.status) || (trigger === "retry" && document.status !== "applying")) {
      return { applied: false, reason: `already ${document.status}`, document, summary: null };
    }
    if (document.status !== "applying" && !retry) {
      if (trigger === "deadline" && !isPlanDue(document, now())) {
        return { applied: false, reason: "not due", document, summary: null };
      }
      if (trigger === "accepted") {
        if (document.status !== "pending") {
          throw new Error(`Weekly plan ${planId} has not been shown yet, so it cannot be accepted.`);
        }
        if (document.revisionHold) return { applied: false, reason: "change-open", document, summary: null };
        if (expectedVersion !== document.currentVersion || document.displayedVersion !== document.currentVersion) {
          throw new Error(
            `The accepted version v${expectedVersion} is not the current displayed version v${document.displayedVersion ?? "none"}; nothing was created.`,
          );
        }
      }
    }

    const version = document.apply?.version ?? document.currentVersion;
    try {
      assertUnchangedSinceDisplay(document, version);
    } catch (error) {
      // Final and reported once; a tampered plan is never retried.
      document = store.writePlan(abandonApply(document, { reason: error.message, trigger, now: now() }));
      return { applied: false, reason: "changed-after-display", document, summary: summaryOf(document, language) };
    }

    const entry = versionEntry(document, version);
    const operations = entry.plan.operations;
    let openTasks = [];
    if (retry || operations.some((operation) => !isOutcomeDone(document.apply?.outcomes?.[operation.opId]))) {
      const read = await readOpenTasksWithRetry(todoist, { sleep, retryDelaysMs });
      if (read.error) {
        const message = shorten(read.error.message);
        if (retry) throw new Error(`Could not reach Todoist, so nothing was created and the plan stays as it was: ${message}`);
        if (trigger === "accepted" && document.status === "pending") {
          store.writePlan(recordAcceptanceFailure(document, { now: now() }));
          throw new Error(`Could not reach Todoist, so nothing was created and the plan stays pending: ${message}`);
        }
        const reason = (checks) => t`Todoist could not be reached after ${checks} checks: ${message}`;
        return { applied: false, reason: "todoist-unavailable", ...putOff(document, { store, error: message, reason, trigger, now: now(), maxDeferrals, language }) };
      }
      openTasks = read.tasks;
    }

    // A plan built while Todoist could not be read is created automatically
    // only if that missing read changes nothing: the week has no gym, golf,
    // stretching, cooking or grocery task the plan would have counted.
    if (trigger === "deadline" && document.status === "pending" && versionEntry(document, version).inputs?.existingUnchecked) {
      const today = localDateInTimeZone(now(), timezone);
      const unaccounted = normalizeExistingTasks(openTasks, document.weekStart)
        .filter((task) => task.date >= today)
        .map(({ activity, date }) => ({ activity, date }));
      if (unaccounted.length > 0) {
        document = store.writePlan(recordApplyHold(document, { unaccounted, now: now() }));
        return { applied: false, reason: "needs-ok", document, summary: inLanguage(language, () => formatApplyHold(document)) };
      }
    }

    document = store.writePlan(retry ? beginRetry(document, { now: now() }) : beginApply(document, { trigger, now: now() }));
    const today = localDateInTimeZone(now(), timezone);
    const record = (opId, outcome) => {
      document = store.writePlan(recordOutcome(document, opId, outcome, now()));
    };

    for (const shown of operations) {
      const previous = document.apply.outcomes[shown.opId];
      if (isOutcomeDone(previous)) continue;

      // A day that has passed gets no task, but the cooking that is left still needs its groceries.
      const passed = shown.date < today;
      const late = passed && shown.activity === "shopping" ? lateGroceries(entry, today) : null;
      const operation = late ? { ...shown, opId: late.opId, date: late.date, payload: late.payload } : shown;
      const save = (outcome) => record(shown.opId, late ? { ...outcome, instead: late } : outcome);

      const authorization = checkWeeklyPlanOperation(operation);
      if (!authorization.allowed) {
        save({ status: "failed", error: t`Not authorized: ${authorization.reason}`, attempts: 0 });
        continue;
      }
      // An interrupted create that did reach Todoist is recognized here, on the
      // day it was for then, and recorded as created, not created a second time.
      const tried = previous?.status === "in_progress" ? evaluateExisting(asMade(shown, previous), openTasks) : null;
      if (tried?.kind === "exists") {
        record(shown.opId, { status: "created", taskId: tried.taskId, recovered: true, attempts: previous.attempts ?? 0, ...(previous.instead ? { instead: previous.instead } : {}) });
        continue;
      }
      if (passed && !late) {
        save({ status: "skipped_past_date", attempts: previous?.attempts ?? 0 });
        continue;
      }

      const existing = evaluateExisting(operation, openTasks);
      if (existing.kind === "exists") {
        save({ status: "already_exists", taskId: existing.taskId, attempts: 0 });
        continue;
      }
      if ([tried?.kind, existing.kind].includes("unreadable")) {
        save({
          status: "failed",
          error: t`Part of the Todoist task list could not be read, so a duplicate could not be ruled out.`,
          attempts: previous?.attempts ?? 0,
        });
        continue;
      }

      const requestId = operationRequestId(planId, version, operation.opId);
      let attempts = previous?.attempts ?? 0;
      let outcome = null;
      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
        attempts += 1;
        save({ status: "in_progress", requestId, attempts });
        try {
          const task = await todoist.addTask(operation.payload, { requestId });
          outcome = { status: "created", taskId: task?.id ?? null, attempts };
          if (task && typeof task === "object") openTasks.push(task);
          break;
        } catch (error) {
          outcome = { status: "failed", error: shorten(error?.message ?? String(error)), attempts };
          if (!isTransient(error) || attempt === retryDelaysMs.length) break;
          await sleep(retryDelaysMs[attempt]);
          // The failed call may still have created the task. Look before retrying.
          const reread = await readOpenTasks(todoist);
          if (reread.error) {
            outcome = { ...outcome, error: t`${outcome.error}; could not re-check before retrying` };
            break;
          }
          openTasks = reread.tasks;
          const recheck = evaluateExisting(operation, openTasks);
          if (recheck.kind === "exists") {
            outcome = { status: "created", taskId: recheck.taskId, recovered: true, attempts };
            break;
          }
        }
      }
      save(outcome);
    }

    document = store.writePlan(finishApply(document, now()));
    return { applied: true, reason: null, document, summary: summaryOf(document, language) };
  }, { waitMs: lockWaitMs });
}

/**
 * After an unexpected error the plan is treated as when Todoist can't be
 * reached: tried again at the next checks, without a word, and given up after
 * the same number of them.
 *
 * @returns the same as `applyWeeklyPlan`
 */
export async function putOffApply({ store, planId, error, now = () => new Date(), maxDeferrals = MAX_APPLY_DEFERRALS, language = "en" }) {
  return store.withPlanLock(planId, async () => {
    const document = store.readPlan(planId);
    if (document.status !== "applying" && !isPlanDue(document, now())) return { applied: false, reason: "not due", document, summary: null };
    const message = describeError(error);
    const reason = (checks) => t`It went wrong at ${checks} checks: ${message}`;
    return { applied: false, reason: "error", ...putOff(document, { store, error: message, reason, trigger: "deadline", now: now(), maxDeferrals, language }) };
  });
}

function putOff(document, { store, error, reason, trigger, now, maxDeferrals, language }) {
  const checks = (document.applyDeferrals?.count ?? 0) + 1;
  if (checks < maxDeferrals) return { deferred: true, document: store.writePlan(recordApplyDeferral(document, { error, now })), summary: null };
  const ended = store.writePlan(abandonApply(document, { reason: reason(checks), trigger, now }));
  return { document: ended, summary: summaryOf(ended, language) };
}

/** What this run did: a second try for what was missing says nothing about the tasks that were there. */
const summaryOf = (document, language) => inLanguage(language, () => formatApplySummary(document, { only: document.apply.retried }));

/**
 * Reuses the shared duplicate guard. An exact title match with the same due
 * text or the same due date is this task; a recurring task with the same
 * title is treated as already covering it. The same title on another date
 * (last week's session) is a different task, and so is one that others have to
 * do.
 */
export function evaluateExisting(operation, tasks) {
  const result = findTodoistDuplicates(operation.payload, tasks.filter((task) => canComeFrom(operation.payload, task)));
  if (result.status === "none") return { kind: "none" };
  if (result.status === "duplicate") return { kind: "exists", taskId: result.matches[0]?.id ?? null };
  if (result.matches.length === 0) return { kind: "unreadable" };
  const match = result.matches.find(
    (candidate) => String(candidate.dueDate ?? "").slice(0, 10) === operation.date || candidate.recurring,
  );
  return match ? { kind: "exists", taskId: match.id ?? null } : { kind: "none" };
}

/** Open Todoist tasks, with the bounded retry for transient errors: `{ tasks, error }`. */
export async function readOpenTasksWithRetry(todoist, { sleep = defaultSleep, retryDelaysMs = DEFAULT_RETRY_DELAYS_MS } = {}) {
  let result = await readOpenTasks(todoist);
  for (const delay of retryDelaysMs) {
    if (!result.error || !isTransient(result.error)) break;
    await sleep(delay);
    result = await readOpenTasks(todoist);
  }
  return result;
}

async function readOpenTasks(todoist) {
  try {
    const tasks = await todoist.getTasks();
    if (!Array.isArray(tasks)) throw new Error(t`Todoist did not return a task list.`);
    return { tasks: [...tasks], error: null };
  } catch (error) {
    return { tasks: null, error };
  }
}

const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);
/** What Node says of a request that never got anywhere. */
const NO_CONNECTION = t`fetch failed`;

/**
 * Rate limits, server errors and network failures are worth a bounded retry.
 * Other Todoist responses and any other error are not, so a bug is never
 * retried as if it were an outage.
 */
export function isTransient(error) {
  const message = String(error?.message ?? "");
  const status = /Todoist API request failed: (\d{3})/.exec(message)?.[1];
  if (status) return status === "429" || status.startsWith("5");
  const code = error?.code ?? error?.cause?.code;
  if (code && NETWORK_ERROR_CODES.has(code)) return true;
  if (error?.name === "AbortError" || error?.name === "TimeoutError") return true;
  return error?.name === "TypeError" && message.toLowerCase().includes(NO_CONNECTION);
}

/** What went wrong, in one line, without the path of a file: a new version is written under a new name every time. */
export function describeError(error) {
  const message = String(error?.message ?? error);
  return shorten(error?.syscall ? message.split(`, ${error.syscall}`)[0] : message);
}

function shorten(message) {
  const text = String(message ?? "").replace(/\s+/g, " ").trim();
  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
