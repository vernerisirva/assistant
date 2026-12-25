/**
 * What of Hilla's local data may go, by the rules in config/housekeeping.json, and doing it.
 *
 * A look changes nothing. It gives what it found an id, and only what an id names can go, as long as it is still exactly
 * that. Caches, which come back by themselves, are deleted. The rest is first set aside in .openclaw/cleanup/<day>/, under
 * the path it had, and can be put back from there until the rules' days are over.
 *
 * What was said in the chat has no rule here, nor has what Hilla keeps for the user: memory, plans, contracts, stocks.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

export const HOUSEKEEPING_JOB = "Assistant housekeeping: monthly";
const ASIDE = "cleanup";
const DAY_MS = 24 * 3_600_000;
/** A database is made smaller when more than half of it is empty and that is at least this much: it is locked meanwhile. */
const WORTH_FREEING = 10_000_000;

const PAGE_CACHES = ["Cache", "Code Cache", "GPUCache", "DawnWebGPUCache", "DawnGraphiteCache"];
const BROWSER_CACHES = ["GraphiteDawnCache", "ShaderCache", "GrShaderCache", "optimization_guide_model_store"];
/** The files of one session: what was said, and the technical record of its turns. */
const SESSION_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(trajectory\.jsonl|trajectory-path\.json|jsonl(?:\..+)?)$/;

/**
 * Each rule: what it is about, how it goes, by which of the days, and the files or folders in question. One that is found
 * goes when nothing in it has changed for that long.
 */
const RULES = [
  {
    id: "log-space",
    what: "Empty space in the log databases of the Codex program. No entry is lost.",
    how: "compact",
    find: ({ codexHomes }) => codexHomes.flatMap((home) => listOf(home, /^logs_\d+\.sqlite$/)).filter((path) => emptySpace(path) >= WORTH_FREEING),
    measure: (path) => ({ bytes: emptySpace(path), files: 1, changed: 0 }),
  },
  {
    id: "browser-cache",
    what: "Pages the browser saved to load them faster. Its settings and sign-ins stay.",
    how: "delete",
    days: "caches",
    find: ({ stateDir }) =>
      listOf(join(stateDir, "browser")).map((browser) => join(browser, "user-data")).flatMap((folder) => [
        ...BROWSER_CACHES.map((name) => join(folder, name)),
        ...listOf(folder, /^(?:Default|Profile \d+)$/).flatMap((profile) => PAGE_CACHES.map((name) => join(profile, name))),
      ]),
  },
  {
    id: "plugin-copies",
    what: "Codex's copies of its plugin catalogue, which Hilla doesn't use.",
    how: "delete",
    days: "caches",
    find: ({ codexHomes }) => codexHomes.map((home) => join(home, ".tmp")),
  },
  {
    id: "compile-cache",
    what: "Compiled programs, kept to start faster.",
    how: "delete",
    days: "caches",
    find: ({ stateDir }) => filesIn(join(stateDir, "tmp/node-compile-cache")),
  },
  {
    id: "records",
    what: "Technical records of old turns: scheduled runs, and the tool calls behind the chat. What was said in the chat stays.",
    how: "set aside",
    days: "records",
    find: ({ stateDir, codexHomes }) => [
      ...listOf(join(stateDir, "agents")).flatMap((agent) => oldSessions(join(agent, "sessions"))),
      ...codexHomes.flatMap((home) => oldThreads(home, stateDir)),
    ],
  },
  {
    id: "old-settings",
    what: "Old copies of settings, jobs and stores, from before OpenClaw moved them. Nothing reads them.",
    how: "set aside",
    days: "oldSettings",
    find: ({ openclawDir, stateDir }) => [
      ...listOf(openclawDir, /^openclaw\.json\.bak(?:\.\d+)?$/),
      ...["cron", "routines"].flatMap((name) => filesIn(join(stateDir, name))).filter((path) => /\.bak(?:\.\w+)?$/.test(path)),
      ...filesIn(join(stateDir, "cron-backups")),
      ...listOf(stateDir, /^(?!(?:agents|browser|npm|tmp)$)/).flatMap(filesIn).filter((path) => path.endsWith(".migrated")),
      ...listOf(join(stateDir, "agents")).flatMap((agent) => listOf(join(agent, "sessions"), /^sessions\.json\..+\.migrated$/)),
    ],
  },
  {
    id: "set-aside",
    what: "What these rules have set aside before.",
    how: "delete",
    days: "setAside",
    find: ({ openclawDir }) => listOf(join(openclawDir, ASIDE), /^\d{4}-\d\d-\d\d$/),
    measure: (path) => ({ ...measure(path), changed: Date.parse(basename(path)) }),
  },
];

/**
 * What may go at a moment. Reads only.
 *
 * @returns `{ id, at, rules, bytes, files }`: per rule what it is about, how it goes and what was found, with paths from
 *   .openclaw/. `id` is null when nothing may go.
 */
