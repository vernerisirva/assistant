/**
 * Bringing an applied weekly plan's Todoist tasks in line with a change the
 * user asked for after the plan was applied.
 *
 * The weekly plan's standing authorization ends at creating the shown
 * version's tasks: it never edits, moves or deletes. So a change after the
 * apply is an ordinary Todoist change that needs the user's explicit approval
 * of exactly what will happen:
 *
 * - `planReconciliation` compares the week the user now wants (the same
 *   planner, from the applied version plus their change) with what the plan
 *   expects to be in Todoist and what Todoist really holds. A task that
 *   already fits is kept. A task the plan created and nobody has touched
 *   since may get a new title, description or date, or be removed. A missing
 *   one is added, unless that day already has a task for the same activity;
 *   one the user removed comes back only when the change is about it. A task
 *   the user changed, completed or made themselves is left as it is, and
 *   said so. Anything only the user gives a task (a time, recurrence,
 *   duration, deadline, priority, label, parent, subtask or comment) counts
 *   as their change.
 * - The proposal is stored with what each task it touches looked like, and
 *   shown as one approval prompt.
 * - `applyReconciliation` acts only on an explicit approval of that stored
 *   proposal. It reads Todoist again first and refuses the whole proposal if
 *   any task it would touch has changed since, a task it would add is
 *   already there, a day it changes got that activity from the user since, or
 *   a day it touches has passed. Then it makes exactly the stored changes,
 *   additions first and removals last, records each outcome, and reports
 *   failures as they are; none is retried. A run that was cut off goes on
 *   only with an approval of it, and checks every change it hadn't finished
 *   against Todoist again before making it.
 * - Ownership is never assumed: a task the plan finds after one of its adds
 *   was cut off may be the user's (Todoist can't tell), so it is never
 *   treated as the plan's own. A new comparison ends a cut-off run first and
 *   starts from what it did, so that run is never resumed on top of later
 *   changes.
 *
 * The plan is never created a second time, and nothing outside the plan's
 * own tasks for its week is touched.
 */
import { createHash } from "node:crypto";
import { isApprovalMessage } from "./approval-language.mjs";
import { findTodoistDuplicates } from "./todoist-duplicates.mjs";
import { localDateInTimeZone } from "./routine-skips.mjs";
import { readOpenTasksWithRetry } from "./weekly-plan-apply.mjs";
import { WEEKLY_PLAN_TIMEZONE, classifyExistingTask, formatWeekLabel, operationRequestId } from "./weekly-plan.mjs";
import { MONTHS, resolvePlanDay, shortWeekday } from "./weekly-plan-dates.mjs";
import { versionEntry } from "./weekly-plan-store.mjs";

const RECONCILABLE_STATUSES = Object.freeze(["applied", "applied_with_errors"]);
const ACTION_ORDER = Object.freeze(["create", "update", "delete"]);

/**
 * The only Todoist calls a reconciliation makes: reading tasks, then, after
 * the user's approval, adding, editing and deleting exactly the proposed ones.
 * No completing, reopening, moving between projects or comments.
 */
export function createReconciliationTodoistGateway(client) {
  const has = (name) => typeof client?.[name] === "function";
  return Object.freeze({
    getTasks: () => client.getTasks({}),
    getTask: (taskId) => client.getTask(taskId),
    ...(has("addTask") ? { addTask: (payload, options) => client.addTask(payload, options) } : {}),
    ...(has("updateTask") ? { updateTask: (taskId, fields, options) => client.updateTask(taskId, fields, options) } : {}),
    ...(has("deleteTask") ? { deleteTask: (taskId) => client.deleteTask(taskId) } : {}),
  });
}

const ACTION_METHODS = Object.freeze({ create: "addTask", update: "updateTask", delete: "deleteTask" });

export function isReconcilable(document) {
  return RECONCILABLE_STATUSES.includes(document.status) && Boolean(document.apply);
}

/**
 * Who a task belongs to, as stored with it: the plan's own, the user's, or
 * unconfirmed, a task found by its title and day after an add of the plan's
 * was cut off or timed out. Todoist can't tell that one from a task the user
 * made the same way, so it is never treated as the plan's.
 */
const OWNED = Object.freeze({ owned: true });
const USERS = Object.freeze({ owned: false });
const UNCONFIRMED = Object.freeze({ owned: false, unconfirmed: true });
const ownerOf = (entry) => (entry.owned === false ? (entry.unconfirmed ? UNCONFIRMED : USERS) : OWNED);
const notOwnedReason = (entry) => (entry.unconfirmed ? "unconfirmed" : "yours");

