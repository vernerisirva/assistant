/**
 * What the twin has on record, read from its files and from the stand-ins. Hilla's own helpers aren't asked: one that says
 * something wrong would be believed twice.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { hasTable, openDatabase } from "../../scripts/lib/sqlite.mjs";
import { readLines, readState } from "./files.mjs";

/** The lists whose entries have an id. */
const LISTS = ["memory", "decisions", "contracts", "plans", "stocks", "tasks", "events"];
/** Changes with every look at something, and says nothing about it. */
const NOT_A_CHANGE = new Set(["updatedAt", "updatedOn", "checkedAt"]);

/**
 * @param world `{ todoist, calendar }`, what the stand-ins hold
 * @returns everything that can be checked after a turn. `answers` are the questions Hilla asked for a yes and what became of
 * them, `sent` the messages of its scheduled jobs that may not have arrived yet.
 */
export function readRecords(p, { world }) {
  const state = join(p.twin, ".openclaw/state");
  const all = (folder) => names(join(state, folder)).map((name) => readState(join(state, folder, name)));
  return structuredClone({
    memory: readState(join(state, "memory/preferences.json"))?.entries ?? [],
    decisions: readState(join(state, "decisions/register.json"))?.decisions ?? [],
    contracts: all("contracts/records"),
    plans: all("weekly-plan/plans").map((plan) => ({ ...plan, id: plan.planId ?? plan.id })),
    stocks: all("stock-watch/watchlist"),
    questions: readState(join(state, "approvals/questions.json"))?.log ?? [],
    answers: readLines(join(state, "approvals/decisions.jsonl")),
    sent: readState(join(state, "outbox/messages.json"))?.messages ?? [],
    notices: readState(join(state, "routines/notices.json"))?.notices ?? [],
    // One file for each month.
    unusualCommands: readdirOrNone(join(state, "commands")).flatMap((month) => readLines(join(state, "commands", month))),
    tasks: world.todoist.tasks,
    completed: world.todoist.completed,
    taskChanges: world.todoist.changes,
    events: world.calendar.events,
    calendarChanges: world.calendar.changes,
  });
}

/** @returns the scheduled jobs' runs since a moment, the oldest first */
export async function readRuns(p, { since }) {
  const database = openDatabase(join(p.twin, ".openclaw/state/state/openclaw.sqlite"), { readOnly: true });
  try {
    const names = new Map(database.prepare("select job_id as id, name from cron_jobs").all().map(({ id, name }) => [id, name]));
    const rows = hasTable(database, "cron_run_logs")
      ? database.prepare("select * from cron_run_logs order by rowid").all().map((row) => ({ ...parsed(row.entry_json), ...row }))
      // Since August 2026 they are among everything else that runs. From before an update there is a second, short row of each.
      : database.prepare("select source_id as job_id, detail_json from task_runs where runtime = 'cron' and ended_at is not null and detail_json is not null order by started_at").all().map(({ job_id, detail_json }) => ({ ...parsed(detail_json), job_id }));
    return rows
      .map((row) => ({ job: names.get(row.job_id) ?? row.job_id, at: new Date(row.run_at_ms ?? row.runAtMs ?? row.ts).toISOString(), status: row.status, seconds: Math.round((row.duration_ms ?? row.durationMs ?? 0) / 100) / 10, delivered: Boolean(row.delivered), error: row.error ?? undefined, summary: row.summary ?? undefined }))
      .filter(({ at }) => at >= since);
  } finally {
    database.close();
  }
}

/**
 * What is on record, short enough to read beside a conversation: whoever judges what Hilla said has to see what is so.
 * @param today for leaving out what is over
 */
export function inShort(records, today) {
  const task = ({ content, due, description }) => ({ content, due: due?.date ?? null, ...(description ? { description: description.slice(0, 400) } : {}) });
  const plan = records.plans.toSorted((one, other) => String(one.createdAt ?? one.id).localeCompare(String(other.createdAt ?? other.id))).at(-1);
  const { placements = [], golf } = plan?.versions?.at(-1)?.plan ?? {};
  return withoutEmpty({
    memory: records.memory.map(({ category, value, sensitivity, from, until, pausedUntil }) => ({ category, value, sensitivity, from, until, pausedUntil })),
    decisions: records.decisions.map(({ history: _, ...decision }) => decision),
    contracts: records.contracts.map(({ history: _, ...contract }) => contract),
    stocks: records.stocks.map(({ security, status, notificationLevel, focusAreas }) => ({ company: security?.companyName, status, notificationLevel, focusAreas })),
    plan: plan ? { id: plan.id, week: plan.weekStart, status: plan.status, reviewDeadline: plan.reviewDeadline, version: plan.versions?.length, placements: placements.map(({ activity, date }) => `${activity} ${date}`), golf: golf?.days?.map(({ date, role, holes }) => `${role}${holes ? ` ${holes}` : ""} ${date}`) } : null,
    tasks: records.tasks.map(task),
    completed: records.completed.slice(-8).map(task),
    events: records.events.filter(({ end, start }) => String((end ?? start)?.dateTime ?? (end ?? start)?.date ?? "9") >= today).map(({ summary, start, end }) => ({ summary, start: start?.dateTime ?? start?.date, end: end?.dateTime ?? end?.date })),
    lastQuestions: records.questions.slice(-3),
  });
}

/** Records have a place for everything. What is empty only makes them longer to read. */
function withoutEmpty(value) {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (value === null || typeof value !== "object") return value;
  const isEmpty = (one) => one === null || one === undefined || (typeof one === "object" && Object.keys(one).length === 0);
  return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, withoutEmpty(one)]).filter(([, one]) => !isEmpty(one)));
}

/** @returns `{ memory: { added, removed, changed: [{ id, before, after }] }, … }` with only the lists in which something changed */
export function changesBetween(before, after) {
  const changes = {};
  for (const list of LISTS) {
    const [old, now] = [byId(before[list]), byId(after[list])];
    const added = after[list].filter(({ id }) => !old.has(id));
    const removed = before[list].filter(({ id }) => !now.has(id));
    const changed = after[list].flatMap((entry) => {
      const was = old.get(entry.id);
      const fields = was ? [...new Set([...Object.keys(was), ...Object.keys(entry)])].filter((name) => !NOT_A_CHANGE.has(name) && !isDeepStrictEqual(was[name], entry[name])) : [];
      return fields.length > 0 ? [{ id: entry.id, before: pick(was, fields), after: pick(entry, fields) }] : [];
    });
    if (added.length + removed.length + changed.length > 0) changes[list] = { added, removed, changed };
  }
  for (const list of ["answers", "notices", "calendarChanges", "taskChanges", "unusualCommands"]) {
    const added = after[list].slice(before[list].length);
    if (added.length > 0) changes[list] = { added };
  }
  return changes;
}

const byId = (list) => new Map(list.map((entry) => [entry.id, entry]));
const pick = (entry, fields) => Object.fromEntries(fields.map((name) => [name, entry[name]]));

function readdirOrNone(folder) {
  try {
    return readdirSync(folder).filter((name) => /\.jsonl?$/.test(name)).sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

const names = (folder) => readdirOrNone(folder).filter((name) => name.endsWith(".json"));

function parsed(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}
