import { redactSensitiveText } from "./redact.mjs";
import { t } from "./wording.mjs";

export const TODOIST_API_BASE_URL = "https://api.todoist.com/api/v1";
/** Without a limit of its own a request may wait for minutes, and whatever sent it hangs with it. */
export const TODOIST_TIMEOUT_MS = 30_000;
/** Entries per page; the API maximum. */
export const TODOIST_TASK_PAGE_LIMIT = 200;
/** A list longer than this is refused rather than read partially. */
export const TODOIST_MAX_TASK_PAGES = 25;

const taskFieldMap = {
  dueString: "due_string",
  dueLang: "due_lang",
  projectId: "project_id",
  sectionId: "section_id",
  parentId: "parent_id",
  assigneeId: "assignee_id",
  deadlineDate: "deadline_date",
};

export function todoistTokenStatus(env = process.env) {
  return { configured: Boolean(env.TODOIST_API_TOKEN?.trim()) };
}

export function buildTodoistTaskPayload(input = {}, { requireContent = true } = {}) {
  if (requireContent && !input.content?.trim()) {
    throw new Error("Todoist task content is required.");
  }

  const payload = {};
  for (const [key, value] of Object.entries(input)) {
    // An absent value is dropped. An empty description is kept, because it is a
    // real instruction to clear the field and dropping it would make a preview
    // promise a change the request never performs. No other field is clearable.
    if (value === undefined || value === null) continue;
    if (value === "" && key !== "description") continue;
    payload[taskFieldMap[key] ?? key] = value;
  }

  return payload;
}

/** What the lists have in them, and what is said when a page of one can't be read. In English, as every error is until it is told. */
const LISTS = Object.freeze({
  tasks: { of: t`tasks`, unreadable: t`Todoist returned an unreadable page of tasks, so the task list is incomplete.` },
  projects: { of: t`projects`, unreadable: t`Todoist returned an unreadable page of projects, so the project list is incomplete.` },
  sections: { of: t`sections`, unreadable: t`Todoist returned an unreadable page of sections, so the section list is incomplete.` },
});