/**
 * What the plan believes the week is now: the applied version, or the last
 * reconciliation that was carried out (or approved and cut off, so the change
 * the user approved isn't lost), with the task each operation became
 * (`expected`: opId → { taskId, content, description, due, owned }). Only a
 * task the plan is known to have created is `owned`, and only an owned task
 * may ever be changed or removed: one the apply found already in Todoist is
 * the user's, and one it found after its own add was cut off is unconfirmed.
 */
export function reconciliationBase(document) {
  const last = (document.reconciliations ?? []).filter((record) => RECONCILABLE_STATUSES.includes(record.status) || record.interrupted).at(-1);
  if (last) return { from: last.id, inputs: last.targetInputs, plan: null, expected: structuredClone(last.expected) };
  const entry = versionEntry(document, document.apply.version);
  const expected = {};
  for (const operation of entry.plan.operations) {
    const outcome = document.apply.outcomes?.[operation.opId];
    if (!outcome?.taskId || !["created", "already_exists"].includes(outcome.status)) continue;
    const owner = outcome.status !== "created" ? USERS : outcome.recovered ? UNCONFIRMED : OWNED;
    expected[operation.opId] = { taskId: String(outcome.taskId), ...taskState(operation.payload), ...owner };
  }
  return { from: null, inputs: entry.inputs, plan: entry.plan, expected };
}

/**
 * The changes that turn what Todoist holds into the week the user wants.
 *
 * @param expected what the plan believes each of its operations became in Todoist
 * @param target the operations of the week the user wants
 * @param openTasks the user's open Todoist tasks, read just now
 * @param closed for expected tasks that are no longer open: "done", "gone" or "unknown"
 * @param named the operations the change names by day (namedOperations): a task
 *   the user removed comes back for these, or when the change alters it
 * @param today nothing before this local date is added, changed or removed
 * @returns `{ changes, kept, leftAlone }`
 */
export function planReconciliation({ expected, target, openTasks, closed = new Map(), named = new Set(), today }) {
  const open = new Map(openTasks.filter((task) => task && task.id !== undefined).map((task) => [String(task.id), task]));
  const parents = parentsOf(open.values());
  const targetIds = new Set(target.map((operation) => operation.opId));
  const changes = [];
  const kept = [];
  const leftAlone = [];
  const missing = [];
  // One line per task the user should know about, on the day it is now.
  const noted = new Set();
  const note = (entry, reason, task) => {
    if (task && noted.has(String(task.id))) return;
    if (task) noted.add(String(task.id));
    leftAlone.push({ opId: entry.opId, date: task ? dueDate(task) || entry.date : entry.date, title: task?.content ?? entry.title, reason });
  };

  for (const operation of [...target].sort(byDate)) {
    if (today && operation.date < today) continue;
    const before = expected[operation.opId];
    const task = before ? open.get(before.taskId) : null;
    if (before && task) {
      if (fits(task, operation.payload)) kept.push({ opId: operation.opId, taskId: before.taskId, date: operation.date, title: task.content, ...(before.owned ? {} : ownerOf(before)) });
      else if (!before.owned) note({ ...operation, title: task.content }, notOwnedReason(before), task);
      else if (untouched(task, before, parents)) changes.push(update(operation, before.taskId, task));
      else note({ ...operation, title: task.content }, "edited", task);
      continue;
    }
    if (before && !before.owned) {
      note({ ...operation, title: before.content }, notOwnedReason(before));
      continue;
    }
    if (before) {
      const state = closed.get(before.taskId) ?? "unknown";
      if (state === "done") {
        note({ ...operation, title: before.content }, "done");
        continue;
      }
      if (state !== "gone") {
        note({ ...operation, title: before.content }, "unchecked");
        continue;
      }
      // Removed in Todoist: it comes back only when this change is about it.
      if (fits(before, operation.payload) && !named.has(operation.opId)) {
        note({ ...operation, title: before.content }, "removed");
        continue;
      }
    }
    missing.push(operation);
  }

  // Tasks the plan made that the wanted week no longer has: moved or removed,
  // unless they changed since, which leaves them to the user.
  const obsolete = [];
  for (const [opId, before] of Object.entries(expected)) {
    const [activity, date] = splitOpId(opId);
    if (targetIds.has(opId) || (today && date < today)) continue;
    const task = open.get(before.taskId);
    if (!task) continue;
    if (!before.owned) {
      note({ opId, date, title: task.content }, notOwnedReason(before), task);
      continue;
    }
    if (!untouched(task, before, parents)) {
      note({ opId, date, title: task.content }, "edited", task);
      continue;
    }
    obsolete.push({ opId, activity, date, taskId: before.taskId, task });
  }

  const claimed = new Set([...kept.map((entry) => entry.taskId), ...changes.map((change) => change.taskId)]);
  for (const operation of missing) {
    // The same title on the same day is this task already; the same title on
    // another day (last week's session) is a different one.
    const duplicate = findTodoistDuplicates(operation.payload, [...open.values()]);
    const same = duplicate.matches.find((match) => String(match.dueDate ?? "").slice(0, 10) === operation.date || match.recurring);
    if (same) {
      claimed.add(String(same.id));
      kept.push({ opId: operation.opId, taskId: String(same.id), date: operation.date, title: operation.payload.content, owned: false });
      continue;
    }
    if (duplicate.unreadableEntries > 0) {
      note(operation, "unreadable");
      continue;
    }
    // A task for the same activity on that day, made by the user or by an
    // earlier change, already covers it: one per activity and day.
    const covering = [...open.values()].find(
      (task) => !claimed.has(String(task.id)) && dueDate(task) === operation.date && classifyExistingTask(task.content) === operation.activity && !obsolete.some((entry) => entry.taskId === String(task.id)),
    );
    if (covering) {
      note({ ...operation, title: covering.content }, "covered", covering);
      continue;
    }
    const nearest = obsolete
      .filter((entry) => entry.activity === operation.activity && !entry.used)
      .sort((a, b) => distance(a.date, operation.date) - distance(b.date, operation.date) || a.date.localeCompare(b.date))[0];
    if (nearest) {
      nearest.used = true;
      changes.push(update(operation, nearest.taskId, nearest.task, nearest.opId));
      continue;
    }
    changes.push({ action: "create", opId: operation.opId, activity: operation.activity, date: operation.date, payload: structuredClone(operation.payload) });
  }
  for (const entry of obsolete.filter((candidate) => !candidate.used)) {
    changes.push({ action: "delete", opId: entry.opId, activity: entry.activity, date: entry.date, taskId: entry.taskId, before: taskState(entry.task) });
  }

  const ordered = changes
    .sort((a, b) => ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action) || a.date.localeCompare(b.date) || a.opId.localeCompare(b.opId))
    .map((change, index) => ({ id: `c${index + 1}`, ...change, ...sameDayOf(change, open) }));
  return { changes: ordered, kept: kept.sort(byDate), leftAlone: leftAlone.sort(byDate) };
}

