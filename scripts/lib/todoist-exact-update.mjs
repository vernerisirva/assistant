import { isOpenTask } from "./todoist-duplicates.mjs";
import { comparableTaskTitle, normalizeTodoistDescription } from "./todoist-format.mjs";
import { detectTodoistNoop } from "./todoist-noop.mjs";

const approvalRequiredActions = new Set([
  "delete",
  "bulk-edit",
  "move",
  "reopen",
  "shared-update",
]);

/** How many close titles a question names at most. */
const MAX_CLOSE_TITLES = 5;

/**
 * The one task a change is for, by id or by its title.
 *
 * A title is a target only when exactly one open task has it
 * (comparableTaskTitle). When none or several do, or when part of the list
 * couldn't be read, nothing is chosen: the result says what to ask, and
 * `matches` names the tasks to choose from. Titles that only come close are
 * listed for that question and never acted on.
 *
 * @param tasks for a title, every open task; for an id, the task itself
 */
export function resolveExactTodoistTask(tasks = [], { taskId, content } = {}) {
  const candidates = Array.isArray(tasks) ? tasks : [];

  if (taskId?.trim()) {
    const matches = candidates.filter((task) => task?.id === taskId);
    return exactResolution(matches, "No Todoist task matched that id.");
  }

  if (content?.trim()) {
    return resolveByTitle(candidates, content);
  }

  return {
    status: "clarification_needed",
    reason: "A Todoist task id or exact task title is required.",
    matches: [],
  };
}

function resolveByTitle(tasks, title) {
  const readable = tasks.filter((task) => task && typeof task === "object" && typeof task.content === "string");
  const open = readable.filter(isOpenTask);
  const wanted = comparableTaskTitle(title);
  const matches = open.filter((task) => comparableTaskTitle(task.content) === wanted);

  if (matches.length > 1) {
    return clarification("More than one open Todoist task has that title. Ask which one is meant, then use its id.", matches);
  }
  if (readable.length < tasks.length) {
    return clarification("Part of the Todoist list couldn't be read, so it isn't certain that exactly one task has that title. Nothing was changed.", matches);
  }
  if (matches.length === 1) return { status: "exact", task: matches[0] };

  const close = closeTitles(open, title);
  return clarification(
    `No open Todoist task has exactly that title.${close.length > 0 ? " Ask whether one of these is meant, then use its id." : ""}`,
    close,
  );
}

/** Open tasks whose title has all the words asked for, or only words that were asked for; the closest first. */
function closeTitles(tasks, title) {
  const words = (text) => new Set(comparableTaskTitle(text).match(/[\p{L}\p{N}]+/gu) ?? []);
  const asked = words(title);
  const within = (a, b) => a.size > 0 && [...a].every((word) => b.has(word));
  return tasks
    .map((task) => ({ task, has: words(task.content) }))
    .filter(({ has }) => within(asked, has) || within(has, asked))
    .sort((a, b) => Math.abs(a.has.size - asked.size) - Math.abs(b.has.size - asked.size))
    .slice(0, MAX_CLOSE_TITLES)
    .map(({ task }) => task);
}

function clarification(reason, tasks) {
  return {
    status: "clarification_needed",
    reason,
    matches: tasks.map(({ id, content, due }) => ({
      id,
      content,
      ...(due?.date ? { due: due.date } : {}),
      ...(due?.is_recurring === true ? { recurring: true } : {}),
    })),
  };
}

/**
 * Formatting-only cleanup for an existing Todoist description. This shares the
 * creation pipeline's normalization so add and update cannot drift apart, and
 * it never changes substantive text.
 */
export function cleanupTodoistDescriptionFormatting(description = "") {
  return normalizeTodoistDescription(description);
}

export function appendExplicitTodoistDetail(description = "", detail = "") {
  const cleanDescription = cleanupTodoistDescriptionFormatting(description);
  const cleanDetail = cleanupTodoistDescriptionFormatting(detail);

  if (!cleanDetail) {
    throw new Error("Explicit detail is required.");
  }

  return cleanDescription ? `${cleanDescription}\n\n${cleanDetail}` : cleanDetail;
}

export function buildExactTodoistUpdatePlan(task, {
  action,
  detail,
  replacementDescription,
  inferredUpdateContent = false,
  sensitiveContent = false,
  affectsOtherPeople = false,
} = {}) {
  if (!task?.id) {
    return clarify("One exact Todoist task is required.");
  }

  if (sensitiveContent) {
    return approvalRequired("Sensitive Todoist update content requires approval.");
  }

  if (affectsOtherPeople) {
    return approvalRequired("Todoist changes affecting other people require approval.");
  }

  if (inferredUpdateContent) {
    return approvalRequired("Inferred Todoist update content requires approval.");
  }

  if (approvalRequiredActions.has(action)) {
    return approvalRequired("Destructive, bulk, shared, or project-wide Todoist changes require approval.");
  }

  switch (action) {
    case "format-description":
      return executeUpdate(task, {
        description: cleanupTodoistDescriptionFormatting(task.description ?? ""),
      }, "Updated the Todoist task formatting. I kept the content the same and only cleaned up the description layout.");
    case "wording-description":
      if (!replacementDescription?.trim()) {
        return clarify("Wording cleanup requires replacement text that preserves meaning.");
      }
      return executeUpdate(task, {
        description: cleanupTodoistDescriptionFormatting(replacementDescription),
      }, "Updated the Todoist task wording. I kept the meaning the same.");
    case "append-detail":
      try {
        return executeUpdate(task, {
          description: appendExplicitTodoistDetail(task.description ?? "", detail),
        }, "Updated the Todoist task with the detail you provided.");
      } catch (error) {
        return clarify(error.message);
      }
    case "comment": {
      const comment = normalizeTodoistDescription(detail ?? "");
      if (!comment) {
        return clarify("A comment needs the text to add.");
      }
      return {
        mode: "execute_then_confirm",
        command: "comment",
        taskId: task.id,
        payload: { content: comment },
        confirmation: "Added your comment to the Todoist task.",
      };
    }
    case "complete":
      return {
        mode: "execute_then_confirm",
        command: "close",
        taskId: task.id,
        payload: null,
        confirmation: "Marked the Todoist task complete.",
      };
    default:
      return clarify("Unsupported exact Todoist update action.");
  }
}

function exactResolution(matches, emptyReason) {
  if (matches.length === 1) {
    return {
      status: "exact",
      task: matches[0],
    };
  }

  if (matches.length === 0) {
    return {
      status: "clarification_needed",
      reason: emptyReason,
      matches: [],
    };
  }

  return {
    status: "clarification_needed",
    reason: "Multiple Todoist tasks matched. Choose one exact task.",
    matches: matches.map(({ id, content }) => ({ id, content })),
  };
}

function executeUpdate(task, payload, confirmation) {
  // An update that would leave the task exactly as it is gets no request and no
  // confirmation claiming a change.
  if (detectTodoistNoop(payload, task).noop) {
    return noChangeNeeded(task);
  }

  return {
    mode: "execute_then_confirm",
    command: "update",
    taskId: task.id,
    payload,
    confirmation,
  };
}

function noChangeNeeded(task) {
  return {
    mode: "no_change_needed",
    command: null,
    taskId: task.id,
    payload: null,
    confirmation: "No Todoist change was needed.",
  };
}

function approvalRequired(reason) {
  return {
    mode: "approval_required",
    command: null,
    taskId: null,
    payload: null,
    confirmation: null,
    reason,
  };
}

function clarify(reason) {
  return {
    mode: "clarify",
    command: null,
    taskId: null,
    payload: null,
    confirmation: null,
    reason,
  };
}

