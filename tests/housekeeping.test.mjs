import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { installCommandJob } from "../scripts/lib/command-job.mjs";
import { HOUSEKEEPING_JOB, buildHousekeepingJob, cleanUp, lookAround, putBack, setAside, sizeText } from "../scripts/lib/housekeeping.mjs";
import { runHousekeepingCli } from "../scripts/housekeeping.mjs";
import { chatDatabase } from "./fixtures/chat-record.mjs";

const NOW = new Date("2026-12-25T17:30:20Z");
const POLICY = JSON.parse(readFileSync("config/housekeeping.json", "utf8"));
const { keptDays } = POLICY;
const CHAT = "11111111-1111-4111-8111-111111111111";
const EARLIER_CHAT = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";
const RUN_IN_USE = "44444444-4444-4444-8444-444444444444";
const THREAD_IN_USE = "55555555-5555-4555-8555-555555555555";
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A project with the given files under .openclaw/, as `{ path: days since its last change }`, each with its own path as its text. */
function project(files) {
  const root = mkdtempSync(join(tmpdir(), "hilla-housekeeping-"));
  roots.push(root);
  const openclawDir = join(root, ".openclaw");
  mkdirSync(join(openclawDir, "state"), { recursive: true });
  const home = { root, openclawDir, stateDir: join(openclawDir, "state") };
  for (const [path, days] of Object.entries(files)) put(home, path, days);
  if (Object.keys(files).some((path) => path.includes("/rollout-"))) knowThreads(home);
  return home;
}

/** What says which Codex threads are in use: OpenClaw's index of an agent's sessions, and the store where it keeps their threads. */
function knowThreads(home, threads = { "agent:personal:main": THREAD_IN_USE }, { agent = "personal", index = INDEX } = {}) {
  put(home, `state/agents/${agent}/sessions/sessions.json`, 0, index);
  mkdirSync(join(home.stateDir, "state"), { recursive: true });
  const database = new DatabaseSync(join(home.stateDir, "state/openclaw.sqlite"));
  database.exec("CREATE TABLE IF NOT EXISTS plugin_state_entries (plugin_id TEXT, namespace TEXT, entry_key TEXT, value_json TEXT)");
  const insert = database.prepare("INSERT INTO plugin_state_entries VALUES ('codex', 'app-server-thread-bindings', ?, ?)");
  for (const [key, threadId] of Object.entries(threads)) insert.run(`session-key:${agent}:${createHash("sha256").update(key).digest("base64url")}`, JSON.stringify({ version: 1, state: "active", binding: { threadId } }));
  database.close();
}
const KNOWS = ["state/agents/personal/sessions/sessions.json", "state/state/openclaw.sqlite"];

function put({ openclawDir }, path, days, text = path) {
  const file = join(openclawDir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  const time = new Date(NOW.getTime() - days * 24 * 3_600_000);
  // Folders too: one that has just got or lost a file is in use.
  for (let at = file; at !== openclawDir; at = dirname(at)) utimesSync(at, time, time);
}

/** The files in a folder, without the two that every made-up project with Codex threads has. */
const filesOf = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => relative(folder, join(entry.parentPath, entry.name))).filter((path) => !KNOWS.includes(path)).sort();
const look = (home, more = {}) => lookAround({ ...home, keptDays, at: NOW, ...more });
const foundBy = (result) => Object.fromEntries(result.rules.map(({ id, found }) => [id, found.map(({ path }) => path)]));
const clean = (home, more = {}) => cleanUp({ ...home, keptDays, id: look(home).id, now: NOW, ...more });

const sessions = (entries) => JSON.stringify(entries);
const INDEX = sessions({
  "agent:personal:main": { sessionId: CHAT, usageFamilySessionIds: [CHAT, EARLIER_CHAT] },
  "agent:personal:cron:job": { sessionId: RUN_IN_USE, usageFamilySessionIds: [RUN_IN_USE, RUN] },
});

/** One session's files, all of the same age. */
const sessionFiles = (id, days) => Object.fromEntries([".jsonl", ".trajectory.jsonl", ".trajectory-path.json"].map((end) => [`state/agents/personal/sessions/${id}${end}`, days]));

function withSessions(files) {
  const home = project(files);
  put(home, "state/agents/personal/sessions/sessions.json", 0, INDEX);
  return home;
}

