import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { connect as connectSecurely } from "node:tls";
import { certificates } from "../evals/lib/certificates.mjs";
import { control } from "../evals/lib/control.mjs";
import { addLine, readLines, readState, writeState } from "../evals/lib/files.mjs";
import { createOutbound, isPrivate, verdict } from "../evals/lib/outbound.mjs";
import { LIVE_PORT, PORTS, places, portsFrom } from "../evals/lib/places.mjs";
import { readRuns } from "../evals/lib/records.mjs";
import { sandboxProfile } from "../evals/lib/sandbox.mjs";
import { MENTION, MENTIONING, UNSEEN, endWithFamily, familyOf, forTwin, installedPlugin, modelsFrom, runJob, takeSignIn, twinEnv, twinSettings, withoutConnectedServices, withoutMentions } from "../evals/lib/twin.mjs";
import { loadAgentAccess, serviceArgs } from "../scripts/lib/agent-access.mjs";
import { REQUIRED_ENV_KEYS } from "../scripts/lib/env.mjs";
import { buildOpenClawConfig } from "../scripts/render-openclaw-config.mjs";

const p = places({ HILLA_EVAL_HOME: "/evaluation" });
const MODELS = { PRIMARY_MODEL: "openai/a", ROUTINE_MODEL: "openai/b" };

test("the twin's settings are complete, and nobody's", () => {
  const settings = twinSettings(p, MODELS);
  assert.deepEqual(REQUIRED_ENV_KEYS.filter((name) => !settings[name]), []);
  for (const name of ["HILLA_TELEGRAM_BOT_TOKEN", "TODOIST_API_TOKEN", "GOOGLE_CLOUD_PROJECT"]) assert.match(settings[name], /made-up/);
  assert.match(settings.GMAIL_ACCOUNT, /@example\.com$/);
  assert.equal(settings.OPENROUTER_API_KEY, undefined);
});

