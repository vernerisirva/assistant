#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mergedEnv } from "./lib/env.mjs";
import {
  buildOpenClawGatewayArgs,
  requestedOpenClawConfigPath,
  resolveOpenClawCommand,
  resolveOpenClawStateDir,
} from "./lib/commands.mjs";
import { projectPath, safeGeneratedPath } from "./lib/config.mjs";
import { repairOption } from "./lib/openclaw-repairs.mjs";
import { reportCliError } from "./lib/redact.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const env = mergedEnv(projectPath(projectRoot, ".env"));
const requestedConfigPath = requestedOpenClawConfigPath(env);

let configPath;
let stateDir;
let openclawCommand;
try {
  configPath = safeGeneratedPath(projectRoot, requestedConfigPath);
  stateDir = resolveOpenClawStateDir(env, projectRoot);
  openclawCommand = resolveOpenClawCommand(env);
} catch (error) {
  reportCliError(error);
  process.exit(1);
}

if (!existsSync(configPath)) {
  console.error(`Missing rendered OpenClaw config at ${requestedConfigPath}. Run npm run render:config first.`);
  process.exit(1);
}

const child = spawn(openclawCommand, buildOpenClawGatewayArgs(), {
  cwd: projectRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    ...env,
    // As in the start script of the service (lib/launchd.mjs).
    OPENROUTER_API_KEY: undefined,
    OPENCLAW_CONFIG_PATH: configPath,
    OPENCLAW_STATE_DIR: stateDir,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, repairOption(projectRoot)].filter(Boolean).join(" "),
  },
});

child.on("error", (error) => {
  reportCliError(error, { prefix: `Failed to start OpenClaw (${openclawCommand}): ` });
  process.exit(1);
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
