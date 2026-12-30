/**
 * What waits for the user's judgement and has a record of its own elsewhere, read from there each time: a contract with a
 * deadline ahead, a weekly plan that waits for them, an offer to the holders of a stock they follow, something they
 * approved that failed, two things at the same time in their calendar, and what a scheduled review asked them.
 *
 * Nothing of it is copied, so it can't be out of date here. Each source is read on its own, and one that can't be read is
 * named as missing, never taken for empty.
 *
 * What another skill keeps (`keptBy`) is answered there. What the user says about the rest has no place of its own, so it goes
 * into the register, with a link to the matter: for a clash or a failure none of what it is called, and for what a review
 * asked its words, as it is a decision like any other from then on.
 */
import { createHash } from "node:crypto";
import { CLASH_DAYS, findClashes } from "./calendar-conflicts.mjs";
import { addDays, daysBetween, earliestActionDeadline } from "./contract-dates.mjs";
import { createWatchStore, isWatched, openDeadline } from "./contract-watch.mjs";
import { createContractStore, describeContractName, resolveContract, tokens } from "./contracts.mjs";
import { deadlineText, onClock, spanText } from "./date-words.mjs";
import { isNamedIn } from "./decision-match.mjs";
import { ASKED_DAYS, LIMITS, backOn, holdsFor, isAnswerOnly, isFinding, isOpen, lastDayOf, likeness, readDecision, statusOf, usualReview } from "./decision-record.mjs";
import { viewOf } from "./decision-register.mjs";
import { sentence } from "./decision-view.mjs";
import { collectPendingActions, weeklyPlanPendingProvider } from "./pending.mjs";
import { createRoutineLog } from "./routine-log.mjs";
import { shortened } from "./routine-notice.mjs";
import { createAlertStore } from "./stock-alerts.mjs";
import { describeSecurity } from "./stock-identity.mjs";
import { createMonitorStore } from "./stock-monitor.mjs";
import { createWatchlistStore } from "./stock-watchlist.mjs";
import { formatLocalDateTime } from "./weekly-plan.mjs";
import { isFormOf } from "./word-forms.mjs";
import { t } from "./wording.mjs";

/** The renewal watch compares offers from then on; before that a contract has nothing to decide. */
const CONTRACT_DAYS = 60;
const FAILED_DAYS = 7;
const DAY_MS = 86_400_000;
/** Two rounds of the check that creates a weekly plan's tasks. */
const LATE_MS = 30 * 60_000;
/** What asks the holder of a share to choose something by a day. */
const OFFERS_TO_HOLDERS = ["takeover_offer", "rights_issue"];

/**
 * @param place `{ stateDir, now, today, timezone, secrets, approvals, calendar }`: the log of what the user agreed to
 *   (approval-log.mjs) and their calendar (calendar-conflicts.mjs) are given, as each has a place of its own
 * @returns `views`, each with an `id` that stays the same while the matter does, a `line` for the user in the language of
 *   now (and the same as `facts` where that has advice in it), and either `keptBy` or `asRecord`; and `unread`, the names of
 *   the sources something may be missing from
 */
export async function readSources(place) {
  const views = [];
  const unread = [];
  for (const { name, read } of SOURCES) {
    try {
      const { found, isComplete = true } = await read(place);
      views.push(...found);
      if (!isComplete) unread.push(name());
    } catch {
      unread.push(name());
    }
  }
  return { views, unread };
}

const SOURCES = [
  { name: () => t`your contracts`, read: readContracts },
  { name: () => t`the weekly plan`, read: readWeeklyPlan },
  { name: () => t`your stocks`, read: readStocks },
  { name: () => t`what you approved`, read: readFailures },
  { name: () => t`your calendar`, read: readClashes },
  { name: () => t`what the weekly review asked`, read: readFindings },
];

