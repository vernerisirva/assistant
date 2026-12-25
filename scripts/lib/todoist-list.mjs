/**
 * What the Todoist helper prints of tasks and projects.
 *
 * Todoist keeps some thirty things about a task, and a description can be thousands of characters long. Printed whole, a
 * long list was cut off on its way to the agent, which then knew only some of the tasks. So a list says first how many
 * there are, then gives one line per task with what names, finds or changes it, and says what it left out.
 */
/** For the rows, so that the whole output stays under 30,000 characters with the count and the note. */
const ROOM = 29_700;
const SHORT_DESCRIPTION = 100;

/** The tasks of a list, the ones due first in front: `{ count, note, tasks }`. With `isWhole` all that Todoist has of them. */
export function listTasks(tasks, projects, { isWhole = false } = {}) {
  const names = new Map(projects.map((project) => [String(project?.id), project?.name]));
  if (isWhole) return { count: tasks.length, tasks: tasks.map((task) => ({ ...task, project: names.get(String(task.project_id)) })) };
  const rows = tasks.toSorted((a, b) => (dueOf(a) < dueOf(b) ? -1 : dueOf(a) > dueOf(b) ? 1 : 0)).map((task) => rowOf(task, names));
  let used = 0;
  const first = rows.filter((row) => (used += sizeOf(shorten(row))) <= ROOM);
  const isTooLong = first.reduce((size, row) => size + sizeOf(row), 0) > ROOM;
  const shown = isTooLong ? first.map(shorten) : first;
  const notes = [
    shown.length < rows.length && `Only the first ${shown.length} of ${rows.length} are shown, by due date. Narrow it down with --filter, --project or --label.`,
    isTooLong && "Descriptions are cut short here. tasks --task-id ID shows a task whole.",
  ].filter(Boolean);
  return { count: rows.length, ...(notes.length > 0 ? { note: notes.join(" ") } : {}), tasks: shown };
}

export function listProjects(projects) {
  if (!Array.isArray(projects)) throw new Error("Todoist didn't return a list of projects.");
  return {
    count: projects.length,
    projects: projects.map(({ id, name, parent_id, inbox_project, is_shared, workspace_id }) => ({
      id,
      name,
      ...(parent_id ? { parent_id } : {}),
      ...(inbox_project ? { inbox: true } : {}),
      ...(is_shared || workspace_id ? { shared: true } : {}),
    })),
  };
}

/** A list as text, one entry per line and still JSON. Everything else as it is. */
export function printList(result) {
  const name = ["tasks", "projects"].find((key) => Array.isArray(result?.[key]));
  if (!name) return null;
  const { [name]: entries, ...head } = result;
  const rows = entries.map((entry) => JSON.stringify(entry)).join(",\n");
  return `${JSON.stringify(head).slice(0, -1)}${Object.keys(head).length > 0 ? "," : ""}"${name}":[\n${rows}\n]}`;
}

function rowOf({ id, content, due, deadline, duration, priority, labels, project_id, section_id, parent_id, notTheirs, description }, names) {
  return {
    id,
    content,
    ...(due ? { due: { date: due.date, string: due.string, ...(due.is_recurring ? { is_recurring: true } : {}), ...(due.timezone ? { timezone: due.timezone } : {}) } } : {}),
    ...(deadline ? { deadline: deadline.date ?? deadline } : {}),
    ...(duration ? { duration: `${duration.amount} ${duration.unit}` } : {}),
    ...(priority > 1 ? { priority } : {}),
    ...(labels?.length > 0 ? { labels } : {}),
    ...(names.get(String(project_id)) ? { project: names.get(String(project_id)) } : {}),
    project_id,
    ...(section_id ? { section_id } : {}),
    ...(parent_id ? { parent_id } : {}),
    ...(notTheirs ? { notTheirs } : {}),
    ...(description ? { description } : {}),
  };
}

const dueOf = (task) => task.due?.date ?? "9999";
const sizeOf = (row) => JSON.stringify(row).length + 2;
const shorten = (row) => (row.description?.length > SHORT_DESCRIPTION ? { ...row, description: `${row.description.slice(0, SHORT_DESCRIPTION).trimEnd()}…` } : row);
