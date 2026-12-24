#!/usr/bin/env node
/**
 * Is the assistant running, what runs by itself, and what failed lately. Read-only.
 *
 *   (none)  a short text; --json, --include-logs, --recent-hours N
 *   guide   the same text, then how to answer questions about it and how to change
 *           a routine or scheduled job (agents/personal/guides/automatic-messages.md)
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAssistantStatus, loadAssistantStatusInputs } from "./lib/assistant-status.mjs";
import { createGatewayCron, loadLiveCronSnapshot, LIVE_CRON_SOURCE } from "./lib/live-cron.mjs";
import { resolveOpenClawConfigPath, resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath } from "./lib/config.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { privateValues, redactSensitiveText, reportCliError } from "./lib/redact.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");

export const AUTOMATIC_MESSAGES_GUIDE_PATH = "agents/personal/guides/automatic-messages.md";

export function parseAssistantStatusArgs(argv) {
  const options = {
    json: false,
    recentHours: 24,
    includeLogs: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "guide" && argv.length === 1) {
      options.guide = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (arg === "--include-logs") {
      options.includeLogs = true;
      continue;
    }
    if (arg === "--recent-hours") {
      const value = Number(argv[index + 1]);
      if (!Number.isInteger(value) || value < 1 || value > 168) {
        throw new Error("--recent-hours requires an integer from 1 to 168.");
      }
      options.recentHours = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown assistant status option: ${arg}`);
  }

  return options;
}

export async function runAssistantStatusCli(
  argv,
  {
    root = projectRoot,
    env,
    configPath,
    stateDir,
    loadInputs,
    cron,
    runOpenClaw,
    now = new Date(),
  } = {},
) {
  const options = parseAssistantStatusArgs(argv);
  const inputs = loadInputs
    ? await loadInputs()
    : await loadDefaultInputs({ root, env, configPath, stateDir, cron, runOpenClaw });
  const status = buildAssistantStatus({
    ...inputs,
    now,
    recentHours: options.recentHours,
  });

  if (!options.includeLogs) return status;

  return {
    ...status,
    recentLogs: buildRecentLogLines(inputs, {
      now,
      recentHours: options.recentHours,
      limit: 10,
    }),
  };
}

/** The guide always prints; a status that can't be read is reported, never hidden. */
export async function assistantStatusGuide(options = {}) {
  const guide = readFileSync(projectPath(options.root ?? projectRoot, AUTOMATIC_MESSAGES_GUIDE_PATH), "utf8").trim();
  let status;
  try {
    status = formatAssistantStatus(await runAssistantStatusCli([], options));
  } catch (error) {
    reportCliError(error, { write: (text) => (status = `It couldn't be read: ${text}`) });
  }
  return `Current status:\n${status}\n\n${guide}`;
}

async function loadDefaultInputs({ root, env, configPath, stateDir, cron, runOpenClaw }) {
  const resolvedEnv = env ?? mergedEnv(projectPath(root, ".env"));
  const resolvedConfigPath = configPath ?? resolveOpenClawConfigPath(resolvedEnv, root);
  const resolvedStateDir = stateDir ?? resolveOpenClawStateDir(resolvedEnv, root);
  const inputs = loadAssistantStatusInputs({
    env: resolvedEnv,
    projectRoot: root,
    configPath: resolvedConfigPath,
    stateDir: resolvedStateDir,
  });
  return { ...inputs, liveCron: await loadLiveCron({ root, env: resolvedEnv, cron, runOpenClaw }) };
}

async function loadLiveCron({ root, env, cron, runOpenClaw }) {
  try {
    return await loadLiveCronSnapshot(cron ?? createGatewayCron({ root, env, runOpenClaw }));
  } catch (error) {
    return { available: false, source: LIVE_CRON_SOURCE, jobs: [], scheduler: null, error: error.message };
  }
}

function buildRecentLogLines(
  {
    env = {},
    config = {},
    gatewayLogText = "",
    gatewayErrLogText = "",
  },
  { now, recentHours, limit },
) {
  const cutoffMs = now.getTime() - recentHours * 60 * 60 * 1000;
  const secrets = privateValues({ env, config });
  const lines = [
    ...tagLogLines("gateway", gatewayLogText),
    ...tagLogLines("gateway-error", gatewayErrLogText),
  ].filter((entry) => isRecentLogLine(entry.line, cutoffMs));

  return lines.slice(-limit).map((entry) => ({
    source: entry.source,
    line: redactSensitiveText(entry.line, secrets),
  }));
}

