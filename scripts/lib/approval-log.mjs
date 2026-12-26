/**
 * What the user agreed to and declined, and how it turned out.
 *
 * Every question that needs a yes, the weekly plan's included, goes through
 * the log of open questions (open-questions.mjs). Once it is decided it leaves
 * one entry here: when, what kind of action, the id of the proposal, the
 * decision and, when it is over, the outcome. An entry never tells what the
 * action was about or what the user wrote. The id is a hash of what was shown,
 * and for a weekly plan its week and version: nobody can read a text out of
 * it, only check one they already have.
 *
 * An entry is kept for `KEPT_DAYS`, and every new one removes those that are
 * older. A log that can't be written stops nothing: what the user decided
 * matters more than the note about it.
 */
import { readFileSync } from "node:fs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";

export const KEPT_DAYS = 90;
/** Should something ever ask in a loop. A usual quarter has a few hundred. */
export const MOST_KEPT = 1_000;
const MOST_SHOWN = 20;
const DAY_MS = 86_400_000;

/** Decisions something is done after. "no" and "not_counted" are over at once. */
const CARRIED_OUT = new Set(["yes", "own_words", "no_objection"]);

/** @param file where the log is, as a function */
export function createApprovalLog({ file }) {
  /** The entries, the newest last. @throws when there is a log and it can't be read */
  const list = ({ now } = {}) => {
    const from = time(now) - KEPT_DAYS * DAY_MS;
    return textOf(file()).split("\n").flatMap(readLine).filter((entry) => Date.parse(entry.at) > from);
  };
  const change = (now, edit) => {
    try {
      withFileLockSync(file(), () => {
        const entries = edit(list({ now })).slice(-MOST_KEPT);
        writeFileAtomicSync(file(), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
      });
    } catch {
      // See above.
    }
  };

  return {
    list,
    /** @returns the entry as it is noted, or null when this isn't one */
    add(decided, now) {
      const entry = entryOf({ ...decided, at: new Date(time(now)).toISOString() });
      if (entry) change(now, (entries) => [...entries, entry]);
      return entry;
    },
    /** Notes how the last decision with all of `fields` turned out. @returns whether one was waiting for that */
    finish(fields, outcome, now) {
      let isFound = false;
      change(now, (entries) => {
        const index = entries.findLastIndex((entry) => !entry.outcome && Object.entries(fields).every(([field, value]) => entry[field] === value));
        isFound = index !== -1;
        return isFound ? entries.with(index, entryOf({ ...entries[index], outcome })) : entries;
      });
      return isFound;
    },
  };
}

/**
 * A log of open questions that also keeps what was decided. Its questions carry
 * `action`, the kind of action, and `proposal`, the id that came with the
 * answer.
 */
export function withDecisions(questions, log) {
  // What was decided in this run and isn't over yet.
  const open = [];
  const decide = (question, decision, reason) => {
    const entry = log.add({ ...question, decision, reason }, question.now);
    if (entry && CARRIED_OUT.has(decision)) open.push({ entry, now: question.now });
  };
  return {
    ...questions,
    agreed(question) {
      questions.agreed(question);
      decide(question, "yes");
    },
    refused(question) {
      questions.refused(question);
      decide(question, "no");
    },
    /** The user's own words asked for exactly this, so there was no question. */
    requested: (question) => decide(question, "own_words"),
    /** A yes came that can't be taken for this question; `reason` is a key of `YES_PROBLEMS`. */
    uncounted: (question, reason) => decide(question, "not_counted", reason),
    /** How what was decided in this run turned out. */
    finished(outcome) {
      for (const { entry: { at, action, proposal }, now } of open.splice(0)) log.finish({ at, action, proposal }, outcome, now);
    },
    /** How something turned out that another run was told to do, or that nobody objected to in time. */
    settled({ action, proposal, now }, decision, outcome) {
      if (!log.finish({ action, proposal, decision }, outcome, now)) log.add({ action, proposal, decision, outcome }, now);
    },
  };
}

/** Runs a command, and notes how what the user agreed to in it turned out. */
export async function withOutcome(questions, work) {
  try {
    const result = await work();
    // The helpers that check once more before they write say so when things have changed since.
    questions?.finished?.(result?.ok === false ? "not_done" : "done");
    return result;
  } catch (error) {
    questions?.finished?.(error?.name === "TimeoutError" ? "unknown" : "failed");
    throw error;
  }
}

/** Every kind of action that is asked about, in words for the user. */
export const ACTION_WORDS = Object.freeze({
  "todoist.add": "adding a Todoist task",
  "todoist.update": "changing a Todoist task",
  "todoist.comment": "commenting on a Todoist task",
  "todoist.close": "completing a Todoist task",
  "todoist.reopen": "reopening a Todoist task",
  "todoist.delete": "deleting a Todoist task",
  "memory.remember": "saving a sensitive memory",
  "memory.unprotect": "making a sensitive memory an ordinary one",
  "playbook.save": "saving a routine",
  "playbook.update": "changing a routine",
  "contract.add": "adding a contract to your register",
  "contract.update": "changing a contract in your register",
  "contract.renew": "renewing a contract in your register",
  "contract.end": "ending a contract in your register",
  "contract.remove": "deleting a contract from your register",
  "decision.add": "keeping track of a private decision",
  "decision.update": "changing a private decision you keep open",
  "stock.add": "following a stock",
  "stock.thesis": "changing why you follow a stock",
  "stock.ownership": "changing whether you own a stock",
  "stock.remove": "no longer following a stock",
  "weekly-plan.create": "creating a weekly plan's tasks",
  "weekly-plan.change": "changing a weekly plan's tasks",
});

const DECISION_WORDS = {
  yes: "you said yes",
  no: "you said no",
  own_words: "you asked for exactly this",
  no_objection: "the review time ended without a change from you",
  not_counted: "your yes didn't count",
};
/** Why a yes didn't count, by the keys of `YES_PROBLEMS`. */
const REASON_WORDS = {
  missing: ", because it came without the question it was for",
  changed: ", because it was for something else than you were shown",
  expired: ", because the question was more than a day old",
  unseen: ", because you hadn't seen the question yet",
  refused: ", because you had said no before",
  other: ", because you had been asked something else since",
  which: ", because it wasn't clear which question it was for",
};
const OUTCOME_WORDS = {
  done: "Done.",
  partly: "Only part of it was done.",
  failed: "It failed.",
  not_done: "It wasn't carried out, as things had changed or couldn't be checked.",
  unknown: "It isn't known whether it went through.",
};

/** The newest decisions for the user, without a model. */
export function formatDecisions(entries, { timezone }) {
  if (entries.length === 0) return `I have no note of anything you agreed to or declined. I keep such notes for ${KEPT_DAYS} days.`;
  const when = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const lines = entries.slice(-MOST_SHOWN).reverse().map(({ at, action, decision, reason, outcome }) => {
    const said = `${DECISION_WORDS[decision]}${REASON_WORDS[reason] ?? ""}`;
    const ended = !CARRIED_OUT.has(decision) ? "" : ` ${OUTCOME_WORDS[outcome] ?? "How it ended isn't known."}`;
    return `• ${when.format(new Date(at)).replace(",", "")}, ${ACTION_WORDS[action] ?? action}: ${said}.${ended}`;
  });
  const earlier = entries.length - lines.length;
  return [
    "What you agreed to or declined, the newest first:",
    ...lines,
    ...(earlier > 0 ? [`And ${earlier} earlier ${earlier === 1 ? "one" : "ones"}.`] : []),
    "",
    `I keep this for ${KEPT_DAYS} days, and only what kind of action it was, not which task or memory.`,
  ].join("\n");
}

function textOf(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

/** An entry, or nothing for a line that isn't one. */
function readLine(line) {
  try {
    const entry = entryOf(JSON.parse(line));
    return entry ? [entry] : [];
  } catch {
    return [];
  }
}

const ACTION = /^[a-z-]+\.[a-z-]+$/;
const PROPOSAL = /^(ok-[0-9a-z]+-[0-9a-f]{16}|wp-\d{4}-W\d\d-[0-9a-z]+:[vr]\d+)$/;
/**
 * What there is of an entry in this, or null. Everything that goes into the
 * log or comes out of it passes here: a field or a value that has no place in
 * an entry, such as a text that came instead of an id, is left out.
 */
function entryOf({ at, action, proposal, decision, reason, outcome }) {
  if (!ACTION.test(action) || !Object.hasOwn(DECISION_WORDS, decision)) return null;
  return {
    at: new Date(at).toISOString(),
    action,
    proposal: PROPOSAL.exec(String(proposal).trim())?.[0] ?? null,
    decision,
    ...(Object.hasOwn(REASON_WORDS, reason) ? { reason } : {}),
    ...(Object.hasOwn(OUTCOME_WORDS, outcome) ? { outcome } : {}),
  };
}

const time = (value) => new Date(value ?? Date.now()).getTime();
