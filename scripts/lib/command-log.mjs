/**
 * What the check of commands has answered, one file a month. It says when, for
 * which agent, whether the user started the turn, and for what isn't on the
 * list the name of the program and the reason. Never the command: that can
 * hold anything.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { shellQuote } from "./launchd.mjs";

const DAY_MS = 24 * 3_600_000;
const logFolder = (stateDir) => join(stateDir, "commands");

export function commandLog(stateDir) {
  const folder = logFolder(stateDir);
  return {
    note({ program, ...entry }, at = new Date()) {
      const name = program && { program: /^[\w.+-]{1,60}$/.test(program) ? program : "other" };
      const time = at.toISOString();
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        appendFileSync(join(folder, `${time.slice(0, 7)}.jsonl`), `${JSON.stringify({ at: time, ...entry, ...name })}\n`, { mode: 0o600 });
      } catch {
        // A command doesn't wait for its note.
      }
    },
    /** The notes of the last days, or of a part of one, the oldest first. */
    last(days, now = new Date()) {
      const since = new Date(now.getTime() - days * DAY_MS).toISOString();
      return files(folder)
        .filter((file) => file.slice(0, 7) >= since.slice(0, 7))
        .flatMap((file) => readFileSync(join(folder, file), "utf8").split("\n").flatMap(parsed))
        .filter((entry) => entry.at >= since);
    },
  };
}

/** Notes that the check failed, as a line for the shell: the check may not even have started. */
export function noteOfFailure(stateDir, agent) {
  const folder = shellQuote(logFolder(stateDir));
  const entry = shellQuote(`+{"at":"%Y-%m-%dT%H:%M:%S.000Z","agent":"${agent}","answer":"failed"}`);
  return `umask 077; mkdir -p ${folder}; date -u ${entry} >> ${folder}/$(date -u +%Y-%m).jsonl`;
}

/** How often each program that isn't on the list was tried, as "node 2, not plain 1": one that isn't plain can't be read. */
export function namesOf(entries) {
  const counts = new Map();
  for (const { program = "not plain" } of entries) counts.set(program, (counts.get(program) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a).map(([name, count]) => `${name} ${count}`).join(", ");
}

/**
 * What the user should hear about, or null: a check that failed, or a refusal
 * where nobody could be asked, after which a scheduled job may lack something.
 */
export function troubleIn(entries) {
  const failed = entries.filter((entry) => entry.answer === "failed");
  if (failed.length > 0) return { type: "command-check-failed", message: `The check of commands failed: ${failed.length}, last at ${failed.at(-1).at}.` };
  const refused = entries.filter((entry) => entry.answer === "refused" && !entry.chat);
  if (refused.length > 0) return { type: "command-refused-unwatched", message: `Commands were refused where nobody could be asked: ${namesOf(refused)}, last at ${refused.at(-1).at}. A scheduled run may have missed something.` };
  return null;
}

function files(folder) {
  try {
    return readdirSync(folder).sort();
  } catch {
    return []; // nothing noted yet
  }
}

function parsed(line) {
  try {
    return [JSON.parse(line)];
  } catch {
    return []; // the last line may still be on its way
  }
}