describe("what may go", () => {
  it("takes caches nobody has used for 30 days, and leaves the browser's sign-ins and settings", () => {
    const browser = "state/browser/openclaw/user-data";
    const home = project({
      [`${browser}/Default/Cache/Cache_Data/a`]: 31,
      [`${browser}/Default/Code Cache/js/b`]: 31,
      [`${browser}/ShaderCache/c`]: 31,
      [`${browser}/Default/Cookies`]: 200,
      [`${browser}/Default/Login Data`]: 200,
      [`${browser}/Default/Local Storage/d`]: 200,
      [`${browser}/Local State`]: 200,
      "agents/admin/agent/codex-home/.tmp/plugins/e": 31,
      "state/agents/main/agent/codex-home/.tmp/plugins/f": 31,
      "agents/admin/agent/codex-home/auth.json": 200,
      "state/tmp/node-compile-cache/v24/g": 31,
      "state/tmp/node-compile-cache/v24/h": 29,
      "state/tmp/openclaw-501/gateway.lock": 200,
    });
    assert.deepEqual(foundBy(look(home)), {
      "browser-cache": [`${browser}/Default/Cache`, `${browser}/Default/Code Cache`, `${browser}/ShaderCache`],
      "plugin-copies": ["agents/admin/agent/codex-home/.tmp", "state/agents/main/agent/codex-home/.tmp"],
      "compile-cache": ["state/tmp/node-compile-cache/v24/g"],
    });
  });

  it("leaves a cache that is in use as a whole, also its old files", () => {
    const home = project({ "agents/admin/agent/codex-home/.tmp/plugins/old": 200, "state/browser/openclaw/user-data/Default/Cache/old": 200 });
    put(home, "agents/admin/agent/codex-home/.tmp/plugins/new", 3);
    put(home, "state/browser/openclaw/user-data/Default/Cache/new", 3);
    assert.deepEqual(foundBy(look(home)), {});
  });

  it("takes the technical records of turns older than 60 days, and never what was said in the chat", () => {
    const home = withSessions({ ...sessionFiles(EARLIER_CHAT, 200), ...sessionFiles(RUN, 61) });
    const at = "state/agents/personal/sessions";
    put(home, `${at}/${EARLIER_CHAT}.jsonl.reset.2026-06-01T02-00-00.000Z`, 200);
    assert.deepEqual(foundBy(look(home)).records, [
      `${at}/${EARLIER_CHAT}.trajectory-path.json`,
      `${at}/${EARLIER_CHAT}.trajectory.jsonl`,
      `${at}/${RUN}.jsonl`,
      `${at}/${RUN}.trajectory-path.json`,
      `${at}/${RUN}.trajectory.jsonl`,
    ]);
  });

  it("leaves records from the last 60 days, of a session in use, and files it doesn't know", () => {
    const home = withSessions({ ...sessionFiles(RUN, 59), ...sessionFiles(CHAT, 200), ...sessionFiles(RUN_IN_USE, 200), "state/agents/personal/sessions/notes.jsonl": 200, "state/agents/personal/sessions/skills-prompts/a.txt": 200 });
    assert.deepEqual(foundBy(look(home)), {});
  });

  it("leaves all records when the index of sessions is missing or can't be read", () => {
    const home = project(sessionFiles(RUN, 200));
    assert.deepEqual(foundBy(look(home)), {});
    put(home, "state/agents/personal/sessions/sessions.json", 0, '{"agent:personal:main": {"sess');
    assert.deepEqual(foundBy(look(home)), {});
  });

  it("takes Codex's own records of old turns, and nothing else of Codex's", () => {
    const codex = "agents/personal/agent/codex-home";
    const home = project({ [`${codex}/sessions/2026/06/01/rollout-a.jsonl`]: 200, [`${codex}/sessions/2026/12/01/rollout-b.jsonl`]: 24, [`${codex}/sessions/2026/06/01/other.txt`]: 200, [`${codex}/auth.json`]: 200, [`${codex}/config.toml`]: 200, [`${codex}/state_5.sqlite`]: 200 });
    assert.deepEqual(foundBy(look(home)), { records: [`${codex}/sessions/2026/06/01/rollout-a.jsonl`] });
  });

  it("leaves Codex's record of a chat that goes on, however long it has been silent", () => {
    const at = "agents/personal/agent/codex-home/sessions/2026/06/01/rollout-2026-06-01T08-00-00-";
    const home = project({ [`${at}${THREAD_IN_USE}.jsonl`]: 200, [`${at}66666666-6666-4666-8666-666666666666.jsonl`]: 200 });
    assert.deepEqual(foundBy(look(home)), { records: [`${at}66666666-6666-4666-8666-666666666666.jsonl`] });

    const [ofHealth, itsChat] = [RUN, CHAT].map((thread) => `${at.replace("personal", "health")}${thread}.jsonl`);
    for (const path of [ofHealth, itsChat]) put(home, path, 200);
    knowThreads(home, { "agent:health:main": CHAT }, { agent: "health", index: sessions({ "agent:health:main": { sessionId: "a" } }) });
    assert.deepEqual(foundBy(look(home)).records, [ofHealth, `${at}66666666-6666-4666-8666-666666666666.jsonl`], "each agent by its own sessions");

    // Since August 2026 OpenClaw has them in a database, and no index beside it.
    rmSync(join(home.openclawDir, KNOWS[0]));
    chatDatabase(home.stateDir, [{ at: NOW.getTime(), text: "Hej" }]);
    assert.deepEqual(foundBy(look(home)).records, [ofHealth, `${at}66666666-6666-4666-8666-666666666666.jsonl`]);
  });

  it("leaves all of Codex's records when nothing says which threads are in use", () => {
    const record = "agents/personal/agent/codex-home/sessions/2026/06/01/rollout-a.jsonl";
    const without = {
      "no index of sessions": (home) => rmSync(join(home.openclawDir, KNOWS[0])),
      "no store": (home) => rmSync(join(home.openclawDir, KNOWS[1])),
      "a store that can't be read": (home) => put(home, KNOWS[1], 0, "not a database"),
      "a store that knows none of the sessions": (home) => {
        rmSync(join(home.openclawDir, KNOWS[1]));
        knowThreads(home, { "agent:personal:other": THREAD_IN_USE });
      },
      "another agent's": (home) => {
        put(home, record.replace("personal", "health"), 200);
        rmSync(join(home.openclawDir, record));
      },
    };
    for (const [what, take] of Object.entries(without)) {
      const home = project({ [record]: 200 });
      assert.deepEqual(foundBy(look(home)), { records: [record] });
      take(home);
      assert.deepEqual(foundBy(look(home)), {}, what);
    }
  });

  it("takes copies of old settings and moved stores after 90 days, and leaves what is in use", () => {
    const home = project({
      "openclaw.json": 200,
      "openclaw.json.last-good": 200,
      "openclaw.json.bak": 91,
      "openclaw.json.bak.1": 89,
      "state/cron/jobs.json.migrated": 91,
      "state/cron/jobs.json.bak.20260611T160409346Z": 91,
      "state/cron-backups/20260723-job.json": 91,
      "state/routines/skips.json": 200,
      "state/routines/skips.json.bak.20260611T160409346Z": 91,
      "state/update-check.json.migrated": 91,
      "state/agents/main/sessions/sessions.json.telegram-messages.json.migrated": 91,
    });
    assert.deepEqual(foundBy(look(home)), {
      "old-settings": [
        "openclaw.json.bak",
        "state/agents/main/sessions/sessions.json.telegram-messages.json.migrated",
        "state/cron-backups/20260723-job.json",
        "state/cron/jobs.json.bak.20260611T160409346Z",
        "state/cron/jobs.json.migrated",
        "state/routines/skips.json.bak.20260611T160409346Z",
        "state/update-check.json.migrated",
      ],
    });
  });

  it("has no rule for what Hilla keeps for the user, however old", () => {
    const kept = {
      "state/memory/preferences.json": 900,
      "state/memory/preferences.json.bak": 900,
      "state/weekly-plan/wp-2026-W01.json": 900,
      "state/contracts/a.json": 900,
      "state/stock-watch/watchlist/a.json": 900,
      "state/feedback/feedback.jsonl": 900,
      "state/commands/2026-01.jsonl": 900,
      "state/credentials/telegram.json": 900,
      "state/state/openclaw.sqlite": 900,
      "state/media/inbound/a.jpg": 900,
      "state/npm/node_modules/codex/package.json": 900,
      "workspace-personal/AGENTS.md": 900,
    };
    assert.deepEqual(foundBy(look(project(kept))), {});
  });

  it("doesn't follow a link out of the folder, such as to the user's own Codex", () => {
    const home = project({ "agents/admin/agent/auth.json": 1 });
    const own = join(home.root, "own-codex");
    mkdirSync(join(own, ".tmp"), { recursive: true });
    mkdirSync(join(own, "sessions"), { recursive: true });
    for (const file of [".tmp/a", "sessions/rollout-a.jsonl"]) {
      writeFileSync(join(own, file), "mine");
      utimesSync(join(own, file), new Date(0), new Date(0));
    }
    utimesSync(join(own, ".tmp"), new Date(0), new Date(0));
    symlinkSync(own, join(home.openclawDir, "agents/admin/agent/codex-home"));
    assert.deepEqual(foundBy(look(home)), {});
  });

  it("wants whole numbers of days, a week or more", () => {
    const home = project({});
    for (const records of [undefined, 0, 6, 60.5, "60"]) assert.throws(() => look(home, { keptDays: { ...keptDays, records } }), /keptDays\.records must be a whole number of days, 7 or more/);
  });
});

