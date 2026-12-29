#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadAgentAccess, serviceArgs } from "./lib/agent-access.mjs";
import { mergedEnv, requiredEnvReport, REQUIRED_ENV_KEYS } from "./lib/env.mjs";
import { codexHomeFiles } from "./lib/codex-home.mjs";
import { loadCommandPolicy } from "./lib/command-policy.mjs";
import { readJson, projectPath, safeGeneratedPath, safeOpenClawPath } from "./lib/config.mjs";
import { setAside } from "./lib/housekeeping.mjs";
import { RETRY_AFTER_MINUTES } from "./lib/live-cron.mjs";
import { keepFromOwnTurns } from "./lib/own-turns.mjs";
import { reportCliError } from "./lib/redact.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");

// Values OpenClaw accepts for agents.list[].thinkingDefault. Rejecting anything
// else at render time keeps a registry typo from producing a config the
// gateway refuses to load.
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "adaptive", "max", "ultra"]);

// What every agent sees of OpenClaw's skills: calendar and mail, the browser for
// Min Golf, and the weather. An agent's own skills come on top. Without a list,
// OpenClaw shows every skill installed on this Mac, also coding skills that tell
// the agent to use them first.
const SHARED_SKILLS = ["browser-automation", "gog", "weather"];

// What an agent reads besides AGENTS.md. OpenClaw has its own texts for these, which ask the agent to make itself up and to
// write down what it learns, past the memory helper. Only the repository's count.
const AGENT_TEXTS = ["BOOTSTRAP.md", "IDENTITY.md", "SOUL.md", "TOOLS.md", "USER.md"];

// How the Codex program behind the agents is started. It looks for skills on
// this Mac by itself and would show the coding skills again, so its own list is
// off. It also looks for AGENTS.md files from the top of the repository down, and
// the one at the top is the guide for people who program Hilla; with no marker for
// "the top", an agent gets only its own from its workspace. The helpers read
// credentials from .env; in the environment of a turn they would only end up in
// what `env` prints and in saved shells. ~/.zprofile and ~/.zshrc can load one as
// well, so commands run without them, with the programs the Gateway's own PATH
// finds. It can also start copies of an agent for a part of the work. OpenClaw
// reports a copy's end into the same turn, and whatever the agent says to that
// takes the place of the answer it had written. No setting takes the tools for it
// away from the newer models, so the agent itself is all there is room for.
const CODEX_APP_SERVER = {
  args: [
    ...["app-server", "--listen", "stdio://"],
    ...["-c", "skills.include_instructions=false"],
    ...["-c", "project_root_markers=[]"],
    ...["-c", "features.shell_snapshot=false"],
    ...["-c", "allow_login_shell=false"],
    ...["-c", "features.multi_agent_v2={max_concurrent_threads_per_session=1}"],
  ],
  clearEnv: ["HILLA_TELEGRAM_BOT_TOKEN", "OPENROUTER_API_KEY", "TODOIST_API_TOKEN"],
};

/**
 * The services connected to the ChatGPT account act past Hilla's helpers and their
 * checks, so config/agent-access.json says which the agents get.
 *
 * With the check of commands on, Codex asks about each one ("untrusted") and
 * scripts/command-check.mjs answers. Codex's own words to the agent on that are
 * left out: they say that the user has to agree to most commands.
 */
export function codexAppServer(root = projectRoot) {
  const args = [...CODEX_APP_SERVER.args, ...serviceArgs(loadAgentAccess(root))];
  if (loadCommandPolicy(root).stage.now === "off") return { ...CODEX_APP_SERVER, args };
  return {
    ...CODEX_APP_SERVER,
    args: [...args, "-c", "include_permissions_instructions=false"],
    approvalPolicy: "untrusted",
    approvalsReviewer: "user",
    sandbox: "danger-full-access",
  };
}

function agentThinkingDefault(agent) {
  if (agent.thinkingDefault === undefined) return {};
  if (!THINKING_LEVELS.has(agent.thinkingDefault)) {
    throw new Error(`Unknown thinkingDefault for agent ${agent.id}: ${agent.thinkingDefault}`);
  }
  return { thinkingDefault: agent.thinkingDefault };
}

