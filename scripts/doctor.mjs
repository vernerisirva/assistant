#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  commandExists,
  isPastJuly2026,
  requestedOpenClawConfigPath,
  requestedOpenClawStateDir,
  resolveOpenClawConfigPath,
  resolveOpenClawRuntime,
  resolveOpenClawStateDir,
} from "./lib/commands.mjs";
import { codexHomeFiles } from "./lib/codex-home.mjs";
import { commandLog, namesOf, troubleIn } from "./lib/command-log.mjs";
import { describeAgentAccess, isInUse, loadAgentAccess } from "./lib/agent-access.mjs";
import { loadCommandPolicy } from "./lib/command-policy.mjs";
import { projectPath, readJson, safeGeneratedPath } from "./lib/config.mjs";
import { mergedEnv, requiredEnvReport, REQUIRED_ENV_KEYS } from "./lib/env.mjs";
import { lookAround, sizeText } from "./lib/housekeeping.mjs";
import { GATEWAY_WRAPPER_PATH, wrapperCorrectsOpenClaw } from "./lib/launchd.mjs";
import { createGatewayCron } from "./lib/live-cron.mjs";
import { describeRepairs } from "./lib/openclaw-repairs.mjs";
import { ownRounds, takesOwnTurns } from "./lib/own-turns.mjs";
import { leftoverJobs } from "./lib/quiet-ops.mjs";
import { namedCredentials } from "./lib/redact.mjs";
import { todoistTokenStatus } from "./lib/todoist.mjs";
import { readUserLanguage } from "./lib/user-language.mjs";
import { LANGUAGES } from "./lib/wording.mjs";
import { buildOpenClawConfig } from "./render-openclaw-config.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const envPath = projectPath(projectRoot, ".env");
const env = mergedEnv(envPath);
const report = requiredEnvReport(env, REQUIRED_ENV_KEYS);
const requestedConfigPath = requestedOpenClawConfigPath(env);
const requestedStateDir = requestedOpenClawStateDir(env);

let openClawCheck;
let version;
try {
  const runtime = resolveOpenClawRuntime({ env, verify: true });
  version = runtime.version;
  openClawCheck = ["openclaw", true, `${runtime.command} (${runtime.source}, ${runtime.version})`];
} catch (error) {
  openClawCheck = ["openclaw", false, error.message];
}

let spareCheck;
try {
  const wrapper = join(homedir(), GATEWAY_WRAPPER_PATH);
  // Where the Mac doesn't start the Gateway, npm run start:openclaw does, and that always loads them.
  const isLoaded = !existsSync(wrapper) || wrapperCorrectsOpenClaw(readFileSync(wrapper, "utf8"));
  const { ok, detail } = describeRepairs({ command: resolveOpenClawRuntime({ env }).command, isLoaded });
  spareCheck = ["spare-model", ok, detail];
} catch (error) {
  spareCheck = ["spare-model", false, error.message];
}

let configCheck;
try {
  const configPath = safeGeneratedPath(projectRoot, requestedConfigPath);
  configCheck = [requestedConfigPath, existsSync(configPath)];
} catch (error) {
  configCheck = ["openclaw-config-path", false, error.message];
}

let stateCheck;
try {
  const stateDir = resolveOpenClawStateDir(env, projectRoot);
  stateCheck = [requestedStateDir, existsSync(stateDir)];
} catch (error) {
  stateCheck = ["openclaw-state-dir", false, error.message];
}

let savedShellsCheck;
try {
  const count = savedShellsWithCredentials();
  savedShellsCheck = ["saved-shells", count === 0, count > 0 && `${count} ${count === 1 ? "file" : "files"} in the agents' codex-home/shell_snapshots ${count === 1 ? "holds" : "hold"} a credential. A new one means that Codex ignores the settings in scripts/render-openclaw-config.mjs that keep them out`];
} catch (error) {
  savedShellsCheck = ["saved-shells", false, error.message];
}

