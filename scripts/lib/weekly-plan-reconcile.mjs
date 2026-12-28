/**
 * Bringing an applied weekly plan's Todoist tasks in line with a change the
 * user asked for after the plan was applied.
 *
 * The weekly plan's standing authorization ends at creating the shown
 * version's tasks: it never edits, moves or deletes. So a change after the
 * apply is an ordinary Todoist change that needs the user's explicit approval
 * of exactly what will happen:
 *
 * - `planReconciliation` compares the week the user now wants (the plan's own
 *   tasks plus exactly their change, weekly-plan-exact.mjs) with what the plan
 *   expects to be in Todoist and what Todoist really holds. A task that
 *   already fits is kept. A task the plan created and nobody has touched
 *   since may get a new title, description or date, or be removed. A missing
 *   one is added, unless that day already has a task for the same activity;
 *   one the user removed comes back only when the change is about it. A
 *   session the change moves is its own task on a new day, or it stays: when
 *   it is done or the user's, no second one is made. A task the user changed,
 *   completed or made themselves is left as it is, and said so. Anything only
 *   the user gives a task (a time, recurrence, duration, deadline, priority,
 *   label, parent, subtask or comment) counts as their change.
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
import { YES_TO, readYes } from "./approval-language.mjs";
import { findTodoistDuplicates } from "./todoist-duplicates.mjs";
import { canComeFrom, getTasksWithOwner, isSomeoneElses, isTheirs } from "./todoist-own.mjs";
import { localDateInTimeZone } from "./routine-skips.mjs";
import { GOLF_ROLES_WITH_TASKS } from "./golf-week.mjs";
import { readOpenTasksWithRetry } from "./weekly-plan-apply.mjs";
import { freeOpId, groceryLists } from "./weekly-plan-exact.mjs";
import { WEEKLY_PLAN_TIMEZONE, classifyExistingTask, formatLocalDateTime, formatWeekLabel, operationRequestId, usualStaysLine } from "./weekly-plan.mjs";
import { dayText } from "./date-words.mjs";
import { resolvePlanDay, shortWeekday } from "./weekly-plan-dates.mjs";
import { asMade, versionEntry } from "./weekly-plan-store.mjs";
import { capital, inLanguage, retell, t } from "./wording.mjs";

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
    getTasks: () => getTasksWithOwner(client),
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
 *
 * `operations` are the tasks the next change starts from: the ones the plan
 * has, so a change never brings along one that failed before (that was said,
 * and isn't retried), except after a run that was cut off, whose approved
 * changes nobody has reported yet.
 *
 * A reconciliation stored before it kept its plan has `plan: null`; it was
 * planned on `plannedAt`.
 */
export function reconciliationBase(document) {
  const last = (document.reconciliations ?? []).filter((record) => RECONCILABLE_STATUSES.includes(record.status) || record.interrupted).at(-1);
  if (last) {
    const states = last.interrupted ? last.targetOperations.map(({ opId, ...state }) => [opId, state]) : Object.entries(last.expected);
    return { from: last.id, inputs: last.targetInputs, plan: last.targetPlan ?? null, plannedAt: last.createdAt, operations: states.map(operationOf), expected: structuredClone(last.expected) };
  }
  const entry = versionEntry(document, document.apply.version);
  const expected = {};
  let { plan } = entry;
  for (const shown of plan.operations) {
    const outcome = document.apply.outcomes?.[shown.opId];
    // The groceries of a plan that was created late are the plan's list from then on, for the cooking that was left.
    if (outcome?.instead) {
      const { opId, date, dishes, items } = outcome.instead;
      plan = { ...plan, shopping: { ...plan.shopping, date, lists: [{ opId, date, dishes, items }] } };
    }
    if (!outcome?.taskId || !["created", "already_exists"].includes(outcome.status)) continue;
    const owner = outcome.status !== "created" ? USERS : outcome.recovered ? UNCONFIRMED : OWNED;
    const operation = asMade(shown, outcome);
    expected[operation.opId] = { taskId: String(outcome.taskId), ...taskState(operation.payload), ...owner };
  }
  return { from: null, inputs: entry.inputs, plan, operations: Object.entries(expected).map(operationOf), expected };
}

/**
 * What the user said holds from now on also when it leaves every task as it
 * is: "no turkey" while none is planned, a day off that had nothing on it, a
 * session they had removed already. There is nothing to approve, so it is
 * finished at once and the next change starts from it. A proposal that still
 * waits for approval stays open, with what this one changed carried over.
 *
 * @param record the comparison without a change (createReconciliationRecord)
 */
export function finishUnchanged(document, record, { now }) {
  const at = toIso(now);
  const records = document.reconciliations ?? [];
  const finished = { ...finishRecord(document, record, at), id: `r${records.length + 1}` };
  const { inputs: was } = reconciliationBaseBefore(document, record);
  const waits = (entry) => entry.status === "proposed";
  const rebased = (entry) => ({ ...entry, base: { ...entry.base, reconciliation: finished.id }, targetInputs: carriedOver(was, finished.targetInputs, entry.targetInputs) });
  return {
    ...document,
    updatedAt: at,
    reconciliations: [...records.filter((entry) => !waits(entry)), finished, ...records.filter(waits).map(rebased)],
    history: [...document.history, { at, event: "noted", reconciliation: finished.id }],
  };
}

/**
 * `other` with what changed from `was` to `is`: field by field, and entry by
 * entry in a list, so two days skipped apart are both skipped. Pins follow the
 * plan, so each keeps its own.
 */
