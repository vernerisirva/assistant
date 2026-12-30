#!/usr/bin/env node
/**
 * Pending actions CLI.
 *
 *   npm run --silent pending                what Hilla is waiting on, as JSON with telegramText
 *   npm run --silent pending -- --answered  what the user agreed to and declined, the same way
 *   npm run --silent pending -- --text      only the telegramText
 *
 * Read-only. It reads the weekly plan store, the open decisions with the calendar they look into,
 * and the focus record, or the log of decisions (approval-log.mjs), changes nothing, and never calls
 * Todoist, Telegram, or a model.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatDecisions } from "./lib/approval-log.mjs";
import { NO_CALENDAR, createCalendar } from "./lib/calendar-conflicts.mjs";
import { resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath, readJson } from "./lib/config.mjs";
import { createDecisionStore } from "./lib/decision-register.mjs";
import { readSources, together } from "./lib/decision-sources.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { liveDecisions } from "./lib/open-questions.mjs";
import { PENDING_GUIDANCE, collectPendingActions, formatPendingActions } from "./lib/pending.mjs";
import { privateValues, reportCliError } from "./lib/redact.mjs";
import { localDateInTimeZone } from "./lib/routine-skips.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");

export const PENDING_COVERAGE =
  "Covers a weekly plan awaiting review, a change to an applied plan that waits for approval, everything in npm run --silent decisions -- list that needs the user (what Hilla keeps track of, contracts with a deadline, offers to holders of a stock, approved actions that failed, clashes in the calendar, and what a scheduled review asked), and a running focus session. Other approval prompts and questions asked in chat are not stored, so they are not listed.";

const ANSWERED_GUIDANCE =
  "Reply with telegramText. The log holds no titles, names or texts. If the user asks what an entry was about, say that you don't keep that, and don't guess; the weekly plan and the lists of memories, routines, contracts and stocks show what is saved now.";

export function parsePendingArgs(argv) {
  const options = { text: false };
  for (const arg of argv) {
    if (arg === "--text") {
      options.text = true;
    } else if (arg === "--answered") {
      options.answered = true;
    } else if (arg !== "--json") {
      throw new Error(`Unknown pending option: ${arg}`);
    }
  }
  return options;
}

/** @param calendar the user's calendar. Only the command itself has it, so a test can't touch it. */
export async function runPendingCli(argv, { root = projectRoot, env, stateDir, now = new Date(), calendar = NO_CALENDAR } = {}) {
  const { answered } = parsePendingArgs(argv);
  const resolvedEnv = env ?? mergedEnv(projectPath(root, ".env"));
  const schedulesPath = projectPath(root, "config/schedules.json");
  const timezone = (existsSync(schedulesPath) ? readJson(schedulesPath).timezone : null) || resolvedEnv.ASSISTANT_TIMEZONE || "Europe/Stockholm";
  const approvals = liveDecisions({ root, env: resolvedEnv, stateDir });
  if (answered) return answeredQuestions(approvals, { now, timezone });

  const place = { stateDir: stateDir ?? resolveOpenClawStateDir(resolvedEnv, root), now, timezone, secrets: privateValues({ env: resolvedEnv }) };
  const decisions = await openDecisions({ ...place, today: localDateInTimeZone(now, timezone), approvals, calendar }).catch((error) => error);
  const result = collectPendingActions({ ...place, decisions });
  return { ...result, telegramText: formatPendingActions(result), guidance: PENDING_GUIDANCE, coverage: PENDING_COVERAGE };
}

async function openDecisions(place) {
  const records = createDecisionStore(place).read(place);
  const { views, unread } = await readSources(place);
  return { open: together(records, views, place), unread };
}

/** The newest first. A log that can't be read is not an empty one. */
function answeredQuestions(log, { now, timezone }) {
  try {
    const entries = log.list({ now });
    return { decisions: entries.toReversed(), telegramText: formatDecisions(entries, { timezone }), guidance: ANSWERED_GUIDANCE };
  } catch {
    return { decisions: null, telegramText: "I can't read the log of what you agreed to and declined, so I don't know what is in it.", guidance: ANSWERED_GUIDANCE };
  }
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const argv = process.argv.slice(2);
    const options = parsePendingArgs(argv);
    const result = await runPendingCli(argv, { calendar: createCalendar() });
    console.log(options.text ? result.telegramText : JSON.stringify(result, null, 2));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