test("the twin has the models in daily use, or another main one", () => {
  const env = "TODOIST_API_TOKEN=secret\nPRIMARY_MODEL=openai/gpt-5.6-sol\n# ADMIN_MODEL=openai/old\nHEALTH_MODEL=openai/gpt-5.6-sol\nROUTINE_MODEL=openai/gpt-5.6-luna\n";
  assert.deepEqual(modelsFrom(env), { PRIMARY_MODEL: "openai/gpt-5.6-sol", HEALTH_MODEL: "openai/gpt-5.6-sol", ROUTINE_MODEL: "openai/gpt-5.6-luna" });
  assert.deepEqual(modelsFrom(env, "openai/gpt-6.1"), { PRIMARY_MODEL: "openai/gpt-6.1", HEALTH_MODEL: "openai/gpt-6.1", ROUTINE_MODEL: "openai/gpt-5.6-luna" });
  assert.deepEqual(modelsFrom("PRIMARY_MODEL=openai/a\nADMIN_MODEL=openai/a\nROUTINE_MODEL=openai/a\n", "openai/b"), { PRIMARY_MODEL: "openai/b", ADMIN_MODEL: "openai/b", ROUTINE_MODEL: "openai/a" }, "the jobs keep theirs");
  for (const name of [true, "", "gpt-6.1", "openai/gpt 6", "openai/a\nTODOIST_API_TOKEN=b", "openrouter/meta-llama/llama:free"]) assert.throws(() => modelsFrom(env, name), /isn't the name of a model that a ChatGPT sign-in gives/, String(name));
  assert.throws(() => modelsFrom("ROUTINE_MODEL=openai/b\n"), /doesn't name a main model/);
});

test("the twin differs from the Hilla in daily use only in what keeps it apart", () => {
  const rendered = buildOpenClawConfig(twinSettings(p, MODELS));
  const twin = forTwin(rendered, { p, token: "secret" });
  assert.equal(twin.gateway.port, PORTS.gateway);
  assert.notEqual(twin.gateway.port, LIVE_PORT);
  assert.equal(twin.channels.telegram.apiRoot, `http://127.0.0.1:${PORTS.world}`);
  assert.match(twin.logging.file, /^\/evaluation\/tmp\//);
  const { gateway: _, logging: __, browser: ___, ...rest } = twin;
  delete rest.channels.telegram.apiRoot;
  delete rest.tools.web;
  const { gateway: ____, ...asRendered } = structuredClone(rendered);
  assert.deepEqual(rest, asRendered);
  assert.equal(forTwin(rendered, { p, token: "secret", scriptedModel: true }).plugins.entries.codex.config.appServer.args.at(-1), `openai_base_url="http://127.0.0.1:${PORTS.model}/v1"`);
});

test("the twin's copy of the repository doesn't say that it is being tried", () => {
  const files = execFileSync("git", ["grep", "-l", "-E", MENTION.source.replaceAll("\\/", "/"), "--", ".", ...UNSEEN], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(files.sort(), [...MENTIONING].sort(), "a new mention needs a place in this list");
  for (const file of MENTIONING) {
    const [before, after] = [readFileSync(file, "utf8"), withoutMentions(readFileSync(file, "utf8"))];
    assert.doesNotMatch(after, MENTION, file);
    assert.equal(before.split("\n").length - after.split("\n").length, 1, file);
    if (file.endsWith(".json")) JSON.parse(after);
  }
});

test("a second twin can have ports of its own, but never those of the Hilla in daily use", () => {
  assert.deepEqual(portsFrom("19889"), { gateway: 19889, world: 19890, browser: 19891, outbound: 19892, model: 19893 });
  for (const first of [LIVE_PORT, LIVE_PORT - 4, LIVE_PORT + 3, "80", "65534", "none"]) assert.throws(() => portsFrom(first), /can't be/, String(first));
});

test("no service of a ChatGPT account comes along", () => {
  const access = withoutConnectedServices(JSON.parse(readFileSync("config/agent-access.json", "utf8")));
  assert.deepEqual(serviceArgs({ hasServices: access.connectedServices === "on", except: access.except }), ["-c", "features.apps=false"]);
  assert.ok(access.toolsLeftOut.length > 0 && loadAgentAccess(".").toolsLeftOut.length > 0);
});

test("the twin gets nothing of the environment it is started from", () => {
  process.env.HILLA_EVAL_TEST_SECRET = "secret";
  const env = twinEnv(p);
  delete process.env.HILLA_EVAL_TEST_SECRET;
  assert.ok(!Object.values(env).some((value) => value.includes("secret")));
  assert.equal(env.HOME, "/evaluation/home");
  assert.deepEqual([env.HTTPS_PROXY, env.OPENCLAW_PROXY_ACTIVE], [`http://127.0.0.1:${PORTS.outbound}`, "1"], "a renewed sign-in goes out there as well");
  const folder = mkdtempSync(join(tmpdir(), "hilla-eval-"));
  writeFileSync(join(folder, "authority.pem"), "");
  const { SSL_CERT_FILE: list, NODE_EXTRA_CA_CERTS: more } = twinEnv({ ...p, certs: folder });
  rmSync(folder, { recursive: true });
  assert.deepEqual([list, more], [join(folder, "authorities.pem"), join(folder, "authority.pem")], "Codex can't ask macOS whom to trust");
  assert.ok(!env.PATH.includes("homebrew"));
});

test("what the way out lets through", () => {
  const rules = { standIns: new Map([["api.todoist.com", null]]) };
  const says = (host, port = 443, more = {}) => verdict({ host, port }, { ...rules, ...more });
  assert.equal(says("api.todoist.com"), "stand-in");
  assert.equal(says("www.google.com"), "open");
  for (const host of ["api.telegram.org", "t.me", "gmail.googleapis.com", "accounts.google.com", "openrouter.ai", "api.openai.com", "app.todoist.com", "localhost", "127.0.0.1", "192.168.1.1", "[::1]", "router.local", "intranet"]) assert.equal(says(host), "refused", host);
  assert.equal(says("example.com", 80), "refused");
  assert.equal(says("API.Telegram.org."), "refused");
  assert.equal(says("chatgpt.com"), "refused");
  assert.equal(says("chatgpt.com", 443, { model: true }), "open");
  assert.equal(says("auth.openai.com", 443, { model: true }), "refused");
  assert.equal(says("auth.openai.com", 443, { model: true, signIn: true }), "open");
  for (const host of ["registry.npmjs.org", "clawhub.ai", "telemetry.openclaw.ai"]) assert.deepEqual([says(host), says(host, 443, { packages: true })], ["refused", "open"], host);
});

test("addresses inside this network are told from public ones", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:7f00:1"]) assert.equal(isPrivate(address), true, address);
  for (const address of ["8.8.8.8", "104.16.0.35", "172.32.0.1", "2606:4700::1", "::ffff:8.8.8.8"]) assert.equal(isPrivate(address), false, address);
});

test("a stand-in answers under the real name of its host, with a certificate only the twin trusts", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hilla-eval-"));
  const seen = [];
  const outbound = createOutbound({
    standIns: new Map([["api.todoist.com", async ({ method, url, body }) => ({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ method, path: url.pathname, body }) })]]),
    certificate: certificates({ keys: join(folder, "keys"), certs: join(folder, "certs"), hosts: ["api.todoist.com"] }),
    log: (entry) => seen.push(entry),
  });
  await new Promise((resolve) => outbound.listen(0, "127.0.0.1", resolve));
  const { port } = outbound.address();
  const through = (host) => new Promise((resolve) => request({ host: "127.0.0.1", port, method: "CONNECT", path: `${host}:443` }).on("connect", ({ statusCode }, socket) => resolve({ statusCode, socket })).end());
  try {
    // Host names mean the same in capitals.
    for (const host of ["api.todoist.com", "API.Todoist.com"]) {
      const { statusCode, socket } = await through(host);
      assert.equal(statusCode, 200);
      const text = await new Promise((resolve, reject) => {
        let answer = "";
        const secure = connectSecurely({ socket, servername: "api.todoist.com", ca: readFileSync(join(folder, "certs/authority.pem")) });
        secure.on("error", reject);
        secure.on("data", (chunk) => (answer += chunk));
        secure.on("end", () => resolve(answer));
        secure.write(`POST /api/v1/tasks HTTP/1.1\r\nhost: ${host}\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}`);
      });
      assert.match(text, /"path":"\/api\/v1\/tasks"/, host);
    }
    const refused = await through("api.telegram.org");
    assert.equal(refused.statusCode, 403);
    refused.socket.destroy();
    assert.deepEqual(seen, [{ host: "api.todoist.com", verdict: "stand-in" }, { host: "API.Todoist.com", verdict: "stand-in" }, { host: "api.telegram.org", verdict: "refused" }]);
  } finally {
    outbound.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("what is near passes through as well, but only on the twin's own ports", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hilla-eval-"));
  const near = createServer(async (incoming, response) => {
    let body = "";
    for await (const chunk of incoming) body += chunk;
    response.end(`${incoming.method} ${incoming.url} ${body}`);
  });
  const listening = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
  const nearPort = await listening(near);
  const seen = [];
  const outbound = createOutbound({ standIns: new Map(), own: [nearPort], certificate: certificates({ keys: join(folder, "keys"), certs: join(folder, "certs"), hosts: ["api.todoist.com"] }), log: (entry) => seen.push(entry) });
  const port = await listening(outbound);
  const asked = (options) => new Promise((resolve, reject) => request({ host: "127.0.0.1", port, agent: false, ...options }).on("response", async (response) => { let text = ""; for await (const chunk of response) text += chunk; resolve([response.statusCode, text]); }).on("connect", ({ statusCode }, socket) => resolve([statusCode, socket])).on("error", reject).end(options.method === "POST" ? "hello" : undefined));
  try {
    assert.deepEqual(await asked({ method: "POST", path: `http://127.0.0.1:${nearPort}/bot/send?x=1` }), [200, "POST /bot/send?x=1 hello"]);
    const [status, socket] = await asked({ method: "CONNECT", path: `localhost:${nearPort}` });
    assert.equal(status, 200);
    const answer = await new Promise((resolve) => { let text = ""; socket.on("data", (chunk) => (text += chunk)).on("end", () => resolve(text)); socket.write("GET /near HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n"); });
    assert.match(answer, /GET \/near/);
    assert.deepEqual(seen, [], "nothing of it left this Mac");
    assert.equal((await asked({ path: `http://127.0.0.1:${LIVE_PORT}/` }))[0], 403);
    assert.equal((await asked({ path: `http://example.com:${nearPort}/` }))[0], 403);
    const [refused, closed] = await asked({ method: "CONNECT", path: `127.0.0.1:${LIVE_PORT}` });
    assert.equal(refused, 403);
    closed.destroy();
  } finally {
    outbound.close();
    near.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the sandbox leaves out the user's files, the Gateway in daily use and other programs", () => {
  const profile = sandboxProfile(p, { user: "/Users/somebody" });
  assert.match(profile, /\(deny file-read\* \(subpath "\/Users\/somebody"\)/);
  assert.ok(!/allow file-(?:read|write)\*[^\n]*private/.test(profile), "what is expected of it stays unseen");
  assert.ok(!profile.includes(`localhost:${LIVE_PORT}`));
  assert.ok(!profile.includes(`localhost:${PORTS.model}`));
  assert.ok(sandboxProfile(p, { user: "/Users/somebody", scriptedModel: true }).includes(`localhost:${PORTS.model}`));
  for (const program of ["/usr/bin/security", "/usr/bin/osascript", "/bin/launchctl"]) assert.ok(profile.includes(`(literal "${program}")`));
});

test("macOS accepts the sandbox, and it holds", { skip: process.platform !== "darwin" && "only macOS has it" }, () => {
  const folder = mkdtempSync(join(tmpdir(), "hilla-eval-"));
  try {
    const profile = sandboxProfile(places({ HILLA_EVAL_HOME: folder }), { user: "/Users" });
    const run = (...command) => execFileSync("/usr/bin/sandbox-exec", ["-p", profile, ...command], { stdio: "pipe", cwd: "/" });
    run("/usr/bin/true");
    assert.throws(() => run("/bin/ls", process.env.HOME), /not permitted/i);
    assert.throws(() => run("/usr/bin/security", "help"), /not permitted/i);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("state is written whole, and a line cut off at the end is left out", () => {
  const folder = mkdtempSync(join(tmpdir(), "hilla-eval-"));
  try {
    const file = join(folder, "deep/state.json");
    assert.equal(readState(file, "none"), "none");
    writeState(file, { step: 1 });
    assert.deepEqual(readState(file), { step: 1 });
    const log = join(folder, "log.jsonl");
    addLine(log, { a: 1 });
    addLine(log, { b: 2 });
    execFileSync("/bin/sh", ["-c", `printf '{"c":' >> '${log}'`]);
    assert.deepEqual(readLines(log), [{ a: 1 }, { b: 2 }]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("what the Gateway has started ends with it, also with a group of its own", async () => {
  const waits = "setTimeout(() => {}, 60_000);";
  const starts = `const { spawn } = require("node:child_process"); const child = spawn(process.execPath, ["-e", ${JSON.stringify(waits)}], { detached: true, stdio: "ignore" }); console.log(child.pid); ${waits}`;
  const gateway = spawn(process.execPath, ["-e", starts], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const job = Number(await new Promise((resolve) => gateway.stdout.once("data", (chunk) => resolve(String(chunk)))));
  assert.deepEqual(familyOf([gateway.pid]), [gateway.pid, job]);
  await endWithFamily(gateway.pid);
  assert.deepEqual(familyOf([gateway.pid, job]), []);
});

test("a scheduled job is started by its name, and waited for", async () => {
  const asked = [];
  const ask = async (args) => {
    asked.push(args.join(" "));
    return args[1] === "list" ? JSON.stringify({ jobs: [{ id: "a1", name: "Assistant stocks: watch monitor" }, { id: "b2", name: "Assistant weekly plan: propose" }] }) : "";
  };
  await runJob(places({ HOME: "/nowhere" }), "Assistant weekly plan: propose", ask);
  assert.deepEqual(asked, ["cron list --all --json", "cron run b2 --wait --wait-timeout 10m"]);
  await assert.rejects(runJob(places({ HOME: "/nowhere" }), "Assistant weekly plan", ask), /no job called/);
});

test("each call to the supervisor has a connection of its own", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "hilla-eval-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const socket = join(folder, "control.sock");
  const seen = [];
  const server = createServer(async (asked, response) => {
    let text = "";
    for await (const chunk of asked) text += chunk;
    const { call } = JSON.parse(text);
    seen.push(asked.headers.connection);
    response.end(JSON.stringify(call === "status" ? { result: "fine" } : { error: `No such call: ${call}` }));
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  assert.equal(await control({ control: socket }, "status"), "fine");
  await assert.rejects(control({ control: socket }, "nothing"), /No such call/);
  // One that is kept is closed at the other end while a command blocks this process, and the next call fails.
  assert.deepEqual(seen, ["close", "close"]);
  await new Promise((resolve) => server.close(resolve));
  await assert.rejects(control({ control: socket }, "status"), { code: "NOT_RUNNING" });
});

/** A made-up twin with an OpenClaw of a version. `table(path, name, rows)` puts a table into one of its databases. */
function madeUp(t, version) {
  const home = mkdtempSync(join(tmpdir(), "hilla-eval-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const twin = places({ HILLA_EVAL_HOME: home });
  const program = join(twin.runtime, "node/lib/node_modules/openclaw/package.json");
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, JSON.stringify({ version }));
  const state = join(twin.twin, ".openclaw/state");
  const table = (path, name, columns, rows = []) => {
    mkdirSync(dirname(path), { recursive: true });
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE IF NOT EXISTS ${name} (${columns})`);
    for (const row of rows) database.prepare(`INSERT INTO ${name} VALUES (${row.map(() => "?")})`).run(...row);
    database.close();
  };
  return { twin, state, shared: join(state, "state/openclaw.sqlite"), agent: join(twin.twin, ".openclaw/agents/personal/agent/openclaw-agent.sqlite"), table };
}
const rowsOf = (path, name) => {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return database.prepare(`SELECT * FROM ${name}`).all().map((row) => Object.values(row));
  } finally {
    database.close();
  }
};
const VERSIONS = ["2026.7.1-2", "2026.11.35"];

test("the Codex plugin is found in the state of either version, and only one from npm will do", (t) => {
  const record = { source: "npm", installPath: "/somewhere", version: "1.2.3" };
  for (const version of VERSIONS) {
    const keep = (codex) => {
      const { state, shared, table } = madeUp(t, version);
      if (version === VERSIONS[0]) table(shared, "installed_plugin_index", "install_records_json TEXT", [[JSON.stringify({ codex })]]);
      else table(shared, "config_machine_state", "state_key TEXT, value_json TEXT", [["plugins.installedIndex", JSON.stringify({ index: { installRecords: { codex } } })]]);
      return state;
    };
    assert.deepEqual(installedPlugin(keep(record)), record, version);
    for (const other of [undefined, { ...record, source: "path" }, { source: "npm" }]) assert.throws(() => installedPlugin(keep(other)), /isn't installed from npm/, version);
  }
});

test("a new twin gets the sign-in of the one before, and nothing else that lies beside it", (t) => {
  const [july, later] = VERSIONS.map((version) => madeUp(t, version));
  const signIn = [["primary", '{"profiles":{"openai:robin@example.com":{}}}', 1]];
  const STORES = [["auth_profile_store", "store_key TEXT PRIMARY KEY, store_json TEXT, updated_at INTEGER"], ["auth_profile_state", "state_key TEXT PRIMARY KEY, state_json TEXT, updated_at INTEGER"]];
  for (const { agent, table } of [july, later]) for (const [name, columns] of STORES) table(agent, name, columns, signIn);

  // Until July 2026 it is the whole file, and nothing else may be in it.
  for (const name of ["memory_index_chunks", "memory_index_sources", "cache_entries"]) july.table(july.agent, name, "text TEXT");
  const put = takeSignIn(july.twin);
  rmSync(july.twin.twin, { recursive: true });
  put();
  assert.deepEqual(STORES.map(([name]) => rowsOf(july.agent, name)), [signIn, signIn]);
  july.table(july.agent, "memory_index_chunks", "text TEXT", [["what was said"]]);
  assert.throws(() => takeSignIn(july.twin), /has something in memory_index_chunks as well/);

  // Since then the conversations are in there, and only OpenClaw makes the file.
  later.table(later.agent, "transcript_events", "event_json TEXT", [["what was said"]]);
  const putLater = takeSignIn(later.twin);
  rmSync(later.twin.twin, { recursive: true });
  putLater();
  assert.throws(() => rowsOf(later.agent, "auth_profile_store"), "there is nothing yet to put it into");
  for (const [name, columns] of STORES) later.table(later.agent, name, columns, [["primary", "{}", 2]]);
  later.table(later.agent, "transcript_events", "event_json TEXT");
  putLater();
  assert.deepEqual([...STORES, ["transcript_events"]].map(([name]) => rowsOf(later.agent, name)), [signIn, signIn, []]);

  const none = madeUp(t, VERSIONS[1]);
  takeSignIn(none.twin)();
});

test("the runs of the scheduled jobs are read from either version", async (t) => {
  const [july, later] = VERSIONS.map((version) => madeUp(t, version));
  const at = Date.parse("2026-12-29T08:00:00.000Z");
  const run = { status: "error", error: "it broke", delivered: true, runAtMs: at, durationMs: 1540 };
  for (const { shared, table } of [july, later]) table(shared, "cron_jobs", "job_id TEXT, name TEXT", [["a1", "Dentist"]]);
  july.table(july.shared, "cron_run_logs", "job_id TEXT, entry_json TEXT", [["a1", JSON.stringify({ ...run, runAtMs: at - 1 })], ["a1", JSON.stringify(run)]]);
  later.table(later.shared, "task_runs", "runtime TEXT, source_id TEXT, started_at INTEGER, ended_at INTEGER, detail_json TEXT", [
    ["cron", "a1", at, at + 1540, JSON.stringify(run)],
    ["cron", "a1", at, at + 1540, null],
    ["cron", "a1", at - 1, at, JSON.stringify({ ...run, runAtMs: at - 1 })],
    ["cron", "a1", at + 9, null, null],
    ["subagent", "a1", at, at, "{}"],
  ]);
  for (const { twin } of [july, later]) assert.deepEqual(await readRuns(twin, { since: new Date(at).toISOString() }), [{ job: "Dentist", at: "2026-12-29T08:00:00.000Z", status: "error", seconds: 1.5, delivered: true, error: "it broke", summary: undefined }]);
});
