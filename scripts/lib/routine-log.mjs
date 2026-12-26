/**
 * What the scheduled routines found and sent (`.openclaw/state/routines/notices.json`).
 *
 * It is kept so that nothing is told twice, so that a routine that hands in a
 * finding with a mistake gets one chance to correct it, and so that "why
 * didn't you tell me?" has an answer. Two lists:
 *
 * - `notices`: what the user is told, the first line of each finding, its
 *   deadline and, for one from outside, what it asks of them. Kept for five
 *   weeks. What went back for a correction counts, because it is sent as it is
 *   when none comes (outbox.mjs). What was asked is an open decision until it
 *   is settled (decision-sources.mjs), so it is kept until its deadline.
 * - `checks`: for each time findings were handed in, how many there were, and
 *   for one that was left out or had to be changed its kind and a reason code.
 *   Never a text. Kept for 60 days.
 *
 * A log that can't be read or written stops no notice: the finding matters
 * more than the note about it.
 */
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describeFailure } from "./failed-turns.mjs";
import { localDay } from "./notice-deadline.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";

const DAY_MS = 86_400_000;
const NOTICES_KEPT_MS = 35 * DAY_MS;
const CHECKS_KEPT_MS = 60 * DAY_MS;
const LONGEST_ASKED_MS = 400 * DAY_MS;
// A run takes a few minutes. What one routine hands in within this time belongs to the same run.
export const ONE_RUN_MS = 30 * 60_000;

/** For a caller that keeps no log, such as a test of the notice alone. */
export const NO_ROUTINE_LOG = Object.freeze({ sentBefore: () => [], isCorrection: () => false, note: () => false, noteFailure: () => false, read: () => empty() });

