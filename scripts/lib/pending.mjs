/**
 * "What are you waiting on from me?": one read-only view of the places where
 * Hilla is genuinely waiting for the user.
 *
 * Each source is a small provider over state that already exists; nothing new
 * is stored. The weekly plan store gives a plan awaiting review with its
 * deadline, one waiting for an explicit OK, one held for a change the user
 * asked for (with the plan's question, if any), one whose tasks couldn't be
 * created, an older one waiting for golf answers, or a change to an applied
 * plan that waits for approval, the list of open decisions gives those that need
 * the user, wherever they are kept, and the focus record gives a running session.
 * Other approval prompts and clarifying questions asked in chat are not stored
 * anywhere, so this view cannot list them and says so. Recommendations,
 * Todoist tasks, and memory are not pending actions and are never read here.
 *
 * Providers fail independently. A source that cannot be read is reported as
 * unchecked, never as "nothing pending". Only short summaries leave a provider,
 * never stored payloads, ids, or task content, and all text is redacted.
 *
 * Read-only: no provider writes, locks, renames, or creates anything.
 */
import { lastDayOf } from "./decision-record.mjs";
import { needsTheUser, openLine } from "./decision-view.mjs";
import { formatFocusStatus, isFocusSessionCurrent, readFocusSession, resolveFocusSessionPath } from "./focus.mjs";
import { redactSensitiveText } from "./redact.mjs";
import { localDateInTimeZone } from "./routine-skips.mjs";
import { formatLocalDateTime, formatWeekLabel, nameTasks } from "./weekly-plan.mjs";
import { missingTasks, recoverablePlans } from "./weekly-plan-recovery.mjs";
import { describeOpenReconciliation, openReconciliations } from "./weekly-plan-reconcile.mjs";
import { createWeeklyPlanStore, describeDelay } from "./weekly-plan-store.mjs";
import { inLanguage, retell, retellIfOurs, t } from "./wording.mjs";

const TYPE_ORDER = Object.freeze(["weekly_plan", "decision", "focus_session"]);

// The words here are the user's own, such as a focus topic, so what follows "password" or "token" is masked too, and a shorter hex value.
const secretWordsPattern = /\b[A-Fa-f0-9]{32,}\b|\b(?:password|passcode|passwd|token|secret|api[_ -]?key|bearer)\b\s*[:=]?\s*\S+/gi;

export function redactPendingText(text, secrets = []) {
  return redactSensitiveText(text, secrets).replace(secretWordsPattern, "<redacted>");
}

/**
 * A weekly plan that was shown and waits for the user's OK, change, or cancel, also when its tasks couldn't be created, an
 * older one waiting for golf answers, or a change to an applied one that they haven't approved or turned down. What waits
 * for them and won't happen by itself is in the language of now, for `owedApprovals`; the rest only the assistant reads.
 */