let commandsCheck;
try {
  const problem = commandCheckProblem();
  commandsCheck = ["command-check", !problem, problem || recentCommands()];
} catch (error) {
  commandsCheck = ["command-check", false, error.message];
}

let accessCheck;
try {
  const access = loadAgentAccess(projectRoot);
  const isCurrent = isInUse(readJson(resolveOpenClawConfigPath(env, projectRoot)), access, version);
  accessCheck = ["agent-access", isCurrent, isCurrent ? describeAgentAccess(access, version) : "config/agent-access.json has changed. Run npm run render:config and restart the Gateway"];
} catch (error) {
  accessCheck = ["agent-access", false, error.message];
}

let languageCheck;
try {
  const { language, from, problem } = readUserLanguage({ stateDir: resolveOpenClawStateDir(env, projectRoot), memoryPath: env.ASSISTANT_MEMORY_PATH || projectPath(projectRoot, ".openclaw/state/memory/preferences.json") });
  languageCheck = ["message-language", !problem, problem ? `Hilla's own messages go out in ${LANGUAGES[language]}, since what the user said can't be read: ${problem}` : `${LANGUAGES[language]} (${{ memory: "asked for", chat: "as in the chat", default: "nothing to go by yet" }[from]})`];
} catch (error) {
  languageCheck = ["message-language", false, error.message];
}

let jobsCheck;
let jobs;
try {
  const cron = createGatewayCron({ root: projectRoot, env });
  jobs = await cron.list();
  const left = leftoverJobs(jobs, readJson(projectPath(projectRoot, "config/schedules.json"))).map(({ name, enabled }) => `"${cron.redact(name)}" (${enabled ? "on" : "off"})`);
  jobsCheck = ["scheduled-jobs", left.length === 0, left.length === 0 ? `${jobs.length}, none left over` : `left over from something the repository doesn't have: ${left.join(", ")}. npm run quiet:audit gives the ids`];
} catch (error) {
  jobsCheck = ["scheduled-jobs", false, error.message];
}

let ownTurnsCheck;
try {
  const because = version && isPastJuly2026(version) ? becauseOfAJob() : becauseOfTheFile();
  ownTurnsCheck = ["own-turns", !because, because ? `the agent takes a turn every half hour, day and night, because ${because}` : "none without a reason"];
} catch (error) {
  ownTurnsCheck = ["own-turns", false, error.message];
}

let housekeepingCheck;
try {
  const { keptDays } = readJson(projectPath(projectRoot, "config/housekeeping.json"));
  const { id, bytes } = lookAround({ openclawDir: projectPath(projectRoot, ".openclaw"), stateDir: resolveOpenClawStateDir(env, projectRoot), keptDays });
  housekeepingCheck = ["housekeeping", true, id ? `${sizeText(bytes)} may go. npm run housekeeping shows what` : "nothing old lies around"];
} catch (error) {
  housekeepingCheck = ["housekeeping", false, error.message];
}

const checks = [
  ["node", commandExists("node")],
  ["npm", commandExists("npm") || commandExists("/opt/homebrew/bin/npm")],
  openClawCheck,
  spareCheck,
  [".env", existsSync(envPath)],
  configCheck,
  stateCheck,
  ["required-env", report.missing.length === 0],
  todoistTokenStatus(env).configured
    ? ["todoist-token", true, "set (never shown)"]
    : ["todoist-token", false, "TODOIST_API_TOKEN is not set, so Todoist can't be used"],
  savedShellsCheck,
  accessCheck,
  commandsCheck,
  languageCheck,
  jobsCheck,
  ownTurnsCheck,
  housekeepingCheck,
];

for (const [name, ok, detail] of checks) {
  console.log(`${ok ? "PASS" : "WARN"} ${name}${detail ? `: ${detail}` : ""}`);
}

if (report.missing.length > 0) {
  console.log(`Missing environment keys: ${report.missing.join(", ")}`);
}

