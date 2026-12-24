#!/usr/bin/env node
/**
 * Codex runs this for every command and file change of an agent, as
 * scripts/lib/codex-home.mjs sets it up. It gets the command on stdin and
 * prints whether it may run. When it fails, what is written there decides.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { answerCodex, askThroughGateway } from "./lib/command-check.mjs";
import { commandLog } from "./lib/command-log.mjs";
import { loadCommandPolicy } from "./lib/command-policy.mjs";
import { resolveOpenClawConfigPath, resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath, readJson } from "./lib/config.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { createProjectOpenClawRunner } from "./lib/live-cron.mjs";
import { namedCredentials, reportCliError } from "./lib/redact.mjs";
import { readJsonFromStdin } from "./lib/stdin.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  const env = mergedEnv(projectPath(root, ".env"));
  const log = commandLog(resolveOpenClawStateDir(env, root));
  const agent = readJson(projectPath(root, "config/agents.json")).find(({ id }) => id === process.argv[2]);
  if (!agent) throw new Error("It has to be started with an agent of config/agents.json.");
  const payload = await readJsonFromStdin(process.stdin, "The command");
  const ask = (question) => {
    const credentials = namedCredentials({ env, config: readJson(resolveOpenClawConfigPath(env, root)) }).map(([, value]) => value);
    return askThroughGateway({ agentId: agent.id, credentials, run: createProjectOpenClawRunner({ root, env }) })(question);
  };
  const decision = await answerCodex({
    payload,
    policy: loadCommandPolicy(root),
    folders: [root, projectPath(root, agent.workspace)],
    ask,
    // npm run doctor tries the check without a turn.
    note: (entry) => payload.turn_id && log.note({ agent: agent.id, ...entry }),
  });
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }));
} catch (error) {
  reportCliError(error, { root, prefix: "Hilla's check of commands failed: " });
  process.exitCode = 1;
}