/** What people do with a contract, beside its name: "Renew the car insurance", "Byta elavtal", "Autovakuutuksen uusiminen". */
const DEALING = /^(?:renew\p{L}*|switch\p{L}*|chang\p{L}*|cancel\p{L}*|compar\p{L}*|keep|new|byt\p{L}*|forny\p{L}*|sag|saga|upp|jamfor\p{L}*|behall\p{L}*|ny|nytt|uusi\p{L}*|vaihta\p{L}*|vaihto|irtisano\p{L}*|vertail\p{L}*)$/u;

/** What a contract is for. That alone doesn't name the contract: "New car" isn't about the car insurance. */
const THINGS = "car vehicle bil fordon auto home house hem hus villa koti asunto pet dog cat hund katt husdjur koira kissa lemmikki phone mobile mobil telefon puhelin kannykka tv music musik musiikki film elokuva".split(" ");

/** The contract a decision with this name is about, when the register has a deadline ahead for it, and whether it is watched; else null. */
export function contractAbout(name, { stateDir, today }) {
  const words = tokens(name).filter((word) => !DEALING.test(word));
  if (words.every((word) => THINGS.some((thing) => isFormOf(word, thing)))) return null;
  try {
    const { status, record } = resolveContract(createContractStore({ stateDir }).listWithIssues().records, { target: words.join(" ") });
    return status === "resolved" && earliestActionDeadline(record, { today }) ? { id: record.id, name: describeContractName(record), isWatched: isWatched(record, { today }) } : null;
  } catch {
    // Contracts that can't be read stop nobody from keeping track of something else.
    return null;
  }
}

const matter = (view) => ({ kind: "decision", status: "waiting_for_response", backOn: null, links: [view.id], ...view });

function readContracts({ stateDir, today }) {
  const watch = createWatchStore({ stateDir });
  const { records, issues } = createContractStore({ stateDir }).listWithIssues();
  const found = records.flatMap((record) => {
    const open = openDeadline(record, watch.read(record.id), { today });
    if (!open || open.daysLeft > CONTRACT_DAYS) return [];
    const subject = describeContractName(record);
    const goesBy = { names: [subject.split(" (")[0], record.provider], days: [open.date, record.renewalDate] };
    return [matter({ id: `contract:${record.id}`, keptBy: "contract-renewals", subject, goesBy, deadline: open.date, line: `${subject}: ${open.text}`, facts: `${subject}: ${open.facts}`, ...(open.restsUntil ? { status: "monitoring", backOn: open.restsUntil } : {}) })];
  });
  return { found, isComplete: issues.length === 0 };
}

function readWeeklyPlan({ stateDir, now, timezone, secrets }) {
  const { items, unavailable } = collectPendingActions({ stateDir, now, timezone, secrets, providers: [weeklyPlanPendingProvider] });
  const found = items.flatMap(({ summary, detail, requiredAction, deadline, lastDay }) => {
    const late = deadline ? now.getTime() - Date.parse(deadline) : null;
    // Its time has just run out, so it is being created.
    if (late >= 0 && late < LATE_MS && deadline) return [];
    const at = deadline && formatLocalDateTime(deadline, timezone);
    const what = !deadline ? `${detail} ${requiredAction}` : late < 0 ? t`I'll create the tasks at ${at} unless you change or cancel it.` : t`Its tasks should have been created at ${at}, and that hasn't worked yet. I keep trying.`;
    return [matter({ id: `plan:${shortHash(summary)}`, keptBy: "the weekly plan", subject: summary, deadline: deadline ? onClock(deadline, { timezone }).day : lastDay, line: `${summary}: ${what}` })];
  });
  return { found, isComplete: unavailable.length === 0 };
}