export function lookAround({ openclawDir, stateDir, keptDays, at = new Date() }) {
  const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
  const places = { openclawDir, stateDir, codexHomes: [join(openclawDir, "agents"), join(stateDir, "agents")].flatMap((folder) => listOf(folder)).map((agent) => join(agent, "agent/codex-home")) };
  const isOurs = insideOf(openclawDir);
  const rules = RULES.map(({ id, what, how, days, find, measure: measureOne = measure }) => {
    const before = minute.getTime() - (days ? daysOf(keptDays, days) * DAY_MS : 0);
    const found = [...new Set(find(places))]
      .filter((path) => existsSync(path) && isOurs(path))
      .map((path) => ({ path: relative(openclawDir, path), ...measureOne(path) }))
      .filter(({ changed, files }) => files > 0 && changed < before)
      .toSorted((left, right) => (left.path < right.path ? -1 : 1));
    return { id, what, how, found, ...totalOf(found) };
  }).filter(({ found }) => found.length > 0);
  return { id: rules.length > 0 ? idOf(rules, minute) : null, at: minute.toISOString(), rules, ...totalOf(rules) };
}

/**
 * Does what a look showed, or nothing if that has changed since. One file that can't go doesn't keep the others.
 *
 * @returns `{ id, rules, left }`: per rule how much went and how, and what is still there and why
 */
export function cleanUp({ openclawDir, stateDir, keptDays, id, now = new Date() }) {
  const look = lookAround({ openclawDir, stateDir, keptDays, at: momentOf(id) });
  if (look.id !== id) throw new Error(`What may go is no longer what ${id} showed, so nothing was done. Look again: npm run housekeeping`);
  const left = [];
  const rules = look.rules.map(({ id: rule, how, found }) => {
    const gone = found.filter(({ path }) => {
      try {
        WAYS[how](join(openclawDir, path), { openclawDir, now });
        return true;
      } catch (error) {
        left.push({ path, why: error.code ?? error.message });
        return false;
      }
    });
    return { id: rule, how, ...totalOf(gone) };
  });
  return { id, rules, left };
}

/** Moves a file to .openclaw/cleanup/<day>/, under the path it had. False when one from there was set aside that day already. */
export const setAside = (path, { openclawDir, now = new Date() }) => moved(path, join(openclawDir, ASIDE, now.toISOString().slice(0, 10), relative(openclawDir, path)));

/** Puts back what was set aside on a day, except where there is something again. */
export function putBack({ openclawDir, day }) {
  const folder = join(openclawDir, ASIDE, day);
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !existsSync(folder)) throw new Error(`Nothing was set aside on ${day}. Days: ${listOf(join(openclawDir, ASIDE)).map((path) => basename(path)).join(", ") || "none"}.`);
  const files = filesIn(folder);
  const left = files.filter((path) => !moved(path, join(openclawDir, relative(folder, path)))).map((path) => relative(folder, path));
  if (left.length === 0) rmSync(folder, { recursive: true });
  return { day, files: files.length - left.length, left };
}

