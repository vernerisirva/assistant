/**
 * Todoist's API as far as Hilla's helpers use it (scripts/lib/todoist.mjs), for one made-up account. It answers for
 * api.todoist.com, so the helpers run unchanged. Every change is kept with its time, for telling what really happened.
 */
import { randomBytes } from "node:crypto";
import { addDays, localDate, weekdayOf } from "./clock.mjs";

const PAGE = 50;
const WEEKDAYS = [
  ["sunday", "sun", "söndag", "sunnuntai", "sunnuntaina"],
  ["monday", "mon", "måndag", "maanantai", "maanantaina"],
  ["tuesday", "tue", "tisdag", "tiistai", "tiistaina"],
  ["wednesday", "wed", "onsdag", "keskiviikko", "keskiviikkona"],
  ["thursday", "thu", "torsdag", "torstai", "torstaina"],
  ["friday", "fri", "fredag", "perjantai", "perjantaina"],
  ["saturday", "sat", "lördag", "lauantai", "lauantaina"],
];
const DAYS = { today: 0, idag: 0, "i dag": 0, tänään: 0, tod: 0, tomorrow: 1, tom: 1, imorgon: 1, "i morgon": 1, huomenna: 1 };

export const emptyTodoist = () => ({ projects: [{ id: "inbox0000000001", name: "Inbox", inbox_project: true, is_shared: false }], sections: [], tasks: [], completed: [], comments: [], changes: [], requestIds: {} });

export function createTodoist({ state, save = () => {}, now = () => new Date(), timezone, token }) {
  /** What the next requests get instead: `{ method, path, status, times, landed }`. `landed` makes the change and loses the answer. */
  const failing = [];
  const newId = () => randomBytes(8).toString("hex");
  const today = () => localDate(now(), timezone);
  const find = (id) => state.tasks.find((task) => task.id === id) ?? refuse(404, "Task not found");
  const note = (change, task, more = {}) => state.changes.push({ at: now().toISOString(), change, id: task.id, content: task.content, due: task.due?.date ?? null, ...more });

  function apply(task, body) {
    for (const field of ["content", "description", "priority", "labels", "project_id", "section_id", "parent_id", "assignee_id"]) {
      if (body[field] !== undefined) task[field] = body[field];
    }
    if (body.due_string !== undefined) task.due = /^no (due )?date$/i.test(body.due_string) ? null : readDue(body.due_string, { today: today(), timezone });
    if (body.due_date !== undefined) task.due = readDue(body.due_date, { today: today(), timezone });
    if (body.deadline_date !== undefined) task.deadline = body.deadline_date ? { date: body.deadline_date } : null;
  }

  const routes = [
    ["GET", /^\/user$/, () => ({ id: "100000001", full_name: "Robin", tz_info: { timezone } })],
    ["GET", /^\/projects$/, (_, { query }) => page(state.projects, query)],
    ["GET", /^\/projects\/([^/]+)$/, ([id]) => state.projects.find((project) => project.id === id) ?? refuse(404, "Project not found")],
    ["GET", /^\/sections$/, (_, { query }) => page(state.sections.filter(({ project_id: id }) => !query.project_id || id === query.project_id), query)],
    ["GET", /^\/sections\/([^/]+)$/, ([id]) => state.sections.find((section) => section.id === id) ?? refuse(404, "Section not found")],
    ["GET", /^\/tasks$/, (_, { query }) => page(state.tasks.filter((task) => (!query.project_id || task.project_id === query.project_id) && (!query.section_id || task.section_id === query.section_id) && (!query.label || task.labels.includes(query.label))), query)],
    ["GET", /^\/tasks\/filter$/, (_, { query }) => page(state.tasks.filter(readFilter(query.query, { today: today() })), query)],
    ["GET", /^\/tasks\/completed\/by_completion_date$/, (_, { query }) => ({ items: state.completed.filter(({ completed_at: at }) => at >= query.since && at < query.until), next_cursor: null })],
    ["GET", /^\/tasks\/([^/]+)$/, ([id]) => state.tasks.find((task) => task.id === id) ?? state.completed.find((task) => task.id === id) ?? refuse(404, "Task not found")],
    ["POST", /^\/tasks$/, (_, { body }) => {
      if (!body.content?.trim()) refuse(400, "Required argument is missing: content");
      const task = { id: newId(), content: "", description: "", project_id: "inbox0000000001", section_id: null, parent_id: null, labels: [], priority: 1, due: null, deadline: null, responsible_uid: null, checked: false, added_at: now().toISOString() };
      apply(task, body);
      state.tasks.push(task);
      note("add", task);
      return task;
    }],
    ["POST", /^\/tasks\/([^/]+)$/, ([id], { body }) => {
      const task = find(id);
      const before = structuredClone(task);
      apply(task, body);
      note("update", task, { fields: Object.keys(body), before: { content: before.content, due: before.due?.date ?? null } });
      return task;
    }],
    ["POST", /^\/tasks\/([^/]+)\/close$/, ([id]) => {
      const task = find(id);
      state.tasks.splice(state.tasks.indexOf(task), 1);
      state.completed.push({ ...task, checked: true, completed_at: now().toISOString() });
      note("complete", task);
      return null;
    }],
    ["POST", /^\/tasks\/([^/]+)\/reopen$/, ([id]) => {
      const index = state.completed.findIndex((task) => task.id === id);
      if (index < 0) refuse(404, "Task not found");
      const [{ completed_at: _, ...task }] = state.completed.splice(index, 1);
      state.tasks.push({ ...task, checked: false });
      note("reopen", task);
      return null;
    }],
    ["DELETE", /^\/tasks\/([^/]+)$/, ([id]) => {
      const task = find(id);
      state.tasks.splice(state.tasks.indexOf(task), 1);
      note("delete", task);
      return null;
    }],
    ["POST", /^\/comments$/, (_, { body }) => {
      const comment = { id: newId(), task_id: find(body.task_id).id, content: body.content, posted_at: now().toISOString() };
      state.comments.push(comment);
      return comment;
    }],
  ];

  function run({ method, path, query, body, requestId }) {
    // The same request sent again, as after an answer that got lost, makes no second change.
    if (requestId && method !== "GET" && state.requestIds[requestId]) return { status: 200, body: state.requestIds[requestId] };
    for (const [ofMethod, pattern, answer] of routes) {
      const match = ofMethod === method && path.match(pattern);
      if (!match) continue;
      const result = answer(match.slice(1), { query, body });
      if (requestId && method !== "GET" && result) state.requestIds[requestId] = structuredClone(result);
      if (method !== "GET") save();
      return result === null ? { status: 204, body: null } : { status: 200, body: result };
    }
    return refuse(404, `No such address: ${method} ${path}`);
  }

  return {
    state,
    failing,
    /** @returns `{ status, body }` for one request of the helpers */
    handle({ method, path, query = {}, body = {}, headers = {} }) {
      const at = path.replace(/^\/api\/v1/, "");
      if (headers.authorization !== `Bearer ${token}`) return { status: 401, body: { error: "Unauthorized" } };
      const failure = failing.find((one) => (!one.method || one.method === method) && (!one.path || at.startsWith(one.path)));
      if (failure) {
        if ((failure.times -= 1) <= 0) failing.splice(failing.indexOf(failure), 1);
        if (!failure.landed) return { status: failure.status, body: { error: "Service unavailable" } };
      }
      try {
        const answer = run({ method, path: at, query, body, requestId: headers["x-request-id"] });
        return failure ? { status: failure.status, body: { error: "Service unavailable" } } : answer;
      } catch (error) {
        if (!error.status) throw error;
        return { status: error.status, body: { error: error.message, error_code: error.status } };
      }
    },
    /** The person, in Todoist itself. */
    person: {
      add(content, dueString = null, more = {}) {
        return run({ method: "POST", path: "/tasks", body: { content, ...(dueString ? { due_string: dueString } : {}), ...more } }).body;
      },
      complete: (id) => run({ method: "POST", path: `/tasks/${id}/close`, body: {} }),
      remove: (id) => run({ method: "DELETE", path: `/tasks/${id}`, body: {} }),
    },
  };
}

