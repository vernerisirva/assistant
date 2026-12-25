/**
 * Messages a scheduled job has ready that may not have reached the user yet
 * (`.openclaw/state/outbox/messages.json`).
 *
 * A job's message is its output, and the Gateway's scheduler sends it. When
 * Telegram can't be reached, the scheduler tries for about half a minute, and
 * then the text is gone; what a job says hours late, because the computer
 * slept, is never sent at all. So the text is kept here until it has arrived.
 * The weekly plan's check, which runs every quarter of an hour without a
 * model, looks after it (`tendOutbox`). A text is
 *
 * - `printed`: handed to the scheduler, whose run history says whether it
 *   arrived. If it didn't, it has
 * - `failed`: it is sent again after a growing pause, now with the CLI, which
 *   says whether that worked.
 * - `held`: ready, and printed by the check at its end, or in the morning when
 *   it is night.
 * - `returned`: findings that went back to the agent for a correction. If its
 *   turn ends without one, they are sent as they are.
 *
 * Each has the job it is `from` and when it was ready (`at`), and which job
 * printed it (`by`) and when (`printedAt`). A text is deleted once it has
 * arrived. One that never does is tried for five weeks, for as long as the log
 * of what the user was told counts it (routine-log.mjs). A send whose answer
 * got lost may have arrived, and is then seen twice: that is rare, and better
 * than a message nobody gets.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { maskCredentialShapes } from "./redact.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";
import { formatLocalDateTime } from "./weekly-plan.mjs";
import { inLanguage, t } from "./wording.mjs";

const MINUTE_MS = 60_000;
const RETRY_MINUTES = [15, 30, 60, 120, 240];
const KEPT_MS = 35 * 24 * 60 * MINUTE_MS;
// No run of the job covers the time it was printed: somebody ran the command by hand, and has read its text.
const BY_HAND_AFTER_MS = 26 * 60 * MINUTE_MS;
// A run is over a moment after its command has printed the text.
const RUN_END_SLACK_MS = 2 * MINUTE_MS;
const LATE_AFTER_MS = 60 * MINUTE_MS;

/** For a caller that keeps nothing, such as a test of one command: a text is printed, whatever the hour. */
export const NO_OUTBOX = Object.freeze({ read: () => [], change: refuse, keep: () => false, forget: () => false });

export function createOutbox({ stateDir }) {
  const file = join(stateDir, "outbox/messages.json");
  const parse = () => {
    const { messages } = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(messages)) throw new Error("There is no list of messages.");
    return messages.filter(isEntry);
  };
  /** The messages, the oldest first. */
  const read = () => {
    try {
      return parse();
    } catch {
      return [];
    }
  };
  /** Changes the list under its lock. A file that can't be read is put aside first, not overwritten. */
  const change = (edit) =>
    withFileLockSync(file, () => {
      let messages = [];
      try {
        messages = parse();
      } catch (error) {
        if (error.code !== "ENOENT") renameSync(file, `${file}.damaged`);
      }
      writeFileAtomicSync(file, `${JSON.stringify({ version: 1, messages: edit(messages) }, null, 2)}\n`);
    });
  /** What the same job wrote in this same run, when a run may take `runMs`. Without that, each of its texts stands for itself. */
  const ofThisRun = ({ from, now, runMs }) => (entry) => runMs > 0 && entry.from === from && now.getTime() - Date.parse(entry.at) < runMs;

  return {
    file,
    read,
    change,
    /**
     * Keeps a text that a job is about to print, or that has to wait. It takes the place of one from the same run. A job
     * that says the same again while its first text is still held, as at every check of a night, has it kept once.
     * @returns whether it could be kept
     */
    keep({ from, text, questions = [], status, now, runMs = 0 }) {
      try {
        const isOfThisRun = ofThisRun({ from, now, runMs });
        const added = newEntry({ from, text, questions, status, now });
        const isHeldAlready = (entry) => status === "held" && entry.status === "held" && entry.from === from && entry.text === added.text;
        change((messages) => {
          const others = messages.filter((entry) => !isOfThisRun(entry));
          return others.some(isHeldAlready) ? others : [...others, added];
        });
        return true;
      } catch {
        return false;
      }
    },
    /** Drops what the job wrote in this run: in the end it has nothing to say. Where that fails, it is sent once too often. */
    forget({ from, now, runMs }) {
      const isOfThisRun = ofThisRun({ from, now, runMs });
      try {
        if (read().some(isOfThisRun)) change((messages) => messages.filter((entry) => !isOfThisRun(entry)));
        return true;
      } catch {
        return false;
      }
    },
  };
}

function refuse() {
  throw new Error("Nothing is kept here.");
}

const isDate = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const DATES_OF = { printed: ["at", "printedAt"], returned: ["at", "printedAt"], failed: ["at", "nextAttemptAt"], held: ["at"] };
/** An entry in another shape, from a hand edit or another version, is passed over: it must not stop the others. */
const isEntry = (entry) => Boolean(DATES_OF[entry?.status]?.every((field) => isDate(entry[field]))) && ["id", "from", "text"].every((field) => typeof entry[field] === "string");

function newEntry({ from, text, questions, status, now }) {
  const at = now.toISOString();
  return {
    id: `out-${randomBytes(4).toString("hex")}`,
    from,
    at,
    status,
    // Findings that went back are looked up like printed ones, by the run they came in.
    ...(status === "held" ? {} : { by: from, printedAt: at }),
    attempts: 0,
    questions,
    text: maskCredentialShapes(text),
  };
}