/** The agent's own skills and the shared ones. OpenClaw matches the name in the skill, not its folder. */
function agentSkills(promptDir) {
  const own = skillFolders(projectPath(promptDir, "skills"));
  for (const name of own) {
    const path = projectPath(promptDir, `skills/${name}/SKILL.md`);
    if (!new RegExp(`^name: ${name}$`, "m").test(readFileSync(path, "utf8"))) throw new Error(`${path} must say "name: ${name}", like its folder.`);
  }
  return [...own, ...SHARED_SKILLS];
}

function skillFolders(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && existsSync(join(root, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

export function buildOpenClawConfig(env, root = projectRoot) {
  const agents = readJson(projectPath(root, "config/agents.json"));
  const telegramUserId = env.TELEGRAM_USER_ID;
  const codexPluginPath = env.OPENCLAW_CODEX_PLUGIN_PATH?.trim();
  const modelRefs = [...new Set([env.PRIMARY_MODEL, ...agents.map((agent) => env[agent.modelEnv]), env.ROUTINE_MODEL])];
  const modelCatalog = Object.fromEntries(
    modelRefs.filter(Boolean).map((modelRef) => [modelRef, { alias: modelRef }]),
  );
  // The spare is named for the agent as well: OpenClaw takes an agent's own model without one as the only one allowed, and
  // answers "Selected model is at capacity" instead of using the spare of the defaults.
  const withSpare = (primary) => ({ primary, fallbacks: [env.ROUTINE_MODEL].filter((modelRef) => modelRef && modelRef !== primary) });

  return {
    gateway: {
      mode: "local",
    },
    // OpenClaw would announce the Gateway to every device on the network (Bonjour), for apps Hilla doesn't use.
    discovery: {
      mdns: {
        mode: "off",
      },
    },
    cron: {
      retry: {
        maxAttempts: RETRY_AFTER_MINUTES.length,
        backoffMs: RETRY_AFTER_MINUTES.map((minutes) => minutes * 60_000),
      },
    },
    tools: {
      deny: loadAgentAccess(root).toolsLeftOut,
    },
    plugins: {
      ...(codexPluginPath
        ? {
            load: {
              paths: [codexPluginPath],
            },
          }
        : {}),
      entries: {
        codex: {
          enabled: true,
          config: {
            appServer: codexAppServer(root),
          },
        },
        openai: {
          enabled: true,
        },
        telegram: {
          enabled: true,
        },
        duckduckgo: {
          enabled: true,
        },
      },
    },
    agents: {
      defaults: {
        model: withSpare(env.PRIMARY_MODEL),
        models: modelCatalog,
        sandbox: {
          mode: "off",
        },
        skills: SHARED_SKILLS,
        // OpenClaw writes none of its own texts for an agent (AGENT_TEXTS).
        skipBootstrap: true,
        // OpenClaw's own notes would go around the memory helper and its questions.
        compaction: {
          memoryFlush: {
            enabled: false,
          },
        },
      },
      list: agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        default: Boolean(agent.default),
        workspace: projectPath(root, agent.workspace),
        agentDir: projectPath(root, agent.agentDir),
        model: withSpare(env[agent.modelEnv]),
        ...agentThinkingDefault(agent),
        skills: agentSkills(projectPath(root, agent.promptDir)),
      })),
    },
    bindings: [
      {
        agentId: "personal",
        match: {
          channel: "telegram",
          accountId: "main",
        },
      },
    ],
    channels: {
      telegram: {
        enabled: true,
        defaultAccount: "main",
        dmPolicy: "allowlist",
        allowFrom: [telegramUserId],
        capabilities: {
          inlineButtons: "allowlist",
        },
        accounts: {
          main: {
            botToken: "${HILLA_TELEGRAM_BOT_TOKEN}",
            dmPolicy: "allowlist",
            allowFrom: [telegramUserId],
            capabilities: {
              inlineButtons: "allowlist",
            },
            execApprovals: {
              enabled: true,
              approvers: [telegramUserId],
            },
          },
        },
      },
    },
  };
}