export function formatAssistantStatus(status) {
  const automation = status.automation ?? {};
  const summary = automation.summary ?? {};
  const routines = automation.routines ?? [];
  const liveUnavailable = automation.available === false;
  const automationText = liveUnavailable
    ? `live Gateway scheduler ${automation.error === "not checked" ? "not checked" : `unavailable (${automation.error})`}`
    : `${summary.enabledJobs ?? 0}/${summary.totalJobs ?? 0} automatic jobs enabled; ` +
      `${summary.dailyRecurringJobs ?? 0} enabled daily recurring jobs (live Gateway scheduler` +
      `${automation.scheduler?.enabled === false ? ", which is disabled" : ""})`;
  const routineText = liveUnavailable
    ? "unknown while the live scheduler is unavailable"
    : routines.length === 0
    ? "no assistant routines installed"
    : routines
      .map((routine) => {
        const state = routine.enabled ? "enabled" : "disabled";
        return `${routine.routineId} ${state}${routine.skippedToday ? ", skipped today" : ""}`;
      })
      .join(", ");
  const issueText = status.recentIssues?.length > 0
    ? `${status.recentIssues.length} recent issue(s): ${status.recentIssues.map((issue) => issue.type).join(", ")}`
    : "no blocking recent issues found";
  const controlText = status.suggestedActions?.length > 0
    ? status.suggestedActions.map((action) => action.command).join(" | ")
    : "npm run doctor";
  const logLines = Array.isArray(status.recentLogs)
    ? [
      status.recentLogs.length > 0
        ? `Recent logs:\n${status.recentLogs.map((entry) => `- ${entry.line}`).join("\n")}`
        : "Recent logs: no recent log lines found.",
    ]
    : [];

  return [
    `Status: ${status.overall}`,
    `Telegram: ${status.telegram?.enabled ? "enabled" : "disabled"}${status.telegram?.provider ? ` for ${status.telegram.provider}` : ""}; ${status.telegram?.allowFromCount ?? 0} allowlisted user(s).`,
    `Automation: ${automationText}.`,
    `Routines: ${routineText}.`,
    `Weekly plan: ${describeWeeklyPlan(status.weeklyPlan)}.`,
    `Recent activity: gateway ready at ${status.recentActivity?.gatewayReadyAt ?? "unknown"}; last scheduled run ${status.recentActivity?.lastScheduledRunAt ?? "unknown"}.`,
    ...describeGatewayLog(status.logs),
    `Recent issues: ${issueText}.`,
    `Controls: ${controlText}`,
    ...logLines,
  ].join("\n");
}

function describeGatewayLog(logs) {
  if (!logs) return [];
  const path = logs.stdoutPath ?? logs.stderrPath;
  return [path ? `Gateway log: ${path} (${logs.source}).` : "Gateway log: not found."];
}

const OPEN_CHANGE = Object.freeze({ waiting: "waits for your approval", cut_off: "was cut off and waits for your approval", running: "is being made" });

function describeWeeklyPlan(weeklyPlan) {
  const changes = (weeklyPlan?.openChanges ?? []).map((change) => `a change to ${change.weekId} ${OPEN_CHANGE[change.state]}`);
  return [describePlans(weeklyPlan), ...changes].join("; ");
}

function describePlans(weeklyPlan) {
  const pending = weeklyPlan?.pending ?? [];
  if (pending.length > 0) {
    return pending
      .map((plan) =>
        plan.status === "pending"
          ? plan.waitingForOk
            ? `${plan.weekId} pending (v${plan.currentVersion}), waiting for your OK`
            : plan.late
              ? `${plan.weekId} (v${plan.currentVersion}) ${plan.late.text.replace(/\.$/, "")}`
              : `${plan.weekId} pending (v${plan.currentVersion}), applies at ${plan.reviewDeadlineLocal}`
          : plan.status === "awaiting_input"
            ? `${plan.weekId} waiting for golf answers`
            : plan.status === "draft" && plan.deliveryAttempts
              ? `${plan.weekId} not delivered yet (${plan.deliveryAttempts} ${plan.deliveryAttempts === 1 ? "try" : "tries"}), not applied until shown`
              : plan.stopped
                ? `${plan.weekId} (v${plan.currentVersion}) was being created when that run stopped`
                : `${plan.weekId} ${plan.status} (v${plan.currentVersion})`,
      )
      .join("; ");
  }
  const latest = weeklyPlan?.latest;
  return latest ? `none pending; last ${latest.weekId} ${latest.status}` : "none yet";
}

function tagLogLines(source, text) {
  return String(text)
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => ({ source, line }));
}

function isRecentLogLine(line, cutoffMs) {
  const timestamp = /^(\d{4}-\d{2}-\d{2}T\S+)/.exec(line)?.[1];
  if (!timestamp) return true;
  const timestampMs = Date.parse(timestamp);
  return !Number.isFinite(timestampMs) || timestampMs >= cutoffMs;
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const argv = process.argv.slice(2);
    const options = parseAssistantStatusArgs(argv);
    if (options.guide) {
      console.log(await assistantStatusGuide());
    } else {
      const status = await runAssistantStatusCli(argv);
      console.log(options.json ? JSON.stringify(status, null, 2) : formatAssistantStatus(status));
    }
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
