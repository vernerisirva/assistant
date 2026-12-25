/**
 * Whose a Todoist task is.
 *
 * The list of open tasks also holds the projects others share: what they have
 * to do there, and what nobody has taken. Of those only the tasks assigned to
 * the user are theirs to do. In the projects only they have, every task is.
 */
import { t } from "./wording.mjs";

const SOMEONE_ELSES = "It is assigned to someone else.";
const NOBODYS = "It is in a project others share, and nobody has it.";

/**
 * Open tasks as Todoist has them, and in `notTheirs` why one isn't the user's to do.
 * @param options which tasks, as the client's `getTasks` takes them
 * @throws also when Todoist doesn't say who the user is, or whether others share a project: then it isn't known whose they are
 */
export async function getTasksWithOwner(client, options = {}) {
  const tasks = await client.getTasks(options);
  if (!Array.isArray(tasks) || tasks.length === 0) return tasks;
  const projects = await client.getProjects();
  if (!Array.isArray(projects)) throw new Error(t`Todoist did not return a list of projects, so it isn't known whose the tasks are.`);
  const shared = new Map(projects.map((project) => [String(project?.id), project?.is_shared]));
  const user = tasks.some((task) => task?.responsible_uid) ? await client.getUser() : null;
  const reasonFor = (task) => {
    if (task?.responsible_uid) return String(task.responsible_uid) === String(user.id) ? null : SOMEONE_ELSES;
    const isShared = shared.get(String(task?.project_id));
    if (typeof isShared !== "boolean") throw new Error(t`Todoist doesn't say whether others share the project of one of the tasks, so it isn't known whose it is.`);
    return isShared ? NOBODYS : null;
  };
  return tasks.map((task) => {
    const notTheirs = reasonFor(task);
    return notTheirs ? { ...task, notTheirs } : task;
  });
}

export const isTheirs = (task) => !task?.notTheirs;
export const isSomeoneElses = (task) => task?.notTheirs === SOMEONE_ELSES;

/**
 * Whether a task can be the one `payload` makes, when making it was cut off before its id was known: one of the user's, or
 * one nobody has in the project it goes to.
 */
export const canComeFrom = (payload, task) =>
  isTheirs(task) || (!isSomeoneElses(task) && Boolean(payload?.project_id) && String(task.project_id) === String(payload.project_id));
