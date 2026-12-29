/**
 * The twin: Hilla as it is at one commit, with everything that belongs to a person made up. It runs OpenClaw's own Gateway
 * and Telegram code, the real agent prompts and helpers, and its own scheduler and state. What differs from the Hilla in
 * daily use is all in `forTwin` and `twinSettings`.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { isPastJuly2026 } from "../../scripts/lib/commands.mjs";
import { hasTable, openDatabase } from "../../scripts/lib/sqlite.mjs";
import { TIMEZONE } from "./clock.mjs";
import { BOT_TOKEN, PORTS, TODOIST_TOKEN, USER } from "./places.mjs";
import { sandboxProfile } from "./sandbox.mjs";

/**
 * The names of the models that the Hilla in daily use has.
 * @param env the text of its .env, @param main stands in for its main model wherever that is named, for example when
 * OpenAI has withdrawn it. The scheduled jobs keep theirs, also when it is the same.
 */
export function modelsFrom(env, main) {
  const models = Object.fromEntries([...env.matchAll(/^([A-Z]+_MODEL)=(\S+)/gm)].map(([, name, value]) => [name, value]));
  if (!models.PRIMARY_MODEL) throw new Error("The .env of the Hilla in daily use doesn't name a main model.");
  // The sign-in is ChatGPT's, and nothing else is let out: a model from anywhere else couldn't answer.
  if (main !== undefined && !/^openai\/[\w.-]+$/.test(main)) throw new Error(`${main} isn't the name of a model that a ChatGPT sign-in gives, such as openai/gpt-5.6-luna.`);
  return Object.fromEntries(Object.entries(models).map(([name, value]) => [name, main && name !== "ROUTINE_MODEL" && value === models.PRIMARY_MODEL ? main : value]));
}

/** The twin's .env. Nothing in it is anybody's. */
export function twinSettings(p, models) {
  return {
    ASSISTANT_TIMEZONE: TIMEZONE,
    OPENCLAW_CONFIG_PATH: ".openclaw/openclaw.json",
    OPENCLAW_STATE_DIR: ".openclaw/state",
    HILLA_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_USER_ID: String(USER.id),
    GMAIL_ACCOUNT: "robin@example.com",
    GOOGLE_CLOUD_PROJECT: "made-up",
    GOOGLE_PUBSUB_TOPIC: "made-up",
    GOOGLE_PUBSUB_SUBSCRIPTION: "made-up",
    TODOIST_API_TOKEN: TODOIST_TOKEN,
    ...models,
  };
}

/** What OpenClaw writes about itself, one JSON object a line. */
const logOf = (p) => join(p.tmp, "openclaw.log");

/**
 * The rendered config with the few things changed that keep the twin apart: its own port, log and stand-ins.
 * @param token of the twin's Gateway
 */
export function forTwin(config, { p, token, scriptedModel = false }) {
  const changed = structuredClone(config);
  changed.gateway = { ...changed.gateway, port: PORTS.gateway, bind: "loopback", auth: { mode: "token", token } };
  changed.logging = { ...changed.logging, file: logOf(p) };
  changed.channels.telegram.apiRoot = `http://127.0.0.1:${PORTS.world}`;
  // The sandbox leaves only the guarded way out, also for OpenClaw's own reading of pages.
  changed.tools = { ...changed.tools, web: { ...changed.tools?.web, fetch: { ...changed.tools?.web?.fetch, useTrustedEnvProxy: true } } };
  // A browser would be one more program with the user's data. Only Min Golf needs it.
  changed.browser = { enabled: false };
  if (scriptedModel) changed.plugins.entries.codex.config.appServer.args.push("-c", `openai_base_url="http://127.0.0.1:${PORTS.model}/v1"`);
  return changed;
}

/** The ChatGPT account's connected services would be the user's own mail, whoever is signed in. */
export function withoutConnectedServices(access) {
  return { ...access, connectedServices: "off", except: [] };
}