const WAYS = {
  delete: (path) => rmSync(path, { recursive: true }),
  "set aside": (path, places) => {
    if (!setAside(path, places)) throw new Error("already set aside today");
  },
  // The program that writes to it waits meanwhile, and loses nothing.
  compact: (path) => {
    const database = openDatabase(path);
    try {
      database.exec("PRAGMA busy_timeout = 5000; VACUUM; PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      database.close();
    }
  },
};

/** The records of sessions that are over. A chat's own words stay; without the index nothing says which are whose, so all stay. */
function oldSessions(folder) {
  let sessions;
  try {
    sessions = Object.entries(JSON.parse(readFileSync(join(folder, "sessions.json"), "utf8")));
  } catch {
    return [];
  }
  const inUse = new Set(sessions.map(([, { sessionId }]) => sessionId));
  const chats = new Set(sessions.filter(([key]) => !key.includes(":cron:")).flatMap(([, { usageFamilySessionIds = [] }]) => usageFamilySessionIds));
  return listOf(folder, SESSION_FILE).filter((path) => {
    const [, session, kind] = SESSION_FILE.exec(basename(path));
    return !inUse.has(session) && (kind.startsWith("trajectory") || !chats.has(session));
  });
}

/** Codex's records of turns, except of the threads that sessions go on with. When nothing says which those are, all stay. */
function oldThreads(home, stateDir) {
  const records = filesIn(join(home, "sessions")).filter((path) => basename(path).startsWith("rollout-"));
  const inUse = records.length > 0 ? threadsInUse(stateDir, basename(dirname(dirname(home)))) : [];
  return inUse.length > 0 ? records.filter((path) => !inUse.some((thread) => basename(path).includes(thread))) : [];
}

/** The Codex threads of an agent's sessions, by OpenClaw's index of its sessions and the store where it keeps their threads. */
function threadsInUse(stateDir, agent) {
  try {
    const sessions = Object.keys(JSON.parse(readFileSync(join(stateDir, "agents", agent, "sessions/sessions.json"), "utf8")));
    const database = openDatabase(join(stateDir, "state/openclaw.sqlite"), { readOnly: true });
    try {
      const entry = database.prepare("SELECT value_json FROM plugin_state_entries WHERE plugin_id = 'codex' AND namespace = 'app-server-thread-bindings' AND entry_key = ?");
      const found = sessions.map((key) => entry.get(`session-key:${agent}:${createHash("sha256").update(key).digest("base64url")}`)).filter(Boolean);
      return found.map(({ value_json: value }) => String(JSON.parse(value).binding.threadId));
    } finally {
      database.close();
    }
  } catch {
    return [];
  }
}

/** Node 22 warns with each use that its SQLite is experimental, which reads like a problem of this project's. */
function openDatabase(path, options = {}) {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    return new DatabaseSync(path, options);
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** Bytes of a database that hold nothing, by its own header: page size, pages in all, pages free. */
function emptySpace(path) {
  const header = Buffer.alloc(100);
  const file = openSync(path, "r");
  try {
    readSync(file, header, 0, header.length, 0);
  } finally {
    closeSync(file);
  }
  const [pages, free] = [header.readUInt32BE(28), header.readUInt32BE(36)];
  return free * 2 > pages ? free * (header.readUInt16BE(16) === 1 ? 65_536 : header.readUInt16BE(16)) : 0;
}

/** Bytes, files and the last change of a file, or of all there is in a folder. A link counts as itself. */
function measure(path) {
  const entry = lstatSync(path);
  if (!entry.isDirectory()) return { bytes: entry.size, files: 1, changed: entry.mtimeMs };
  const parts = listOf(path).map(measure);
  return { ...totalOf(parts), changed: Math.max(entry.mtimeMs, ...parts.map(({ changed }) => changed)) };
}

const totalOf = (parts) => ({ bytes: parts.reduce((sum, part) => sum + part.bytes, 0), files: parts.reduce((sum, part) => sum + part.files, 0) });

function listOf(folder, names = /^/) {
  return existsSync(folder) && lstatSync(folder).isDirectory() ? readdirSync(folder).filter((name) => names.test(name)).map((name) => join(folder, name)) : [];
}

/** The files in a folder and in the folders in it, or the file itself. */
const filesIn = (path) => (existsSync(path) && !lstatSync(path).isDirectory() ? [path] : listOf(path).flatMap(filesIn));

/** Whether a path really is in the folder. A link on the way can lead elsewhere, such as to the user's own Codex. */
function insideOf(root) {
  const real = realpathSync(root) + sep;
  const known = new Map();
  return (path) => {
    const folder = dirname(path);
    if (!known.has(folder)) known.set(folder, `${realpathSync(folder)}${sep}`.startsWith(real));
    return known.get(folder);
  };
}

function moved(from, to) {
  if (existsSync(to)) return false;
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  renameSync(from, to);
  return true;
}

/** The monthly job. What it prints goes to the user, and NO_REPLY is nothing. */
export function buildHousekeepingJob({ monthly, timezone, telegramUserId, projectRoot, nodePath }) {
  if (!/^\d{5,}$/.test(String(telegramUserId))) throw new Error("TELEGRAM_USER_ID is required to install the monthly clean-up.");
  const [, hour, minute] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(monthly.time) ?? [];
  if (!hour || !Number.isInteger(monthly.day) || monthly.day < 1 || monthly.day > 28) throw new Error("config/housekeeping.json: monthly needs a day from 1 to 28 and a time as HH:mm.");
  return {
    name: HOUSEKEEPING_JOB,
    description: "Monthly: removes old technical records and caches of Hilla's own, by the rules in config/housekeeping.json. No model, and no message unless it fails.",
    argv: [nodePath, "scripts/housekeeping.mjs", "monthly"],
    cwd: projectRoot,
    schedule: { expr: `${Number(minute)} ${Number(hour)} ${monthly.day} * *`, tz: timezone },
    timeoutSeconds: 600,
    delivery: { channel: "telegram", to: `telegram:${telegramUserId}`, accountId: "main" },
  };
}

/** "2.3 GB", "876 MB" */
export const sizeText = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${Math.ceil(bytes / 1e3)} KB`);

function daysOf(keptDays, name) {
  const days = keptDays?.[name];
  if (!Number.isInteger(days) || days < 7) throw new Error(`config/housekeeping.json: keptDays.${name} must be a whole number of days, 7 or more.`);
  return days;
}

function idOf(rules, at) {
  const digest = createHash("sha256");
  for (const { id, how, found } of rules) {
    digest.update(`${id}\n${how}\n`);
    // How much of a database is empty changes all the time, and nothing that matters goes with it.
    for (const { path, files, bytes, changed } of found) digest.update(`${path}\t${files}\t${how === "compact" ? "" : bytes}\t${changed}\n`);
  }
  return `HK-${at.toISOString().slice(0, 16).replaceAll(/[-:]/g, "")}-${digest.digest("hex").slice(0, 10)}`;
}

function momentOf(id) {
  const [, year, month, day, hour, minute] = /^HK-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)-[0-9a-f]{10}$/.exec(id) ?? [];
  if (!year) throw new Error(`${id} isn't the id of a look. npm run housekeeping gives one.`);
  return new Date(`${year}-${month}-${day}T${hour}:${minute}:00Z`);
}
