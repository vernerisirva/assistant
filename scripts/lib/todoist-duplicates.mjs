/**
 * Duplicate detection for Todoist task creation.
 *
 * Hilla should not silently create a second copy of a task when the same
 * Telegram request arrives twice or a create call is retried. Matching is
 * deliberately strict: the normalized title from the creation plan must match
 * an open task exactly, as comparableTaskTitle defines it. No fuzzy distance,
 * no embeddings, no model judgement, and no punctuation or word stripping,
 * because wrongly blocking a genuinely new task is worse than missing a vague
 * duplicate.
 *
 * A new task carries words ("tomorrow"), while Todoist stores the day and a
 * short text of its own ("22 Dec"). So the plain forms of a due text are read
 * as a day and compared with the day of the task (todoist-due.mjs): without
 * that, a create that was cut off and tried again met its own task and took it
 * for another one. What can't be read is reported as unclear, with the day the
 * task has, never as another day. A task added minutes ago is said to be so,
 * because it is then most likely this very request.
 */
import { dueOn, readDue } from "./todoist-due.mjs";
import { comparableTaskTitle } from "./todoist-format.mjs";
import { DEFAULT_ROUTINE_SKIP_TIMEZONE, localDateInTimeZone } from "./routine-skips.mjs";

/** How long after a task was added the same request is taken for another try of it, in minutes. */
const RECENT_MINUTES = 30;

export const duplicateStatuses = Object.freeze({
  none: "none",
  duplicate: "duplicate",
  uncertain: "uncertain",
  readFailed: "read_failed",
  unchecked: "unchecked",
});

/**
 * @param payload the exact wire payload from buildTodoistCreatePlan
 * @param tasks open tasks as returned by the Todoist API. Deliberately has no
 *   default: an absent list means the read produced nothing, which must fail
 *   closed rather than look like an empty result.
 * @param now when the request is made; without it only the due texts themselves are compared
 */
export function findTodoistDuplicates(payload = {}, tasks, { now, timeZone = DEFAULT_ROUTINE_SKIP_TIMEZONE } = {}) {
  // Anything other than a list means the read did not produce a task list.
  // Coercing it to an empty list would report "no duplicate" on the strength of
  // no evidence, so the caller has to treat it as a failed read instead.
  if (!Array.isArray(tasks)) {
    throw new Error("Todoist duplicate detection needs a list of tasks.");
  }

  const wantedTitle = comparableTaskTitle(payload.content ?? "");
  if (!wantedTitle) return { status: duplicateStatuses.none, matches: [] };

  // An entry that is not a readable task means part of the list could not be
  // examined, so the check cannot claim that no duplicate exists there.
  const usable = tasks.filter((task) => task && typeof task === "object" && typeof task.content === "string");
  const unreadableEntries = tasks.length - usable.length;

  const candidates = usable
    .filter((task) => isOpenTask(task))
    .filter((task) => comparableTaskTitle(task.content) === wantedTitle);

  if (candidates.length === 0) {
    return unreadableEntries > 0
      ? { status: duplicateStatuses.uncertain, matches: [], unreadableEntries }
      : { status: duplicateStatuses.none, matches: [], unreadableEntries: 0 };
  }

  const matches = candidates.map((task) => describeMatch(task, payload, { now, timeZone }));
  const status = matches.every((match) => match.dueComparison === "same")
    ? duplicateStatuses.duplicate
    : duplicateStatuses.uncertain;

  return { status, matches, unreadableEntries };
}

const uncertaintyReasons = Object.freeze({
  due_text_differs: "its due date differs",
  due_unclear: "it can't be told here whether it is due on the day asked for",
  request_due_missing: "the existing task has a due date and this request does not",
  existing_due_missing: "this request has a due date and the existing task does not",
  deadline_unsupported: "this request carries a deadline, which cannot be compared",
  recurring_existing: "the existing task recurs, so the timing may not overlap",
});