export function prepareAgentWorkspaces(root, stateDir) {
  const agents = readJson(projectPath(root, "config/agents.json"));

  for (const agent of agents) {
    const workspace = projectPath(root, agent.workspace);
    const agentDir = projectPath(root, agent.agentDir);
    const promptDir = projectPath(root, agent.promptDir);

    mkdirSync(workspace, { recursive: true });
    mkdirSync(agentDir, { recursive: true });

    copyTextFile(projectPath(promptDir, "AGENTS.md"), projectPath(workspace, "AGENTS.md"));

    for (const name of AGENT_TEXTS) {
      const [ours, theirs] = [projectPath(promptDir, name), projectPath(workspace, name)];
      if (existsSync(ours)) copyTextFile(ours, theirs);
      else if (existsSync(theirs)) setAside(theirs, { openclawDir: projectPath(root, ".openclaw") });
    }
    keepFromOwnTurns(projectPath(workspace, "HEARTBEAT.md"), writeTextFile);

    copyAgentSkills(projectPath(promptDir, "skills"), projectPath(workspace, "skills"));

    for (const { path, text } of codexHomeFiles({ root, stateDir, agent })) {
      if (text === null) {
        rmSync(path, { force: true });
        continue;
      }
      mkdirSync(dirname(path), { recursive: true });
      writeTextFile(path, text);
    }
  }
}

/**
 * Copies the agent's version-controlled skills (`<promptDir>/skills/<name>/`)
 * into `<workspace>/skills/`, OpenClaw's per-agent skill root. Copies, not
 * symlinks: OpenClaw only loads workspace skills whose real path stays inside
 * the workspace. Skills installed there by other means are left alone, so a
 * skill removed from the repo must also be deleted from the workspace by hand.
 */
export function copyAgentSkills(sourceRoot, destinationRoot) {
  const names = skillFolders(sourceRoot);
  for (const name of names) copyTree(join(sourceRoot, name), join(destinationRoot, name));
  return names;
}

function copyTree(sourceDir, destinationDir) {
  mkdirSync(destinationDir, { recursive: true });
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const source = join(sourceDir, entry.name);
    const destination = join(destinationDir, entry.name);
    if (entry.isDirectory()) copyTree(source, destination);
    else if (entry.isFile()) copyTextFile(source, destination);
  }
}

function copyTextFile(sourcePath, destinationPath) {
  writeTextFile(destinationPath, readFileSync(sourcePath, "utf8"));
}

export function writeOpenClawConfig(env, root = projectRoot) {
  const configEnv = env === undefined ? mergedEnv(projectPath(root, ".env")) : env;
  const report = requiredEnvReport(configEnv, REQUIRED_ENV_KEYS);
  if (report.missing.length > 0) {
    throw new Error(`Missing environment keys: ${report.missing.join(", ")}`);
  }

  const outputPath = safeGeneratedPath(root, configEnv.OPENCLAW_CONFIG_PATH || ".openclaw/openclaw.json");
  const stateDir = safeOpenClawPath(root, configEnv.OPENCLAW_STATE_DIR || ".openclaw/state", "OPENCLAW_STATE_DIR");
  const config = buildOpenClawConfig(configEnv, root);
  preserveGatewayCredentials(config, outputPath);
  prepareAgentWorkspaces(root, stateDir);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeTextFile(outputPath, `${JSON.stringify(config, null, 2)}\n`);
  return outputPath;
}

function writeTextFile(destinationPath, text) {
  try {
    writeFileSync(destinationPath, text);
    return;
  } catch (error) {
    if (error.code !== "EPERM") throw error;
  }

  const temporaryDirectory = mkdtempSync(join(tmpdir(), "openclaw-render-"));
  const temporaryPath = join(temporaryDirectory, "payload");
  try {
    writeFileSync(temporaryPath, text);
    execFileSync("/bin/cp", [temporaryPath, destinationPath]);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function preserveGatewayCredentials(config, outputPath) {
  if (!existsSync(outputPath)) return;

  let existingConfig;
  try {
    existingConfig = JSON.parse(readFileSync(outputPath, "utf8"));
  } catch {
    return;
  }

  const existingGateway = existingConfig.gateway;
  if (!existingGateway || typeof existingGateway !== "object") return;

  config.gateway = {
    ...config.gateway,
    ...(existingGateway.auth ? { auth: existingGateway.auth } : {}),
    ...(existingGateway.remote ? { remote: existingGateway.remote } : {}),
  };
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const outputPath = writeOpenClawConfig();
    console.log(`Rendered OpenClaw config: ${outputPath}`);
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