/**
 * For a change in place, the other tasks for the same activity its day
 * already has (`sameDay`): one that turns up there after the proposal makes
 * it stale, as it would double the session. An add or a move only ever goes
 * to a day without one, so any found there later is new.
 */
function sameDayOf(change, open) {
  if (change.action !== "update" || change.before.due !== change.date) return {};
  return { sameDay: sameActivityOn(change, open).map((task) => String(task.id)).sort() };
}

/** Open tasks for the change's activity on its day, other than the task it changes. */
function sameActivityOn(change, open) {
  return [...open.values()].filter((task) => dueDate(task) === change.date && classifyExistingTask(task.content) === change.activity && String(task.id) !== change.taskId);
}

function update(operation, taskId, task, fromOpId = null) {
  return {
    action: "update",
    opId: operation.opId,
    ...(fromOpId ? { fromOpId } : {}),
    activity: operation.activity,
    date: operation.date,
    taskId: String(taskId),
    before: taskState(task),
    after: taskState(operation.payload),
  };
}

/**
 * The plan operations a change names by day: "practice on Wednesday", a round
 * or lesson, a move's new day, "gym on Tuesday and Thursday".
 */
export function namedOperations(changes, weekStart) {
  const named = new Set();
  const add = (activity, ref) => {
    try {
      named.add(`${activity}:${resolvePlanDay(ref && typeof ref === "object" ? ref.day : ref, weekStart)}`);
    } catch {
      // The change was validated before; a day that doesn't resolve names nothing.
    }
  };
  const golf = changes?.golf ?? {};
  for (const key of ["practiceDays", "addRounds", "rounds", "addLessons", "lessons"]) {
    if (Array.isArray(golf[key])) golf[key].forEach((entry) => add("golf", entry));
  }
  for (const move of golf.moves ?? []) add("golf", move?.to);
  for (const [activity, refs] of Object.entries(changes?.activityDays ?? {})) (refs ?? []).forEach((ref) => add(activity, ref));
  for (const move of changes?.moves ?? []) if (move?.activity) add(move.activity, move.to);
  return named;
}