export function describeDuplicateOutcome({ status, matches = [], unreadableEntries = 0 }) {
  const recent = matches.find(({ addedMinutesAgo }) => addedMinutesAgo !== undefined);
  const ago = recent && (recent.addedMinutesAgo < 1 ? "just now" : `${recent.addedMinutesAgo} ${recent.addedMinutesAgo === 1 ? "minute" : "minutes"} ago`);
  if (status === duplicateStatuses.duplicate) {
    if (recent) return `This task is on the list already, added ${ago}, most likely by an earlier try of this request, so nothing was created now. Tell the user it's there; don't ask about a second one.`;
    return matches.length === 1
      ? "A matching Todoist task already exists, so nothing was created."
      : `${matches.length} matching Todoist tasks already exist, so nothing was created.`;
  }

  if (status !== duplicateStatuses.uncertain) return "No matching Todoist task was found.";

  if (matches.length === 0) {
    return `Part of the Todoist task list could not be read (${unreadableEntries} unreadable ${unreadableEntries === 1 ? "entry" : "entries"}), so nothing was created.`;
  }

  const [only] = matches;
  if (matches.length === 1 && only.dueComparison === "due_unclear") {
    const earlier = recent ? ` It was added ${ago}, so an earlier try of this request may have got through.` : "";
    return `A Todoist task with this title already exists, due ${only.dueDate ?? only.dueString}, and it can't be told here whether “${only.askedDue}” is that day, so nothing was created.${earlier} If it is, this is the same task: say that it's on the list. Otherwise ask whether they want another one.`;
  }

  const causes = [...new Set(matches.map((match) => uncertaintyReasons[match.dueComparison]).filter(Boolean))];
  const because = causes.length > 0 ? causes.join(", and ") : "the comparison is not conclusive";

  return `A Todoist task with this title already exists but ${because}, so nothing was created. Confirm whether you want another one.`;
}

/**
 * A finished task must never block a new one. The observed API returns
 * `checked`, while other Todoist endpoints and versions report `is_completed`
 * or `completed_at`, so all of them are honoured rather than assuming one.
 */
export function isOpenTask(task) {
  if (task.checked === true || task.is_completed === true || task.is_deleted === true) return false;
  return !task.completed_at;
}

function describeMatch(task, payload, { now, timeZone }) {
  const existingDue = task.due && typeof task.due === "object" ? task.due : null;
  const minutes = now ? Math.floor((now.getTime() - Date.parse(task.added_at ?? "")) / 60_000) : Number.NaN;
  const dueComparison = compareDue(payload, existingDue, { now, timeZone });

  return {
    id: task.id ?? null,
    content: task.content ?? "",
    dueDate: existingDue?.date ?? null,
    dueString: existingDue?.string ?? null,
    recurring: existingDue?.is_recurring === true,
    projectId: task.project_id ?? null,
    dueComparison,
    ...(dueComparison === "due_unclear" ? { askedDue: payload.due_string } : {}),
    ...(minutes >= 0 && minutes <= RECENT_MINUTES ? { addedMinutesAgo: minutes } : {}),
  };
}

/**
 * Returns "same" only when the request and the existing task plainly agree:
 * neither has a due date, or both have the same due text, day or time. A
 * recurring task counts as the same request only when the text matches, so it
 * never silently blocks a one-off request with the same title.
 */
function compareDue(payload, existingDue, { now, timeZone }) {
  // A deadline is a separate Todoist concept that the read does not let us
  // compare, so a request carrying one is never treated as plainly matching.
  if (String(payload.deadline_date ?? "").trim()) return "deadline_unsupported";

  const requestedDue = comparableTaskTitle(payload.due_string ?? "");

  if (!requestedDue && !existingDue) return "same";
  if (!requestedDue) return "request_due_missing";
  if (!existingDue) return "existing_due_missing";

  const existingText = comparableTaskTitle(existingDue.string ?? "");
  if (existingText && existingText === requestedDue) return "same";

  if (existingDue.is_recurring === true) return "recurring_existing";
  if (!now) return "due_text_differs";
  const asked = readDue(payload.due_string, localDateInTimeZone(now, timeZone));
  if (!asked || !existingDue.date) return "due_unclear";
  const has = dueOn(existingDue, timeZone);
  return asked.date === has.date && asked.time === has.time ? "same" : "due_text_differs";
}
