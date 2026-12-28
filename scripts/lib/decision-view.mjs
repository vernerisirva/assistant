/**
 * What the user is shown of their open decisions, in the language of now: what waits for them, for somebody else, and for a
 * later day. It words what `viewOf` (decision-register.mjs) gives, and no more: a source that couldn't be read is said to be
 * missing, never taken for empty.
 */
import { addDays } from "./contract-dates.mjs";
import { dayText, deadlineText } from "./date-words.mjs";
import { lastDayOf, looksDone } from "./decision-record.mjs";
import { t } from "./wording.mjs";

const FOR_THE_USER = ["ready", "waiting_for_response", "researching"];
/** Whether it waits for the user to choose. */
export const needsTheUser = ({ status }) => FOR_THE_USER.includes(status);
const WEEK_DAYS = 7;
const MOST_SHOWN = 12;

const dayOf = (day) => deadlineText({ day }, { withYear: false });
const ended = (text) => (/[.!?…]$/.test(text) ? text : `${text}.`);
/** A text as a sentence of its own. A name that is written small, such as "iPhone", stays as it is. */
export const sentence = (text) => ended(text.replace(/^\p{Ll}(?=\p{Ll}*(?:[\s,.:;!?-]|$))/u, (letter) => letter.toUpperCase()));
/** The day it is about: its last one, or without one the day to come back to it. */
const dueOn = (view) => lastDayOf(view) ?? view.backOn ?? "9999";
const bySoonest = (a, b) => dueOn(a).localeCompare(dueOn(b)) || a.subject.localeCompare(b.subject);

/** Those that need the user within a week: their last day is that near, or it is time to come back to them. */
export const thisWeek = (views, { today }) => views.filter((view) => needsTheUser(view) && [lastDayOf(view), view.backOn].some((day) => day && day <= addDays(today, WEEK_DAYS)));

/**
 * @param views what `viewOf` gives of each that is open
 * @param only "week" for what needs the user within a week, "waiting" for what they wait for from others, or nothing for all
 * @param settled what is over, to be named after the rest
 * @param unread the names of what couldn't be read
 */
export function formatDecisions(views, { today, only = null, settled = [], unread = [] }) {
  const of = (...statuses) => views.filter(({ status }) => statuses.includes(status)).toSorted(bySoonest);
  const missing = unread.length > 0 ? [t`I couldn't read this now, so something may be missing: ${unread.join(", ")}.`] : [];
  const mine = only === "week" ? thisWeek(views, { today }).toSorted(bySoonest) : of(...FOR_THE_USER);
  const waiting = of("waiting_for_information");

  if (only === "week" && mine.length === 0) {
    const next = of(...FOR_THE_USER, "monitoring").find((view) => lastDayOf(view));
    return paragraphs([[t`Nothing needs a decision from you this week.`, next && t`The next one is ${next.subject}, by ${dayOf(lastDayOf(next))}.`].filter(Boolean).join(" ")], missing);
  }
  if (only === "waiting") return paragraphs(waiting.length > 0 ? [t`You're waiting for:`, ...bullets(waiting, waitingLine)] : [t`You're not waiting for anything I keep track of.`], missing);

  const groups = only === "week" ? [] : [
    [t`Waiting for an answer:`, bullets(waiting, waitingLine)],
    [t`Decided, and not done as far as I know:`, bullets(of("decided"), decidedLine)],
    [t`Resting until later:`, bullets(of("monitoring"), restingLine)],
    [t`Settled:`, bullets(settled, settledLine)],
  ].filter(([, lines]) => lines.length > 0);
  const nothing = groups.length === 0 ? t`No decisions are open.` : t`Nothing waits for a decision from you.`;
  return paragraphs(mine.length > 0 ? bullets(mine, openLine) : [nothing], ...groups.map(([title, lines]) => [title, ...lines]), missing);
}

const paragraphs = (...groups) => groups.filter((lines) => lines.length > 0).map((lines) => lines.join("\n")).join("\n\n");

