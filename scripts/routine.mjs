#!/usr/bin/env node
/**
 * Routine briefings.
 *
 * `npm run routine -- ROUTINE_ID` prints the briefing template for a routine
 * the user asked for. A scheduled job adds `--scheduled`: nobody asked for
 * that message, so the template looks only for what needs the user's
 * attention, and the job sends what `--scheduled --findings-json-stdin` prints
 * for its findings, which is NO_REPLY when nothing qualifies. Findings with a
 * mistake the assistant can correct make that command fail once, with what to
 * correct; the second time it prints what can be sent.
 *
 * `npm run routine -- notices` says what the scheduled routines found, sent
 * and left out in the last weeks, and why.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRoutineBrief, routineIds } from "./lib/routine.mjs";
import { buildRoutineNotice } from "./lib/routine-notice.mjs";
import { NO_ROUTINE_LOG, createRoutineLog, describeRoutineLog } from "./lib/routine-log.mjs";
import { resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath, readJson } from "./lib/config.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { listMemoryEntries } from "./lib/memory.mjs";
import { owedApprovals } from "./lib/pending.mjs";
import { privateValues, reportCliError } from "./lib/redact.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const defaultMemoryPath = projectPath(projectRoot, ".openclaw/state/memory/preferences.json");
const flags = { "--scheduled": "scheduled", "--findings-json-stdin": "findingsJsonStdin" };

export function parseRoutineArgs(argv) {
  const [command = "help", ...rest] = argv;
  const options = {};

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (flags[arg]) {
      options[flags[arg]] = true;
      continue;
    }

    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${arg} requires a value.`);
    }
    index += 1;

    switch (arg) {
      case "--date":
        options.date = value;
        break;
      default:
        throw new Error(`Unknown routine option: ${arg}`);
    }
  }

  if (options.findingsJsonStdin && !options.scheduled) {
    throw new Error("--findings-json-stdin is only for a scheduled run: add --scheduled.");
  }
  if (command === "notices" && rest.length > 0) throw new Error("notices takes no options.");

  return { command, options };
}

export async function runRoutineCli(
  argv,
  {
    schedules = readJson(projectPath(projectRoot, "config/schedules.json")),
    food = readJson(projectPath(projectRoot, "config/food-planning.json")),
    memoryEntries,
    memoryPath = process.env.ASSISTANT_MEMORY_PATH || defaultMemoryPath,
    now,
    stdin = process.stdin,
    log = NO_ROUTINE_LOG,
    owed = () => null,
  } = {},
) {
  const parsed = parseRoutineArgs(argv);
  const ids = routineIds(schedules);

  if (parsed.command === "help") {
    return {
      commands: ids,
      examples: [
        "npm run routine -- morning-brief",
        "npm run routine -- midday-check-in",
        "npm run routine -- evening-review",
        "npm run routine -- weekly-review",
        "npm run --silent routine -- weekly-review --scheduled",
        "npm run --silent routine -- notices",
      ],
    };
  }

  const routineNow = parsed.options.date
    ? `${parsed.options.date}T00:00:00.000Z`
    : now;

  const at = new Date(routineNow ?? Date.now());
  const { timezone } = schedules;

  if (parsed.command === "notices") {
    const state = log.read();
    return { ...state, telegramText: describeRoutineLog(state, { now: at, timezone }) };
  }
  if (!ids.includes(parsed.command)) throw new Error(`Unknown routine: ${parsed.command}`);

  const routineId = parsed.command;
  if (parsed.options.findingsJsonStdin) {
    const findings = await readFindings(stdin);
    const context = { timezone, now: at, sent: log.sentBefore({ routineId, now: at, timezone }), owed: owed({ now: at, timezone }) };
    const submitted = Array.isArray(findings?.items) ? findings.items.length : 0;
    let notice = buildRoutineNotice(routineId, findings, { ...context, final: log.isCorrection({ routineId, now: at }) });
    if (notice.problems.length > 0) {
      // Only when the log remembers that it asked: the next try would otherwise be refused too, and the finding lost.
      if (log.note({ routineId, notice, submitted, status: "returned", now: at })) {
        throw new Error(["Nothing was sent yet. Correct this, or leave out what you can't correct, and run the same command once more with all your findings:", ...notice.problems.map((line) => `- ${line}`)].join("\n"));
      }
      notice = buildRoutineNotice(routineId, findings, { ...context, final: true });
    }
    log.note({ routineId, notice, submitted, status: "printed", now: at });
    return { routineId, text: notice.text, included: notice.included, dropped: notice.dropped.map(({ index, problems }) => ({ index, problems })) };
  }

  const scheduled = parsed.options.scheduled === true;
  return buildRoutineBrief(routineId, {
    schedules,
    food,
    memoryEntries: memoryEntries ?? listMemoryEntries(memoryPath, { now: routineNow }),
    now: routineNow ?? new Date().toISOString(),
    scheduled,
    sent: scheduled ? log.sentBefore({ routineId, now: at, timezone }) : [],
  });
}

/** The log and the open approvals of this checkout. Only the command itself uses them, so a test can't write there. */
function live() {
  const env = mergedEnv(projectPath(projectRoot, ".env"));
  const stateDir = resolveOpenClawStateDir(env, projectRoot);
  return {
    log: createRoutineLog({ stateDir }),
    owed: ({ now, timezone }) => owedApprovals({ stateDir, now, timezone, secrets: privateValues({ env }) }),
  };
}

async function readFindings(stdin) {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) throw new Error('--findings-json-stdin needs JSON on stdin, such as {"items": []}.');
  try {
    return JSON.parse(text);
  } catch (error) {
    // Node's message quotes the input; findings stay out of errors.
    const position = /position (\d+)/.exec(error.message)?.[1];
    throw new Error(`The findings are not valid JSON${position ? ` (at character ${position})` : ""}.`);
  }
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const result = await runRoutineCli(process.argv.slice(2), live());
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