export function createTodoistClient({
  token = process.env.TODOIST_API_TOKEN,
  fetchImpl = globalThis.fetch,
  baseUrl = TODOIST_API_BASE_URL,
  timeoutMs = TODOIST_TIMEOUT_MS,
} = {}) {
  const credential = String(token ?? "").trim();
  if (!credential) {
    throw new Error(t`TODOIST_API_TOKEN is required for Todoist access.`);
  }
  // A header can't hold a line break, and the error for one quotes the whole value.
  if (/[^\x21-\x7e]/.test(credential)) {
    throw new Error(t`TODOIST_API_TOKEN holds a space, a line break or a character no token has, so it was not used. Copy it into .env again.`);
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("A fetch implementation is required for Todoist access.");
  }

  async function request(path, { method = "GET", query, body, requestId } = {}) {
    const url = new URL(`${baseUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }

    const headers = {
      Authorization: `Bearer ${credential}`,
      Accept: "application/json",
    };

    const signal = AbortSignal.timeout(timeoutMs);
    const options = { method, headers, signal };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    if (requestId) headers["X-Request-Id"] = requestId;

    let response;
    try {
      response = await fetchImpl(url.toString(), options);
    } catch (error) {
      // The same error, so a retry still sees its code, but without the token when it repeats the request.
      if (String(error?.message).includes(credential)) error.message = redactSensitiveText(error.message, [credential]);
      throw signal.aborted ? noAnswer(method, timeoutMs) : error;
    }
    if (!response.ok) {
      const details = redactSensitiveText(await response.text().catch(() => ""), [credential]);
      throw new Error(t`Todoist API request failed: ${[response.status, details].filter(Boolean).join(" ")}`);
    }

    if (response.status === 204) return true;
    try {
      return await response.json();
    } catch (error) {
      throw signal.aborted ? noAnswer(method, timeoutMs) : error;
    }
  }

  /**
   * Every page of a list. The endpoints are cursor-paginated, and whoever saw only the first page would miss the rest: most
   * open tasks in a duplicate check, a project from its 51st on. So a list that can't be read completely fails instead of
   * looking complete.
   */
  async function readAll(path, query, list) {
    const entries = [];
    let cursor = null;
    for (let page = 0; page < TODOIST_MAX_TASK_PAGES; page += 1) {
      const response = await request(path, { query: { ...query, limit: TODOIST_TASK_PAGE_LIMIT, cursor } });
      if (Array.isArray(response)) return [...entries, ...response];
      if (!Array.isArray(response?.results)) {
        if (page === 0) return response;
        throw new Error(list.unreadable);
      }
      entries.push(...response.results);
      cursor = response.next_cursor;
      if (!cursor) return entries;
    }
    throw new Error(t`Todoist has more than ${TODOIST_MAX_TASK_PAGES * TODOIST_TASK_PAGE_LIMIT} matching ${list.of}, so the list could not be read completely.`);
  }

  return {
    getProjects() {
      return readAll("/projects", {}, LISTS.projects);
    },
    /** Whose account it is: only the id, which tells the user's own tasks from what others have to do. */
    async getUser() {
      const user = await request("/user");
      if (!user?.id) throw new Error(t`Todoist didn't say whose account it is.`);
      return { id: String(user.id) };
    },
    async getProject(projectId) {
      if (!projectId) throw new Error("Todoist didn't say which project the task is in, so nothing was changed.");
      return request(`/projects/${encodeURIComponent(projectId)}`);
    },
    getTasks({ filter, projectId, sectionId, label } = {}) {
      return filter ? readAll("/tasks/filter", { query: filter }, LISTS.tasks) : readAll("/tasks", { project_id: projectId, section_id: sectionId, label }, LISTS.tasks);
    },
    /** Everything completed from `since` up to `until`, both UTC moments. A list that can't be read completely fails. */
    async getCompletedTasks({ since, until }) {
      const tasks = [];
      let cursor = null;
      for (let page = 0; page < TODOIST_MAX_TASK_PAGES; page += 1) {
        const response = await request("/tasks/completed/by_completion_date", {
          query: { since, until, limit: TODOIST_TASK_PAGE_LIMIT, cursor },
        });
        if (!Array.isArray(response?.items)) break;
        tasks.push(...response.items);
        cursor = response.next_cursor;
        if (!cursor) return tasks;
      }
      throw new Error("Todoist's list of completed tasks could not be read completely.");
    },
    getSections({ projectId } = {}) {
      return readAll("/sections", { project_id: projectId }, LISTS.sections);
    },
    getSection(sectionId) {
      return request(`/sections/${encodeURIComponent(sectionId)}`);
    },
    getTask(taskId) {
      requireTaskId(taskId);
      return request(`/tasks/${encodeURIComponent(taskId)}`);
    },
    addTask(input, { requestId } = {}) {
      return request("/tasks", {
        method: "POST",
        body: buildTodoistTaskPayload(input),
        requestId,
      });
    },
    updateTask(taskId, input, { requestId } = {}) {
      requireTaskId(taskId);
      return request(`/tasks/${encodeURIComponent(taskId)}`, {
        method: "POST",
        body: buildTodoistTaskPayload(input, { requireContent: false }),
        requestId,
      });
    },
    addComment({ taskId, content }, { requestId } = {}) {
      requireTaskId(taskId);
      if (typeof content !== "string" || content.trim() === "") {
        throw new Error("Todoist comment content is required.");
      }

      return request("/comments", {
        method: "POST",
        body: { task_id: taskId, content },
        requestId,
      });
    },
    closeTask(taskId) {
      requireTaskId(taskId);
      return request(`/tasks/${encodeURIComponent(taskId)}/close`, { method: "POST" });
    },
    reopenTask(taskId) {
      requireTaskId(taskId);
      return request(`/tasks/${encodeURIComponent(taskId)}/reopen`, { method: "POST" });
    },
    deleteTask(taskId) {
      requireTaskId(taskId);
      return request(`/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
    },
  };
}

function requireTaskId(taskId) {
  if (!taskId?.trim()) {
    throw new Error("Todoist task id is required.");
  }
}

function noAnswer(method, timeoutMs) {
  const seconds = timeoutMs / 1000;
  const message = method === "GET" ? t`Todoist didn't answer within ${seconds} seconds.` : t`Todoist didn't answer within ${seconds} seconds, so it isn't known whether the change was made.`;
  return Object.assign(new Error(message), { name: "TimeoutError" });
}