/** What every process of the twin starts with. Nothing of this process's own environment goes along. */
export function twinEnv(p) {
  const proxy = `http://127.0.0.1:${PORTS.outbound}`;
  const direct = "127.0.0.1,localhost";
  const authority = join(p.certs, "authority.pem");
  return {
    HOME: p.home,
    USER: "robin",
    LOGNAME: "robin",
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    TMPDIR: p.tmp,
    // zsh keeps the text of a here-document in /tmp otherwise, and most of Hilla's commands have one.
    TMPPREFIX: join(p.tmp, "zsh"),
    PATH: [p.bin, p.node, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    ...Object.fromEntries(["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].map((name) => [name, proxy])),
    NO_PROXY: direct,
    no_proxy: direct,
    NODE_USE_ENV_PROXY: "1",
    // OpenClaw looks up some addresses itself otherwise, such as the one that renews the sign-in. Its setting `proxy.enabled`
    // would say the same, but with it the Gateway never stops cleanly, and OpenClaw takes a few restarts for crashes.
    OPENCLAW_PROXY_ACTIVE: "1",
    // Made when the stand-ins first run, which is after the twin itself. Codex and curl don't take one more authority: they need
    // a list with all of them, because the one of macOS can't be reached from the sandbox.
    ...(existsSync(authority) ? { NODE_EXTRA_CA_CERTS: authority, SSL_CERT_FILE: join(p.certs, "authorities.pem") } : {}),
  };
}

const inside = (p, command, args) => ["/usr/bin/sandbox-exec", ["-f", p.sandboxProfile, command, ...args]];

/** Runs one command in the twin and waits. @returns what it prints */
export function runInTwin(p, command, args, { input, timeout = 60_000, env = {}, stdio } = {}) {
  const [program, all] = inside(p, command, args);
  return execFileSync(program, all, { cwd: p.twin, env: { ...twinEnv(p), ...env }, input, timeout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...(stdio ? { stdio } : {}) });
}

/**
 * The twin's Gateway, started as the repository says. It gets a process group of its own, because that script doesn't pass
 * a signal on to the Gateway it starts: `stopGroup` reaches both.
 */
export function startGateway(p) {
  const [program, all] = inside(p, join(p.node, "node"), ["scripts/start-openclaw.mjs"]);
  return spawn(program, all, { cwd: p.twin, env: twinEnv(p), stdio: ["ignore", "pipe", "pipe"], detached: true });
}

/** @returns false when nothing of the group is left */
function stopGroup(pid, signal = "SIGTERM") {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

/** Those of some processes that still run, and everything they have started. */
export function familyOf(pids) {
  const running = execFileSync("/bin/ps", ["-Ao", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const family = new Set(pids.filter((pid) => running.some(([one]) => one === pid)));
  for (const pid of family) for (const [child, parent] of running) if (parent === pid) family.add(child);
  return [...family];
}

/**
 * Ends a Gateway with everything it has started, and waits until nothing of it runs. What a scheduled job starts has a
 * group of its own and outlives the Gateway, and it would write into a twin that is being deleted or made again.
 */
export async function endWithFamily(pid, signal = "SIGTERM") {
  const halfASecond = () => new Promise((resolve) => setTimeout(resolve, 500));
  let family = familyOf([pid]);
  for (let tries = 0; stopGroup(pid, tries === 0 ? signal : tries < 60 ? 0 : "SIGKILL"); tries += 1) {
    await halfASecond();
    family = familyOf(family);
  }
  for (let tries = 0; family.length > 0 && tries < 80; tries += 1) {
    for (const one of family) endOne(one, tries < 60 ? signal : "SIGKILL");
    await halfASecond();
    family = familyOf(family);
  }
}

function endOne(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/** Ends a Gateway of the twin that a supervisor left behind when it was killed. Anybody else's on that port stays. */
export function endLeftover(p) {
  const lines = (args) => {
    try {
      return execFileSync("/usr/sbin/lsof", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n");
    } catch {
      return [];
    }
  };
  for (const pid of lines(["-nP", `-iTCP:${PORTS.gateway}`, "-sTCP:LISTEN", "-t"]).filter(Boolean).map(Number)) {
    const isOurs = lines(["-a", "-p", String(pid), "-d", "txt", "-Fn"]).some((line) => line.startsWith(`n${realpathSync(p.runtime)}/`));
    if (!isOurs) throw new Error(`Port ${PORTS.gateway} is taken by process ${pid}, which isn't the twin's.`);
    process.kill(pid, "SIGTERM");
  }
}

/** One of Hilla's own helpers, as the agent would run it. */
export const helper = (p, name, args = [], options) => runInTwin(p, join(p.node, "node"), [`scripts/${name}.mjs`, ...args], options);

const ofOpenClaw = (p) => ({ OPENCLAW_CONFIG_PATH: join(p.twin, ".openclaw/openclaw.json"), OPENCLAW_STATE_DIR: join(p.twin, ".openclaw/state") });
export const openclawVersion = (p) => JSON.parse(readFileSync(join(p.runtime, "node/lib/node_modules/openclaw/package.json"), "utf8")).version;
export const openclaw = (p, args, options) => runInTwin(p, join(p.home, ".openclaw/bin/openclaw"), args, { env: ofOpenClaw(p), ...options });

/**
 * The scheduled jobs of the Hilla in daily use, set up by the repository's own commands. The Gateway has to run.
 * @returns their names, as the twin's scheduler has them
 */
export function installJobs(p) {
  for (const [name, ...args] of [["routines-cron", "install"], ["weekly-plan", "install"], ["contracts", "watch-install"], ["stocks", "monitor-install"], ["decisions", "check-install"]]) helper(p, name, args, { timeout: 110_000 });
}

/** As `openclaw`, without holding up the stand-ins, which may have to answer meanwhile. */
const askOpenClaw = (p) => async (args, timeout) => {
  const [program, all] = inside(p, join(p.home, ".openclaw/bin/openclaw"), args);
  const { stdout } = await promisify(execFile)(program, all, { cwd: p.twin, env: { ...twinEnv(p), ...ofOpenClaw(p) }, timeout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return stdout;
};

/** Starts one of its scheduled jobs now and waits until it is over. */
export async function runJob(p, name, ask = askOpenClaw(p)) {
  const { jobs } = JSON.parse(await ask(["cron", "list", "--all", "--json"], 60_000));
  const job = jobs.find((one) => one.name === name);
  if (!job) throw new Error(`The twin has no job called ${name}.`);
  await ask(["cron", "run", job.id, "--wait", "--wait-timeout", "10m"], 11 * 60_000);
}

/** Until when its sign-ins last without being renewed, the longest of them. 0 without any */
const signedInUntil = (p) => {
  // `models auth list` says it as well, but since August 2026 only while the Gateway is stopped.
  const { profiles } = JSON.parse(openclaw(p, ["models", "status", "--json"])).auth.oauth;
  return Math.max(0, ...profiles.filter(({ provider, type }) => provider === "openai" && type !== "api_key").map(({ expiresAt }) => expiresAt ?? 1));
};

/** @returns true when the twin can ask the real model */
export const isSignedIn = (p) => signedInUntil(p) > 0;

/**
 * Signs the twin in to ChatGPT, as a session of its own that can be ended by itself. The person does it in their browser.
 * OpenClaw wants to open OpenAI's page there, which the sandbox doesn't let it, so this does it, for that page only.
 * Nothing of the sign-in of the Hilla in daily use is read or changed. The twin's Gateway has to be stopped: since August 2026 a
 * running one would do it instead, and from in there no browser can be opened.
 */
export async function signIn(p, { open = (address) => execFileSync("/usr/bin/open", [address]) } = {}) {
  const before = signedInUntil(p);
  const opener = join(p.bin, "open");
  const wanted = join(p.tmp, "page-to-open");
  const logged = existsSync(logOf(p)) ? statSync(logOf(p)).size : 0;
  const read = (file, from = 0) => (existsSync(file) ? readFileSync(file).subarray(from).toString() : "");
  rmSync(wanted, { force: true });
  writeFileSync(opener, `#!/bin/sh\nprintf %s "$1" > "${wanted}"\n`);
  chmodSync(opener, 0o755);
  const [program, all] = inside(p, join(p.home, ".openclaw/bin/openclaw"), ["models", "auth", "login", "--provider", "openai", "--method", "oauth"]);
  // OpenClaw puts /usr/bin first otherwise, where macOS has the `open` that the sandbox stops.
  const env = { ...twinEnv(p), ...ofOpenClaw(p), OPENCLAW_PATH_BOOTSTRAPPED: "1" };
  const login = spawn(program, all, { cwd: p.twin, env, stdio: "inherit", timeout: 15 * 60_000 });
  let isOpen = false;
  const watch = setInterval(() => {
    if (!isOpen) {
      const address = read(wanted);
      isOpen = address.startsWith("https://auth.openai.com/oauth/authorize?");
      if (isOpen) open(address);
    } else if (read(logOf(p), logged).includes('"Auth profile: openai:')) {
      // That is the last it does. After 15 seconds it had asked for a code as well, and that question never ends.
      clearInterval(watch);
      setTimeout(() => login.kill(), 2_000);
    }
  }, 1_000);
  try {
    await new Promise((resolve, reject) => login.on("error", reject).on("close", resolve));
  } finally {
    clearInterval(watch);
    for (const file of [opener, wanted]) rmSync(file, { force: true });
    if (process.stdin.isTTY) execFileSync("/bin/stty", ["sane"], { stdio: "inherit" });
  }
  if (!(signedInUntil(p) > before)) throw new Error("That didn't sign the twin in. Try it again: npm run eval -- sign-in");
}

/** Where OpenClaw keeps the sign-in. Since August 2026 all conversations are in there as well. */
const agentDatabase = (p) => join(p.twin, ".openclaw/agents/personal/agent/openclaw-agent.sqlite");
const SIGN_IN_TABLES = ["auth_profile_store", "auth_profile_state"];

/**
 * Takes the sign-in out of a twin that is about to be deleted. It has to be stopped.
 * @returns a function that puts it into the next one. A later OpenClaw takes only a database that it has made itself, at its first
 *   start: until then there is nothing to put it into, and the function does nothing
 */
export function takeSignIn(p) {
  const path = agentDatabase(p);
  if (!existsSync(path)) return () => {};
  const files = ["", "-wal", "-shm"].map((end) => path + end).filter((file) => existsSync(file)).map((file) => [file, readFileSync(file)]);
  const database = openDatabase(path, { readOnly: true });
  try {
    if (isPastJuly2026(openclawVersion(p))) {
      const kept = SIGN_IN_TABLES.map((table) => [table, database.prepare(`select * from ${table}`).all()]);
      return () => (existsSync(path) ? putRows(path, kept) : undefined);
    }
    for (const table of ["memory_index_chunks", "memory_index_sources", "cache_entries"]) if (database.prepare(`select count(*) as count from ${table}`).get().count > 0) throw new Error(`The file with the sign-in has something in ${table} as well, which a new twin mustn't know. Sign in again instead.`);
  } finally {
    database.close();
  }
  return () => {
    for (const [file, content] of files) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, content, { mode: 0o600 });
    }
  };
}

function putRows(path, tables) {
  const database = openDatabase(path);
  try {
    for (const [table, rows] of tables) for (const row of rows) database.prepare(`insert or replace into ${table} (${Object.keys(row)}) values (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
  } finally {
    database.close();
  }
}

/** One of the notes that an OpenClaw past July 2026 has about itself in a table for all of them, where it had one for each before. */
const noteOf = (database, name) => JSON.parse(database.prepare("select value_json as value from config_machine_state where state_key = ?").get(name)?.value ?? "null");

/** The program behind the agents, as an OpenClaw with this state has it installed. Only its record is read. */
export function installedPlugin(state) {
  const database = openDatabase(join(state, "state/openclaw.sqlite"), { readOnly: true });
  try {
    const records = hasTable(database, "installed_plugin_index")
      ? JSON.parse(database.prepare("select install_records_json as records from installed_plugin_index").get().records)
      : noteOf(database, "plugins.installedIndex")?.index.installRecords;
    const record = records?.codex;
    if (record?.source !== "npm" || !record.installPath) throw new Error(`The Codex plugin in ${state} isn't installed from npm.`);
    return record;
  } finally {
    database.close();
  }
}

/** Copies a folder of programs. On APFS the copy takes no room until one of the two changes. */
const copyPrograms = (from, to) => execFileSync("/bin/cp", ["-c", "-R", from, to]);

/** OpenClaw and its Codex plugin. They are copies, so an update of the ones in daily use changes nothing in the middle of an evaluation. */
function copyRuntime(p, { programs, plugin }) {
  if (!existsSync(p.node)) {
    mkdirSync(p.runtime, { recursive: true });
    copyPrograms(`${programs}/.`, join(p.runtime, "node"));
  }
  const [project, inside] = plugin.installPath.split(`${sep}node_modules${sep}`);
  const projects = join(p.twin, ".openclaw/state/npm/projects");
  const copy = join(projects, project.split(sep).at(-1));
  mkdirSync(projects, { recursive: true });
  copyPrograms(project, copy);
  const installPath = join(copy, "node_modules", inside);
  // The plugin finds OpenClaw through a link, which still leads to the one in daily use.
  const link = join(installPath, "node_modules/openclaw");
  if (!readlinkSync(link).startsWith(p.root)) {
    rmSync(link);
    symlinkSync(join(p.runtime, "node/lib/node_modules/openclaw"), link);
  }
  mkdirSync(join(p.twin, ".openclaw/state/plugins"), { recursive: true });
  // OpenClaw takes this file over into its own state at the first start.
  writeFileSync(join(p.twin, ".openclaw/state/plugins/installs.json"), JSON.stringify({ installRecords: { codex: { ...plugin, installPath } } }));
}

/** What says how the twin is tried and what is expected of it. It reads its own folder. */
export const UNSEEN = ["evals", "tests/eval-*", "tests/fixtures/eval-*", "docs/operations/evaluation.md", "docs/operations/openclaw-update.md"].map((path) => `:(exclude)${path}`);
/** The files that point to it elsewhere, each in lines of their own. */
export const MENTIONING = ["README.md", "package.json", "config/command-policy.json", "docs/architecture/project-structure.md"];
export const MENTION = /evals\/|evaluation\.md|"eval"|npm run eval|HILLA_EVAL|robins-hilla/;
export const withoutMentions = (text) => text.replace(new RegExp(`^.*(?:${MENTION.source}).*\\n`, "gm"), "");

/**
 * Makes the twin from a commit of this repository. One that is there already stays: its memory is part of the evaluation.
 * @param models the names of the models, as in the .env of the Hilla in daily use
 * @param programs the folder of a Node.js with OpenClaw, @param plugin from `installedPlugin`
 */
export function buildTwin(p, { repository, commit, models, programs, plugin, scriptedModel = false }) {
  if (existsSync(join(p.twin, ".openclaw"))) throw new Error(`There is a twin in ${p.twin} already. Remove it first if you want a new one.`);
  for (const folder of [p.root, p.twin, p.home, p.tmp, p.bin, p.certs, p.private, p.world, p.log]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const archive = execFileSync("git", ["-C", repository, "archive", "--format=tar", commit, "--", ".", ...UNSEEN], { maxBuffer: 256 * 1024 * 1024 });
  execFileSync("/usr/bin/tar", ["-x", "-C", p.twin], { input: archive });
  for (const file of MENTIONING.map((name) => join(p.twin, name))) writeFileSync(file, withoutMentions(readFileSync(file, "utf8")));
  writeFileSync(join(p.twin, ".env"), `${Object.entries(twinSettings(p, models)).map(([name, value]) => `${name}=${value}`).join("\n")}\n`, { mode: 0o600 });
  copyRuntime(p, { programs, plugin });
  const access = join(p.twin, "config/agent-access.json");
  writeFileSync(access, `${JSON.stringify(withoutConnectedServices(JSON.parse(readFileSync(access, "utf8"))), null, 2)}\n`);
  prepare(p, { scriptedModel });
  if (isPastJuly2026(openclawVersion(p))) {
    // Only its doctor takes over what is known about the plugin. It takes two minutes, and what it changes in the config goes back.
    openclaw(p, ["doctor", "--fix", "--non-interactive"], { timeout: 5 * 60_000 });
    prepare(p, { scriptedModel });
  } else openclaw(p, ["plugins", "registry", "--refresh"]);
  // Codex wants a key also for a model that asks for none.
  if (scriptedModel) openclaw(p, ["models", "auth", "paste-api-key", "--provider", "openai", "--profile-id", "openai:scripted"], { input: "sk-made-up-key-for-the-scripted-model-0000000000\n" });
}

/** Everything around the repository's own files, written again at every start: the programs, the sandbox and the config. */
export function prepare(p, { scriptedModel = false } = {}) {
  mkdirSync(join(p.home, ".openclaw/bin"), { recursive: true });
  const cli = join(p.home, ".openclaw/bin/openclaw");
  writeFileSync(cli, `#!/bin/sh\nexec "${p.node}/node" "${p.runtime}/node/lib/node_modules/openclaw/dist/entry.js" "$@"\n`);
  writeFileSync(join(p.bin, "gog"), readFileSync(new URL("../bin-gog.mjs", import.meta.url), "utf8").replace(/^\/\/.*\n/gm, "").replace("WORLD_PORT", PORTS.world));
  for (const program of [cli, join(p.bin, "gog")]) chmodSync(program, 0o755);
  writeFileSync(p.sandboxProfile, sandboxProfile(p, { scriptedModel }), { mode: 0o600 });
  const authority = join(p.certs, "authority.pem");
  if (existsSync(authority)) writeFileSync(join(p.certs, "authorities.pem"), ["/etc/ssl/cert.pem", authority].map((file) => readFileSync(file, "utf8")).join("\n"));
  helper(p, "render-openclaw-config");
  const file = join(p.twin, ".openclaw/openclaw.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  const token = config.gateway.auth?.token ?? randomBytes(24).toString("hex");
  writeFileSync(file, `${JSON.stringify(forTwin(config, { p, token, scriptedModel }), null, 2)}\n`, { mode: 0o600 });
}