export function createRoutineLog({ stateDir }) {
  const file = join(stateDir, "routines/notices.json");

  const read = () => {
    try {
      const { notices, checks, failures = [] } = JSON.parse(readFileSync(file, "utf8"));
      return { version: 1, notices: notices.filter(isNotice), checks: checks.filter(isCheck), failures: failures.filter(isFailure) };
    } catch {
      return empty();
    }
  };
  const isDamaged = () => {
    try {
      const { notices, checks, failures = [] } = JSON.parse(readFileSync(file, "utf8"));
      return ![notices, checks, failures].every(Array.isArray);
    } catch (error) {
      return error.code !== "ENOENT";
    }
  };
  /** Changes the log under its lock. One that can't be read is put aside first, not overwritten. */
  const change = (edit) =>
    withFileLockSync(file, () => {
      if (isDamaged()) renameSync(file, `${file}.damaged`);
      const state = read();
      edit(state);
      writeFileAtomicSync(file, `${JSON.stringify(state, null, 2)}\n`);
    });
  const ofThisRun = (routineId, now) => (entry) => entry.routineId === routineId && now.getTime() - Date.parse(entry.at) < ONE_RUN_MS;
  /** The notice this run may still take back. One that was kept and no longer waits has arrived: an earlier try failed, and a check sent it. */
  const openIn = (routineId, now, waiting) => (entry) => ofThisRun(routineId, now)(entry) && !(entry.kept && !waiting.includes(entry.at));
  const keptFor = (ms, now) => (entry) => now.getTime() - Date.parse(entry.at) < ms;
  /** The notices of five weeks, and of older ones only what they asked and can still be answered. */
  const stillNeeded = (notices, now) => {
    const isStillAsked = ({ decision, deadline }) => Boolean(decision) && Date.parse(deadline) + DAY_MS > now.getTime();
    return notices.flatMap((entry) => {
      if (keptFor(NOTICES_KEPT_MS, now)(entry)) return [entry];
      const findings = keptFor(LONGEST_ASKED_MS, now)(entry) ? entry.findings.filter(isStillAsked) : [];
      return findings.length > 0 ? [{ ...entry, findings }] : [];
    });
  };

  return {
    file,
    read,
    isDamaged,
    /**
     * What the user was sent before this run: `{ day, whatChanged, deadline }`, the oldest first.
     * @param waiting when the routine's messages were ready that haven't arrived yet (outbox.mjs)
     */
    sentBefore({ routineId, now, timezone, waiting = [] }) {
      const isOpen = openIn(routineId, now, waiting);
      return read()
        .notices.filter((entry) => !isOpen(entry) && keptFor(NOTICES_KEPT_MS, now)(entry))
        .flatMap((entry) => entry.findings.map(({ whatChanged, deadline }) => ({ day: localDay(Date.parse(entry.at), timezone), whatChanged, deadline })));
    },
    /** What the user was asked, `{ day, kind, whatChanged, decision, deadline }`, the latest first. */
    asked: ({ now, timezone }) =>
      stillNeeded(read().notices, now)
        .toSorted((a, b) => b.at.localeCompare(a.at))
        .flatMap(({ at, findings }) => findings.filter(({ decision }) => typeof decision === "string").map((finding) => ({ day: localDay(Date.parse(at), timezone), ...finding }))),
    /**
     * What these asked is no open question any more. That it was told stays, so that nobody says it twice.
     * @param isIt `(finding)`, whether it is one of them
     */
    unask(isIt) {
      const isAsked = (finding) => finding.decision && isIt(finding);
      if (!read().notices.some(({ findings }) => findings.some(isAsked))) return;
      change((state) => {
        for (const finding of state.notices.flatMap(({ findings }) => findings).filter(isAsked)) delete finding.decision;
      });
    },
    /** Whether a correction was asked for in this run already, which happens once. */
    isCorrection: ({ routineId, now }) => read().checks.filter(ofThisRun(routineId, now)).some(({ status }) => status === "returned"),
    /**
     * Notes what a routine handed in and what comes of it. When a run does so more than once, the last counts.
     * @param notice what the user gets, unless the run hands in something better
     * @param status `"returned"` when a correction was asked for, `"printed"` when the text was final
     * @param kept whether the text is kept until it has arrived
     * @param waiting as for `sentBefore`
     * @returns whether it could be noted
     */
    note({ routineId, notice, submitted, status, kept = false, waiting = [], now }) {
      const at = now.toISOString();
      try {
        change((state) => {
          const isOpen = openIn(routineId, now, waiting);
          state.notices = stillNeeded(state.notices.filter((entry) => !isOpen(entry)), now);
          state.checks = state.checks.filter(keptFor(CHECKS_KEPT_MS, now));
          if (notice.findings.length > 0) {
            state.notices.push({ at, routineId, kept, findings: notice.findings.map(({ kind, whatChanged, deadline, decision }) => ({ kind, whatChanged, deadline, ...(decision ? { decision } : {}) })) });
          }
          state.checks.push({
            at,
            routineId,
            status,
            submitted,
            sent: notice.included,
            leftOut: notice.dropped.map(({ kind, reasons }) => ({ kind: knownWord(kind), reasons })),
            changed: notice.findings.filter(({ reasons }) => reasons.length > 0).map(({ kind, reasons }) => ({ kind: knownWord(kind), reasons })),
          });
        });
        return true;
      } catch {
        return false;
      }
    },
    /**
     * Notes that the user is told of a turn that came to nothing (failed-turns.mjs).
     * @param failure `{ job, what, reason, ranAt }`: the job's id, a word for what it brings, the scheduler's reason code
     *   and when it last ran. The name of a reminder is not in it.
     * @returns whether it could be noted
     */
    noteFailure({ failure, now }) {
      try {
        change((state) => {
          state.failures = [...state.failures.filter(keptFor(CHECKS_KEPT_MS, now)), { at: now.toISOString(), ...failure }];
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

const empty = () => ({ version: 1, notices: [], checks: [], failures: [] });
// An entry in another shape, from a hand edit or another version, is passed over: it must not stop the notice.
const isEntry = (entry) => Boolean(entry) && typeof entry === "object" && !Number.isNaN(Date.parse(entry.at)) && typeof entry.routineId === "string";
const isNotice = (entry) => isEntry(entry) && Array.isArray(entry.findings) && entry.findings.every((finding) => typeof finding?.whatChanged === "string");
const isCheck = (entry) => isEntry(entry) && [entry.leftOut, entry.changed].every((list) => Array.isArray(list) && list.every((item) => Array.isArray(item?.reasons)));
const isFailure = (entry) => ["at", "ranAt"].every((field) => !Number.isNaN(Date.parse(entry?.[field]))) && ["job", "what"].every((field) => typeof entry[field] === "string");
// A kind the assistant made up is its own text, so only a plain short word is kept.
const knownWord = (kind) => (/^[a-z][a-z -]{0,23}$/.test(kind ?? "") ? kind : null);

const REASONS = {
  shape: "it was not in the expected form",
  kind: "its kind is no reason to write",
  planned: "it is planned in Todoist or the weekly plan already",
  "nothing-needed": "it asked nothing of you",
  "added-here": "Hilla adds what it waits for itself",
  "own-messages": "it only asked about Hilla's own messages",
  exercises: "it was an exercise list",
  passed: "its deadline had passed",
  settled: "you had settled it or put it off",
  repeat: "you were sent it before",
  what: "it didn't say what changed",
  why: "why it matters was missing",
  decision: "the decision was missing",
  source: "no source was named",
  deadline: "its date couldn't be read",
  length: "it was too long",
};

/** The last weeks of the log in plain words, for "why didn't you tell me?". */
export function describeRoutineLog(state, { now, timezone, days = 30 }) {
  const since = now.getTime() - days * DAY_MS;
  const isAnswered = (entry) => state.checks.some((other) => other.status === "printed" && other.routineId === entry.routineId && Date.parse(other.at) >= Date.parse(entry.at) && Date.parse(other.at) - Date.parse(entry.at) < ONE_RUN_MS);
  const checks = state.checks.filter((entry) => Date.parse(entry.at) >= since && !(entry.status === "returned" && isAnswered(entry)));
  const failures = (state.failures ?? []).filter((entry) => Date.parse(entry.ranAt) >= since);
  if (checks.length + failures.length === 0) return `No scheduled routine has handed in findings in the last ${days} days.`;
  const reasonsOf = (entries) => entries.map(({ kind, reasons }) => `${kind ? `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}` : "one finding"}: ${reasons.map((code) => REASONS[code] ?? code).join(", ")}`);
  const describeCheck = (entry) => {
    const lines = [`${entry.routineId}: ${entry.submitted === 0 && entry.sent === 0 ? "nothing to tell" : `${entry.submitted} found, ${entry.sent} sent`}.`];
    for (const line of reasonsOf(entry.leftOut)) lines.push(`- Left out ${line}.`);
    for (const line of reasonsOf(entry.changed)) lines.push(`- Sent, but not complete, ${line}.`);
    return lines.join("\n");
  };
  return [...checks.map((entry) => ({ at: entry.at, text: describeCheck(entry) })), ...failures.map((entry) => ({ at: entry.ranAt, text: describeFailure(entry) }))]
    .map((entry) => ({ ...entry, at: Date.parse(entry.at) }))
    .sort((left, right) => right.at - left.at)
    .map(({ at, text }) => `${localDay(at, timezone)}, ${text}`)
    .join("\n");
}