function carriedOver(was, is, other) {
  const text = JSON.stringify;
  if (text(was) === text(is)) return other;
  const kindOf = (value) => (Array.isArray(value) ? "list" : value !== null && typeof value === "object" ? "fields" : "value");
  const kind = kindOf(is ?? was);
  if (kind === "value" || kindOf(other) !== kind) return is;
  if (kind === "list") {
    const [had, has] = [was, is].map((list) => new Set((list ?? []).map(text)));
    const kept = other.filter((entry) => has.has(text(entry)) || !had.has(text(entry)));
    const merged = [...kept, ...(is ?? []).filter((entry) => !had.has(text(entry)) && !kept.some((candidate) => text(candidate) === text(entry)))];
    return merged.every((entry) => /^\d{4}-\d\d-\d\d$/.test(dateOf(entry))) ? merged.sort(byDate) : merged;
  }
  const merged = { ...other };
  for (const key of new Set([...Object.keys(was ?? {}), ...Object.keys(is ?? {})])) {
    if (key === "pins") continue;
    merged[key] = carriedOver(was?.[key], is?.[key], other[key]);
    if (merged[key] === undefined) delete merged[key];
  }
  return merged;
}

function operationOf([opId, { content, description, due }]) {
  const [activity, date] = splitOpId(opId);
  return { opId, kind: "create-task", activity, date, payload: { content, description, due_string: due } };
}

/** The base's operations a change may alter: the task is the plan's own, still open and exactly as the plan left it, or not made yet. */
export function changeableOperations({ operations, expected }, openTasks) {
  const open = byId(openTasks);
  const parents = parentsOf(open.values());
  const alterable = (entry) => !entry || (entry.owned && open.has(entry.taskId) && untouched(open.get(entry.taskId), entry, parents));
  return new Set(operations.map((operation) => operation.opId).filter((opId) => alterable(expected[opId])));
}

/**
 * What Todoist says of the plan's gym, for a change that moves gym off a
 * competition (applyWeeklyPlanChanges), as days: `movable`, whose task the plan
 * may still change; `gone`, whose session isn't there any more, as the user
 * moved or removed it or its day has passed without it; and `taken`, that have
 * other gym from today on.
 *
 * @param closed what became of the plan's tasks that aren't open (closedTaskState)
 */
