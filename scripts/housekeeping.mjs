#!/usr/bin/env node
/**
 * What of Hilla's local data may go by config/housekeeping.json, and doing it.
 *
 *   npm run housekeeping                what may go now, with an id. Changes nothing.
 *   npm run housekeeping -- apply ID    does exactly what that look showed
 *   npm run housekeeping -- undo DAY    puts back what was set aside on that day
 *   npm run housekeeping -- install     sets up the monthly job, once "monthly" is on (--dry-run first)
 *   npm run housekeeping -- monthly     what that job runs
 *
 * --json gives the whole answer, with every path.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installCommandJob } from "./lib/command-job.mjs";
import { resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath, readJson } from "./lib/config.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { buildHousekeepingJob, cleanUp, lookAround, putBack, sizeText } from "./lib/housekeeping.mjs";
import { createGatewayCron } from "./lib/live-cron.mjs";
import { reportCliError } from "./lib/redact.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const WANTS = { look: 0, apply: 1, undo: 1, install: 0, monthly: 0 };

export async function runHousekeepingCli(argv, { root = projectRoot, env = mergedEnv(projectPath(root, ".env")), policy = readJson(projectPath(root, "config/housekeeping.json")), now = new Date(), cron, nodePath = process.execPath } = {}) {
  const json = argv.includes("--json");
  const dryRun = argv.includes("--dry-run");
  const [command = "look", ...words] = argv.filter((word) => word !== "--json" && word !== "--dry-run");
  if (WANTS[command] !== words.length || (dryRun && command !== "install")) throw new Error("Usage: npm run housekeeping [-- apply ID | undo DAY | install [--dry-run] | monthly] [--json]");
  const places = { openclawDir: join(root, ".openclaw"), stateDir: resolveOpenClawStateDir(env, root), keptDays: policy.keptDays };
  const answer = (result, text) => (json ? JSON.stringify(result, null, 2) : text(result));

  if (command === "look") return answer(lookAround({ ...places, at: now }), (look) => lookText(look, policy));
  if (command === "apply") return answer(cleanUp({ ...places, id: words[0], now }), doneText);
  if (command === "undo") return answer(putBack({ ...places, day: words[0] }), ({ day, files, left }) => `Put back what was set aside on ${day}: ${filesText(files)}.${left.length > 0 ? ` Still set aside, since there is something in the same place again: ${filesText(left.length)}.` : ""}`);
  if (!policy.monthly.on) throw new Error('The monthly clean-up is off: "monthly" in config/housekeeping.json.');
  if (command === "monthly") {
    const { id } = lookAround({ ...places, at: now });
    if (id) cleanUp({ ...places, id, now });
    return "NO_REPLY";
  }
  const job = buildHousekeepingJob({ monthly: policy.monthly, timezone: env.ASSISTANT_TIMEZONE || "Europe/Stockholm", telegramUserId: env.TELEGRAM_USER_ID, projectRoot: root, nodePath });
  return JSON.stringify(await installCommandJob(cron ?? createGatewayCron({ root, env }), job, { dryRun }), null, 2);
}

const filesText = (count) => (count === 1 ? "1 file" : `${count} files`);

function lookText({ id, rules, bytes }, { keptDays }) {
  if (!id) return "Nothing may go by the rules in config/housekeeping.json.";
  const named = (how) => rules.filter((rule) => rule.how === how).map((rule) => rule.id).join(", ");
  return [
    "What may go by config/housekeeping.json. This look has changed nothing.",
    "",
    ...rules.map((rule) => `${sizeText(rule.bytes).padStart(7)}  ${rule.id} (${filesText(rule.files)}): ${rule.what}`),
    `${sizeText(bytes).padStart(7)}  in all`,
    "",
    ...(named("delete") ? [`Deleted at once: ${named("delete")}.`] : []),
    ...(named("set aside") ? [`Set aside for ${keptDays.setAside} days first, and put back with one command: ${named("set aside")}.`] : []),
    `To do exactly this: npm run housekeeping -- apply ${id}`,
  ].join("\n");
}

function doneText({ rules, left }) {
  const ways = { delete: "deleted", "set aside": "set aside", compact: "freed" };
  return [
    ...rules.map(({ id, how, bytes, files }) => `${sizeText(bytes).padStart(7)}  ${id}: ${ways[how]} (${filesText(files)})`),
    ...(left.length > 0 ? [`Still there: ${filesText(left.length)}`, ...left.slice(0, 10).map(({ path, why }) => `  ${path}: ${why}`)] : []),
  ].join("\n");
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    console.log(await runHousekeepingCli(process.argv.slice(2)));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
