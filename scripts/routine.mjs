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
 * correct; the second time it prints what can be sent. The text is kept until
 * it has arrived (outbox.mjs), so it isn't lost when Telegram is out of reach
 * or the turn ends early, and one that is ready at night waits for the morning.
 *
 * `npm run routine -- notices` says what the scheduled routines found, sent
 * and left out in the last weeks, and why, and which messages still wait.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRoutineBrief, routineIds } from "./lib/routine.mjs";
import { buildRoutineNotice } from "./lib/routine-notice.mjs";
import { NO_ROUTINE_LOG, ONE_RUN_MS, createRoutineLog, describeRoutineLog } from "./lib/routine-log.mjs";
import { resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath, readJson } from "./lib/config.mjs";
import { localDate } from "./lib/contract-dates.mjs";
import { isReminding, readPolicy } from "./lib/decision-check.mjs";
import { isSettled } from "./lib/decision-match.mjs";
import { createDecisionStore } from "./lib/decision-register.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { listMemoryEntries } from "./lib/memory.mjs";
import { NO_JOBS, createGatewayCron, createJobLookup } from "./lib/live-cron.mjs";
import { NO_OUTBOX, createOutbox, describeWaiting } from "./lib/outbox.mjs";
import { owedApprovals } from "./lib/pending.mjs";
import { waitsForMorning } from "./lib/quiet-hours.mjs";
import { privateValues, reportCliError } from "./lib/redact.mjs";
import { routineJobName } from "./lib/routine-cron.mjs";
import { userLanguage } from "./lib/user-language.mjs";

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
    outbox = NO_OUTBOX,
    jobs = NO_JOBS,
    owed = () => null,
    settled = () => () => false,
    language = () => "en",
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
  const { timezone, quietHours } = schedules;

  if (parsed.command === "notices") {
    const state = log.read();
    const waiting = describeWaiting(outbox.read(), { timezone });
    return { ...state, telegramText: [describeRoutineLog(state, { now: at, timezone }), ...waiting].join("\n") };
  }
  if (!ids.includes(parsed.command)) throw new Error(`Unknown routine: ${parsed.command}`);

  const routineId = parsed.command;
  if (parsed.options.findingsJsonStdin) {
    const findings = await readFindings(stdin);
    const run = { from: routineJobName(routineId), now: at, runMs: ONE_RUN_MS };
    const waiting = outbox.read().filter(({ from }) => from === run.from).map((message) => message.at);
    const reader = { now: at, timezone, language: language() };
    const context = { ...reader, sent: log.sentBefore({ routineId, now: at, timezone, waiting }), owed: owed(reader), isSettled: settled(reader) };
    const submitted = Array.isArray(findings?.items) ? findings.items.length : 0;
    const keep = (status, { text }) => (text === "NO_REPLY" ? outbox.forget(run) : outbox.keep({ ...run, text, status }));
    let notice = buildRoutineNotice(routineId, findings, { ...context, final: log.isCorrection({ routineId, now: at }) });
    if (notice.problems.length > 0) {
      const { problems } = notice;
      notice = buildRoutineNotice(routineId, findings, { ...context, final: true });
      // It goes back only when it is kept as it is, should the turn end without a correction, and the log remembers that
      // it asked. The next try would otherwise be refused too.
      if (keep("returned", notice) && log.note({ routineId, notice, submitted, status: "returned", kept: true, waiting, now: at })) {
        throw new Error(["Nothing was sent yet. Correct this, or leave out what you can't correct, and run the same command once more with all your findings:", ...problems.map((line) => `- ${line}`)].join("\n"));
      }
    }
    const waits = notice.included > 0 && (await waitsForMorning(at, { quietHours, timezone, cronOf: () => jobs.cronOf(run.from) }));
    const isKept = keep(waits ? "held" : "printed", notice);
    log.note({ routineId, notice, submitted, status: "printed", kept: isKept, waiting, now: at });
    return { routineId, text: waits && isKept ? "NO_REPLY" : notice.text, included: notice.included, dropped: notice.dropped.map(({ index, problems }) => ({ index, problems })) };
  }

  const scheduled = parsed.options.scheduled === true;
  return buildRoutineBrief(routineId, {
    schedules,
    food,
    memoryEntries: memoryEntries ?? savedMemories(memoryPath, routineNow),
    now: routineNow ?? new Date().toISOString(),
    scheduled,
    sent: scheduled ? log.sentBefore({ routineId, now: at, timezone }) : [],
    ...(scheduled ? { language: language() } : {}),
  });
}

/** The memories that hold, or null when they can't be read: the routine goes on without them, and says so. */
function savedMemories(memoryPath, now) {
  try {
    return listMemoryEntries(memoryPath, { now });
  } catch (error) {
    if (error.code !== "MEMORY_UNREADABLE") throw error;
    return null;
  }
}

/** What says of a finding whether the user has settled it already or put it off. Without a register that can be read, nothing has been. */
export function settledIn({ stateDir, now, timezone, policy }) {
  const today = localDate(now, timezone);
  try {
    const records = createDecisionStore({ stateDir }).read({ today });
    const reminds = isReminding(policy, { stateDir, today });
    return (finding) => isSettled(finding, records, { today, reminds });
  } catch {
    return () => false;
  }
}

/** The log, the messages, the jobs and the open approvals of this checkout. Only the command itself uses them, so a test can't touch them. */
function live() {
  const env = mergedEnv(projectPath(projectRoot, ".env"));
  const stateDir = resolveOpenClawStateDir(env, projectRoot);
  return {
    log: createRoutineLog({ stateDir }),
    outbox: createOutbox({ stateDir }),
    jobs: createJobLookup(createGatewayCron({ root: projectRoot, env })),
    owed: (when) => owedApprovals({ ...when, stateDir, secrets: privateValues({ env }) }),
    settled: (when) => settledIn({ ...when, stateDir, policy: readPolicy(projectRoot) }),
    language: () => userLanguage({ stateDir, memoryPath: process.env.ASSISTANT_MEMORY_PATH || defaultMemoryPath }),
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