export const weeklyPlanPendingProvider = Object.freeze({
  id: "weekly-plan",
  label: "the weekly plan",
  read({ stateDir, now, timezone }) {
    const store = createWeeklyPlanStore({ stateDir });
    const { plans, issues } = store.listPlansWithIssues();
    const items = [];
    const notes = [];

    const today = localDateInTimeZone(now, timezone);
    for (const change of openReconciliations(plans, { today, isBusy: store.isBusy })) {
      const { summary, detail, action } = describeOpenReconciliation(change, { timezone });
      if (action) items.push({ type: "weekly_plan", source: "weekly-plan", summary, detail, since: change.record.approvedAt ?? change.record.createdAt, deadline: null, lastDay: change.document.weekEnd, requiredAction: action });
      else notes.push(`${summary}. ${detail}`);
    }
    for (const plan of recoverablePlans(plans, today)) {
      const nothing = plan.status === "failed";
      items.push({
        type: "weekly_plan",
        source: "weekly-plan",
        summary: t`Weekly plan for ${formatWeekLabel(plan.weekStart)} (v${plan.apply.version})`,
        detail: nothing
          ? t`It couldn't be created at ${formatLocalDateTime(plan.apply.finishedAt, timezone)}, so none of its tasks exist, and nothing is tried again by itself.`
          : t`Some of its tasks couldn't be created: ${nameTasks(missingTasks(plan, today))}.`,
        since: plan.apply.finishedAt,
        deadline: null,
        lastDay: plan.weekEnd,
        requiredAction: nothing ? t`Reply OK to create it now, ask for a change, or cancel it.` : t`Say “create the missing ones” to get them.`,
      });
    }
    for (const plan of plans) {
      const week = formatWeekLabel(plan.weekStart);
      if (plan.status === "pending" && plan.revisionHold) {
        const { requestedAt, question } = plan.revisionHold;
        const asked = formatLocalDateTime(requestedAt, timezone);
        items.push({
          type: "weekly_plan",
          source: "weekly-plan",
          summary: t`Weekly plan for ${week} (v${plan.currentVersion})`,
          detail: question
            ? t`You asked for a change at ${asked} that isn't finished (I asked: ${retellIfOurs(String(question)).replace(/\s+/g, " ")}), so nothing is created automatically.`
            : t`You asked for a change at ${asked} that isn't finished, so nothing is created automatically.`,
          since: requestedAt,
          deadline: null,
          lastDay: plan.weekEnd,
          requiredAction: t`Finish the change, say Keep the plan to keep it as shown, or skip the week.`,
        });
      } else if (plan.status === "pending" && plan.applyHold?.version === plan.currentVersion) {
        items.push({
          type: "weekly_plan",
          source: "weekly-plan",
          summary: t`Weekly plan for ${week} (v${plan.currentVersion})`,
          detail: t`It waits for your OK: I couldn't read Todoist when I made it, and that week has tasks it didn't account for, so nothing is created automatically.`,
          since: plan.applyHold.at,
          deadline: null,
          lastDay: plan.weekEnd,
          requiredAction: t`Reply OK to create it as shown, ask for a change, or cancel it.`,
        });
      } else if (plan.status === "pending" && plan.reviewDeadline) {
        const delay = describeDelay(plan, now, { timezone });
        items.push({
          type: "weekly_plan",
          source: "weekly-plan",
          summary: t`Weekly plan for ${week} (v${plan.currentVersion})`,
          detail: delay ? `It ${delay.text}` : `Its tasks are created automatically at ${formatLocalDateTime(plan.reviewDeadline, timezone)} unless you change or cancel it.`,
          since: plan.displayedAt,
          deadline: plan.reviewDeadline,
          requiredAction: delay ? delay.action : "Reply OK to create them now, ask for a change, or cancel it.",
        });
      } else if (plan.status === "awaiting_input") {
        if (plan.awaiting?.askedAt) {
          items.push({
            type: "weekly_plan",
            source: "weekly-plan",
            summary: `Golf questions for the weekly plan for ${week}`,
            detail: "The plan is built after your answers; nothing is created before you've seen it.",
            since: plan.awaiting.askedAt,
            deadline: null,
            lastDay: plan.weekEnd,
            requiredAction: "Say which days you're playing and what to focus on, or ask for the plan and I'll use defaults, or “Skip this week”.",
          });
        } else {
          notes.push(`The weekly plan for ${week} couldn't ask its golf questions yet, so nothing will be created.`);
        }
      } else if (plan.status === "draft") {
        notes.push(
          plan.delivery?.attempts > 0
            ? `The weekly plan for ${week} couldn't be delivered yet, so it won't apply until you've seen it; the apply check keeps trying to send it.`
            : plan.delivery
              ? `The weekly plan for ${week} is ready. I'll show it in the morning, and it won't apply before you've seen it.`
              : `A weekly plan draft for ${week} was never shown, so it will not apply.`,
        );
      } else if (plan.status === "applying") {
        notes.push(
          store.isBusy(plan.planId)
            ? `The weekly plan for ${week} is being applied right now.`
            : `The weekly plan for ${week} was being created when that run stopped. The next check goes on with it.`,
        );
      }
    }

    return {
      items,
      notes,
      issues: issues.length > 0 ? [`${issues.length} weekly plan file(s) could not be read, so a plan may be missing.`] : [],
    };
  },
});