/** A stored proposal: what changes, from what, and what stays. */
export function createReconciliationRecord(document, { base, summary, targetInputs, targetOperations, planned, now }) {
  const ids = (document.reconciliations ?? []).length + 1;
  const record = {
    id: `r${ids}`,
    status: "proposed",
    createdAt: toIso(now),
    base: { version: document.apply.version, reconciliation: base.from },
    summary,
    targetInputs,
    targetOperations: targetOperations.map(({ opId, activity, date, payload }) => ({ opId, activity, date, ...taskState(payload) })),
    changes: planned.changes,
    kept: planned.kept,
    leftAlone: planned.leftAlone,
    outcomes: {},
    approvedAt: null,
    finishedAt: null,
    expected: null,
  };
  record.digest = digestChanges(record.changes);
  return record;
}

export function digestChanges(changes) {
  return `sha256:${createHash("sha256").update(JSON.stringify(changes)).digest("hex")}`;
}

/** Adds a proposal, closing any earlier one that was never approved. */
export function addReconciliation(document, record) {
  const at = record.createdAt;
  const earlier = (document.reconciliations ?? []).map((entry) => (entry.status === "proposed" ? { ...entry, status: "superseded", finishedAt: at } : entry));
  return {
    ...document,
    updatedAt: at,
    reconciliations: [...earlier, record],
    history: [...document.history, { at, event: "reconciliation-proposed", reconciliation: record.id, changes: record.changes.length }],
  };
}

/**
 * The approval prompt for a proposal: what is added, changed and removed,
 * what stays as it is and why, the expected effect and the risk.
 */
export function formatReconciliationProposal(document, record) {
  const week = formatWeekLabel(document.weekStart);
  const line = (date, text) => `• ${shortWeekday(date)} ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} — ${text}`;
  const lines = [`Weekly plan · ${week}: ${record.changes.length === 0 ? "nothing to change in Todoist" : "changes for your approval"}`];
  if (record.summary.length > 0) lines.push(`Your change: ${record.summary.join(" · ")}`);
  const of = (action) => record.changes.filter((change) => change.action === action);
  if (of("create").length > 0) lines.push("", "Add:", ...of("create").map((change) => line(change.date, withGist(change.payload.content, change.payload.description))));
  if (of("update").length > 0) {
    lines.push(
      "",
      "Change:",
      ...of("update").map((change) => {
        const fields = [change.after.content !== change.before.content ? "title" : null, change.after.description !== change.before.description ? "details" : null, change.after.due !== change.before.due ? `date, from ${shortWeekday(change.before.due)}` : null].filter(Boolean);
        const title = change.after.content === change.before.content ? change.before.content : `${change.before.content} → ${change.after.content}`;
        const details = change.after.description !== change.before.description ? gist(change.after.description) : null;
        return line(change.date, `${title} (${fields.join(", ")})${details ? `, now ${details}` : ""}`);
      }),
    );
  }
  if (of("delete").length > 0) lines.push("", "Remove:", ...of("delete").map((change) => line(change.date, change.before.content)));
  if (record.leftAlone.length > 0) {
    lines.push("", "Left as they are:", ...record.leftAlone.map((entry) => line(entry.date, `${entry.title}: ${LEFT_ALONE[entry.reason]}`)));
  }
  if (record.kept.length > 0) lines.push("", `Unchanged: ${record.kept.length} task${record.kept.length === 1 ? "" : "s"} already fit${record.kept.length === 1 ? "s" : ""}.`);
  if (record.changes.length === 0) return lines.join("\n");
  const removals = of("delete").length;
  const risks = [
    of("update").length > 0 ? "changed tasks get the new title, details or date" : null,
    removals > 0 ? `${removals === 1 ? "the removed task is" : "removed tasks are"} deleted` : null,
  ].filter(Boolean);
  lines.push(
    "",
    "Agent: Personal",
    `Action: ${describeCounts(record.changes)} in Todoist for the weekly plan of ${week}`,
    "Expected effect: those tasks match your change; nothing else in Todoist changes.",
    `Risk: ${risks.length > 0 ? risks.join(", and ") : "only new tasks are added; nothing already in Todoist changes"}.`,
    "Reply Approve to make exactly these changes, or No to leave the tasks as they are.",
  );
  return lines.join("\n");
}

/**
 * The line of a task's details that says what it is now ("Session · 45 min",
 * "Helkropp A – ben, press, drag och bål · cirka 50 minuter"), so an approval
 * names the new content without pasting whole session plans into Telegram.
 */
function gist(description) {
  const line = String(description ?? "").split("\n").map((text) => text.trim()).find((text) => text.includes(" · "));
  return line ? (line.length > 80 ? `${line.slice(0, 77)}…` : line) : null;
}