function readStocks({ stateDir, today }) {
  const [alerts, monitor] = [createAlertStore({ stateDir }), createMonitorStore({ stateDir })];
  const { records, issues } = createWatchlistStore({ stateDir }).listWithIssues();
  const found = records.flatMap((record) => {
    if (record.ownership === "does_not_own") return [];
    const offers = (monitor.read(record.id)?.events ?? []).filter(({ type }) => OFFERS_TO_HOLDERS.includes(type)).map(({ id }) => id);
    return Object.entries(alerts.read(record.id)?.events ?? {}).flatMap(([id, { ack, analysis }]) => {
      if (ack || !offers.includes(id)) return [];
      const next = (analysis?.result?.deadlines ?? []).filter(({ date }) => date >= today).toSorted((a, b) => a.date.localeCompare(b.date))[0];
      const subject = describeSecurity(record.security);
      return next ? [matter({ id: `stock:${id}`, keptBy: "stock-watch", subject, name: record.security.companyName, deadline: next.date, line: `${subject}: ${next.label}, ${dayOf(next.date)}.` })] : [];
    });
  });
  return { found, isComplete: issues.length === 0 };
}

/**
 * What the user said yes to in the last week, in Todoist, and didn't come about. The log doesn't say what it was about, so
 * the same kind of action within a day of it is taken for another try, and only the last one counts. The weekly plan tells
 * of its own failures, and everything else is a file here.
 */
function readFailures({ approvals, now, today, timezone }) {
  const entries = approvals.list({ now }).filter(({ action }) => Object.hasOwn(TODOIST_ACTIONS, action));
  const wasTriedAgain = ({ at, action }) => entries.some((later) => later.action === action && (later.outcome === "done" || FAILED[later.outcome]) && later.at > at && Date.parse(later.at) - Date.parse(at) < DAY_MS);
  const found = entries
    .filter((entry) => FAILED[entry.outcome] && entry.proposal && now.getTime() - Date.parse(entry.at) < FAILED_DAYS * DAY_MS && !wasTriedAgain(entry))
    .map(({ at, action, outcome, proposal }) => {
      const day = onClock(at, { timezone }).day;
      const what = TODOIST_ACTIONS[action]();
      return matter({
        id: `approval:${proposal}`,
        status: "ready",
        subject: what,
        deadline: null,
        backOn: today,
        line: t`${what}: you said yes to this on ${dayOf(day)}, ${FAILED[outcome]()}. Should I try again?`,
        asRecord: { subject: what, question: t`Should I try again?`, source: "todoist" },
      });
    });
  return { found };
}
const FAILED = { failed: () => t`but it failed`, partly: () => t`but only a part of it was done`, unknown: () => t`and I don't know whether it went through` };
const TODOIST_ACTIONS = {
  "todoist.add": () => t`Adding a Todoist task`,
  "todoist.update": () => t`Changing a Todoist task`,
  "todoist.comment": () => t`Commenting on a Todoist task`,
  "todoist.close": () => t`Completing a Todoist task`,
  "todoist.reopen": () => t`Reopening a Todoist task`,
  "todoist.delete": () => t`Deleting a Todoist task`,
};

async function readClashes({ calendar, now, today, timezone }) {
  const events = await calendar.events({ from: today, to: addDays(today, CLASH_DAYS) });
  const found = findClashes(events, { now, timezone }).map(({ id, names: [one, other], from, to, day, isCertain }) =>
    matter({
      id,
      status: "ready",
      subject: t`“${one}” and “${other}”`,
      deadline: day,
      line: [t`“${one}” and “${other}” are at the same time, ${spanText(from, to, { timezone })}. Which one gives way?`, !isCertain && t`You haven't said yes to both.`].filter(Boolean).join(" "),
      asRecord: { subject: t`Calendar clash on ${dayOf(day)}`, question: t`Which one gives way?`, source: "calendar" },
      isCertain,
    }),
  );
  return { found };
}

const findingId = ({ whatChanged, deadline }) => `finding:${shortHash(`${whatChanged} ${deadline}`)}`;

/** Takes what the reviews asked about a matter that the user has deleted out of the open questions. */
export const forgetAsked = (record, { stateDir }) =>
  createRoutineLog({ stateDir }).unask((finding) => record.links.includes(findingId(finding)) || isAbout(record, { name: finding.whatChanged, deadline: finding.deadline }));

/**
 * What a scheduled review asked and nobody has settled since, until its last day, or for three weeks without one. The same
 * matter in the words of two reviews is there once.
 */