export function gymInTodoist({ expected }, { canChange, openTasks, closed, today }) {
  const open = new Map(openTasks.map((task) => [String(task.id), task]));
  const gym = Object.entries(expected)
    .filter(([opId, entry]) => splitOpId(opId)[0] === "gym" && entry?.taskId)
    .map(([opId, { taskId }]) => ({ date: splitOpId(opId)[1], taskId, canMove: canChange.has(opId) }));
  const isGone = ({ date, taskId }) => (open.has(taskId) ? dueDate(open.get(taskId)) !== date || date < today : closed.get(taskId) === "gone");
  const mine = new Set(gym.filter(({ canMove }) => canMove).map(({ taskId }) => taskId));
  const others = openTasks.filter((task) => isTheirs(task) && classifyExistingTask(task.content) === "gym" && !mine.has(String(task.id)));
  return {
    movable: gym.filter(({ canMove }) => canMove).map(({ date }) => date),
    gone: gym.filter(isGone).map(({ date }) => date),
    taken: others.map(dueDate).filter((date) => date >= today),
  };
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
 * @param moves the sessions that go to another day, as `{ from, to, needs }`
 *   operation ids; one with `needs` only makes room for that move, or goes
 *   along with it (`along`), as mobility does with the gym
 * @param tied by operation id, the one without which this one leaves its day: it
 *   stays where that has to stay
 * @param dropped tasks of a day that has passed which nothing needs any more
 * @param today nothing before this local date is added, changed or removed,
 *   except that a session missed before it may be moved, and a dropped one
 * @returns `{ changes, kept, leftAlone, covered, gone }`; `covered` names the
 *   operations another task for the same activity stands in for that day,
 *   also when `leftAlone` lists that task for another reason; `gone` the plan's
 *   tasks the user removed that the wanted week doesn't have, or has afresh
 */
export function planReconciliation({ expected, target, openTasks, closed = new Map(), named = new Set(), moves = [], tied = new Map(), dropped = [], today }) {
  const open = byId(openTasks);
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
  // Why one of the plan's tasks has to stay as it is; null when a change may alter it, or when it is gone.
  const heldBack = (before) => {
    if (!before.owned) return notOwnedReason(before);
    if (open.has(before.taskId)) return untouched(open.get(before.taskId), before, parents) ? null : "edited";
    const state = closed.get(before.taskId) ?? "unknown";
    return state === "gone" ? null : state === "done" ? "done" : "unchecked";
  };

  // A session the change moves is its own task on its new day. When it can't
  // go, because it is done, the user's, or its new day isn't free, it stays,
  // and so does the one that would have made room for it. One that was never
  // made, or is gone, is simply added on its new day.
  const operationAt = new Map(target.map((operation) => [operation.opId, operation]));
  const moving = new Map();
  const added = new Set();
  for (const move of moves) {
    const before = expected[move.from];
    const reason = before ? heldBack(before) : null;
    const task = before ? open.get(before.taskId) : null;
    if (reason) note({ opId: move.from, date: splitOpId(move.from)[1], title: before.content }, reason, task);
    else if (task) moving.set(move.to, { ...move, task });
    // What only goes along isn't made again once the user removed it.
    else if (!before || !move.along) added.add(move.to);
  }
  // One that would only go along to a day that has a task like it doesn't move: its own day keeps it if it still wants one, and loses it otherwise.
  const staying = new Set();
  // The plan's own grocery lists don't stand in each other's way: one more only holds what the others don't.
  const lists = new Set(Object.entries(expected).filter(([opId]) => splitOpId(opId)[0] === "shopping").map(([, before]) => before.taskId));
  for (let checked = false; !checked; ) {
    checked = true;
    const leaving = new Set([...moving.values()].map((move) => String(move.task.id)));
    for (const [to, move] of moving) {
      const roomless = move.needs && !moving.has(move.needs) && !added.has(move.needs);
      const operation = operationAt.get(to);
      const there = roomless ? null : standingOn(operation, open, { leaving: operation.activity === "shopping" ? lists : leaving });
      if (!roomless && !there) continue;
      if (there && !there.unreadable && move.along) staying.add(move.from);
      else if (there) note({ opId: move.from }, there.unreadable ? "unreadable" : "occupied", move.task);
      moving.delete(to);
      checked = false;
      break;
    }
  }
  for (const move of moves) if (move.along && !moving.has(move.needs) && !added.has(move.needs)) added.delete(move.to);
  for (const [to, move] of moving) {
    changes.push({ ...update(operationAt.get(to), move.task.id, move.task, move.from), ...(today && dueDate(move.task) < today ? { overdue: true } : {}) });
  }

  const actual = moves.filter((move) => !staying.has(move.from));
  const arrivals = new Set(actual.map((move) => move.to));
  const left = new Set([...moving.values()].map((move) => move.from));
  for (const operation of [...target].sort(byDate)) {
    if (today && operation.date < today) continue;
    if (arrivals.has(operation.opId)) {
      if (added.has(operation.opId)) missing.push(operation);
      continue;
    }
    // A day whose session goes elsewhere gets a task of its own.
    const before = left.has(operation.opId) ? undefined : expected[operation.opId];
    const task = before ? open.get(before.taskId) : null;
    if (task && fits(task, operation.payload)) {
      kept.push({ opId: operation.opId, taskId: before.taskId, date: operation.date, title: task.content, ...(before.owned ? {} : ownerOf(before)) });
      continue;
    }
    const reason = before ? heldBack(before) : null;
    if (reason) note({ ...operation, title: before.content }, reason, task);
    else if (task) changes.push(update(operation, before.taskId, task));
    // Removed in Todoist: it comes back only when this change is about it.
    else if (before && fits(before, operation.payload) && !named.has(operation.opId)) note({ ...operation, title: before.content }, "removed");
    else missing.push(operation);
  }

  // Tasks the plan made that the wanted week no longer has: replaced or
  // removed, unless they changed since, which leaves them to the user.
  const obsolete = [];
  const departures = new Set(actual.map((move) => move.from));
  for (const [opId, before] of Object.entries(expected)) {
    const [activity, date] = splitOpId(opId);
    if (targetIds.has(opId) || departures.has(opId) || (today && date < today && !dropped.includes(opId))) continue;
    const task = open.get(before.taskId);
    if (!task) continue;
    const reason = heldBack(before);
    const leaver = expected[tied.get(opId)];
    if (reason) note({ opId, date, title: task.content }, reason, task);
    else if (!leaver || !heldBack(leaver)) obsolete.push({ opId, activity, date, taskId: before.taskId, task });
  }

  const claimed = new Set([...changes.map((change) => change.taskId), ...obsolete.map((entry) => entry.taskId)]);
  const leaving = new Set([...moving.values()].map((move) => String(move.task.id)));
  const covered = [];
  for (const operation of missing) {
    // The same title on the same day is this task already; the same title on
    // another day (last week's session) is a different one. A task for the
    // same activity on that day, made by the user or by an earlier change,
    // covers it too: one per activity and day.
    const there = standingOn(operation, open, { leaving: operation.activity === "shopping" ? lists : leaving, claimed });
    if (there?.same) {
      claimed.add(String(there.same.id));
      kept.push({ opId: operation.opId, taskId: String(there.same.id), date: operation.date, title: operation.payload.content, owned: false });
      continue;
    }
    if (there?.unreadable) {
      note(operation, "unreadable");
      continue;
    }
    if (there) {
      covered.push(operation.opId);
      note({ ...operation, title: there.covering.content }, "covered", there.covering);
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
    changes.push({ action: "delete", opId: entry.opId, activity: entry.activity, date: entry.date, taskId: entry.taskId, before: taskState(entry.task), ...(dropped.includes(entry.opId) ? { overdue: true } : {}) });
  }

  const ordered = changes
    .sort((a, b) => ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action) || a.date.localeCompare(b.date) || a.opId.localeCompare(b.opId))
    .map((change, index) => ({ id: `c${index + 1}`, ...change, ...sameDayOf(change, open) }));
  const removed = new Set(leftAlone.filter((entry) => entry.reason === "removed").map((entry) => entry.opId));
  const gone = Object.entries(expected)
    .filter(([opId, { taskId }]) => !open.has(taskId) && closed.get(taskId) === "gone" && !removed.has(opId) && (departures.has(opId) || !today || splitOpId(opId)[1] >= today))
    .map(([opId]) => opId);
  return { changes: ordered, kept: kept.sort(byDate), leftAlone: leftAlone.sort(byDate), covered, gone };
}

/**
 * What already stands where a task would go: the `same` task, another one
 * `covering` the activity that day, or `unreadable` when part of the list
 * can't rule out either; null when the day is free. A task in `leaving`
 * doesn't stand in the way, and one that is `claimed` covers only its own
 * operation. What others have to do that day never does.
 */
function standingOn(operation, open, { leaving = new Set(), claimed = new Set() }) {
  const others = without(open, leaving);
  const duplicate = findTodoistDuplicates(operation.payload, possibleTwins(operation, others));
  const same = duplicate.matches.find((match) => String(match.dueDate ?? "").slice(0, 10) === operation.date || match.recurring);
  if (same) return { same };
  if (duplicate.unreadableEntries > 0) return { unreadable: true };
  const covering = sameActivityOn(operation, without(others, claimed))[0];
  return covering ? { covering } : null;
}

/**
 * For a change in place, the other tasks for the same activity its day
 * already has (`sameDay`): one that turns up there after the proposal makes
 * it stale, as it would double the session. An add or a move only ever goes
 * to a day without one, so any found there later is new; only a small extra
 * grocery list may go next to one.
 */
function sameDayOf(change, open) {
  if (change.action === "delete") return {};
  const sameDay = sameActivityOn(change, open).map((task) => String(task.id)).sort();
  if (change.action === "update" && change.before.due === change.date) return { sameDay };
  return change.activity === "shopping" && sameDay.length > 0 ? { sameDay } : {};
}

/** The user's open tasks for the change's activity on its day, other than the task it changes. */
function sameActivityOn(change, open) {
  return [...open.values()].filter((task) => isTheirs(task) && dueDate(task) === change.date && classifyExistingTask(task.content) === change.activity && String(task.id) !== change.taskId);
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
 * or lesson, a move's new day, "gym on Tuesday and Thursday", "add gym on Friday".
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
  for (const session of changes?.add ?? []) if (session?.activity) add(session.activity, session);
  return named;
}

/** A stored proposal: what changes, from what, and what stays. `targetPlan` is the week a later change starts from. */
export function createReconciliationRecord(document, { base, summary, usualStays = {}, targetInputs, targetPlan, targetOperations, planned, now }) {
  const ids = (document.reconciliations ?? []).length + 1;
  const record = {
    id: `r${ids}`,
    status: "proposed",
    createdAt: toIso(now),
    base: { version: document.apply.version, reconciliation: base.from },
    summary,
    ...(Object.keys(usualStays).length > 0 ? { usualStays } : {}),
    targetInputs,
    ...(targetPlan ? { targetPlan } : {}),
    targetOperations: targetOperations.map(({ opId, activity, date, payload }) => ({ opId, activity, date, ...taskState(payload) })),
    changes: planned.changes,
    kept: planned.kept,
    ...(planned.gone?.length > 0 ? { gone: planned.gone } : {}),
    leftAlone: planned.leftAlone,
    ...(planned.covered?.length > 0 ? { covered: planned.covered } : {}),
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
 * The approval prompt for a proposal, in the language of now: what is added,
 * changed and removed, what stays as it is and why, the expected effect and
 * the risk.
 */
export function formatReconciliationProposal(document, record) {
  const week = formatWeekLabel(document.weekStart);
  const line = (date, text) => `• ${capital(shortWeekday(date))} ${dayText(date, { withYear: false })} — ${text}`;
  const lines = [record.changes.length === 0 ? t`Weekly plan · ${week}: nothing to change in Todoist` : t`Weekly plan · ${week}: changes for your approval`];
  if (record.summary.length > 0) lines.push(t`Your change: ${inWords(record.summary)}`);
  const cutOff = (document.reconciliations ?? []).find((entry) => entry.id === record.base.reconciliation && entry.interrupted);
  if (cutOff) lines.push(t`Your earlier change was cut off, so what is left of it is included: ${inWords(cutOff.summary)}`);
  if (record.usualStays) lines.push(usualStaysLine(record.usualStays));
  const of = (action) => record.changes.filter((change) => change.action === action);
  if (of("create").length > 0) lines.push("", t`Add:`, ...of("create").map((change) => line(change.date, withGist(change.payload.content, change.payload.description))));
  if (of("update").length > 0) {
    lines.push(
      "",
      t`Change:`,
      ...of("update").map(({ date, before, after }) => {
        const fields = [after.content !== before.content ? t`title` : null, after.description !== before.description ? t`details` : null, after.due !== before.due ? t`date, from ${shortWeekday(before.due)}` : null].filter(Boolean);
        const title = after.content === before.content ? before.content : `${before.content} → ${after.content}`;
        const text = `${title} (${fields.join(", ")})`;
        if (after.description === before.description) return line(date, text);
        const gone = lineGone(before.description, after.description);
        const details = gist(after.description);
        return line(date, gone ? t`${text}, without “${gone}”` : details ? t`${text}, now ${details}` : text);
      }),
    );
  }
  if (of("delete").length > 0) lines.push("", t`Remove:`, ...of("delete").map((change) => line(change.date, change.before.content)));
  if (record.leftAlone.length > 0) {
    lines.push("", t`Left as they are:`, ...record.leftAlone.map((entry) => line(entry.date, `${entry.title}: ${retell(LEFT_ALONE[entry.reason])}`)));
  }
  if (record.kept.length > 0) lines.push("", record.kept.length === 1 ? t`Unchanged: ${record.kept.length} task already fits.` : t`Unchanged: ${record.kept.length} tasks already fit.`);
  if (record.changes.length === 0) return lines.join("\n");
  lines.push(
    "",
    `${t`Agent`}: Personal`,
    t`Action: ${describeCounts(record.changes)} in Todoist for the weekly plan of ${week}`,
    t`Expected effect: those tasks match your change; nothing else in Todoist changes.`,
    riskText({ changed: of("update").length, removed: of("delete").length }),
    t`Reply Approve to make exactly these changes, or No to leave the tasks as they are.`,
  );
  return lines.join("\n");
}

/** What a stored change says it does, for the user. */
const inWords = (summary) => summary.map(retell).join(" · ");

function riskText({ changed, removed }) {
  if (changed === 0 && removed === 0) return t`Risk: only new tasks are added; nothing already in Todoist changes.`;
  if (removed === 0) return t`Risk: changed tasks get the new title, details or date.`;
  const deleted = removed === 1 ? t`the removed task is deleted` : t`removed tasks are deleted`;
  return changed === 0 ? t`Risk: ${deleted}.` : t`Risk: changed tasks get the new title, details or date, and ${deleted}.`;
}

/**
 * The line of a task's details that says what it is now ("Session · 45 min",
 * "Helkropp A – ben, press, drag och bål · cirka 50 minuter"), so an approval
 * names the new content without pasting whole session plans into Telegram.
 */
function gist(description) {
  return short(linesOf(description).find((text) => text.includes(" · ")));
}

/** The one line a task's details lose, when that is all that changes in them. */
function lineGone(before, after) {
  const [was, is] = [linesOf(before), linesOf(after)];
  const gone = was.filter((line) => !is.includes(line));
  return gone.length === 1 && is.every((line) => was.includes(line)) ? short(gone[0]) : null;
}

const linesOf = (description) => String(description ?? "").split("\n").map((text) => text.trim());
const short = (line) => (line ? (line.length > 80 ? `${line.slice(0, 77)}…` : line) : null);

function withGist(content, description) {
  const details = gist(description);
  return details ? `${content}: ${details}` : content;
}

const LEFT_ALONE = Object.freeze({
  edited: t`changed in Todoist since the plan made it`,
  done: t`already completed`,
  removed: t`removed from Todoist, so not added back`,
  unchecked: t`no longer open, and I couldn't check why`,
  covered: t`that day already has this activity in Todoist`,
  occupied: t`its new day already has this activity in Todoist, so it isn't moved`,
  yours: t`the plan didn't make it, so it stays as it is`,
  unconfirmed: t`I couldn't confirm the plan made it, so it stays as it is`,
  unreadable: t`part of the Todoist list couldn't be read, so I can't rule out a duplicate`,
});

function describeCounts(changes) {
  const count = (action) => changes.filter((change) => change.action === action).length;
  const [added, changed, removed] = ["create", "update", "delete"].map(count);
  const parts = [
    added === 1 ? t`add ${added} task` : added > 1 ? t`add ${added} tasks` : null,
    changed > 0 ? t`change ${changed}` : null,
    removed > 0 ? t`remove ${removed}` : null,
  ].filter(Boolean);
  return capital(parts.join(", "));
}

/**
 * Carries out a stored proposal after the user's explicit approval. Any reply
 * that isn't one changes nothing. A proposal that is stale (Todoist changed
 * since), superseded or already done is refused or reported, never redone.
 *
 * @param language the one the user reads, for `telegramText`; what the plan keeps is in English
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
  language = "en",
}) {
  if (!readYes(replyText, YES_TO.change)) {
    return { status: "not_approved", record: null, telegramText: null };
  }
  const forUser = (work) => inLanguage(language, work);
  return store.withPlanLock(
    planId,
    async () => {
      let document = store.readPlan(planId);
      const records = document.reconciliations ?? [];
      let record = records.find((entry) => entry.id === proposalId);
      if (!record) throw new Error(`Weekly plan ${planId} has no proposal ${proposalId}.`);
      if (["applied", "applied_with_errors", "failed"].includes(record.status)) {
        return {
          status: record.status,
          record,
          telegramText: forUser(() => {
            const head = record.interrupted ? t`That approval was interrupted, and the newer comparison took its place, so nothing more was changed.` : t`Those changes were already made.`;
            return `${head}\n\n${formatReconciliationSummary(document, record)}`;
          }),
        };
      }
      if (record.status !== "proposed" && record.status !== "applying") {
        return {
          status: record.status,
          record,
          telegramText: forUser(() => `${t`That proposal for ${formatWeekLabel(document.weekStart)} is no longer open (${CLOSED[record.status]?.() ?? record.status}), so nothing was changed.`} ${askAgain()}`),
        };
      }
      if (digestChanges(record.changes) !== record.digest) {
        throw new Error(`Proposal ${proposalId} of ${planId} changed after it was shown; nothing was changed.`);
      }
      const unsupported = [...new Set(record.changes.map((change) => ACTION_METHODS[change.action]))].filter((method) => typeof todoist[method] !== "function");
      if (unsupported.length > 0) {
        return { status: record.status, record, telegramText: forUser(() => t`Todoist can't make all of these changes from here (${unsupported.join(", ")} is missing), so nothing was changed.`) };
      }
      const base = reconciliationBase(document);
      const readOpen = async () => {
        const { tasks, error } = await readOpenTasksWithRetry(todoist, { ...(sleep ? { sleep } : {}), ...(retryDelaysMs ? { retryDelaysMs } : {}) });
        return error ? { error } : { open: byId(withPlansOwn(tasks, base)) };
      };
      let { open, error } = await readOpen();
      if (error) {
        return { status: record.status, record, telegramText: forUser(() => t`I couldn't read Todoist just now, so nothing was changed: ${retell(shorten(error.message))}`) };
      }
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
            telegramText: forUser(() => [t`This can't be done as I proposed it any more, so nothing was changed:`, ...stale.map((reason) => `• ${retell(reason)}`), "", askAgain()].join("\n")),
          };
        }
        save({ ...record, status: "applying", approvedAt: toIso(now()) });
      }

      for (const change of [...record.changes].sort((a, b) => ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action))) {
        const previous = record.outcomes[change.id];
        if (previous && previous.status !== "in_progress") continue;
        // A change that was cut off may have reached Todoist: look before doing anything again.
        if (previous?.status === "in_progress") {
          const reread = await readOpen();
          if (reread.error) {
            save({ ...record, outcomes: { ...record.outcomes, [change.id]: { status: "failed", error: t`Couldn't check whether it was already made: ${shorten(reread.error.message)}` } } });
            continue;
          }
          open = reread.open;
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
            save({ ...record, outcomes: { ...record.outcomes, [change.id]: { status: "failed", error: t`Not made: ${reasons[0]}` } } });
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
      return { status, record, telegramText: forUser(() => formatReconciliationSummary(document, record)) };
    },
    { waitMs: lockWaitMs },
  );
}

const askAgain = () => t`Ask me again and I'll compare the tasks afresh.`;
/** What became of a proposal that can't be approved any more. */
const CLOSED = Object.freeze({ superseded: () => t`a newer one took its place`, stale: () => t`Todoist had changed`, declined: () => t`you said no to it` });

/**
 * Closes a proposal the user turned down, or what is left of an approved one
 * that was cut off, so it no longer waits. Nothing in Todoist changes, and
 * what they turned down comes back only in a new proposal.
 *
 * @param language the one the user reads, for `telegramText`
 * @returns `{ status, telegramText }`
 */
export async function declineReconciliation({ store, planId, proposalId, now = () => new Date(), lockWaitMs = 0, language = "en" }) {
  const of = (document) => (document.reconciliations ?? []).find((entry) => entry.id === proposalId);
  let was;
  const document = await store.mutatePlan(
    planId,
    async (current) => {
      was = of(current);
      if (!was) throw new Error(`Weekly plan ${planId} has no proposal ${proposalId}.`);
      if (was.status === "applying") return closeInterruptedReconciliations(current, now(), { declined: was.id });
      if (was.status !== "proposed") return null;
      const at = toIso(now());
      return {
        ...current,
        updatedAt: at,
        reconciliations: current.reconciliations.map((entry) => (entry === was ? { ...entry, status: "declined", finishedAt: at } : entry)),
        history: [...current.history, { at, event: "reconciliation-declined", reconciliation: was.id }],
      };
    },
    { waitMs: lockWaitMs },
  );
  return inLanguage(language, () => describeDeclined(document, was, of(document)));
}

/** @param was the proposal as it was when the user said no, `record` as it is now */
function describeDeclined(document, was, record) {
  const { changes, outcomes } = record;
  const line = (change) => `• ${capital(shortWeekday(change.date))} ${change.action === "create" ? change.payload.content : change.before.content}`;
  if (was.status === "proposed") return { status: "declined", telegramText: t`OK, the tasks stay as they are.` };
  const made = changes.filter((change) => outcomes[change.id]?.status === "done");
  if (was.status !== "applying") return { status: was.status, telegramText: made.length > 0 ? `${t`Those changes were already made.`}\n\n${formatReconciliationSummary(document, record)}` : t`OK, nothing was changed.` };
  const unsure = changes.filter((change) => was.outcomes[change.id]?.status === "in_progress");
  const did = { create: t`added`, update: t`changed`, delete: t`removed` };
  return {
    status: "declined",
    telegramText: [
      t`OK, the rest stays as it is.`,
      ...(made.length > 0 ? ["", t`Already made:`, ...made.map((change) => `${line(change)}: ${did[change.action]}`)] : []),
      ...(unsure.length > 0 ? ["", t`Cut off before Todoist answered, so please check:`, ...unsure.map(line)] : []),
    ].join("\n"),
  };
}

/**
 * The changes to applied plans that still need the user: proposed and not
 * answered (`waiting`), or approved and cut off before everything was made
 * (`cut_off`; `running` while it is being made). A change that can't be made
 * any more, because a day it touches has passed, needs nothing.
 *
 * @param today the local date
 * @param isBusy whether a plan is being changed right now (createWeeklyPlanStore)
 * @returns `{ document, record, state }` for each
 */
export function openReconciliations(documents, { today: todayDate, isBusy = () => false }) {
  const open = [];
  for (const document of documents.filter(isReconcilable)) {
    for (const record of document.reconciliations ?? []) {
      const left = record.changes.filter((change) => !["done", "failed"].includes(record.outcomes?.[change.id]?.status));
      const possible = left.filter((change) => !passedDay(change, todayDate));
      if (record.status === "proposed" && possible.length === left.length) open.push({ document, record, state: "waiting" });
      if (record.status === "applying" && possible.length > 0) open.push({ document, record, state: isBusy(document.planId) ? "running" : "cut_off" });
    }
  }
  return open;
}

/** An open change (openReconciliations) for the user: what it is, how it stands, and what they can answer (null when there is nothing to). */
export function describeOpenReconciliation({ document, record, state }, { timezone = WEEKLY_PLAN_TIMEZONE } = {}) {
  const change = t`A change to the weekly plan for ${formatWeekLabel(document.weekStart)}`;
  if (state === "running") return { summary: change, detail: "It is being made right now.", action: null };
  const summary = `${change}: ${record.summary.length > 0 ? inWords(record.summary) : describeCounts(record.changes)}`;
  const when = (iso) => formatLocalDateTime(iso, timezone);
  if (state === "waiting") {
    return { summary, detail: t`It has waited for your approval since ${when(record.createdAt)}.`, action: t`Reply Approve to make it, or No to leave the tasks as they are.` };
  }
  const done = record.changes.filter((entry) => record.outcomes?.[entry.id]?.status === "done").length;
  const all = record.changes.length;
  return {
    summary,
    detail: all === 1 ? t`You approved it at ${when(record.approvedAt)}, and it was cut off with ${done} of ${all} task done.` : t`You approved it at ${when(record.approvedAt)}, and it was cut off with ${done} of ${all} tasks done.`,
    action: t`Reply Approve to make the rest, or No to leave it.`,
  };
}

/** The day that rules a change out by now: its own, or the one it moves from, unless that had passed when it was proposed. */
function passedDay(change, todayDate) {
  const days = change.overdue ? (change.action === "delete" ? [] : [change.date]) : [change.date, change.before?.due];
  return days.filter((date) => date && todayDate && date < todayDate).sort()[0] ?? null;
}

/**
 * Why a proposal no longer matches Todoist; empty when it still does.
 *
 * @param changes the changes to check, all by default; the rest of the
 *   proposal says which tasks are its own
 */
export function staleReasons(record, open, todayDate, changes = record.changes) {
  const parents = parentsOf(open.values());
  // Tasks the proposal itself changes, keeps or has made: no news on the day it has them, only where the user put them since.
  const own = new Set(
    [
      ...record.changes.flatMap((change) => [[change.taskId, change.before?.due], [change.taskId ?? record.outcomes?.[change.id]?.taskId, change.date]]),
      ...(record.kept ?? []).map((entry) => [entry.taskId, entry.date]),
    ].map(([taskId, date]) => `${taskId}:${date}`),
  );
  const reasons = [];
  for (const change of changes) {
    const day = shortWeekday(change.date);
    const passed = passedDay(change, todayDate);
    if (passed) {
      reasons.push(t`${shortWeekday(passed)}: that day has passed.`);
      continue;
    }
    if (change.action === "create") {
      const duplicate = findTodoistDuplicates(change.payload, possibleTwins(change, without(open, new Set(change.sameDay))));
      const same = duplicate.matches.find((match) => String(match.dueDate ?? "").slice(0, 10) === change.date || match.recurring);
      const covering = newcomerOn(change, open, own);
      if (same || covering) reasons.push(t`${day}: ${(covering ?? same).content} is in Todoist now.`);
      else if (duplicate.unreadableEntries > 0) reasons.push(t`Part of the Todoist task list couldn't be read, so a duplicate couldn't be ruled out.`);
      continue;
    }
    const task = open.get(change.taskId);
    if (!task) reasons.push(t`${shortWeekday(change.before.due)}: ${change.before.content} is no longer open.`);
    else if (!untouched(task, change.before, parents)) reasons.push(t`${shortWeekday(change.before.due)}: ${change.before.content} was changed.`);
    else if (change.action === "update") {
      const covering = newcomerOn(change, open, own);
      if (covering) reasons.push(t`${day}: ${covering.content} is in Todoist now.`);
    }
  }
  return reasons;
}

/**
 * A task for the change's activity that turned up on its day after the
 * proposal: not one the proposal has there itself, nor, for a change in
 * place, one that day already had then. A change in place proposed before
 * that was recorded can't tell, so it is judged as it was then.
 */
function newcomerOn(change, open, own) {
  const inPlace = change.action === "update" && change.before.due === change.date;
  if (inPlace && !Array.isArray(change.sameDay)) return null;
  const known = new Set(change.sameDay ?? []);
  return sameActivityOn(change, open).find((task) => !own.has(`${task.id}:${change.date}`) && !known.has(String(task.id))) ?? null;
}

/**
 * Whether a change that was cut off reached Todoist: its outcome if it is
 * settled, null if it should still be made. An add found by its title and day
 * is `recovered`, which never makes the task the plan's own. A task that is
 * gone was removed; one the user completed instead is not reported as removed.
 */
async function alreadyDone(change, open, todoist) {
  if (change.action === "create") {
    const match = findTodoistDuplicates(change.payload, possibleTwins(change, without(open, new Set(change.sameDay)))).matches.find((task) => String(task.dueDate ?? "").slice(0, 10) === change.date);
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
    error: state === "done" ? t`Not made: ${change.before.content} was completed in Todoist.` : t`Couldn't check whether ${change.before.content} was already removed.`,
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
  const before = reconciliationBaseBefore(document, record);
  const expected = expectedAfter(record, before.expected);
  // What a run that was cut off hadn't finished is still wanted (reconciliationBase); what failed was reported, so the week is what it is.
  if (!record.targetPlan || !before.plan || record.interrupted) return { ...record, status, finishedAt: at, expected };
  const targetPlan = planAsLeft(record, before, expected);
  return { ...record, status, finishedAt: at, expected, targetPlan, targetInputs: inputsAsLeft(record, before, targetPlan) };
}

/**
 * The week a finished run leaves, for the next change to start from: what the
 * change wanted, and where a task didn't get there (its change failed, or it
 * was the user's to keep) what the plan had before, or nothing.
 */
function planAsLeft({ targetPlan, targetOperations }, before, expected) {
  const wanted = new Map(targetOperations.map((operation) => [operation.opId, operation]));
  const leftWith = (opId, now, earlier) => {
    const task = expected[opId];
    // One that never became a task is planned as it was; one that is gone, or never came, isn't.
    if (!task) return now && earlier && !before.expected[opId] ? now : null;
    return now && (!earlier || !wanted.has(opId) || fits(task, wanted.get(opId))) ? now : earlier;
  };
  const merge = (now, earlier, opIdOf) => {
    const [is, was] = [now, earlier].map((entries) => new Map(entries.map((entry) => [opIdOf(entry), entry])));
    const entries = [...new Set([...is.keys(), ...was.keys()])].map((opId) => leftWith(opId, is.get(opId), was.get(opId)));
    return entries.filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  };
  const withTask = (day) => (GOLF_ROLES_WITH_TASKS.includes(day.role) ? day : null);
  const golfDay = (day) => {
    const earlier = before.plan.golf.days.find((entry) => entry.date === day.date);
    return leftWith(`golf:${day.date}`, withTask(day), withTask(earlier)) ?? (withTask(day) ? { date: day.date, role: "rest" } : day);
  };
  return {
    ...targetPlan,
    placements: merge(targetPlan.placements, before.plan.placements, (entry) => `${entry.activity}:${entry.date}`),
    ...(targetPlan.golf ? { golf: { ...targetPlan.golf, days: targetPlan.golf.days.map(golfDay) } } : {}),
    food: { ...targetPlan.food, prep: merge(targetPlan.food.prep, before.plan.food.prep, (entry) => `mealPrep:${entry.date}`) },
    shopping: { lists: merge(targetPlan.shopping.lists, groceryLists(before.plan, before.inputs), (list) => list.opId) },
  };
}

/**
 * The inputs behind that week. Where golf didn't get to what the change wanted,
 * the day's practice or rest is chosen as it was before, so a move that
 * couldn't be made doesn't bring a session of its own later. What the user
 * said about their week, such as a round or a day off, holds.
 */
function inputsAsLeft({ targetInputs, targetPlan }, before, left) {
  if (!left.golf || !targetInputs.golf || !before.inputs?.golf) return targetInputs;
  const missed = new Set(left.golf.days.filter((day, index) => day !== targetPlan.golf.days[index]).map(dateOf));
  if (missed.size === 0) return targetInputs;
  const golf = { ...targetInputs.golf };
  for (const key of ["restDays", "practiceDays", "pins"]) {
    const [is, was] = [targetInputs.golf[key] ?? [], before.inputs.golf[key] ?? []];
    const entries = [...is.filter((entry) => !missed.has(dateOf(entry))), ...was.filter((entry) => missed.has(dateOf(entry)))].sort(byDate);
    if (entries.length > 0 || is.length > 0) golf[key] = entries;
  }
  return { ...targetInputs, golf };
}

/**
 * Ends a run that was cut off (`applying`) before a new change is compared.
 * What it did stays; what it hadn't finished is recorded as not made, and the
 * new comparison starts from there, so that part comes back only in a new
 * proposal the user approves, never resumed on top of later changes. A change
 * that was cut off mid-way stays unconfirmed: the new comparison sees Todoist
 * as it is, and leaves alone what it can't account for.
 *
 * @param declined the one run to end because the user said no to what is left, so the next change doesn't bring it along
 */
export function closeInterruptedReconciliations(document, now, { declined = null } = {}) {
  const at = toIso(now);
  let next = document;
  for (const record of document.reconciliations ?? []) {
    if (record.status !== "applying" || (declined && record.id !== declined)) continue;
    const outcomes = { ...record.outcomes };
    for (const change of record.changes) {
      if (outcomes[change.id]?.status === "in_progress") outcomes[change.id] = { status: "failed", error: t`Cut off before Todoist answered, so it may or may not have been made.` };
      else if (!outcomes[change.id]) outcomes[change.id] = { status: "failed", error: declined ? t`Not made: you said no to the rest.` : t`Not made: the run was cut off.` };
    }
    const closed = finishRecord(next, { ...record, outcomes, ...(declined ? {} : { interrupted: true }) }, at);
    next = {
      ...next,
      updatedAt: at,
      reconciliations: next.reconciliations.map((entry) => (entry.id === record.id ? closed : entry)),
      history: [...next.history, { at, event: declined ? "reconciliation-declined" : "reconciliation-interrupted", reconciliation: record.id, status: closed.status }],
    };
  }
  return next;
}

/** The expected state a carried-out proposal leaves: its successful changes on top of what it started from. */
function expectedAfter(record, startExpected) {
  const expected = structuredClone(startExpected);
  for (const opId of record.gone ?? []) delete expected[opId];
  for (const entry of record.kept) {
    const target = record.targetOperations.find((operation) => operation.opId === entry.opId);
    if (target) expected[entry.opId] = { taskId: entry.taskId, content: target.content, description: target.description, due: target.due, ...ownerOf(entry) };
  }
  const done = record.changes.filter((change) => record.outcomes[change.id]?.status === "done");
  // Days are cleared first: sessions may have traded places.
  for (const change of done) {
    if (change.action === "delete") delete expected[change.opId];
    if (change.fromOpId) delete expected[change.fromOpId];
  }
  const put = (opId, entry) => {
    // One that should have left this day but couldn't is still the plan's.
    const stayed = expected[opId];
    if (stayed && stayed.taskId !== entry.taskId) expected[freeOpId(opId, (id) => id in expected)] = stayed;
    expected[opId] = entry;
  };
  for (const change of done) {
    const { taskId, recovered } = record.outcomes[change.id];
    if (change.action === "update") put(change.opId, { taskId: change.taskId, ...change.after, owned: true });
    if (change.action === "create" && taskId) put(change.opId, { taskId, ...taskState(change.payload), ...(recovered ? UNCONFIRMED : OWNED) });
  }
  return expected;
}

/** What the plan had when a proposal was made: `{ inputs, plan, expected }`. */
function reconciliationBaseBefore(document, record) {
  const earlier = (document.reconciliations ?? []).find((entry) => entry.id === record.base.reconciliation);
  if (!record.base.reconciliation) return reconciliationBase({ ...document, reconciliations: [] });
  return { inputs: earlier?.targetInputs, plan: earlier?.targetPlan ?? null, expected: structuredClone(earlier?.expected ?? {}) };
}

export function formatReconciliationSummary(document, record) {
  const week = formatWeekLabel(document.weekStart);
  const done = record.changes.filter((change) => record.outcomes[change.id]?.status === "done");
  const failed = record.changes.filter((change) => record.outcomes[change.id]?.status === "failed");
  const title = record.status === "applied" ? t`Changed the weekly plan's tasks` : record.status === "applied_with_errors" ? t`Changed the weekly plan's tasks, with errors` : t`Couldn't change the weekly plan's tasks`;
  const lines = [`${title} · ${week}`, `${t`Done: ${done.length}`} · ${t`Failed: ${failed.length}`}`];
  for (const change of failed) {
    lines.push(`- ${capital(shortWeekday(change.date))} ${change.action === "create" ? change.payload.content : change.before.content}: ${retell(record.outcomes[change.id].error)}`);
  }
  if (failed.length > 0) lines.push("", t`Failed changes are not retried. Ask me to look again if you want them made.`);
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
 * with it. One that someone else was given is theirs.
 */
function untouched(task, wanted, parents) {
  if (!fits(task, wanted)) return false;
  const due = task.due && typeof task.due === "object" ? task.due : null;
  const timed = Boolean(due?.datetime) || String(due?.date ?? "").length > 10;
  return !(
    isSomeoneElses(task) ||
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

/** Open tasks, with the ones the plan has as its own also where others share the project, until someone else is given one. */
export function withPlansOwn(tasks, { expected }) {
  const made = new Set(Object.values(expected).map(({ taskId }) => taskId));
  return tasks.map((task) => (made.has(String(task?.id)) && !isTheirs(task) && !isSomeoneElses(task) ? { ...task, notTheirs: undefined } : task));
}

/** The ids of tasks that have open subtasks. */
function parentsOf(tasks) {
  return new Set([...tasks].map((task) => task?.parent_id).filter(Boolean).map(String));
}

function dueDate(task) {
  return taskState(task).due;
}

/** The activity and day of an operation id; a second task of that kind on a day has a number after them. */
function splitOpId(opId) {
  return opId.split(":").slice(0, 2);
}

const possibleTwins = ({ payload }, open) => [...open.values()].filter((task) => canComeFrom(payload, task));

function without(open, ids) {
  return ids.size === 0 ? open : new Map([...open].filter(([id]) => !ids.has(id)));
}

function byId(tasks) {
  return new Map(tasks.filter((task) => task && task.id !== undefined).map((task) => [String(task.id), task]));
}

function distance(a, b) {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`));
}

function dateOf(entry) {
  return entry?.date ?? entry;
}

function byDate(a, b) {
  return dateOf(a).localeCompare(dateOf(b)) || String(a.opId ?? "").localeCompare(String(b.opId ?? ""));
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
