/**
 * The stock monitor: one deterministic scheduled check over the securities
 * the user asked Hilla to follow.
 *
 * Each run reads the watchlist, works out which public sources are due for
 * which security (company disclosures about hourly, news and the report
 * calendar less often, forums least), checks them within a fixed request
 * budget, turns what they return into events, deduplicates them and stores
 * only what is new. Nothing calls a model.
 *
 * Honesty about coverage comes first. Every source check is recorded per
 * security: the last attempt, the last success, since when the source hasn't
 * fully worked, the newest item seen, its health and the last error. A failed
 * source is never reported as "nothing new"; a source that could not be
 * checked this run because the budget ran out is deferred, not skipped
 * silently. What a source returns on its first successful check is history
 * (`baseline`), never news, but for a release that came out after the user
 * began to follow the stock. After a pause, because the computer was asleep or
 * the source out of order, the next check catches up over at most
 * `catchUpDays`, and anything older is kept as missed, not as new. When a
 * source's list no longer reaches back to the last check, the time it doesn't
 * show is kept as `unseen`.
 *
 * Where a company publishes its own releases is looked up by the run itself
 * while that isn't known, and again now and then, as companies move. What it
 * finds stays in its own notes (`found`), see withFound.
 *
 * The monitor writes only its own state (`<stateDir>/stock-watch/monitor/`)
 * and caches, never a watchlist record. It never trades, places orders,
 * signs in anywhere or contacts anyone.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { localDate } from "./contract-dates.mjs";
import { detectReport, mergeEvents, noticeDate, normalizeItem, periodName, reportIdentity, reportLabel } from "./stock-events.mjs";
import { retryAfterMs } from "./stock-http.mjs";
import { describeSecurity } from "./stock-identity.mjs";
import { WATCH_ID_PATTERN, assertPlainDir, ensurePrivateDir, isLink, resolveStockWatchDir, sourcesSetByUser } from "./stock-watchlist.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";

export const STOCK_MONITOR_JOB = "Assistant stocks: watch monitor";
export const MONITOR_SCHEMA_VERSION = 1;
export const SOURCE_KINDS = Object.freeze(["disclosures", "calendar", "news", "forums"]);
export const SOURCE_HEALTH = Object.freeze(["ok", "partial", "degraded", "failing", "blocked"]);
const DEFAULT_TIMEZONE = "Europe/Stockholm";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// The job starts some milliseconds early or late, and what is due in an hour must not wait for two.
const SLACK_MS = 120_000;
// However often it failed, a source is tried again at least this often, or at its own interval when that is longer.
const LONGEST_PAUSE_MS = { refused: DAY_MS, failed: 6 * HOUR_MS };
const UNSEEN_KEPT = 20;
const OFFICIAL_KEPT_DAYS = 730;
const TALK_KEPT_DAYS = 90;
const ERROR_MAX = 160;
const LOOKS_PER_RUN = 2;
const LOOK_AGAIN_DAYS = { unanswered: 1, unknown: 7, known: 30 };

export const DEFAULT_MONITOR_SETTINGS = Object.freeze({
  minute: 7,
  checkEveryMinutes: { disclosures: 60, calendar: 1440, news: 240, forums: 720 },
  limits: {
    maxSecurities: 25,
    maxSourceChecksPerRun: 40,
    maxRequestsPerRun: 80,
    maxRequestsPerCheck: 3,
    maxItemsPerCheck: 50,
    catchUpDays: 7,
    eventsKeptPerSecurity: 300,
    requestTimeoutSeconds: 20,
    maxResponseKb: 3000,
    minHostIntervalMs: 1000,
    documentChecksPerRun: 3,
  },
  jobTimeoutSeconds: 900,
  // Sources whose terms are unclear stay off until the owner turns them on (see OWNER_DECISION_SOURCES).
  sources: { "nasdaq-company-news": false },
});

// --- Settings ----------------------------------------------------------------------

/** The monitor settings from config/schedules.json `stockWatch`, checked, with defaults for what is left out. */
export function stockMonitorSettings(schedules = {}) {
  const source = schedules.stockWatch ?? {};
  const settings = {
    timezone: schedules.timezone ?? DEFAULT_TIMEZONE,
    minute: source.minute ?? DEFAULT_MONITOR_SETTINGS.minute,
    checkEveryMinutes: { ...DEFAULT_MONITOR_SETTINGS.checkEveryMinutes, ...(source.checkEveryMinutes ?? {}) },
    limits: { ...DEFAULT_MONITOR_SETTINGS.limits, ...(source.limits ?? {}) },
    jobTimeoutSeconds: source.jobTimeoutSeconds ?? DEFAULT_MONITOR_SETTINGS.jobTimeoutSeconds,
    sources: { ...DEFAULT_MONITOR_SETTINGS.sources, ...(source.sources ?? {}) },
  };
  for (const [key, value] of Object.entries(settings.sources)) {
    if (typeof value !== "boolean") throw new Error(`stockWatch.sources.${key} must be true or false.`);
  }
  if (!Number.isInteger(settings.minute) || settings.minute < 0 || settings.minute > 59) throw new Error("stockWatch.minute must be a whole number from 0 to 59.");
  for (const kind of SOURCE_KINDS) {
    const every = settings.checkEveryMinutes[kind];
    if (!Number.isInteger(every) || every < 60 || every > 10_080) throw new Error(`stockWatch.checkEveryMinutes.${kind} must be 60 to 10080 minutes: nothing is checked more often than hourly.`);
  }
  const bounds = {
    maxSecurities: [1, 50],
    maxSourceChecksPerRun: [1, 200],
    maxRequestsPerRun: [1, 300],
    maxRequestsPerCheck: [1, 10],
    maxItemsPerCheck: [1, 200],
    catchUpDays: [1, 30],
    eventsKeptPerSecurity: [50, 2000],
    requestTimeoutSeconds: [5, 60],
    maxResponseKb: [100, 20_000],
    minHostIntervalMs: [500, 10_000],
    documentChecksPerRun: [0, 10],
  };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const value = settings.limits[key];
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`stockWatch.limits.${key} must be a whole number from ${min} to ${max}.`);
  }
  if (!Number.isInteger(settings.jobTimeoutSeconds) || settings.jobTimeoutSeconds < 120 || settings.jobTimeoutSeconds > 3600) throw new Error("stockWatch.jobTimeoutSeconds must be 120 to 3600.");
  return settings;
}

/** The monitor runs only while the policy's authorization stands: enabled, and not past `authorizedUntil` when one is set. */
export function monitorAuthorization(policy, { today }) {
  const entry = policy?.stockMonitoring;
  if (!entry || entry.enabled !== true) return { authorized: false, reason: "stock monitoring is switched off in the approval policy" };
  if (entry.authorizedUntil && (!/^\d{4}-\d{2}-\d{2}$/.test(entry.authorizedUntil) || entry.authorizedUntil < today)) {
    return { authorized: false, reason: "stock monitoring's authorization has expired" };
  }
  return { authorized: true, reason: null };
}

