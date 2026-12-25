/**
 * What the contract watch and the stock monitor have in common about their
 * messages: whether one has arrived, and that neither ends in silence.
 *
 * Both print what they have to say, and the Gateway's scheduler sends it. A
 * message counts as delivered only when a later run finds that in the
 * scheduler's history, and one that didn't arrive is printed again.
 *
 * Both run on a standing permission in config/approval-policy.json. One with a
 * last day (`authorizedUntil`) ends by itself, and nobody would notice. So the
 * user is told in its last two weeks, and once more when it is over. A
 * permission that is switched off isn't mentioned: somebody did that.
 */
import { daysBetween, formatContractDate, isIsoDate } from "./contract-dates.mjs";
import { t } from "./wording.mjs";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const UNCONFIRMED_AFTER_MS = 26 * HOUR_MS;
// The job starts some milliseconds early or late, and what is due in an hour must not wait for two.
const SLACK_MS = 2 * 60_000;
const LAST_DAYS = 14;

/**
 * Matches each printed message with the scheduler run that printed it: the
 * latest run that started before it was printed and whose duration covers the
 * moment it was printed. A run of unknown duration proves nothing. A message
 * whose run can't be found for a day stays unconfirmed, never resent.
 *
 * `resend` are the failed ones to print again now. The pause before each of
 * the `maxAttempts` tries doubles, from an hour to a day: a message comes about
 * as late as Telegram was out of reach, and one that it won't take is not in
 * the way of the next.
 * @param runs the scheduler's runs, newest first, or null when they aren't known
 */
export function reconcileOutbox(state, runs, { now, maxAttempts }) {
  let changed = false;
  for (const entry of runs ? state.outbox : []) {
    if (entry.status !== "printed") continue;
    const printedMs = Date.parse(entry.printedAt);
    const latest = runs.find((candidate) => candidate.runAtMs !== null && candidate.runAtMs <= printedMs);
    const run = latest && latest.durationMs !== null && printedMs <= latest.runAtMs + latest.durationMs + 120_000 ? latest : null;
    if (!run) {
      if (now.getTime() - printedMs > UNCONFIRMED_AFTER_MS) {
        entry.status = "unconfirmed";
        changed = true;
      }
      continue;
    }
    if (run.reached) {
      entry.status = "delivered";
    } else {
      entry.status = "failed";
      if (entry.attempts >= maxAttempts) entry.final = true;
      else entry.nextAttemptAt = new Date(printedMs + Math.min(HOUR_MS * 2 ** (entry.attempts - 1), DAY_MS) - SLACK_MS).toISOString();
    }
    changed = true;
  }
  return { changed, resend: state.outbox.filter((entry) => isUndelivered(entry) && Date.parse(entry.nextAttemptAt) <= now.getTime()) };
}

/** Whether a message didn't arrive and is still to be sent. */
const isUndelivered = ({ status, final }) => status === "failed" && !final;

/** Whether the scheduler's history has something to say about a message. */
export const isUnsettled = (entry) => entry.status === "printed" || isUndelivered(entry);

const hasEnded = ({ authorizedUntil }, today) => Boolean(authorizedUntil) && (!isIsoDate(authorizedUntil) || authorizedUntil < today);

/** Whether the permission `entry` of the policy holds today: switched on, and not past its last day. */
export function standingPermission(entry, { today, name }) {
  if (entry?.enabled !== true) return { authorized: false, hasEnded: false, reason: `${name} is switched off in the approval policy` };
  if (hasEnded(entry, today)) return { authorized: false, hasEnded: true, reason: `${name}'s authorization has expired` };
  return { authorized: true, reason: null };
}

/**
 * The message about a permission's last day.
 *
 * @param told what the watch's notes hold of the message before, an entry like those of its outbox
 * @param words the watch's own part of it, in the user's language: the titles `over` and `soon`, and what it no longer
 *   does, as the end of a sentence (`noLonger`) and as one (`afterwards`)
 * @returns `{ told, text }`: the entry to keep, and what to print now, or null
 */
export function tellOfLastDay(told, { entry, today, now, runs = null, maxAttempts, words }) {
  const lastDay = entry?.enabled === true ? entry.authorizedUntil : null;
  const isOver = Boolean(lastDay) && hasEnded(entry, today);
  if (!lastDay || (!isOver && daysBetween(today, lastDay) > LAST_DAYS)) return { told: null, text: null };
  const id = `${isOver ? "over" : "ahead"}:${lastDay}`;
  const printed = { status: "printed", printedAt: now.toISOString() };
  if (told?.id !== id) {
    const text = lastDayText({ isOver, lastDay, today, words: words() });
    return { told: { id, ...printed, attempts: 1, text }, text };
  }
  const notes = { outbox: [{ ...told }] };
  const { resend } = reconcileOutbox(notes, runs, { now, maxAttempts });
  const [current] = notes.outbox;
  return resend.length > 0 ? { told: { ...current, ...printed, attempts: current.attempts + 1 }, text: current.text } : { told: current, text: null };
}

function lastDayText({ isOver, lastDay, today, words: { over, soon, noLonger, afterwards } }) {
  const renew = t`To go on, they need a new date in Hilla's approval policy (config/approval-policy.json).`;
  if (!isIsoDate(lastDay)) return `**${over}**\n${t`I can't read the date your permission for them ends on, so ${noLonger}.`} ${renew}`;
  const date = formatContractDate(lastDay, { today });
  return isOver ? `**${over}**\n${t`Your permission for them ended on ${date}, so ${noLonger}.`} ${renew}` : `**${soon}**\n${t`Your permission for them ends on ${date}.`} ${afterwards} ${renew}`;
}