describe("cleaning up", () => {
  const old = { "state/tmp/node-compile-cache/v24/a": 200, "agents/personal/agent/codex-home/sessions/2026/06/01/rollout-a.jsonl": 200, "openclaw.json": 200 };

  it("a look changes nothing, and gives the same id until something changes", () => {
    const home = project(old);
    const before = filesOf(home.openclawDir);
    const { id } = look(home);
    assert.match(id, /^HK-20261225T1730-[0-9a-f]{10}$/);
    assert.equal(look(home).id, id);
    assert.deepEqual(filesOf(home.openclawDir), before);
    put(home, "state/tmp/node-compile-cache/v24/b", 200);
    assert.notEqual(look(home).id, id);
    assert.equal(look(project({})).id, null);
  });

  it("deletes caches, and sets records aside under the path they had", () => {
    const home = project(old);
    const result = clean(home);
    assert.deepEqual(result.rules.map(({ id, how, files }) => [id, how, files]), [["compile-cache", "delete", 1], ["records", "set aside", 1]]);
    assert.deepEqual(result.left, []);
    assert.deepEqual(filesOf(home.openclawDir), ["cleanup/2026-12-25/agents/personal/agent/codex-home/sessions/2026/06/01/rollout-a.jsonl", "openclaw.json"]);
    assert.equal(look(home).id, null, "what is set aside isn't found again");
  });

  it("does nothing at all when what may go has changed since the look", () => {
    const home = project(old);
    const { id } = look(home);
    put(home, "state/tmp/node-compile-cache/v24/a", 200, "another text, with the old date");
    assert.throws(() => clean(home, { id }), /no longer what HK-\S+ showed/);
    put(home, "state/tmp/node-compile-cache/v24/a", 200);
    put(home, "state/tmp/node-compile-cache/v24/b", 200);
    const before = filesOf(home.openclawDir);
    assert.throws(() => clean(home, { id }), /no longer what HK-\S+ showed, so nothing was done/);
    for (const wrong of ["", "HK-1", "HK-20261225T1730-xyz"]) assert.throws(() => clean(home, { id: wrong }), /isn't the id of a look/);
    assert.deepEqual(filesOf(home.openclawDir), before);
  });

  it("does what was agreed to days later, and not what has grown old since", () => {
    const home = project({ ...old, "agents/personal/agent/codex-home/sessions/2026/10/28/rollout-b.jsonl": 58 });
    const later = new Date(NOW.getTime() + 5 * 24 * 3_600_000);
    const result = clean(home, { now: later });
    assert.deepEqual(result.rules.map(({ files }) => files), [1, 1]);
    assert.ok(existsSync(join(home.openclawDir, "agents/personal/agent/codex-home/sessions/2026/10/28/rollout-b.jsonl")));
    assert.ok(existsSync(join(home.openclawDir, "cleanup/2026-12-30")), "set aside on the day it happened");
  });

  it("puts back what was set aside, as it was, except where there is something again", () => {
    const records = "agents/personal/agent/codex-home/sessions/2026/06/01";
    const home = project({ [`${records}/rollout-a.jsonl`]: 200, [`${records}/rollout-b.jsonl`]: 200 });
    const changed = statSync(join(home.openclawDir, records, "rollout-a.jsonl")).mtimeMs;
    clean(home);
    put(home, `${records}/rollout-b.jsonl`, 0, "new");
    assert.deepEqual(putBack({ ...home, day: "2026-12-25" }), { day: "2026-12-25", files: 1, left: [`${records}/rollout-b.jsonl`] });
    assert.equal(readFileSync(join(home.openclawDir, records, "rollout-a.jsonl"), "utf8"), `${records}/rollout-a.jsonl`);
    assert.equal(statSync(join(home.openclawDir, records, "rollout-a.jsonl")).mtimeMs, changed);
    assert.equal(readFileSync(join(home.openclawDir, records, "rollout-b.jsonl"), "utf8"), "new");
    assert.ok(existsSync(join(home.openclawDir, "cleanup/2026-12-25", records, "rollout-b.jsonl")));
    for (const day of ["2026-12-24", "../state", ""]) assert.throws(() => putBack({ ...home, day }), /Nothing was set aside on .*Days: 2026-12-25\./);
  });

  it("puts back whole folders, such as those of an agent that is gone, hidden files and permissions included", () => {
    const home = project(Object.fromEntries(["agents/gone/agent/auth.json", "agents/gone/agent/codex-home/.state.json", "agents/gone/agent/codex-home/sessions/2026/05/01/rollout-a.jsonl", "workspace-gone/.openclaw/state.json", "workspace-gone/AGENTS.md", "workspace-personal/AGENTS.md"].map((path) => [path, 5])));
    chmodSync(join(home.openclawDir, "agents/gone/agent/auth.json"), 0o600);
    const all = () => filesOf(home.openclawDir).map((path) => [path, readFileSync(join(home.openclawDir, path), "utf8"), statSync(join(home.openclawDir, path)).mode, statSync(join(home.openclawDir, path)).mtimeMs]);
    const before = all();

    for (const folder of ["agents/gone", "workspace-gone"]) assert.equal(setAside(join(home.openclawDir, folder), { ...home, now: NOW }), true);
    assert.deepEqual(filesOf(home.openclawDir).filter((path) => !path.startsWith("cleanup/2026-12-25/")), ["workspace-personal/AGENTS.md"]);
    assert.deepEqual(putBack({ ...home, day: "2026-12-25" }), { day: "2026-12-25", files: 5, left: [] });
    assert.deepEqual(all(), before);
  });

  it("deletes for good what has been set aside for 30 days", () => {
    const home = project(old);
    clean(home);
    const days = (count) => ({ at: new Date(NOW.getTime() + count * 24 * 3_600_000) });
    assert.equal(look(home, days(29)).id, null, "the files are far older, but it counts from the day they were set aside");
    const { id, rules } = look(home, days(31));
    assert.deepEqual(rules.map(({ id: rule, how, files }) => [rule, how, files]), [["set-aside", "delete", 1]]);
    cleanUp({ ...home, keptDays, id, now: days(31).at });
    assert.deepEqual(filesOf(home.openclawDir), ["openclaw.json"]);
    put(home, "cleanup/2026-12-10/openclaw.json.bak", 200);
    assert.equal(look(home).id, null, "also when the folder itself looks older than its name says");
  });

  it("goes on past a file that can't go, and names it", () => {
    const home = project({ ...old, "state/tmp/node-compile-cache/v22/b": 200 });
    const locked = join(home.openclawDir, "state/tmp/node-compile-cache/v22");
    const { id } = look(home);
    chmodSync(locked, 0o500);
    try {
      const { rules, left } = cleanUp({ ...home, keptDays, id, now: NOW });
      assert.deepEqual(left.map(({ path, why }) => [path, /^(?:EACCES|EPERM)$/.test(why)]), [["state/tmp/node-compile-cache/v22/b", true]]);
      assert.deepEqual(rules.map(({ files }) => files), [1, 1]);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it("never puts one file over another that was set aside the same day", () => {
    const home = project(old);
    clean(home);
    const path = "agents/personal/agent/codex-home/sessions/2026/06/01/rollout-a.jsonl";
    put(home, path, 200, "another one");
    assert.deepEqual(clean(home).left, [{ path, why: "already set aside today" }]);
    assert.equal(readFileSync(join(home.openclawDir, path), "utf8"), "another one");
    assert.equal(readFileSync(join(home.openclawDir, "cleanup/2026-12-25", path), "utf8"), path);
  });

  /** A log database with entries of 10 KB each. */
  function logs(home, entries) {
    const path = join(home.openclawDir, "agents/personal/agent/codex-home/logs_2.sqlite");
    mkdirSync(dirname(path), { recursive: true });
    const database = new DatabaseSync(path);
    database.exec("PRAGMA journal_mode = WAL; CREATE TABLE logs (id INTEGER PRIMARY KEY, body BLOB)");
    database.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${entries}) INSERT INTO logs SELECT i, zeroblob(10000) FROM n`);
    return { path, database };
  }

  it("leaves a log database that is mostly full, or small", () => {
    const large = project({});
    const { database: mostlyFull } = logs(large, 3000);
    mostlyFull.exec("DELETE FROM logs WHERE id > 1700; PRAGMA wal_checkpoint(TRUNCATE)");
    assert.deepEqual(foundBy(look(large)), {}, "13 MB of 30 are empty");
    mostlyFull.close();

    const little = project({});
    const { database: small } = logs(little, 900);
    small.exec("DELETE FROM logs WHERE id > 5; PRAGMA wal_checkpoint(TRUNCATE)");
    assert.deepEqual(foundBy(look(little)), {}, "9 MB, nearly all empty");
    small.close();
  });

  it("frees the empty space in Codex's log database without losing an entry", () => {
    const home = project({});
    const { path, database } = logs(home, 1200);
    assert.deepEqual(foundBy(look(home)), {}, "a full one stays as it is");
    database.exec("DELETE FROM logs WHERE id > 50; PRAGMA wal_checkpoint(TRUNCATE)");
    const before = statSync(path).size;
    const [rule] = look(home).rules;
    assert.deepEqual([rule.id, rule.how, rule.bytes > 10_000_000], ["log-space", "compact", true]);
    const { id } = look(home);
    // Codex goes on writing, which changes nothing about what was agreed to.
    database.exec("INSERT INTO logs VALUES (2000, zeroblob(100000)); PRAGMA wal_checkpoint(TRUNCATE)");
    cleanUp({ ...home, keptDays, id, now: NOW });
    assert.ok(statSync(path).size < before / 10);
    assert.deepEqual({ ...database.prepare("SELECT count(*) AS entries, max(id) AS last FROM logs").get() }, { entries: 51, last: 2000 });
    database.close();
  });
});

describe("npm run housekeeping", () => {
  const files = { "state/tmp/node-compile-cache/v24/a": 200, "agents/personal/agent/codex-home/sessions/2026/06/01/rollout-a.jsonl": 200 };
  const run = (home, argv, more = {}) => runHousekeepingCli(argv, { root: home.root, env: { TELEGRAM_USER_ID: "123456789" }, policy: POLICY, now: NOW, ...more });
  const on = { ...POLICY, monthly: { ...POLICY.monthly, on: true } };

  it("prints nothing but its answer", () => {
    const home = project(files);
    const places = JSON.stringify({ openclawDir: home.openclawDir, stateDir: home.stateDir, keptDays });
    const code = `const { lookAround } = await import(${JSON.stringify(new URL("../scripts/lib/housekeeping.mjs", import.meta.url).href)}); console.log(lookAround(${places}).files); process.emitWarning("another");`;
    const { stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
    assert.equal(stdout, "2\n");
    assert.match(stderr, /^\(node:\d+\) Warning: another\n/, "no warning of Node's about its SQLite, and any other as ever");
  });

  it("shows by itself, and says how to do exactly that", async () => {
    const home = project(files);
    const text = await run(home, []);
    const { id } = look(home);
    assert.match(text, /^What may go by config\/housekeeping\.json\. This look has changed nothing\.\n/);
    assert.match(text, /compile-cache \(1 file\): /);
    assert.match(text, /Set aside for 30 days first, and put back with one command: records\./);
    assert.ok(text.endsWith(`npm run housekeeping -- apply ${id}`));
    assert.equal(JSON.parse(await run(home, ["--json"])).rules.length, 2);
    assert.match(await run(home, ["apply", id]), /compile-cache: deleted \(1 file\)\n.*records: set aside \(1 file\)/);
    assert.equal(await run(home, []), "Nothing may go by the rules in config/housekeeping.json.");
    assert.match(await run(home, ["undo", "2026-12-25"]), /^Put back what was set aside on 2026-12-25: 1 file\.$/);
  });

  it("refuses what it doesn't know, before doing anything", async () => {
    const home = project(files);
    for (const argv of [["clean"], ["apply"], ["undo"], ["apply", "a", "b"], ["look", "now"], ["apply", look(home).id, "--dry-run"], ["--force"]]) await assert.rejects(run(home, argv), /^Error: Usage: npm run housekeeping/);
    assert.equal(filesOf(home.openclawDir).length, 2);
  });

  it("does nothing by itself until that is switched on", async () => {
    const home = project(files);
    const off = { ...POLICY, monthly: { ...POLICY.monthly, on: false } };
    for (const command of ["monthly", "install"]) await assert.rejects(run(home, [command], { policy: off }), /The monthly clean-up is off/);
    assert.equal(filesOf(home.openclawDir).length, 2);
  });

  it("once a month cleans up by the same rules and says nothing", async () => {
    const home = project(files);
    assert.equal(await run(home, ["monthly"], { policy: on }), "NO_REPLY");
    assert.deepEqual(filesOf(home.openclawDir), ["cleanup/2026-12-25/agents/personal/agent/codex-home/sessions/2026/06/01/rollout-a.jsonl"]);
    assert.equal(await run(home, ["monthly"], { policy: on }), "NO_REPLY", "nothing to do is fine");
  });

  it("sets up one monthly job, by day", async () => {
    const home = project({});
    const added = [];
    const cron = { redact: (text) => text, list: async () => [], add: async (args) => added.push(args) };
    const dry = JSON.parse(await run(home, ["install", "--dry-run"], { policy: on, cron, nodePath: "/usr/bin/node" }));
    assert.deepEqual([dry.ok, dry.action, dry.job.name, dry.job.schedule, added.length], [true, "add", HOUSEKEEPING_JOB, { expr: "40 10 1 * *", tz: "Europe/Stockholm" }, 0]);
    assert.deepEqual(dry.job.argv, ["/usr/bin/node", "scripts/housekeeping.mjs", "monthly"]);
    const more = { timezone: "Europe/Stockholm", telegramUserId: "123456789", projectRoot: "/repo", nodePath: "/usr/bin/node" };
    for (const monthly of [{ day: 0, time: "10:40" }, { day: 31, time: "10:40" }, { day: 1, time: "25:00" }, { day: 1 }]) assert.throws(() => buildHousekeepingJob({ monthly, ...more }), /a day from 1 to 28 and a time as HH:mm/);
    assert.throws(() => buildHousekeepingJob({ monthly: on.monthly, ...more, telegramUserId: undefined }), /TELEGRAM_USER_ID/);
  });

  it("says when the scheduler changed another job on the way", async () => {
    const job = buildHousekeepingJob({ monthly: on.monthly, timezone: "Europe/Stockholm", telegramUserId: "123456789", projectRoot: "/repo", nodePath: "/usr/bin/node" });
    const { name, argv, cwd, timeoutSeconds, delivery, schedule } = job;
    const live = { id: "ours", name, enabled: true, payload: { kind: "command", argv, cwd, timeoutSeconds }, schedule: { kind: "cron", expr: schedule.expr, timezone: schedule.tz }, delivery: { mode: "announce", ...delivery, bestEffort: false } };
    const other = { id: "other", name: "Dentist", enabled: true, schedule: { kind: "at", at: "2027-01-04T08:00:00.000Z" } };
    const install = (after) => {
      let jobs = [other];
      return installCommandJob({ redact: (text) => text, list: async () => jobs, add: async () => (jobs = after) }, job);
    };
    const fine = await install([other, live]);
    assert.deepEqual([fine.ok, fine.unrelatedJobsChanged], [true, []]);
    const changed = await install([{ ...other, enabled: false }, live]);
    assert.deepEqual([changed.ok, changed.mismatches, changed.unrelatedJobsChanged.length], [false, [], 1]);
  });

  it("writes sizes as people do", () => {
    assert.deepEqual([12, 1_500, 876_400_000, 2_383_000_000].map(sizeText), ["1 KB", "2 KB", "876 MB", "2.4 GB"]);
  });
});

describe("the tests themselves", () => {
  it("leave no folders behind: whoever makes one also removes it", () => {
    const untidy = readdirSync("tests").filter((name) => {
      const text = name.endsWith(".mjs") ? readFileSync(join("tests", name), "utf8") : "";
      return text.includes("mkdtempSync(") && !text.includes("rmSync(");
    });
    assert.deepEqual(untidy, []);
  });
});