function withGist(content, description) {
  const details = gist(description);
  return details ? `${content}: ${details}` : content;
}

const LEFT_ALONE = Object.freeze({
  edited: "changed in Todoist since the plan made it",
  done: "already completed",
  removed: "removed from Todoist, so not added back",
  unchecked: "no longer open, and I couldn't check why",
  covered: "that day already has this activity in Todoist",
  yours: "the plan didn't make it, so it stays as it is",
  unconfirmed: "I couldn't confirm the plan made it, so it stays as it is",
  unreadable: "part of the Todoist list couldn't be read, so I can't rule out a duplicate",
});

function describeCounts(changes) {
  const count = (action) => changes.filter((change) => change.action === action).length;
  const parts = [
    count("create") > 0 ? `add ${count("create")} task${count("create") === 1 ? "" : "s"}` : null,
    count("update") > 0 ? `change ${count("update")}` : null,
    count("delete") > 0 ? `remove ${count("delete")}` : null,
  ].filter(Boolean);
  return parts.join(", ").replace(/^./, (first) => first.toUpperCase());
}

/**
 * Carries out a stored proposal after the user's explicit approval. Any reply
 * that isn't one changes nothing. A proposal that is stale (Todoist changed
 * since), superseded or already done is refused or reported, never redone.
 *
 * @returns `{ status, record, telegramText }`
 */
export async function applyReconciliation({
  store,
  planId,
  proposalId,
  replyText,
  todoist,
  now = () => new Date(),
  sleep,
  retryDelaysMs,
  timezone = WEEKLY_PLAN_TIMEZONE,
  lockWaitMs = 0,
}) {
  if (!isApprovalMessage(replyText, { hasPendingApproval: true })) {
    return { status: "not_approved", record: null, telegramText: null };
  }
  return store.withPlanLock(
    planId,
    async () => {
      let document = store.readPlan(planId);
      const records = document.reconciliations ?? [];
      let record = records.find((entry) => entry.id === proposalId);
      if (!record) throw new Error(`Weekly plan ${planId} has no proposal ${proposalId}.`);
      const week = formatWeekLabel(document.weekStart);
      if (["applied", "applied_with_errors", "failed"].includes(record.status)) {
        const head = record.interrupted ? "That approval was interrupted, and the newer comparison took its place, so nothing more was changed." : "Those changes were already made.";
        return { status: record.status, record, telegramText: `${head}\n\n${formatReconciliationSummary(document, record)}` };
      }
      if (record.status !== "proposed" && record.status !== "applying") {
        return { status: record.status, record, telegramText: `That proposal for ${week} is no longer open (${record.status}), so nothing was changed. Ask me again and I'll compare the tasks afresh.` };
      }
      if (digestChanges(record.changes) !== record.digest) {
        throw new Error(`Proposal ${proposalId} of ${planId} changed after it was shown; nothing was changed.`);
      }
      const unsupported = [...new Set(record.changes.map((change) => ACTION_METHODS[change.action]))].filter((method) => typeof todoist[method] !== "function");
      if (unsupported.length > 0) {
        return { status: record.status, record, telegramText: `Todoist can't make all of these changes from here (${unsupported.join(", ")} is missing), so nothing was changed.` };
      }
      const read = await readOpenTasksWithRetry(todoist, { ...(sleep ? { sleep } : {}), ...(retryDelaysMs ? { retryDelaysMs } : {}) });
      if (read.error) {
        return { status: record.status, record, telegramText: `I couldn't read Todoist just now, so nothing was changed: ${shorten(read.error.message)}` };
      }
      let open = new Map(read.tasks.map((task) => [String(task.id), task]));
      const save = (next) => {
        document = store.writePlan({ ...document, updatedAt: toIso(now()), reconciliations: (document.reconciliations ?? []).map((entry) => (entry.id === next.id ? next : entry)) });
        record = next;
      };

      const resumed = record.status === "applying";
      if (record.status === "proposed") {
        const stale = staleReasons(record, open, today(now, timezone));
        if (stale.length > 0) {
          save({ ...record, status: "stale", finishedAt: toIso(now()), staleReasons: stale });
          document = store.writePlan({ ...document, history: [...document.history, { at: toIso(now()), event: "reconciliation-stale", reconciliation: record.id }] });
          return {
            status: "stale",
            record,
            telegramText: [`Todoist changed since I proposed this, so nothing was changed:`, ...stale.map((reason) => `• ${reason}`), "", "Ask me again and I'll compare the tasks afresh."].join("\n"),
          };
        }
        save({ ...record, status: "applying", approvedAt: toIso(now()) });
      }

      for (const change of [...record.changes].sort((a, b) => ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action))) {
        const previous = record.outcomes[change.id];
        if (previous && previous.status !== "in_progress") continue;
        // A change that was cut off may have reached Todoist: look before doing anything again.
        if (previous?.status === "in_progress") {
          const reread = await readOpenTasksWithRetry(todoist, { ...(sleep ? { sleep } : {}), ...(retryDelaysMs ? { retryDelaysMs } : {}) });
          if (reread.error) {
            save({ ...record, outcomes: { ...record.outcomes, [change.id]: { status: "failed", error: `Couldn't check whether it was already made: ${shorten(reread.error.message)}` } } });
            continue;
          }
          open = new Map(reread.tasks.map((task) => [String(task.id), task]));
          const settled = await alreadyDone(change, open, todoist);
          if (settled) {
            save({ ...record, outcomes: { ...record.outcomes, [change.id]: settled } });
            continue;
          }
        }
        // Resumed after a stop: any change not finished yet, cut off or not started, is made only if
        // Todoist still matches what was proposed for it, exactly as a fresh approval would require.
        if (resumed) {
          const reasons = staleReasons(record, open, today(now, timezone), [change]);
          if (reasons.length > 0) {
            save({ ...record, outcomes: { ...record.outcomes, [change.id]: { status: "failed", error: `Not made: ${reasons[0]}` } } });
            continue;
          }
        }
        save({ ...record, outcomes: { ...record.outcomes, [change.id]: { status: "in_progress" } } });
        let outcome;
        try {
          const requestId = operationRequestId(planId, Number(record.id.slice(1)), `${change.id}:${change.opId}`);
          if (change.action === "create") {
            const task = await todoist.addTask(change.payload, { requestId });
            outcome = { status: "done", taskId: task?.id === undefined ? null : String(task.id) };
          } else if (change.action === "update") {
            // Only what changes is sent, so nothing else on the task is touched; a date goes only with a move.
            const fields = {
              ...(change.after.content !== change.before.content ? { content: change.after.content } : {}),
              ...(change.after.description !== change.before.description ? { description: change.after.description } : {}),
              ...(change.after.due !== change.before.due ? { due_string: change.after.due } : {}),
            };
            await todoist.updateTask(change.taskId, fields, { requestId });
            outcome = { status: "done", taskId: change.taskId };
          } else {
            await todoist.deleteTask(change.taskId);
            outcome = { status: "done", taskId: change.taskId };
          }
        } catch (error) {
          outcome = { status: "failed", error: shorten(error?.message ?? String(error)) };
        }
        save({ ...record, outcomes: { ...record.outcomes, [change.id]: outcome } });
      }

      save(finishRecord(document, record, toIso(now())));
      const { status } = record;
      document = store.writePlan({ ...document, history: [...document.history, { at: toIso(now()), event: "reconciliation-finished", reconciliation: record.id, status }] });
      return { status, record, telegramText: formatReconciliationSummary(document, record) };
    },
    { waitMs: lockWaitMs },
  );
}

