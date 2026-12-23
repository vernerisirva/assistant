#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  commandExists,
  requestedOpenClawConfigPath,
  requestedOpenClawStateDir,
  resolveOpenClawRuntime,
  resolveOpenClawStateDir,
} from "./lib/commands.mjs";
import { projectPath, readJson, safeGeneratedPath } from "./lib/config.mjs";
import { mergedEnv, requiredEnvReport, REQUIRED_ENV_KEYS } from "./lib/env.mjs";
import { namedCredentials } from "./lib/redact.mjs";
import { todoistTokenStatus } from "./lib/todoist.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const envPath = projectPath(projectRoot, ".env");
const env = mergedEnv(envPath);
const report = requiredEnvReport(env, REQUIRED_ENV_KEYS);
const requestedConfigPath = requestedOpenClawConfigPath(env);
const requestedStateDir = requestedOpenClawStateDir(env);

let openClawCheck;
try {
  const runtime = resolveOpenClawRuntime({ env, verify: true });
  openClawCheck = ["openclaw", true, `${runtime.command} (${runtime.source}, ${runtime.version})`];
} catch (error) {
  openClawCheck = ["openclaw", false, error.message];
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

const checks = [
  ["node", commandExists("node")],
  ["npm", commandExists("npm") || commandExists("/opt/homebrew/bin/npm")],
  openClawCheck,
  [".env", existsSync(envPath)],
  configCheck,
  stateCheck,
  ["required-env", report.missing.length === 0],
  todoistTokenStatus(env).configured
    ? ["todoist-token", true, "set (never shown)"]
    : ["todoist-token", false, "TODOIST_API_TOKEN is not set, so Todoist can't be used"],
  savedShellsCheck,
];

for (const [name, ok, detail] of checks) {
  console.log(`${ok ? "PASS" : "WARN"} ${name}${detail ? `: ${detail}` : ""}`);
}

if (report.missing.length > 0) {
  console.log(`Missing environment keys: ${report.missing.join(", ")}`);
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