/**
 * What the user has to choose, of everything in the list of open decisions, so that both say the same. The weekly plan has
 * more to say above, and what Hilla would choose is told in the list.
 */
export const decisionsPendingProvider = Object.freeze({
  id: "decisions",
  label: "your open decisions",
  read({ decisions }) {
    if (decisions instanceof Error) throw decisions;
    const open = decisions.open.filter((view) => needsTheUser(view) && view.keptBy !== weeklyPlanPendingProvider.label);
    return {
      items: open.map((view) => ({ type: "decision", source: "decisions", summary: view.facts ?? openLine({ ...view, recommendation: null }), detail: null, since: view.identifiedOn ?? null, deadline: lastDayOf(view), requiredAction: null })),
      notes: [],
      issues: [],
      unread: decisions.unread.filter((name) => name !== weeklyPlanPendingProvider.label),
    };
  },
});

/** A focus session that is running or past its planned end. */
export const focusPendingProvider = Object.freeze({
  id: "focus",
  label: "the focus session",
  read({ stateDir, now, timezone }) {
    const state = readFocusSession(resolveFocusSessionPath(stateDir), { now });
    if (state.status === "none") return { items: [], notes: [], issues: [] };
    if (!isFocusSessionCurrent(state)) {
      return { items: [], notes: [formatFocusStatus(state, { timezone })], issues: [] };
    }

    // Only the block's length, project, and timing identify it; its outcome and
    // other task text stay in the focus record.
    const [headline] = formatFocusStatus(state, { timezone }).split("\n");
    return {
      items: [
        {
          type: "focus_session",
          source: "focus",
          summary: headline.replace(/\.$/, ""),
          detail: null,
          since: state.session.startedAt,
          deadline: state.endsAt,
          requiredAction: state.status === "active" ? "Keep going, or say done to end it." : "Say done to end it, or keep going.",
        },
      ],
      notes: [],
      issues: [],
    };
  },
});

export const PENDING_PROVIDERS = Object.freeze([weeklyPlanPendingProvider, decisionsPendingProvider, focusPendingProvider]);

/**
 * Runs every provider on its own. One broken source never hides the others,
 * and it is reported as unchecked instead of as empty.
 * @param decisions the list of open decisions, `{ open, unread }` (decision-sources.mjs), or the error when it couldn't be
 *   read. It is read beforehand, as the calendar takes a moment
 */
export function collectPendingActions({ stateDir, now = new Date(), timezone = "Europe/Stockholm", secrets = [], decisions, providers = PENDING_PROVIDERS } = {}) {
  if (!stateDir) throw new Error("A state directory is required for the pending view.");
  const context = { stateDir, now: now instanceof Date ? now : new Date(now), timezone, decisions };
  const redact = (text) => (text === null || text === undefined ? null : redactPendingText(text, secrets));

  const items = [];
  const notes = [];
  const checked = [];
  const unavailable = [];
  for (const provider of providers) {
    let result;
    try {
      result = provider.read(context);
    } catch (error) {
      unavailable.push({ source: provider.id, label: provider.label, reason: redact(error.message) });
      continue;
    }
    checked.push({ source: provider.id, label: provider.label });
    items.push(...result.items.map((item) => ({ ...item, summary: redact(item.summary), detail: redact(item.detail), requiredAction: redact(item.requiredAction) })));
    notes.push(...result.notes.map(redact));
    for (const label of result.unread ?? []) unavailable.push({ source: provider.id, label, reason: `${label} couldn't be read.` });
    if (result.issues.length > 0) {
      unavailable.push({ source: provider.id, label: provider.label, reason: redact(result.issues.join(" ")), partial: true });
    }
  }

  items.sort(comparePendingItems);
  return { items, notes, checked, unavailable };
}