/**
 * Why a proposal no longer matches Todoist; empty when it still does.
 *
 * @param changes the changes to check, all by default; the rest of the
 *   proposal says which tasks are its own
 */
export function staleReasons(record, open, todayDate, changes = record.changes) {
  const parents = parentsOf(open.values());
  // Tasks the proposal itself changes, keeps or has made: never news on their day.
  const own = new Set(
    [...record.changes.map((change) => change.taskId), ...(record.kept ?? []).map((entry) => entry.taskId), ...Object.values(record.outcomes ?? {}).map((outcome) => outcome?.taskId)]
      .filter(Boolean)
      .map(String),
  );
  const reasons = [];
  for (const change of changes) {
    const day = shortWeekday(change.date);
    // A move's old day counts as much as its new one.
    const passed = [change.date, change.before?.due].filter((date) => date && todayDate && date < todayDate).sort()[0];
    if (passed) {
      reasons.push(`${shortWeekday(passed)}: that day has passed.`);
      continue;
    }
    if (change.action === "create") {
      const duplicate = findTodoistDuplicates(change.payload, [...open.values()]);
      const same = duplicate.matches.find((match) => String(match.dueDate ?? "").slice(0, 10) === change.date || match.recurring);
      const covering = newcomerOn(change, open, own);
      if (same || covering) reasons.push(`${day}: ${(covering ?? same).content} is in Todoist now.`);
      else if (duplicate.unreadableEntries > 0) reasons.push("Part of the Todoist task list couldn't be read, so a duplicate couldn't be ruled out.");
      continue;
    }
    const task = open.get(change.taskId);
    if (!task) reasons.push(`${shortWeekday(change.before.due)}: ${change.before.content} is no longer open.`);
    else if (!untouched(task, change.before, parents)) reasons.push(`${shortWeekday(change.before.due)}: ${change.before.content} was changed.`);
    else if (change.action === "update") {
      const covering = newcomerOn(change, open, own);
      if (covering) reasons.push(`${day}: ${covering.content} is in Todoist now.`);
    }
  }
  return reasons;
}