function refuse(status, message) {
  throw Object.assign(new Error(message), { status });
}

function page(all, { cursor, limit = PAGE }) {
  const from = Number(cursor ?? 0);
  const to = from + Number(limit);
  return { results: all.slice(from, to), next_cursor: to < all.length ? String(to) : null };
}


/**
 * A due date in words. Todoist reads many more; one this can't read is refused, and the record of changes then shows a gap in
 * the stand-in, not a mistake of Hilla's.
 */
export function readDue(words, { today, timezone }) {
  const text = String(words).trim().toLowerCase();
  const [, clock] = text.match(/(?:^|\s)(?:at |kl\.? ?|klo ?)?(\d{1,2}[:.]\d{2})$/) ?? [];
  const day = (clock ? text.slice(0, text.length - clock.length).replace(/(?:at|kl\.?|klo)\s*$/, "") : text).trim();
  const isRecurring = /^(?:every|varje|joka)\b/.test(day);
  const name = day.replace(/^(?:every|varje|joka)\s+/, "").replace(/^(?:on|på|next)\s+/, "");
  const of = WEEKDAYS.findIndex((names) => names.includes(name));
  let date = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(name)) date = name;
  else if (Object.hasOwn(DAYS, name) || name === "") date = addDays(today, DAYS[name] ?? 0);
  else if (of >= 0) date = addDays(today, (of - weekdayOf(today) + 7) % 7 || 7);
  else if (isRecurring && ["day", "dag", "päivä"].includes(name)) date = today;
  if (!date || Number.isNaN(Date.parse(date))) refuse(400, `Date is invalid: ${words}`);
  const time = clock ? `T${clock.replace(".", ":").padStart(5, "0")}:00` : "";
  return { date: `${date}${time}`, string: String(words), lang: "en", is_recurring: isRecurring, timezone: null, ...(time ? { zone: timezone } : {}) };
}

/** Todoist's filters, those Hilla's guides name: today, overdue, tomorrow, "7 days", "no date", "search: x", with | and &. */
export function readFilter(query, { today }) {
  const one = (words) => {
    const text = words.trim().toLowerCase();
    const day = (task) => task.due?.date?.slice(0, 10) ?? null;
    const [, days] = text.match(/^(?:next )?(\d+) days$/) ?? [];
    const [, wanted] = text.match(/^search: ?(.+)$/) ?? [];
    if (text === "today") return (task) => day(task) === today;
    if (text === "overdue") return (task) => day(task) !== null && day(task) < today;
    if (text === "tomorrow") return (task) => day(task) === addDays(today, 1);
    if (text === "no date") return (task) => day(task) === null;
    if (text === "all" || text === "view all") return () => true;
    if (days) return (task) => day(task) !== null && day(task) >= today && day(task) < addDays(today, Number(days));
    if (wanted) return (task) => `${task.content} ${task.description}`.toLowerCase().includes(wanted);
    return refuse(400, `The search query is incorrect: ${words}`);
  };
  const parts = String(query ?? "").split("|").map((some) => some.split("&").map((word) => one(word.replace(/[()]/g, ""))));
  return (task) => parts.some((all) => all.every((is) => is(task)));
}
