/** A Todoist that behaves like the real one for the calls a reconciliation makes, and lets the test act as the user. */
export function fakeTodoist() {
  const tasks = [];
  const completed = new Map();
  const calls = { addTask: [], updateTask: [], deleteTask: [], forbidden: [] };
  const failing = new Set();
  // The user is "me". A test shares a project by adding one with `is_shared`.
  const projects = [{ id: "inbox", name: "Inbox", is_shared: false }];
  // Adds that reach Todoist but whose answer is lost on the way back.
  const landsThenFails = new Set();
  let nextId = 9000;
  const forbidden = (name) => async () => {
    calls.forbidden.push(name);
    throw new Error(`${name} must never be called here`);
  };
  const find = (id) => tasks.find((task) => task.id === id);
  return {
    tasks,
    calls,
    failing,
    landsThenFails,
    projects,
    async getTasks() {
      return tasks.map((task) => structuredClone(task));
    },
    async getProjects() {
      return structuredClone(projects);
    },
    async getUser() {
      return { id: "me" };
    },
    async getTask(id) {
      if (find(id)) return structuredClone(find(id));
      if (completed.has(id)) return { ...structuredClone(completed.get(id)), checked: true };
      throw new Error("Todoist API request failed: 404 Task not found");
    },
    async addTask(payload) {
      calls.addTask.push(structuredClone(payload));
      if (failing.has(payload.content)) throw new Error("Todoist API request failed: 500 Internal error");
      const task = { id: String(nextId++), content: payload.content, description: payload.description ?? "", project_id: payload.project_id ?? "inbox", responsible_uid: null, due: { date: payload.due_string, string: payload.due_string } };
      tasks.push(task);
      if (landsThenFails.has(payload.content)) throw new Error("Todoist API request failed: 503 Service unavailable");
      return structuredClone(task);
    },
    // Like Todoist: only the fields sent change, and a new due_string replaces the whole due, time and recurrence included.
    async updateTask(id, fields) {
      calls.updateTask.push({ id, fields: structuredClone(fields) });
      if (failing.has(id)) throw new Error("Todoist API request failed: 500 Internal error");
      const task = find(id);
      if (!task) throw new Error("Todoist API request failed: 404 Task not found");
      if (fields.content !== undefined) task.content = fields.content;
      if (fields.description !== undefined) task.description = fields.description;
      if (fields.due_string !== undefined) task.due = { date: fields.due_string, string: fields.due_string, is_recurring: false };
      return structuredClone(task);
    },
    async deleteTask(id) {
      calls.deleteTask.push(id);
      const index = tasks.findIndex((task) => task.id === id);
      if (index < 0) throw new Error("Todoist API request failed: 404 Task not found");
      tasks.splice(index, 1);
      return true;
    },
    closeTask: forbidden("closeTask"),
    reopenTask: forbidden("reopenTask"),
    moveTask: forbidden("moveTask"),
    addComment: forbidden("addComment"),
    // The user, in Todoist itself.
    edit(id, fields) {
      Object.assign(find(id), fields);
    },
    complete(id) {
      completed.set(id, find(id));
      tasks.splice(tasks.indexOf(find(id)), 1);
    },
    remove(id) {
      tasks.splice(tasks.indexOf(find(id)), 1);
    },
    /** `more`: another project, or `responsible_uid`, whom it is assigned to. */
    addOwn(content, date, more = {}) {
      const task = { id: String(nextId++), content, description: "", project_id: "inbox", responsible_uid: null, due: { date, string: date }, ...more };
      tasks.push(task);
      return task;
    },
    mutations() {
      return calls.addTask.length + calls.updateTask.length + calls.deleteTask.length;
    },
  };
}