/**
 * A task for the change's activity that turned up on its day after the
 * proposal: not one the proposal changes, keeps or made, nor, for a change in
 * place, one that day already had then. A change in place proposed before
 * that was recorded can't tell, so it is judged as it was then.
 */
function newcomerOn(change, open, own) {
  const inPlace = change.action === "update" && change.before.due === change.date;
  if (inPlace && !Array.isArray(change.sameDay)) return null;
  const known = new Set(change.sameDay ?? []);
  return sameActivityOn(change, open).find((task) => !own.has(String(task.id)) && !known.has(String(task.id))) ?? null;
}

/**
 * Whether a change that was cut off reached Todoist: its outcome if it is
 * settled, null if it should still be made. An add found by its title and day
 * is `recovered`, which never makes the task the plan's own. A task that is
 * gone was removed; one the user completed instead is not reported as removed.
 */
async function alreadyDone(change, open, todoist) {
  if (change.action === "create") {
    const match = findTodoistDuplicates(change.payload, [...open.values()]).matches.find((task) => String(task.dueDate ?? "").slice(0, 10) === change.date);
    return match ? { status: "done", recovered: true, taskId: String(match.id) } : null;
  }
  if (change.action === "update") {
    const task = open.get(change.taskId);
    return task && fits(task, change.after) ? { status: "done", recovered: true, taskId: change.taskId } : null;
  }
  if (open.has(change.taskId)) return null;
  const state = await closedTaskState(todoist, change.taskId);
  if (state === "gone") return { status: "done", recovered: true, taskId: change.taskId };
  return {
    status: "failed",
    error: state === "done" ? `Not made: ${change.before.content} was completed in Todoist.` : `Couldn't check whether ${change.before.content} was already removed.`,
  };
}

/** Whether a task that is no longer open was completed ("done") or removed ("gone"); "unknown" when Todoist doesn't say. */
export async function closedTaskState(todoist, taskId) {
  try {
    const task = await todoist.getTask(taskId);
    return task?.checked || task?.is_completed || task?.completed_at ? "done" : task?.is_deleted ? "gone" : "unknown";
  } catch (error) {
    return /request failed: 404\b/.test(String(error?.message)) ? "gone" : "unknown";
  }
}

/** A run's end: its status from its outcomes, and the state it leaves (its successful changes on top of where it started). */
function finishRecord(document, record, at) {
  const failed = record.changes.filter((change) => record.outcomes[change.id]?.status === "failed").length;
  const status = failed === 0 ? "applied" : failed === record.changes.length ? "failed" : "applied_with_errors";
  return { ...record, status, finishedAt: at, expected: expectedAfter(record, reconciliationBaseBefore(document, record)) };
}

/**
 * Ends a run that was cut off (`applying`) before a new change is compared.
 * What it did stays; what it hadn't finished is recorded as not made, and the
 * new comparison starts from there, so that part comes back only in a new
 * proposal the user approves, never resumed on top of later changes. A change
 * that was cut off mid-way stays unconfirmed: the new comparison sees Todoist
 * as it is, and leaves alone what it can't account for.
 */
export function closeInterruptedReconciliations(document, now) {
  const at = toIso(now);
  let next = document;
  for (const record of document.reconciliations ?? []) {
    if (record.status !== "applying") continue;
    const outcomes = { ...record.outcomes };
    for (const change of record.changes) {
      if (outcomes[change.id]?.status === "in_progress") outcomes[change.id] = { status: "failed", error: "Cut off before Todoist answered, so it may or may not have been made." };
      else if (!outcomes[change.id]) outcomes[change.id] = { status: "failed", error: "Not made: the run was cut off." };
    }
    const closed = finishRecord(next, { ...record, outcomes, interrupted: true }, at);
    next = {
      ...next,
      updatedAt: at,
      reconciliations: next.reconciliations.map((entry) => (entry.id === record.id ? closed : entry)),
      history: [...next.history, { at, event: "reconciliation-interrupted", reconciliation: record.id, status: closed.status }],
    };
  }
  return next;
}