/**
 * What Hilla waits for and won't do by itself, for the scheduled review: a plan held for an OK or an unfinished change, one
 * that couldn't be created, a change to an applied one, each until the last day of its week. A plan in its review window
 * isn't among them: it applies by itself.
 * @param language the one the user reads
 * @returns `{ whatChanged, whyItMatters, decision }` for each, or null when the plans couldn't be read
 */
export function owedApprovals({ now = new Date(), timezone = "Europe/Stockholm", language = "en", ...options }) {
  return inLanguage(language, () => {
    const { items, unavailable } = collectPendingActions({ ...options, now, timezone, providers: [weeklyPlanPendingProvider] });
    if (unavailable.length > 0) return null;
    const today = localDateInTimeZone(now, timezone);
    return items
      .filter((item) => !item.deadline && item.lastDay > today)
      .map((item) => ({ whatChanged: t`${item.summary} still waits for you.`, whyItMatters: item.detail, decision: item.requiredAction }));
  });
}

export function comparePendingItems(left, right) {
  const leftDeadline = left.deadline ? Date.parse(left.deadline) : Number.POSITIVE_INFINITY;
  const rightDeadline = right.deadline ? Date.parse(right.deadline) : Number.POSITIVE_INFINITY;
  return (
    leftDeadline - rightDeadline ||
    TYPE_ORDER.indexOf(left.type) - TYPE_ORDER.indexOf(right.type) ||
    compareStrings(left.since ?? "", right.since ?? "") ||
    compareStrings(left.summary, right.summary)
  );
}

// Code-unit order, so the result never depends on the runtime locale.
function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Telegram text built from the collected state, without a model. */
export function formatPendingActions({ items, notes, checked, unavailable }) {
  const lines = [];
  const unchecked = unavailable.filter((entry) => !entry.partial).map((entry) => entry.label);
  const partial = unavailable.filter((entry) => entry.partial);

  if (items.length > 0) {
    lines.push(`${items.length === 1 ? "1 thing is" : `${items.length} things are`} waiting on you:`, "");
    items.forEach((item, index) => {
      lines.push(`${index + 1}. ${item.summary}`);
      if (item.detail) lines.push(`   ${item.detail}`);
      if (item.requiredAction) lines.push(`   ${item.requiredAction}`);
      lines.push("");
    });
    lines.pop();
  } else if (unchecked.length === 0 && partial.length === 0) {
    lines.push("Nothing is waiting on you right now.");
  } else if (checked.length === 0) {
    lines.push(`I couldn't check what's waiting on you: ${joinLabels(unchecked)} couldn't be read.`);
  } else {
    const checkedLabels = checked.map((entry) => entry.label);
    lines.push(`I found nothing waiting on you in ${joinLabels(checkedLabels)}${unchecked.length > 0 ? `, but ${joinLabels(unchecked)} couldn't be checked` : ""}.`);
  }

  if (items.length > 0 && unchecked.length > 0) {
    lines.push("", `I couldn't check ${joinLabels(unchecked)}, so something there may be missing.`);
  }
  for (const entry of partial) lines.push("", entry.reason);
  for (const note of notes) lines.push("", note);
  return lines.join("\n");
}

export const PENDING_GUIDANCE =
  "Reply with telegramText. This view is read-only: approving, changing, or cancelling an item follows its own rules (a weekly plan or a change to one: npm run --silent weekly-plan -- guide; an open decision: npm run --silent decisions -- guide; focus end). Chat is not stored: if earlier in this conversation you sent an approval prompt or a clarifying question that blocks an action the user asked for, and it is still unanswered, add one line after telegramText starting with `Also from our chat:`. Never add any other question, or tasks, reminders, deadlines, or recommendations.";

function joinLabels(labels) {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}