function readFindings({ stateDir, now, today, timezone }) {
  const log = createRoutineLog({ stateDir });
  const found = [];
  for (const { day, kind, whatChanged, decision, deadline } of log.asked({ now, timezone })) {
    if (deadline ? deadline < today : addDays(day, ASKED_DAYS) < today) continue;
    const asRecord = { kind: ["opportunity", "risk"].includes(kind) ? kind : "decision", subject: shortened(whatChanged, LIMITS.subject), question: shortened(decision, LIMITS.question), source: "review" };
    const line = [sentence(whatChanged), sentence(decision), deadline && t`Decide by ${dayOf(deadline)}.`].filter(Boolean).join(" ");
    const view = matter({ id: findingId({ whatChanged, deadline }), kind: asRecord.kind, subject: asRecord.subject, name: whatChanged, question: asRecord.question, deadline, backOn: usualReview({ deadline }, { today: day }), toldOn: day, line, asRecord });
    const isInALaterOne = found.some((later) => later.toldOn !== day && (isAbout(later, view) || isAbout(view, later)));
    if (!isInALaterOne && !readDecision({ ...asRecord, deadline }, { today }).problems) found.push(view);
  }
  return { found, isComplete: !log.isDamaged() };
}

/**
 * The register's open matters and those from elsewhere as one list, each only once. The overview of open decisions and the
 * view of what waits for the user (pending.mjs) both go by it, so they say the same. What the user has said about a clash
 * or a failure holds: it rests, is decided, or is settled and left out. An answer to one that is no longer there is over
 * with it, and for a clash that comes back each week it holds for that week, unless it was not to be brought up again. What
 * the user keeps as a matter of its own already, in other words, isn't there a second time, also once it is settled. What a
 * review asked gives way to every other record of the same matter.
 * @param records what the register holds, also what is settled
 * @param all the `views` of `readSources`
 */
export function together(records, all, { today }) {
  const own = records.filter((record) => isOpen(record, { today })).map((record) => viewOf(record, { today }));
  const hasARecord = (view) => records.some(({ links }) => links.includes(view.id)) || all.some((other) => !isFinding(other) && isAbout(other, view));
  const views = all.filter((view) => !(isFinding(view) && hasARecord(view)));
  const answered = (view) => view.asRecord && records.find((record) => record.links.includes(view.id) && holdsFor(record, view));
  const elsewhere = views.flatMap((view) => {
    const record = answered(view);
    const status = record ? statusOf(record, { today }) : null;
    if (["completed", "dismissed"].includes(status) || isKeptHere(view, records)) return [];
    return [["monitoring", "decided"].includes(status) ? { ...view, status, answer: record.answer, backOn: backOn(record, { today }) } : view];
  });
  const isElsewhere = (view) => isAnswerOnly(view) || view.links.some((link) => views.some(({ id }) => id === link));
  return [...own.filter((view) => !isElsewhere(view)), ...elsewhere];
}

/** How alike the names are and how many days are between, for a matter that the user keeps here in other words. */
const KEPT_HERE = { clash: { alike: 0.75, days: 7 }, stock: { alike: 0.5, days: 0 } };
function isKeptHere(view, records) {
  const { alike, days } = KEPT_HERE[view.id.split(":")[0]] ?? {};
  return records.some((record) => {
    if (isAnswerOnly(record) || record.links.includes(view.id)) return false;
    if (isFinding(view)) return isAbout(record, view);
    return Boolean(alike) && Math.abs(daysBetween(lastDayOf(record) ?? view.deadline, view.deadline)) <= days && likeness(view.name ?? view.subject, `${record.subject} ${record.question ?? ""}`) >= alike;
  });
}

/** Whether what a review asked is about this matter. A contract goes by its kind or its company, and has more days than its last one. */
const isAbout = (other, finding) => isNamedIn(other.goesBy ?? { names: [other.name ?? other.subject], days: [lastDayOf(other)] }, { text: finding.name, day: finding.deadline });

const dayOf = (day) => deadlineText({ day }, { withYear: false });
const shortHash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