// --- State -------------------------------------------------------------------------

export function emptyMonitorState(watchId) {
  return { schemaVersion: MONITOR_SCHEMA_VERSION, watchId, sources: {}, events: [], calendar: { entries: [] }, updatedAt: null };
}

/**
 * The monitor's notes, one owner-only file per security next to the
 * watchlist, written atomically under one lock, plus a global file with the
 * heartbeat, a summary of the last run and the robots.txt cache. Locks are
 * held only for a read-change-write, never across network requests.
 */
export function createMonitorStore({ stateDir, lockTimeoutMs }) {
  const base = resolveStockWatchDir(stateDir);
  const root = join(base, "monitor");
  const statePath = (watchId) => join(root, `${requireId(watchId)}.json`);
  const globalPath = join(root, "monitor.json");
  const ensure = () => {
    ensurePrivateDir(base, { base: dirname(base) });
    ensurePrivateDir(root, { base: dirname(base) });
  };

  function readFile(path, label) {
    assertPlainDir(base, { base: dirname(base) });
    assertPlainDir(root, { base: dirname(base) });
    if (!existsSync(path) && !isLink(path)) return null;
    if (isLink(path)) throw unreadable(label, "are not a regular file");
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw unreadable(label, "are not valid JSON");
    }
  }

  function read(watchId) {
    const document = readFile(statePath(watchId), watchId);
    if (document === null) return null;
    const problem = monitorStateProblem(document, watchId);
    if (problem) throw unreadable(watchId, problem);
    return document;
  }

  function write(state) {
    ensure();
    writeFileAtomicSync(statePath(state.watchId), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    return state;
  }

  function readGlobal() {
    const document = readFile(globalPath, "monitor.json");
    if (document === null) return { schemaVersion: MONITOR_SCHEMA_VERSION, lastRunAt: null, lastRun: null, robots: {} };
    if (document.schemaVersion !== MONITOR_SCHEMA_VERSION || typeof document.robots !== "object" || document.robots === null) throw unreadable("monitor.json", "have an unexpected shape");
    return document;
  }

  function writeGlobal(document) {
    ensure();
    writeFileAtomicSync(globalPath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  }

  function ids() {
    if (!existsSync(root)) return [];
    assertPlainDir(root, { base: dirname(base) });
    return readdirSync(root)
      .filter((name) => name.endsWith(".json") && name !== "monitor.json")
      .map((name) => name.slice(0, -".json".length))
      .filter((id) => WATCH_ID_PATTERN.test(id));
  }

  function withLock(fn) {
    ensure();
    return withFileLockSync(join(root, "monitor"), fn, lockTimeoutMs === undefined ? {} : { timeoutMs: lockTimeoutMs });
  }

  /** Read, change and write one security's state under the lock. `change` returns the new state, or null to keep it. */
  function mutate(watchId, change) {
    return withLock(() => {
      const current = read(watchId) ?? emptyMonitorState(watchId);
      const next = change(structuredClone(current));
      if (!next) return current;
      return write({ ...next, updatedAt: new Date().toISOString() });
    });
  }

  return { root, read, write, readGlobal, writeGlobal, ids, withLock, mutate, remove: (watchId) => rmSync(statePath(watchId), { force: true }) };
}

function requireId(watchId) {
  if (typeof watchId !== "string" || !WATCH_ID_PATTERN.test(watchId)) throw new Error("A watched security's id looks like sw-1a2b3c4d.");
  return watchId;
}

function unreadable(label, reason) {
  const error = new Error(`The stock monitor's notes for ${label} could not be read: they ${reason}.`);
  error.code = "MONITOR_UNREADABLE";
  error.reason = reason;
  return error;
}

function monitorStateProblem(document, watchId) {
  if (!document || typeof document !== "object" || Array.isArray(document)) return "are not a JSON object";
  if (document.schemaVersion !== MONITOR_SCHEMA_VERSION) return "have an unsupported schema version";
  if (document.watchId !== watchId) return "belong to another security";
  if (!document.sources || typeof document.sources !== "object" || Array.isArray(document.sources)) return "have malformed source notes";
  if (!Array.isArray(document.events) || document.events.some((event) => !event || typeof event.id !== "string" || !Array.isArray(event.sources) || !Array.isArray(event.keys))) return "have malformed events";
  if (!document.calendar || !Array.isArray(document.calendar.entries)) return "have a malformed calendar";
  return null;
}

// --- Where a company publishes ----------------------------------------------------------------

/**
 * A followed stock with what the monitor has found out about where the company publishes, and its name there. That is
 * newer than what was known when the user began to follow it; what they have set themselves since goes first.
 */
export function withFound(record, state) {
  const found = state?.found;
  if (!found) return record;
  const { security } = record;
  const byUser = sourcesSetByUser(record);
  const identifiers = { ...security.identifiers, ...Object.fromEntries(Object.entries(found.identifiers).filter(([key]) => !byUser.has(key))) };
  return { ...record, security: { ...security, ticker: security.ticker ?? found.ticker, knownAs: found.name, identifiers } };
}

/** The company's address at a source, such as its newsroom, or null for one that lists many companies. */
const placeOf = ({ identifier }, { security }) => (identifier ? security.identifiers?.[identifier] ?? null : null);

/** The notes on a source, or null when they are about another address there: then all it has is still to be read. */
export function notesOn(source, record, state) {
  const notes = state?.sources?.[source.key] ?? null;
  return notes?.place === undefined || notes.place === placeOf(source, record) ? notes : null;
}

const coverageOf = (source, { security }) => source.coverage(security).status;

/** The sources of the company's own releases and nothing else, such as its page at a distributor. */
const ownSources = (record, sources) => sources.filter((source) => source.releasesOf === "company" && source.enabledFor(record.monitoring));

/** Whether one of them can be read. */
export const hasOwnReleases = (record, sources) => ownSources(record, sources).some((source) => coverageOf(source, record) === "available");

/** Whether a list of many companies' releases has had one about this company. */
export const hasAppearedIn = (state, { key }) => (state?.events ?? []).some((event) => event.sources.some((source) => source.key === key));

/** Whether the company's own releases would go unseen, as nothing says where it publishes them. */
function lacksOwnReleases(record, state, sources) {
  const own = ownSources(record, sources);
  const isUnknown = own.length > 0 && own.every((source) => ["unsupported", "not_applicable"].includes(coverageOf(source, record)));
  return isUnknown && !sources.some((source) => source.releasesOf === "country" && hasAppearedIn(state, source));
}

/** Whether it is time to look up where the company publishes: at once while that isn't known and weekly from then on, else monthly. */
function isLookDue(record, state, sources, { now }) {
  if (ownSources(record, sources).length === 0) return false;
  const isKnown = hasOwnReleases(record, sources);
  const last = state.look?.at ?? (isKnown ? record.addedAt : null);
  const days = LOOK_AGAIN_DAYS[state.look?.complete === false ? "unanswered" : isKnown ? "known" : "unknown"];
  return !last || now.getTime() - Date.parse(last) >= days * DAY_MS - SLACK_MS;
}

/**
 * Looks up where the companies publish for which that is due, a few per run.
 * @param findSources `(security, { fetcher, now })`, as findCompanySources in stock-sources.mjs
 * @returns how many were looked up
 */
async function lookUpSources(followed, states, { monitorStore, sources, findSources, fetcher, now, isTimeUp }) {
  let looks = 0;
  for (const saved of followed) {
    if (looks === LOOKS_PER_RUN || isTimeUp()) break;
    const record = withFound(saved, states.get(saved.id));
    if (!isLookDue(record, states.get(saved.id), sources, { now })) continue;
    const result = await findSources(record.security, { fetcher, now }).catch((error) => ({ identifiers: {}, problems: [error.message] }));
    if (!result) continue;
    if (result.outOfBudget) break;
    looks += 1;
    const complete = result.problems.length === 0;
    // What couldn't be looked up now stays as it was.
    const save = ({ found, ...state }) => ({
      ...state,
      look: { at: now.toISOString(), complete, problem: complete ? null : sanitizeError(result.problems[0]) },
      found: { identifiers: { ...found?.identifiers, ...result.identifiers }, name: result.name ?? found?.name ?? null, ticker: result.ticker ?? found?.ticker ?? null },
    });
    states.set(saved.id, monitorStore.mutate(saved.id, save));
  }
  return looks;
}

// --- What is due -------------------------------------------------------------------------

/**
 * The source checks due now: for each followed security, each source that can
 * cover it and that its monitoring settings switch on, whose interval has
 * passed and whose back-off (after a failure or a rate limit) has ended.
 * Most overdue first, so a long outage is caught up fairly.
 */
export function dueChecks(records, states, sources, { now, settings, force = false }) {
  const due = [];
  for (const record of records) {
    if (record.status !== "watching") continue;
    const state = states.get(record.id) ?? emptyMonitorState(record.id);
    for (const source of sources) {
      if (!source.enabledFor(record.monitoring)) continue;
      if (source.coverage(record.security).status !== "available") continue;
      const notes = notesOn(source, record, state);
      const interval = settings.checkEveryMinutes[source.kind] * 60_000;
      // A check the user asked for skips the interval, but never a source's request to slow down.
      const nextAt = force ? (notes?.retryAfter ? Date.parse(notes.retryAfter) : 0) : nextCheckAt(notes, interval);
      if (nextAt > now.getTime()) continue;
      due.push({ record, source, notes, overdueMs: now.getTime() - nextAt, interval });
    }
  }
  // Official sources first within the same moment, so a report is known before news about it arrives.
  const kindOrder = (entry) => SOURCE_KINDS.indexOf(entry.source.kind);
  return due.sort((left, right) => right.overdueMs - left.overdueMs || left.record.id.localeCompare(right.record.id) || kindOrder(left) - kindOrder(right) || left.source.key.localeCompare(right.source.key));
}

function nextCheckAt(notes, interval) {
  if (!notes?.lastAttemptAt) return 0;
  const retryAfter = notes.retryAfter ? Date.parse(notes.retryAfter) : 0;
  return Math.max(Date.parse(notes.lastAttemptAt) + interval - SLACK_MS, retryAfter);
}

// --- One source check --------------------------------------------------------------------

/** When all of a source was last read. */
const lastCompleteAt = (notes) => notes?.lastCompleteAt ?? notes?.lastSuccessAt ?? null;

/** One more check that left something of the source unread: since when that is so, and how many checks have found it so. */
const troubled = (notes, now) => ({ lastCompleteAt: lastCompleteAt(notes), troubleSince: notes?.troubleSince ?? now.toISOString(), troubleChecks: (notes?.troubleChecks ?? 0) + 1 });

/** Notes after a check that worked. When part of the source couldn't be read (`partial`), what was read is kept, and the source is not called healthy. */
function successNotes(notes, result, { now, latestItemAt }) {
  const at = now.toISOString();
  const completeAt = lastCompleteAt(notes);
  // The list starts after the last complete check: what came out in between is not in it.
  const unseen = !result.partial && completeAt && result.listStartsAt > completeAt ? [{ from: completeAt, to: result.listStartsAt }] : [];
  return {
    ...(notes ?? {}),
    lastAttemptAt: at,
    lastSuccessAt: at,
    ...(result.partial ? troubled(notes, now) : { lastCompleteAt: at, troubleSince: null, troubleChecks: 0 }),
    unseen: [...(notes?.unseen ?? []), ...unseen].slice(-UNSEEN_KEPT),
    latestItemAt: latestItemAt ?? notes?.latestItemAt ?? null,
    health: result.partial ? "partial" : "ok",
    lastError: result.partial ? sanitizeError(result.partial) : null,
    consecutiveFailures: 0,
    retryAfter: null,
    // Until all of the source has been read once, what it shows of the time before is history.
    baselineDone: Boolean(notes?.baselineDone) || !result.partial,
    etag: result.etag ?? notes?.etag ?? null,
    lastModified: result.lastModified ?? notes?.lastModified ?? null,
    cursor: result.cursor ?? notes?.cursor ?? null,
  };
}

/**
 * Notes after a failed check: health falls with repeated failures, and the
 * pause before the next try grows. A source that says how long to wait is left
 * alone for that long, but asked again after a day whatever it says.
 */
function failureNotes(notes, result, { now, interval }) {
  const failures = (notes?.consecutiveFailures ?? 0) + 1;
  const longest = Math.max(interval, result.status === "blocked" ? LONGEST_PAUSE_MS.refused : LONGEST_PAUSE_MS.failed);
  const pause = Math.min(interval * 2 ** Math.min(failures - 1, 6), longest) - SLACK_MS;
  const asked = Math.min(retryAfterMs(result.retryAfter, now), DAY_MS - SLACK_MS);
  return {
    ...(notes ?? {}),
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: notes?.lastSuccessAt ?? null,
    ...troubled(notes, now),
    latestItemAt: notes?.latestItemAt ?? null,
    health: result.status === "blocked" ? "blocked" : failures >= 3 ? "failing" : "degraded",
    lastError: sanitizeError(result.reason ?? result.status),
    lastErrorStatus: result.status,
    consecutiveFailures: failures,
    retryAfter: new Date(now.getTime() + Math.max(pause, asked)).toISOString(),
    baselineDone: notes?.baselineDone ?? false,
  };
}

export function sanitizeError(text) {
  return String(text ?? "unknown")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/[\u{0}-\u{1f}\u{7f}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, ERROR_MAX);
}

/**
 * Stores what one successful check found. New events are flagged: `baseline`
 * when they are history, `catchUp` when they came out during a pause of more
 * than two intervals and so are found late, and `missed` when they are older
 * than the catch-up window.
 */
export function recordCheck(state, { record, source, result, now, settings, interval }) {
  const notes = notesOn(source, record, state);
  const first = !notes?.baselineDone;
  const completeAt = lastCompleteAt(notes);
  const catchUp = !first && completeAt !== null && now.getTime() - Date.parse(completeAt) > 2 * interval;
  const lastSuccessMs = notes?.lastSuccessAt ? Date.parse(notes.lastSuccessAt) : null;
  const windowStart = now.getTime() - settings.limits.catchUpDays * DAY_MS;
  const followedMs = Date.parse(record.addedAt ?? "");
  // A release from after the user began to follow the stock is news to them, also when its source only now works for the first time.
  const isHistory = (candidate) => first && !(source.kind === "disclosures" && Date.parse(candidate.publishedAt ?? "") > followedMs);
  const candidates = (result.items ?? [])
    .slice(0, settings.limits.maxItemsPerCheck)
    .map((item) => normalizeItem({ ...item, sourceKey: source.key, sourceName: source.name, evidence: item.evidence ?? source.evidence }, { watchId: record.id, security: record.security, now }))
    .filter(Boolean);
  const merged = mergeEvents(state.events, candidates, { watchId: record.id, baseline: isHistory, now });
  for (const event of merged.added) {
    if (event.baseline) continue;
    const publishedMs = Date.parse(event.publishedAt ?? "");
    if ((catchUp || first) && !(publishedMs > now.getTime() - 2 * interval)) event.catchUp = true;
    // Found late and published before the catch-up window: kept, but as missed, never as news.
    if (Number.isFinite(publishedMs) && publishedMs < windowStart) event.missed = true;
    // A source can surface an old item at any time, such as a page that changed order.
    if (!catchUp && Number.isFinite(publishedMs) && lastSuccessMs !== null && publishedMs < lastSuccessMs - 7 * DAY_MS) event.missed = true;
  }
  const latestItemAt = candidates.map((candidate) => candidate.publishedAt).filter(Boolean).sort().at(-1) ?? null;
  state.sources[source.key] = { ...successNotes(notes, result, { now, latestItemAt: latestItemAt && (!notes?.latestItemAt || latestItemAt > notes.latestItemAt) ? latestItemAt : notes?.latestItemAt ?? null }), place: placeOf(source, record) };

  // Report dates: from a calendar source, and from the company's own date notices ("publishes its interim report on 28 October").
  const today = localDate(now, settings.timezone);
  const announced = merged.added
    .filter((event) => event.type === "report_notice" && (event.evidence === "official_disclosure" || event.evidence === "company_release"))
    .map((event) => {
      const date = noticeDate(event.title, { publishedAt: event.publishedAt });
      const report = detectReport(event.title, { notice: true, publishedAt: date });
      if (!date || !report || date < today) return null;
      return { kind: report.kind, fiscalYear: report.fiscalYear, period: report.period, date, time: null, status: "confirmed", url: event.sources[0]?.url ?? null };
    })
    .filter(Boolean);
  let events = merged.events;
  const added = [...merged.added];
  if (result.calendar || announced.length > 0) {
    const before = new Map(state.calendar.entries.map((entry) => [entry.key, entry.date]));
    state.calendar = mergeCalendar(state.calendar, [...(result.calendar ?? []), ...announced], { now, source });
    // A moved date is worth knowing: it becomes an event of its own, once per new date.
    const moves = state.calendar.entries
      .filter((entry) => before.has(entry.key) && before.get(entry.key) !== entry.date)
      .map((entry) => ({ sourceKey: source.key, sourceName: source.name, evidence: "official_disclosure", note: "report_date_changed", documentId: `calendar:${entry.key}:${entry.date}`, title: `Report date moved: ${entry.kind.replace("_", "-")} report${entry.period ? ` ${periodName(entry, entry.date)}` : ""} from ${before.get(entry.key)} to ${entry.date}`, publishedAt: now.toISOString() }))
      .map((item) => normalizeItem(item, { watchId: record.id, security: record.security, now }));
    if (moves.length > 0) {
      const movedEvents = mergeEvents(events, moves, { watchId: record.id, baseline: false, now });
      events = movedEvents.events;
      added.push(...movedEvents.added);
    }
  }
  state.events = pruneEvents(events, { room: settings.limits.eventsKeptPerSecurity, now });
  const kept = new Set(state.events.map(({ id }) => id));
  return { added: added.filter(({ id }) => kept.has(id)), merged: merged.merged };
}

/**
 * The events that stay in a stock's notes: the latest official ones of two
 * years, for comparisons with earlier reports, and the latest news and forum
 * talk of three months, in a third of the room, as there can be dozens of
 * articles a day. What goes is always the oldest of its kind. A source that
 * still lists it brings it back at every check, but never past this point: so
 * it isn't new again.
 */
function pruneEvents(events, { room, now }) {
  const at = (event) => Date.parse(event.publishedAt ?? event.discoveredAt) || 0;
  const latest = (kind, count, days) =>
    events
      .filter((event) => kind(event) && now.getTime() - at(event) < days * DAY_MS)
      .sort((left, right) => at(right) - at(left))
      .slice(0, count);
  const isTalk = ({ evidence }) => evidence === "news" || evidence === "forum";
  const forTalk = Math.floor(room / 3);
  const kept = new Set([...latest((event) => !isTalk(event), room - forTalk, OFFICIAL_KEPT_DAYS), ...latest(isTalk, forTalk, TALK_KEPT_DAYS)]);
  return events.filter((event) => kept.has(event));
}

// --- Report calendar -------------------------------------------------------------------------

export const CALENDAR_STATUSES = Object.freeze(["confirmed", "estimated"]);

/**
 * Merges announced report dates into the security's calendar. An entry is one
 * upcoming report (kind and period). A changed date keeps the earlier one as
 * `previousDate`, and the change is noted for the event list. Nothing here
 * invents a date: an entry exists only when a source stated it.
 */
export function mergeCalendar(calendar, found, { now, source }) {
  const entries = calendar.entries.map((entry) => ({ ...entry }));
  for (const item of found) {
    const key = `${item.kind}:${item.fiscalYear ?? ""}:${item.period ?? ""}`;
    const existing = entries.find((entry) => entry.key === key);
    const status = CALENDAR_STATUSES.includes(item.status) ? item.status : "estimated";
    if (!existing) {
      entries.push({ key, kind: item.kind, fiscalYear: item.fiscalYear ?? null, period: item.period ?? null, date: item.date, time: item.time ?? null, status, source: { key: source.key, name: source.name, url: item.url ?? null }, firstSeenAt: now.toISOString(), lastSeenAt: now.toISOString(), previousDate: null, changedAt: null });
      continue;
    }
    // A confirmed date is not replaced by an estimate.
    if (existing.status === "confirmed" && status === "estimated") continue;
    if (existing.date !== item.date) {
      existing.previousDate = existing.date;
      existing.changedAt = now.toISOString();
      existing.date = item.date;
    }
    Object.assign(existing, { time: item.time ?? existing.time, status, lastSeenAt: now.toISOString(), source: { key: source.key, name: source.name, url: item.url ?? existing.source?.url ?? null } });
  }
  return { entries, checkedAt: now.toISOString() };
}

/** The reports that come out on an announced day; the annual report follows whenever it is printed. */
const DATED_KINDS = ["interim", "half_year", "year_end", "business_review", "earnings_release"];

/** The next report date on or after today, or null when no source has stated one. */
export function nextReportDate(calendar, { today, events = [] }) {
  // A report already published is not upcoming, even on its own date.
  const published = new Set(events.filter((event) => event.type === "report" && event.report).map((event) => reportIdentity(event.report)).filter(Boolean));
  return (
    (calendar?.entries ?? [])
      .filter((entry) => entry.date >= today && DATED_KINDS.includes(entry.kind))
      .filter((entry) => !published.has(reportIdentity(entry)))
      .sort((left, right) => left.date.localeCompare(right.date))[0] ?? null
  );
}

// --- Reports that don't come ---------------------------------------------------------------------

/** How many days late a report is before it is worth a word: a third party's date can be a day off. */
const MISSING_AFTER_DAYS = { confirmed: 1, estimated: 2 };
const MISSING_UNTIL_DAYS = 14;
/**
 * A report can also come before its date. Any that comes within this time is the one that was due, whatever period its
 * headline gives: a headline can name the wrong one, and two reports of a company are never this close.
 */
const EARLY_DAYS = 21;
const missingReportId = (entry) => `missing:${entry.key}:${entry.date}`;
const daysAfter = (entry, at, timezone) => (Date.parse(localDate(new Date(at), timezone)) - Date.parse(entry.date)) / DAY_MS;

/**
 * The reports that were due and haven't been found, although the company's releases have been read since: while they
 * can't be, the user hears of that instead. A date that had passed when it was first seen is history, and of two dates
 * for one report the company's own counts.
 */
function missingReports(record, state, sources, { now, timezone }) {
  if (!record.monitoring.reports) return [];
  const whose = hasOwnReleases(record, sources) ? "company" : "country";
  const readAt = sources
    .filter((source) => source.releasesOf === whose && source.enabledFor(record.monitoring) && coverageOf(source, record) === "available")
    .map((source) => lastCompleteAt(notesOn(source, record, state)))
    .filter(Boolean);
  const reports = state.events.filter((event) => event.type === "report" && event.report?.kind !== "annual");
  const byOwnDateFirst = [...state.calendar.entries].sort((left, right) => CALENDAR_STATUSES.indexOf(left.status) - CALENDAR_STATUSES.indexOf(right.status));
  const isFirst = (entry) => byOwnDateFirst.find((other) => other.key === entry.key || (reportIdentity(other) && reportIdentity(other) === reportIdentity(entry))) === entry;
  return byOwnDateFirst.filter(isFirst).filter((entry) => {
    const days = daysAfter(entry, now, timezone);
    return (
      DATED_KINDS.includes(entry.kind) &&
      days >= MISSING_AFTER_DAYS[entry.status] &&
      days <= MISSING_UNTIL_DAYS &&
      daysAfter(entry, entry.firstSeenAt, timezone) <= 0 &&
      readAt.some((at) => daysAfter(entry, at, timezone) > 0) &&
      !reports.some((event) => daysAfter(entry, event.publishedAt ?? event.discoveredAt, timezone) >= -EARLY_DAYS)
    );
  });
}

/** Keeps a note among the stock's events of each report that hasn't come, while that is news: how many are new. */
function noteMissingReports(record, state, sources, { monitorStore, now, timezone }) {
  const missing = missingReports(record, state, sources, { now, timezone });
  const isOver = (event) => event.type === "report_missing" && !missing.some((entry) => missingReportId(entry) === event.sources[0].documentId);
  const isNoted = (entry) => state.events.some((event) => event.type === "report_missing" && event.sources[0].documentId === missingReportId(entry));
  const notes = missing
    .filter((entry) => !isNoted(entry))
    .map((entry) => {
      const name = reportLabel({ report: entry, publishedAt: entry.date });
      return { sourceKey: entry.source.key, sourceName: entry.source.name, evidence: "official_disclosure", note: "report_missing", documentId: missingReportId(entry), title: `${name[0].toUpperCase()}${name.slice(1)}, due ${entry.date}`, publishedAt: now.toISOString() };
    })
    .map((item) => normalizeItem(item, { watchId: record.id, security: record.security, now }));
  if (notes.length > 0 || state.events.some(isOver)) {
    monitorStore.mutate(record.id, (current) => ({ ...current, events: mergeEvents(current.events.filter((event) => !isOver(event)), notes, { watchId: record.id, now }).events }));
  }
  return notes.length;
}

/** What the note of a missing report is about: the report's date, and a release from then whose headline doesn't say what it is. */
export function missingReport(event, state, { timezone }) {
  const entry = state.calendar.entries.find((candidate) => missingReportId(candidate) === event.sources[0].documentId);
  const unnamed = state.events.filter((other) => other.type === "other_disclosure" && other.publishedAt && [0, 1].includes(daysAfter(entry, other.publishedAt, timezone)));
  return { entry, maybe: unnamed.sort((left, right) => left.publishedAt.localeCompare(right.publishedAt))[0] ?? null };
}

// --- The run -----------------------------------------------------------------------------------

/**
 * The checking phase of one scheduled run. Returns NO_REPLY and a report in
 * counts and outcomes: this phase only records, and the alert phase
 * (stock-alerts.mjs) decides what to send. `sources` are the adapters (see
 * stock-sources.mjs), and `findSources` looks up which of them a company uses
 * (findCompanySources there); `fetcher` comes from createSourceFetcher.
 * `reserveSeconds` keeps that much of the job's time for the alert phase.
 */
export async function runStockMonitor({ watchlistStore, monitorStore, settings, policy, sources, findSources = null, fetcher, now = new Date(), scheduled = true, only = null, force = false, clock = Date.now, reserveSeconds = 0 }) {
  // Checks stop starting two minutes (plus the reserve) before the job's own timeout; what is left is deferred to the next run.
  const deadline = clock() + (settings.jobTimeoutSeconds - 120 - reserveSeconds) * 1000;
  const today = localDate(now, settings.timezone);
  const report = { today, scheduled, authorized: true, followed: 0, lookedUp: 0, due: 0, checked: 0, deferred: 0, added: 0, merged: 0, baseline: 0, catchUp: 0, missed: 0, failures: [], requests: 0, issues: [] };
  const authorization = monitorAuthorization(policy, { today });
  if (!authorization.authorized && scheduled) {
    report.authorized = false;
    report.issues.push(authorization.reason);
    return { text: "NO_REPLY", report };
  }

  const { records, issues } = watchlistStore.listWithIssues();
  for (const issue of issues) report.issues.push(issue.message);
  const saved = records.filter((record) => record.status === "watching" && (!only || only.includes(record.id))).slice(0, settings.limits.maxSecurities);
  report.followed = saved.length;
  const states = new Map();
  for (const record of saved) {
    try {
      states.set(record.id, monitorStore.read(record.id) ?? emptyMonitorState(record.id));
    } catch (error) {
      report.issues.push(error.message);
    }
  }
  const readable = saved.filter((record) => states.has(record.id));
  if (findSources) report.lookedUp = await lookUpSources(readable, states, { monitorStore, sources, findSources, fetcher, now, isTimeUp: () => clock() > deadline });
  const followed = readable.map((record) => withFound(record, states.get(record.id)));
  const due = dueChecks(followed, states, sources, { now, settings, force });
  report.due = due.length;
  const work = due.slice(0, settings.limits.maxSourceChecksPerRun);
  report.deferred = due.length - work.length;

  for (const item of work) {
    const { record, source, notes, interval } = item;
    if (clock() > deadline) {
      report.deferred += 1;
      continue;
    }
    let result;
    try {
      result = await source.check(record.security, { fetcher, notes, now, settings, maxRequests: settings.limits.maxRequestsPerCheck });
    } catch (error) {
      result = { status: "error", reason: error.message };
    }
    if (result.status === "budget") {
      report.deferred += 1;
      continue;
    }
    report.checked += 1;
    const ok = result.status === "ok" || result.status === "not_modified";
    const outcome = monitorStore.mutate(record.id, (state) => {
      if (!ok) {
        state.sources[source.key] = { ...failureNotes(notesOn(source, record, state), result, { now, interval }), place: placeOf(source, record) };
        return state;
      }
      item.outcome = recordCheck(state, { record, source, result: result.status === "not_modified" ? { ...result, items: [] } : result, now, settings, interval });
      return state;
    });
    states.set(record.id, outcome);
    if (!ok) {
      report.failures.push({ watchId: record.id, source: source.key, status: result.status, reason: sanitizeError(result.reason ?? result.status) });
      continue;
    }
    if (result.partial) report.failures.push({ watchId: record.id, source: source.key, status: "partial", reason: sanitizeError(result.partial) });
    const { added, merged } = item.outcome;
    const count = (flag) => added.filter((event) => event[flag]).length;
    report.added += added.length - count("baseline");
    report.baseline += count("baseline");
    report.merged += merged.length;
    report.catchUp += count("catchUp");
    report.missed += count("missed");
  }
  for (const record of followed) report.added += noteMissingReports(record, states.get(record.id), sources, { monitorStore, now, timezone: settings.timezone });
  report.documents = await confirmReportDocuments({ followed, monitorStore, sources, fetcher, now, settings, deadline, clock });
  report.requests = fetcher.requestsUsed();

  if (scheduled) {
    // Notes of securities that are no longer on the watchlist go with them.
    const known = new Set([...records.map((record) => record.id), ...issues.map((issue) => issue.id).filter(Boolean)]);
    for (const watchId of monitorStore.ids()) if (!known.has(watchId)) monitorStore.remove(watchId);
  }
  if (scheduled || report.requests > 0) {
    // The heartbeat is only a scheduled run's; the robots.txt rules read meanwhile are kept either way.
    monitorStore.withLock(() => {
      const global = monitorStore.readGlobal();
      const robots = fetcher.robots ?? global.robots;
      if (!scheduled) return monitorStore.writeGlobal({ ...global, robots });
      const lastRun = { at: now.toISOString(), followed: report.followed, due: report.due, checked: report.checked, deferred: report.deferred, added: report.added, baseline: report.baseline, failures: report.failures.length, requests: report.requests, issues: report.issues.length };
      return monitorStore.writeGlobal({ ...global, lastRunAt: now.toISOString(), lastRun, robots });
    });
  }
  return { text: "NO_REPLY", report };
}

/**
 * Whether newly published reports can actually be retrieved: for a report
 * found in the last three days whose release links its document (the report
 * PDF, the filing), the first 2 kB are read, which shows that it is there and
 * what it is. A few per run; the rest wait for the next run. The document is
 * never stored.
 */
async function confirmReportDocuments({ followed, monitorStore, sources, fetcher, now, settings, deadline, clock }) {
  const outcome = { checked: 0, retrieved: 0, failed: 0 };
  const bySource = new Map(sources.map((source) => [source.key, source]));
  const pending = [];
  for (const record of followed) {
    let state;
    try {
      state = monitorStore.read(record.id);
    } catch {
      continue;
    }
    for (const event of state?.events ?? []) {
      if (event.baseline || event.type !== "report" || !event.report || event.report.documentRetrieved !== null) continue;
      if (now.getTime() - Date.parse(event.discoveredAt) > 3 * 86_400_000) continue;
      const withDocument = event.sources.find((entry) => entry.documents?.length > 0 && bySource.get(entry.key)?.documentHosts);
      if (withDocument) pending.push({ record, event, link: withDocument.documents[0], source: bySource.get(withDocument.key) });
    }
  }
  for (const { record, event, link, source } of pending.slice(0, settings.limits.documentChecksPerRun)) {
    if (clock() > deadline) break;
    const page = await fetcher.get(link, { hosts: source.documentHosts, ...(source.userAgent ? { userAgent: source.userAgent } : {}), accept: "application/pdf, text/html;q=0.9, */*;q=0.5", firstBytes: 2048 });
    if (page.status === "budget") break;
    const retrieved = page.status === "ok";
    const type = !retrieved ? null : page.body.startsWith("%PDF") ? "pdf" : /<!doctype html|<html/i.test(page.body.slice(0, 1000)) ? "html" : "other";
    outcome.checked += 1;
    outcome[retrieved ? "retrieved" : "failed"] += 1;
    monitorStore.mutate(record.id, (state) => {
      const stored = state.events.find((candidate) => candidate.id === event.id);
      if (!stored?.report) return null;
      stored.report = { ...stored.report, documentRetrieved: retrieved, document: { url: link, type, checkedAt: now.toISOString(), problem: retrieved ? null : sanitizeError(page.reason ?? page.status) } };
      return state;
    });
  }
  return outcome;
}

// --- Views ---------------------------------------------------------------------------------------

const NO_OWN_RELEASES = Object.freeze({ label: "The company's own releases", problem: "I haven't found where it publishes them" });
const HEALTH_TEXT = { partial: "checked only in part", degraded: "failing", failing: "failing", blocked: "refused" };

/** "failing since 14 Dec, 10:07" */
function troubleText(notes, timezone) {
  return `${HEALTH_TEXT[notes.health] ?? "failing"}${notes.troubleSince ? ` since ${formatTime(notes.troubleSince, timezone)}` : ""}`;
}

/** What was wrong at the last check, to go inside a sentence. */
export function sourceProblem(notes) {
  return (notes.lastError ?? "unknown error").replace(/\.$/, "");
}

/** What a source's list was too short to show since `afterMs`: the latest such time, and how many there were before it. Null when it showed everything. */
function unseenText(notes, { afterMs, timezone }) {
  const unseen = (notes.unseen ?? []).filter(({ to }) => Date.parse(to) > afterMs);
  if (unseen.length === 0) return null;
  const { from, to } = unseen.at(-1);
  const before = unseen.length - 1;
  return `its list was too short to show what came out between ${formatTime(from, timezone)} and ${formatTime(to, timezone)}${before > 0 ? ` (and ${before} time${before === 1 ? "" : "s"} before that)` : ""}`;
}

/**
 * Per-source health for one security, in words: what was checked when, what
 * failed and since when, and what couldn't be seen in the last week. "Never
 * checked" is never shown as "nothing new".
 */
export function sourceHealthLines(saved, state, sources, { timezone = DEFAULT_TIMEZONE } = {}) {
  const record = withFound(saved, state);
  const lines = lacksOwnReleases(record, state, sources) ? [`${NO_OWN_RELEASES.label}: ${NO_OWN_RELEASES.problem}, so I could miss its reports and news.`] : [];
  for (const source of sources) {
    if (!source.enabledFor(record.monitoring)) continue;
    const coverage = source.coverage(record.security);
    // A company publishes through one distributor or two; that it isn't at the others is no gap.
    if (coverage.status === "not_applicable" || (coverage.status === "unsupported" && source.releasesOf === "company")) continue;
    if (coverage.status !== "available") {
      lines.push(`${source.label}: ${coverage.note}.`);
      continue;
    }
    const notes = notesOn(source, record, state);
    if (!notes?.lastAttemptAt) {
      lines.push(`${source.label}: not checked yet.`);
      continue;
    }
    const success = notes.lastSuccessAt ? `last checked ${formatTime(notes.lastSuccessAt, timezone)}` : "never checked successfully";
    const parts = [notes.health === "ok" ? null : `${troubleText(notes, timezone)} (${sourceProblem(notes)})`, success, unseenText(notes, { afterMs: Date.parse(notes.lastAttemptAt) - 7 * DAY_MS, timezone })];
    lines.push(`${source.label}: ${parts.filter(Boolean).join("; ")}.`);
  }
  return lines;
}

/**
 * The followed sources that are not fully checked for a security: never
 * checked yet, failing, refused, or checked only in part. Whatever they would
 * have found is unknown, so a view of "what's new" must say so, also about
 * what a list was too short to show since `unseenAfterMs`. So is what a
 * company publishes where I haven't found it.
 */
export function sourceGaps(saved, state, sources, { timezone = DEFAULT_TIMEZONE, unseenAfterMs = Infinity } = {}) {
  const record = withFound(saved, state);
  const gaps = lacksOwnReleases(record, state, sources) ? [{ key: "own-releases", ...NO_OWN_RELEASES }] : [];
  for (const source of sources) {
    if (!source.enabledFor(record.monitoring) || source.coverage(record.security).status !== "available") continue;
    const notes = notesOn(source, record, state);
    const gap = (problem) => gaps.push({ key: source.key, label: source.label, problem });
    if (!notes?.lastAttemptAt) {
      gap("not checked yet");
      continue;
    }
    if (notes.health !== "ok") gap(`${troubleText(notes, timezone)}: ${sourceProblem(notes)}`);
    const unseen = unseenText(notes, { afterMs: unseenAfterMs, timezone });
    if (unseen) gap(unseen);
  }
  return gaps;
}

export function formatTime(iso, timezone = DEFAULT_TIMEZONE) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/** A redacted view of the monitor: the job, the heartbeat, counts, and source health without company names. */
export function monitorStatusView({ watchlistStore, monitorStore, jobs, sources, now, settings }) {
  const { records, issues } = watchlistStore.listWithIssues();
  const view = { job: null, lastRunAt: null, lastRun: null, followed: 0, paused: 0, sources: {}, events: { total: 0, last24h: 0, baseline: 0 }, unreadableRecords: issues.length, unreadableNotes: 0 };
  if (Array.isArray(jobs)) {
    const matches = jobs.filter((job) => job.name === STOCK_MONITOR_JOB);
    view.job = matches.length === 0 ? { installed: false } : { installed: true, duplicates: matches.length > 1, enabled: matches.some((job) => job.enabled), nextRunAt: matches[0].nextRunAt, lastRunAt: matches[0].lastRunAt, lastStatus: matches[0].lastStatus };
  }
  try {
    const global = monitorStore.readGlobal();
    view.lastRunAt = global.lastRunAt;
    view.lastRun = global.lastRun;
  } catch {
    view.unreadableNotes += 1;
  }
  for (const saved of records) {
    if (saved.status !== "watching") {
      view.paused += 1;
      continue;
    }
    view.followed += 1;
    let state;
    try {
      state = monitorStore.read(saved.id);
    } catch {
      view.unreadableNotes += 1;
      continue;
    }
    const record = withFound(saved, state);
    for (const source of sources) {
      if (!source.enabledFor(record.monitoring)) continue;
      const coverage = source.coverage(record.security).status;
      if (coverage === "not_applicable") continue;
      const tally = (view.sources[source.key] ??= { label: source.label, ok: 0, failing: 0, notChecked: 0, unavailable: 0, lastSuccessAt: null });
      if (coverage !== "available") {
        tally.unavailable += 1;
        continue;
      }
      const notes = notesOn(source, record, state);
      if (!notes?.lastAttemptAt) tally.notChecked += 1;
      else if (notes.health === "ok") tally.ok += 1;
      else if (notes.health === "partial") tally.partial = (tally.partial ?? 0) + 1;
      else tally.failing += 1;
      if (notes?.lastSuccessAt && (!tally.lastSuccessAt || notes.lastSuccessAt > tally.lastSuccessAt)) tally.lastSuccessAt = notes.lastSuccessAt;
    }
    for (const event of state?.events ?? []) {
      view.events.total += 1;
      if (event.baseline) view.events.baseline += 1;
      else if (now.getTime() - Date.parse(event.discoveredAt) < 86_400_000) view.events.last24h += 1;
    }
  }
  return view;
}

export function formatMonitorStatus(view, { timezone = DEFAULT_TIMEZONE } = {}) {
  const lines = [];
  if (!view.job) lines.push("Stock monitor job: not checked.");
  else if (!view.job.installed) lines.push("Stock monitor job: not set up.");
  else lines.push(`Stock monitor job: ${view.job.enabled ? "on" : "off"}${view.job.duplicates ? " (more than one job has its name; remove the extra one)" : ""}${view.job.lastStatus ? `, last run ${view.job.lastStatus}` : ""}.`);
  lines.push(view.lastRunAt ? `Last run: ${formatTime(view.lastRunAt, timezone)}${view.lastRun ? ` (${view.lastRun.checked} source checks, ${view.lastRun.failures} failed, ${view.lastRun.deferred} deferred, ${view.lastRun.requests} requests)` : ""}.` : "Last run: never.");
  lines.push(`Followed: ${view.followed}${view.paused > 0 ? `, paused: ${view.paused}` : ""}.`);
  for (const tally of Object.values(view.sources)) {
    const parts = [`${tally.ok} ok`, tally.partial > 0 ? `${tally.partial} checked only in part` : null, tally.failing > 0 ? `${tally.failing} failing` : null, tally.notChecked > 0 ? `${tally.notChecked} not checked yet` : null, tally.unavailable > 0 ? `${tally.unavailable} not covered` : null].filter(Boolean);
    lines.push(`${tally.label}: ${parts.join(", ")}${tally.lastSuccessAt ? `; last success ${formatTime(tally.lastSuccessAt, timezone)}` : ""}.`);
  }
  lines.push(`Events: ${view.events.total} stored (${view.events.last24h} new in 24 h, ${view.events.baseline} history from first checks).`);
  if (view.unreadableRecords > 0 || view.unreadableNotes > 0) lines.push(`Unreadable: ${view.unreadableRecords} watchlist record(s), ${view.unreadableNotes} monitor note(s).`);
  return lines.join("\n");
}

// --- The scheduled job -------------------------------------------------------------------------

/** The one hourly command job. Its stdout is the alerts, announced to the allowlisted Telegram user; NO_REPLY sends nothing. */
export function buildStockMonitorJob(schedules, { telegramUserId, projectRoot, nodePath }) {
  if (!telegramUserId || !/^\d{5,}$/.test(String(telegramUserId))) throw new Error("TELEGRAM_USER_ID is required to install the stock monitor.");
  if (!projectRoot || !nodePath) throw new Error("The project root and a node path are required to install the stock monitor.");
  const settings = stockMonitorSettings(schedules);
  return {
    name: STOCK_MONITOR_JOB,
    description: "Hourly: checks public sources for the stocks you asked Hilla to follow, records what is new and messages you about what matters. A model runs only to analyse important official releases, a few a day; it never trades or changes the watchlist.",
    argv: [nodePath, "scripts/stocks.mjs", "monitor", "--scheduled"],
    cwd: projectRoot,
    schedule: { expr: `${settings.minute} * * * *`, tz: settings.timezone },
    timeoutSeconds: settings.jobTimeoutSeconds,
    delivery: { channel: "telegram", to: `telegram:${telegramUserId}`, accountId: "main" },
  };
}

/** `openclaw cron add|edit` arguments. Delivery is not best-effort, so a failed delivery fails the run. */
export function stockMonitorJobArgs(job, { edit = false } = {}) {
  return [
    "--name",
    job.name,
    "--description",
    job.description,
    "--cron",
    job.schedule.expr,
    "--tz",
    job.schedule.tz,
    "--exact",
    "--timeout-seconds",
    String(job.timeoutSeconds),
    "--announce",
    "--channel",
    job.delivery.channel,
    "--to",
    job.delivery.to,
    "--account",
    job.delivery.accountId,
    ...(edit ? ["--no-best-effort-deliver", "--enable"] : []),
    "--command-argv",
    JSON.stringify(job.argv),
    "--command-cwd",
    job.cwd,
  ];
}

/** How a live job differs from the one this repo installs; an empty list means it matches. */
export function stockMonitorJobMismatches(live, job) {
  const mismatches = [];
  if (!live.enabled) mismatches.push("enabled");
  if (live.payload?.kind !== "command") mismatches.push("payload.kind");
  if (JSON.stringify(live.payload?.argv ?? null) !== JSON.stringify(job.argv)) mismatches.push("payload.argv");
  if (live.payload?.cwd !== job.cwd) mismatches.push("payload.cwd");
  if (live.payload?.timeoutSeconds !== job.timeoutSeconds) mismatches.push("payload.timeoutSeconds");
  if (live.schedule?.kind !== "cron" || live.schedule.expr !== job.schedule.expr || live.schedule.timezone !== job.schedule.tz) mismatches.push("schedule");
  if (live.delivery?.mode !== "announce" || live.delivery.channel !== job.delivery.channel || live.delivery.to !== job.delivery.to || live.delivery.accountId !== job.delivery.accountId) mismatches.push("delivery");
  if (live.delivery?.bestEffort) mismatches.push("delivery.bestEffort");
  return mismatches;
}

/** Add, update or leave the job; more than one job with its name is refused, never guessed at. */
export function planStockMonitorInstall(existingJobs, job) {
  const matches = existingJobs.filter((candidate) => candidate.name === job.name);
  if (matches.length > 1) return { action: "refuse", problem: `${matches.length} live jobs are named ${job.name}; remove the extra ones first.` };
  if (matches.length === 0) return { action: "add", args: stockMonitorJobArgs(job) };
  const [live] = matches;
  const mismatches = stockMonitorJobMismatches(live, job);
  return mismatches.length === 0 ? { action: "unchanged", jobId: live.id } : { action: "edit", jobId: live.id, mismatches, args: stockMonitorJobArgs(job, { edit: true }) };
}

/** "Investor AB (INVE B, Nasdaq Stockholm)" for texts; re-exported so the CLI needs one import. */
export { describeSecurity };