function bullets(views, lineOf) {
  const shown = views.slice(0, MOST_SHOWN).map((view) => `• ${lineOf(view)}`);
  return views.length > MOST_SHOWN ? [...shown, t`And ${views.length - MOST_SHOWN} more.`] : shown;
}

/** One that waits for the user, in a line: what it is, what to choose, by when, and what Hilla recommends. */
export function openLine(view) {
  // One from elsewhere comes with its own words.
  if (view.line) return view.line;
  const last = lastDayOf(view);
  return [
    `${view.subject}: ${ended(view.question)}`,
    last && t`Decide by ${dayOf(last)}.`,
    view.recommendation && !looksDone(view) && t`I recommend: ${view.recommendation.choice}.`,
    view.outcome?.result === "failed" && t`It was tried and failed.`,
    looksDone(view) && doneAsItLooks(view),
  ].filter(Boolean).join(" ");
}

const doneAsItLooks = ({ outcome }) => [t`It looks done.`, sentence(outcome.how)].join(" ");

function waitingLine(view) {
  const last = lastDayOf(view);
  const what = view.waitingFor ? `${view.waitingFor.who}: ${ended(view.waitingFor.what)}` : `${view.subject}: ${ended(view.missing.join(", "))}`;
  return [what, last && t`Needed by ${dayOf(last)}.`].filter(Boolean).join(" ");
}

const decidedLine = (view) => [view.subject, view.answer?.choice].filter(Boolean).join(": ");
const settledLine = ({ subject, status }) => ({ completed: t`${subject}: done`, dismissed: t`${subject}: not to be brought up again`, expired: t`${subject}: the last day passed` })[status];
const restingLine = (view) => `${view.subject}: ${dayOf(view.backOn)}`;

/** One of them with all there is to go by: the choices, what happens otherwise, and what each fact rests on. */
export function formatDecision(view) {
  const last = lastDayOf(view);
  const opening = [
    `${view.subject}${view.question ? `: ${ended(view.question)}` : ""}`,
    view.waitingFor && t`You're waiting for ${view.waitingFor.who}: ${view.waitingFor.what}.`,
    last && t`The last day is ${dayOf(last)}.`,
    view.ifNothing && t`If you do nothing: ${view.ifNothing}.`,
  ].filter(Boolean).join(" ");
  const advice = view.recommendation && [t`I recommend: ${view.recommendation.choice}.`, view.recommendation.why && sentence(view.recommendation.why)].filter(Boolean).join(" ");
  const facts = view.evidence.map(({ text, basis, on, url }) => {
    const source = basis === "verified" ? t`checked on ${dayText(on, { withYear: false })}` : t`an estimate`;
    return `• ${text} (${source})${url ? `\n${url}` : ""}`;
  });
  return paragraphs(
    [opening],
    view.options.map(({ name, note }) => `• ${[name, note].filter(Boolean).join(": ")}`),
    [advice].filter(Boolean),
    view.missing.length > 0 ? [t`Not known yet: ${view.missing.join(", ")}.`] : [],
    facts,
    [standing(view)].filter(Boolean),
  );
}

function standing({ status, answer, outcome, backOn }) {
  if (status === "completed") return outcome.how === "the user said so" ? t`Done, as you said on ${dayOf(outcome.on)}.` : t`Done: ${outcome.how} (${dayOf(outcome.on)}).`;
  if (status === "dismissed") return t`You said on ${dayOf(answer.on)} not to bring this up again.`;
  if (status === "expired") return t`The last day has passed.`;
  if (looksDone({ outcome })) return doneAsItLooks({ outcome });
  if (outcome?.result === "failed") return t`You decided this, but it failed on ${dayOf(outcome.on)}: ${outcome.how}.`;
  if (status === "decided") return answer.choice ? t`You decided on ${dayOf(answer.on)}: ${answer.choice}. I don't know that it's done.` : t`You take care of this yourself. I don't know that it's done.`;
  if (status === "monitoring") return t`It rests until ${dayOf(backOn)}.`;
  return null;
}