/**
 * One check: finds out which texts have arrived, sends those that did not, and returns what the check has to print.
 *
 * @param unkept what the check has to say and couldn't keep, as `{ text, questions }`. It is printed whatever the hour:
 *   at night is better than never.
 * @param by the name of the check's own job
 * @param quiet it is night: nothing is sent, and what is held waits for the first check in the morning
 * @param language the one the user reads
 * @param runsOf `(jobName)`, that job's recent runs, newest first (live-cron.mjs)
 * @param send `(text)`, resolves once Telegram has it
 * @param asked `(question)`, told when a text goes out that an OK would be an answer to (open-questions.mjs)
 * @returns the text to print, or NO_REPLY
 */
export async function tendOutbox(outbox, { unkept = [], by, now, quiet = false, timezone, language, runsOf, send, asked = () => {} }) {
  await settle(outbox, { now, runsOf });
  if (!quiet) await sendAgain(outbox, { now, timezone, language, send, asked });
  const printing = [...(quiet ? [] : release(outbox, { by, now })), ...unkept];
  for (const question of printing.flatMap(({ questions }) => questions ?? [])) asked(question);
  return printing.map(({ text }) => text).join("\n\n") || "NO_REPLY";
}

/** What was held, to be printed now. */
function release(outbox, { by, now }) {
  const isHeld = ({ status }) => status === "held";
  if (!outbox.read().some(isHeld)) return [];
  try {
    let held;
    outbox.change((messages) => {
      held = messages.filter(isHeld);
      return messages.map((entry) => (isHeld(entry) ? { ...entry, status: "printed", by, printedAt: now.toISOString() } : entry));
    });
    return held;
  } catch {
    // The next check prints them.
    return [];
  }
}

/** Asks the scheduler what became of the texts it was given, and drops those that arrived. */
async function settle(outbox, { now, runsOf }) {
  const messages = outbox.read();
  const isWithTheScheduler = ({ status }) => status === "printed" || status === "returned";
  const runs = new Map();
  for (const by of new Set(messages.filter(isWithTheScheduler).map((entry) => entry.by))) {
    try {
      runs.set(by, await runsOf(by));
    } catch {
      // It doesn't answer now; the next check asks again.
    }
  }

  const since = (iso) => now.getTime() - Date.parse(iso);
  /** `"over"`, `"failed"`, or null while that isn't known. */
  const outcomeOf = (entry) => {
    if (since(entry.at) > KEPT_MS) return "over";
    if (!isWithTheScheduler(entry) || !runs.has(entry.by)) return null;
    const printed = Date.parse(entry.printedAt);
    const run = runs.get(entry.by).find(({ runAtMs, durationMs }) => runAtMs !== null && durationMs !== null && runAtMs <= printed && printed <= runAtMs + durationMs + RUN_END_SLACK_MS);
    if (!run) return since(entry.printedAt) > BY_HAND_AFTER_MS ? "over" : null;
    // Findings that went back were never sent, whatever the turn said instead.
    return entry.status === "printed" && run.reached ? "over" : "failed";
  };
  const outcomes = new Map(messages.map((entry) => [entry.id, outcomeOf(entry)]).filter(([, outcome]) => outcome));
  if (outcomes.size === 0) return;
  try {
    outbox.change((current) =>
      current
        .filter(({ id }) => outcomes.get(id) !== "over")
        .map((entry) => (outcomes.has(entry.id) ? { ...entry, status: "failed", nextAttemptAt: now.toISOString() } : entry)),
    );
  } catch {
    // The next check finds out again.
  }
}

async function sendAgain(outbox, { now, timezone, language, send, asked }) {
  const isDue = (entry) => entry.status === "failed" && Date.parse(entry.nextAttemptAt) <= now.getTime();
  for (const { id } of outbox.read().filter(isDue)) {
    try {
      // Noted before it is sent, so that a second check at the same time doesn't send it too.
      let taken = null;
      outbox.change((messages) =>
        messages.map((entry) => {
          if (entry.id !== id || !isDue(entry)) return entry;
          taken = entry;
          const pause = RETRY_MINUTES[Math.min(entry.attempts, RETRY_MINUTES.length - 1)];
          return { ...entry, attempts: entry.attempts + 1, nextAttemptAt: new Date(now.getTime() + pause * MINUTE_MS).toISOString() };
        }),
      );
      if (!taken) continue;
      await send(inLanguage(language, () => lateText(taken, { now, timezone })));
      for (const question of taken.questions ?? []) asked(question);
      outbox.change((messages) => messages.filter((entry) => entry.id !== id));
    } catch {
      // Telegram is out of reach, so the others wait too.
      return;
    }
  }
}

/** What still waits, a line each, for "why didn't you tell me?". What was handed over a moment ago isn't known yet. */
export function describeWaiting(messages, { timezone }) {
  return messages
    .filter(({ status }) => status === "failed" || status === "held")
    .map(({ from, at, status, attempts }) => {
      const what = `A message of ${formatLocalDateTime(at, timezone)} from “${from}”`;
      return status === "held" ? `${what} comes in the morning.` : `${what} hasn't arrived yet${attempts > 0 ? ` (${attempts} more ${attempts === 1 ? "try" : "tries"})` : ""}. I keep trying.`;
    });
}

/** A text that was ready at `at`, as it is to be sent now. */
export function lateText({ at, text }, { now, timezone }) {
  if (now.getTime() - Date.parse(at) < LATE_AFTER_MS) return text;
  return `${t`Sent late: this was ready at ${formatLocalDateTime(at, timezone)}.`}\n\n${text}`;
}