function becauseOfTheFile() {
  // OpenClaw gives them to the agent of the chat only.
  const file = join(readJson(projectPath(projectRoot, "config/agents.json")).find((agent) => agent.default).workspace, "HEARTBEAT.md");
  if (!takesOwnTurns(projectPath(projectRoot, file))) return null;
  return `${file} ${existsSync(projectPath(projectRoot, file)) ? "has a task in it. Take it out if nobody needs it" : "is missing. Run npm run render:config"}`;
}

function becauseOfAJob() {
  if (!jobs) throw new Error("the jobs can't be read, and one of them would be it");
  const [round] = ownRounds(jobs);
  return round && `of a job that OpenClaw set up. Switch it off: npm run quiet:disable -- ${round.id}`;
}

/** Is everything in place that makes an agent's commands follow config/command-policy.json, and does it work? */
function commandCheckProblem() {
  if (loadCommandPolicy(projectRoot).stage.now === "off") return setupProblem();
  // As Codex starts it, with a command that does nothing.
  const { status, stderr, error } = spawnSync("node", [projectPath(projectRoot, "scripts/command-check.mjs"), "personal"], { input: '{"tool_name":"Bash","tool_input":{"command":"true"}}', encoding: "utf8", timeout: 20_000 });
  if (status !== 0) return `the check of commands doesn't work: ${(stderr || error?.message || "no answer").trim().split("\n").find((line) => /Error|failed/.test(line)) ?? "no answer"}`;
  return setupProblem() || troubleIn(commandLog(resolveOpenClawStateDir(env, projectRoot)).last(7))?.message;
}

function setupProblem() {
  const settings = ({ plugins, tools }) => [plugins?.entries?.codex?.config?.appServer, tools?.exec];
  const inUse = settings(readJson(resolveOpenClawConfigPath(env, projectRoot)));
  const agents = readJson(projectPath(projectRoot, "config/agents.json"));
  const missing = agents.filter((agent) => codexHomeFiles({ root: projectRoot, stateDir: resolveOpenClawStateDir(env, projectRoot), agent }).some(({ path, text }) => (existsSync(path) ? readFileSync(path, "utf8") : null) !== text));
  if (!isDeepStrictEqual(inUse, settings(buildOpenClawConfig(env, projectRoot, { version }))) || missing.length > 0) {
    return `the rules for commands are missing or changed${missing.length > 0 ? ` (${missing.map((agent) => agent.id).join(", ")})` : ""}. Run npm run render:config`;
  }
  const always = agents.map((agent) => projectPath(projectRoot, join(agent.agentDir, "codex-home/rules/default.rules"))).filter((path) => existsSync(path) && /"allow"/.test(readFileSync(path, "utf8")));
  return always.length > 0 && `"Allow Always" has let commands run without a question. Look at ${always.join(" and ")}, and delete the lines you don't want`;
}

function recentCommands() {
  const { stage } = loadCommandPolicy(projectRoot);
  if (stage.now === "off") return "off";
  const commands = commandLog(resolveOpenClawStateDir(env, projectRoot)).last(7);
  const others = commands.filter((command) => command.reason);
  return `${stage.now === "watch" ? "only watching" : "on"}. Commands in the last 7 days: ${commands.length}, not on the list: ${others.length}${others.length > 0 ? ` (${namesOf(others)})` : ""}`;
}

/**
 * Codex can save the shell it starts, with every variable in it, and load it
 * into each command. The rendered config turns that off, but another version of
 * Codex may not know those settings, so this looks at the files that are there,
 * for any variable that is named like a credential.
 */
function savedShellsWithCredentials() {
  return readJson(projectPath(projectRoot, "config/agents.json"))
    .map((agent) => projectPath(projectRoot, join(agent.agentDir, "codex-home/shell_snapshots")))
    .filter((folder) => existsSync(folder))
    .flatMap((folder) => readdirSync(folder).map((name) => readFileSync(join(folder, name), "utf8")))
    .map((text) => [...text.matchAll(/^(?:export|declare -x|typeset -x) (\w+)=(.*)$/gm)].map(([, name, value]) => [name, value]))
    .filter((exported) => namedCredentials({ env: Object.fromEntries(exported) }).length > 0).length;
}