/** The expected state a carried-out proposal leaves: its successful changes on top of what it started from. */
function expectedAfter(record, startExpected) {
  const expected = structuredClone(startExpected);
  for (const entry of record.kept) {
    const target = record.targetOperations.find((operation) => operation.opId === entry.opId);
    if (target) expected[entry.opId] = { taskId: entry.taskId, content: target.content, description: target.description, due: target.due, ...ownerOf(entry) };
  }
  for (const change of record.changes) {
    const outcome = record.outcomes[change.id];
    if (outcome?.status !== "done") continue;
    if (change.action === "create") {
      if (outcome.taskId) expected[change.opId] = { taskId: outcome.taskId, ...taskState(change.payload), ...(outcome.recovered ? UNCONFIRMED : OWNED) };
    } else if (change.action === "update") {
      if (change.fromOpId) delete expected[change.fromOpId];
      expected[change.opId] = { taskId: change.taskId, ...change.after, owned: true };
    } else {
      delete expected[change.opId];
    }
  }
  return expected;
}

function reconciliationBaseBefore(document, record) {
  if (!record.base.reconciliation) return reconciliationBase({ ...document, reconciliations: [] }).expected;
  const earlier = (document.reconciliations ?? []).find((entry) => entry.id === record.base.reconciliation);
  return structuredClone(earlier?.expected ?? {});
}

export function formatReconciliationSummary(document, record) {
  const week = formatWeekLabel(document.weekStart);
  const done = record.changes.filter((change) => record.outcomes[change.id]?.status === "done");
  const failed = record.changes.filter((change) => record.outcomes[change.id]?.status === "failed");
  const title = record.status === "applied" ? "Changed the weekly plan's tasks" : record.status === "applied_with_errors" ? "Changed the weekly plan's tasks, with errors" : "Couldn't change the weekly plan's tasks";
  const lines = [`${title} · ${week}`, `Done: ${done.length} · Failed: ${failed.length}`];
  for (const change of failed) {
    lines.push(`- ${shortWeekday(change.date)} ${change.action === "create" ? change.payload.content : change.before.content}: ${record.outcomes[change.id].error}`);
  }
  if (failed.length > 0) lines.push("", "Failed changes are not retried. Ask me to look again if you want them made.");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------

/** Title, description and due date of a Todoist task, a task payload or a stored state, in one comparable form. */
function taskState(source) {
  const due = source.due_string ?? (source.due && typeof source.due === "object" ? source.due.date : source.due) ?? "";
  return { content: String(source.content ?? ""), description: String(source.description ?? ""), due: String(due ?? "").slice(0, 10) };
}

/** Same title, details and day: nothing to change. */
function fits(task, wanted) {
  const have = taskState(task);
  const want = taskState(wanted);
  return have.content === want.content && have.description === want.description && have.due === want.due;
}

/**
 * The plan may change or remove one of its tasks only while it is exactly as
 * the plan left it. The plan makes a task with a title, details and a day,
 * and nothing else, so a time, recurrence, duration, deadline, priority,
 * label, parent, subtask or comment on it is the user's: a new date would
 * drop the time or the recurrence, and removing the task would take the rest
 * with it.
 */
function untouched(task, wanted, parents) {
  if (!fits(task, wanted)) return false;
  const due = task.due && typeof task.due === "object" ? task.due : null;
  const timed = Boolean(due?.datetime) || String(due?.date ?? "").length > 10;
  return !(
    due?.is_recurring === true ||
    timed ||
    task.duration ||
    task.deadline ||
    Number(task.priority ?? 1) > 1 ||
    (Array.isArray(task.labels) && task.labels.length > 0) ||
    task.parent_id ||
    Number(task.note_count ?? task.comment_count ?? 0) > 0 ||
    parents.has(String(task.id))
  );
}

/** The ids of tasks that have open subtasks. */
function parentsOf(tasks) {
  return new Set([...tasks].map((task) => task?.parent_id).filter(Boolean).map(String));
}

function dueDate(task) {
  return taskState(task).due;
}

function splitOpId(opId) {
  const index = opId.indexOf(":");
  return [opId.slice(0, index), opId.slice(index + 1)];
}

function distance(a, b) {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`));
}

function byDate(a, b) {
  return a.date.localeCompare(b.date) || String(a.opId ?? "").localeCompare(String(b.opId ?? ""));
}

function today(now, timezone) {
  return localDateInTimeZone(now(), timezone);
}

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

function shorten(message) {
  const text = String(message ?? "").replace(/\s+/g, " ").trim();
  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
}
