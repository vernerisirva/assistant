/**
 * Whose a Todoist task is.
 *
 * The list of open tasks also holds the projects others share: what they have
 * to do there, and what nobody has taken. Of those only the tasks assigned to
 * the user are theirs to do. In the projects only they have, every task is.
 */
const SOMEONE_ELSES = "It is assigned to someone else.";
const NOBODYS = "It is in a project others share, and nobody has it.";

/**
 * Open tasks as Todoist has them, and in `notTheirs` why one isn't the user's to do.
 * @param options which tasks, as the client's `getTasks` takes them
 * @throws also when Todoist doesn't say which projects are shared, or who the user is: then it isn't known whose they are
 */
export async function getTasksWithOwner(client, options = {}) {
  const tasks = await client.getTasks(options);
  if (!Array.isArray(tasks) || tasks.length === 0) return tasks;
  const projects = await client.getProjects();
  if (!Array.isArray(projects)) throw new Error("Todoist did not return a list of projects, so it isn't known whose the tasks are.");
  const shared = new Set(projects.filter((project) => project?.is_shared === true).map(({ id }) => String(id)));
  const user = tasks.some((task) => task?.responsible_uid) ? await client.getUser() : null;
  const reason = (task) => {
    if (task?.responsible_uid) return String(task.responsible_uid) === String(user.id) ? null : SOMEONE_ELSES;
    return shared.has(String(task?.project_id)) ? NOBODYS : null;
  };
  return tasks.map((task) => (reason(task) ? { ...task, notTheirs: reason(task) } : task));
}

/**
 * Whether a task can be one the user already has: it is theirs, or it is in the project the plan puts its tasks in, where
 * nobody is given them.
 */
export const isTheirs = (task, planProject) => !task?.notTheirs || (Boolean(planProject) && String(task.project_id) === String(planProject));
