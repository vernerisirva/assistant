/**
 * The turns an agent takes by itself.
 *
 * OpenClaw gives the agent of the chat one every half hour, day and night, unless HEARTBEAT.md in its workspace is there with nothing
 * but comments in it. What has a reason wakes the agent all the same: a reminder, a job that failed, a command that has finished, a
 * restart. OpenClaw's own setting, an interval of 0, would silence those too, so this goes by the file.
 *
 * Past July 2026 it is a scheduled job instead, which OpenClaw sets up once and never again (`ownRounds`), and the file does nothing.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const NO_TASKS = "# Empty on purpose: with a task in this file, or without the file, the agent takes turns by itself.\n";

/** What OpenClaw wrote into a new workspace until it was corrected: a page of its manual. The link at the end counts as a task. */
const FAULTY_TEXT = `\`\`\`markdown
# Keep this file empty (or with only comments) to skip heartbeat API calls.

# Add tasks below when you want the agent to check something periodically.
\`\`\`

## Related

- [Heartbeat config](/gateway/config-agents)
`;

/** Comments where a line begins, also over several lines. Further on in a line OpenClaw takes them for text. */
const COMMENTS = /^(?:[ \t]*<!--[\s\S]*?(?:-->|(?![\s\S])))+/gm;
/** What else is no task: blank lines, headings, the marks of a code fence (what is inside counts), and list items with nothing in them. */
const NO_TASK = /^(?:#+(?:\s.*)?|```[\w-]*|[-*+]\s*(?:\[[\sXx]?\])?)?$/;

/** Whether an agent whose workspace has this HEARTBEAT.md takes turns by itself. */
export const takesOwnTurns = (file) => !existsSync(file) || readFileSync(file, "utf8").replace(COMMENTS, "").split("\n").some((line) => !NO_TASK.test(line.trim()));

/** The jobs with which a later OpenClaw does the same, those that are on. */
export const ownRounds = (jobs) => jobs.filter(({ name, enabled }) => enabled && /^Proactive check \(.*\)$/.test(name));

/** Writes a HEARTBEAT.md without tasks where there is none or OpenClaw's faulty one. A task that someone wrote stays. */
export function keepFromOwnTurns(file, write = writeFileSync) {
  if (!existsSync(file) || readFileSync(file, "utf8").trim() === FAULTY_TEXT.trim()) write(file, NO_TASKS);
}
