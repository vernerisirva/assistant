/**
 * Routine briefing templates.
 *
 * Asked for in chat, a routine is a briefing template. On its schedule
 * (`--scheduled`) nobody asked for it, and the user follows Todoist directly,
 * so it looks only for what needs their attention and hands its findings to
 * the notice (routine-notice.mjs), whose text is what the job sends.
 */
import { isOrdinary } from "./memory.mjs";
import { timeNote, WHICH_COUNTS } from "./memory-time.mjs";
import { ATTENTION_KINDS, NOTICE_LIMITS } from "./routine-notice.mjs";
import { cleanLine } from "./text-safety.mjs";
import { LANGUAGES } from "./wording.mjs";

const titleByRoutine = {
  "morning-brief": "Morning Brief",
  "midday-check-in": "Midday Check-In",
  "workout-window": "Workout Window",
  "evening-review": "Evening Review",
  "weekly-review": "Weekly Review",
};

const agentByRoutine = {
  "morning-brief": "personal",
  "midday-check-in": "health",
  "workout-window": "health",
  "evening-review": "personal",
  "weekly-review": "personal",
};

// The part of the user's time a routine looks at when it hunts for what needs them.
const scopeByRoutine = {
  "morning-brief": "today",
  "midday-check-in": "the rest of today",
  "workout-window": "this evening",
  "evening-review": "tomorrow",
  "weekly-review": "the coming week and what is still open from this one",
};

const allowedWithoutApproval = [
  "summarize-configured-gmail-and-calendar",
  "read-configured-todoist-tasks",
  "read-local-memory",
  "draft-email-calendar-plan-grocery-and-health-recommendations",
  "send-check-ins",
];

const approvalRequired = [
  "email sends, deletes, archives, labels, or moves",
  "calendar changes or invite responses",
  "Todoist task changes",
  "Min Golf bookings or booking changes",
  "purchases, payments, deliveries, or browser submissions",
  "sensitive memory storage",
];

export function routineIds(schedules) {
  return [
    ...schedules.daily.map((routine) => routine.id),
    schedules.weekly.id,
  ];
}

/**
 * @param memoryEntries the memories that hold; null when they can't be read
 * @param language the one the user reads, for what a scheduled routine finds: there is no message of theirs to go by
 */
export function buildRoutineBrief(
  routineId,
  {
    schedules,
    food,
    memoryEntries = [],
    now = new Date().toISOString(),
    scheduled = false,
    sent = [],
    language = "en",
  },
) {
  if (!routineIds(schedules).includes(routineId)) {
    throw new Error(`Unknown routine: ${routineId}`);
  }

  const sections = sectionsForRoutine(routineId, { scheduled });
  const title = titleByRoutine[routineId];
  const agent = agentByRoutine[routineId];
  const memoryContext = formatMemoryContext(memoryEntries, { scheduled });

  return {
    routineId,
    title,
    agent,
    now,
    timezone: schedules.timezone,
    scheduled,
    sections,
    foodSections: food.groceryPlanning.sections,
    memoryContext,
    memoryRule:
      "Use memory for personalization, but ask before storing inferred memories. Sensitive memory requires Telegram approval.",
    allowedWithoutApproval,
    approvalRequired,
    telegramPrompt: buildTelegramPrompt({
      routineId,
      title,
      agent,
      sections,
      memoryContext,
      scheduled,
      sent,
      language,
    }),
  };
}

function sectionsForRoutine(routineId, { scheduled }) {
  // The weekly review looks only for decisions, asked for or not.
  if (scheduled || routineId === "weekly-review") return attentionSections(scheduled);

  switch (routineId) {
    case "morning-brief":
      return [
        section("calendar-pressure", "Summarize today's calendar pressure: name only conflicts, deadlines, or tight transitions."),
        section("must-do-tasks", "List up to 3 must-do tasks from overdue and today context; do not pad the list."),
        section("quick-wins", "List 1-2 quick wins that reduce friction or close small open loops."),
        section("health-routine-anchor", "Choose one realistic health/routine anchor for food, movement, sleep, or recovery."),
        section("one-thing-to-avoid", "Name one thing to avoid today that would create preventable friction."),
        section("suggested-day-plan", "Give a simple suggested plan for morning, midday, and afternoon."),
        section("proposed-changes", "Propose Todoist or Calendar changes only if useful; label them as suggestions requiring a separate user action."),
      ];
    case "midday-check-in":
      return [
        section("food", "Check lunch, snack, hydration, and evening meal friction."),
        section("movement", "Suggest one realistic movement reset: named movements with repetitions or seconds."),
        section("energy", "Ask one concise energy or stress question if useful."),
        section("schedule-pressure", "Adapt the afternoon plan to calendar pressure."),
      ];
    case "workout-window":
      return [
        section(
          "day-type",
          "First classify today as training, golf/active, rest/no-workout, or unclear from calendar, memory, and recent user messages.",
        ),
        section(
          "availability",
          "For a training day, find a realistic workout or movement window from calendar pressure.",
        ),
        section(
          "workout",
          "For a training day, suggest one primary workout and one lighter fallback, each with named exercises, sets × reps or time, rest and total minutes.",
        ),
        section(
          "golf-active",
          "For a golf/active day, avoid pushing a gym workout; suggest a specific warm-up or mobility routine (named movements with hold times or repetitions), recovery, fueling, or hydration support.",
        ),
        section(
          "rest-day",
          "If today is rest/no-workout day, send a soft recovery check-in or offer to skip today's workout-window routine instead of disabling future days.",
        ),
        section(
          "unclear",
          "If the day type is unclear, ask one concise question instead of assuming.",
        ),
        section("friction", "Reduce setup friction with a concrete next action."),
      ];
    case "evening-review":
      return [
        section("today", "Briefly reflect on tasks, food, workout, and energy."),
        section("tomorrow", "Preview tomorrow's calendar and obvious prep."),
        section("admin-actions", "List pending drafts or approvals."),
        section("meal-prep", "Name any simple meal prep or grocery needs."),
        section("memory-suggestions", "Suggest useful memories to store, but do not store inferred memories without asking."),
      ];
    default:
      throw new Error(`Unknown routine: ${routineId}`);
  }
}

// One section per attention kind, then what never counts as news.
function attentionSections(scheduled) {
  return [
    section("decision", "A meaningful decision the user has not made yet."),
    section("change", "A new outside development, such as an email, a Calendar change or published news, that changes an existing plan."),
    section("deadline", "A deadline that needs a choice, not just doing a task already planned in Todoist."),
    section(
      "approval",
      scheduled
        ? "An approval or essential information someone else still waits for from the user. Leave out what Hilla itself waits for, such as a weekly plan held for an OK: the command that takes your findings adds it."
        : "An approval or essential missing information the user still owes, such as a weekly plan held for an OK or a change to one that was never answered; npm run --silent pending lists what Hilla is waiting for. A weekly plan in its review window is not one: it applies by itself, and its own message already told the user.",
    ),
    section("conflict", "A real scheduling conflict or an unforeseen blocker."),
    section("failure", "A connection Hilla relies on that stopped working and needs the user to fix it, such as an expired sign-in; not a source that was merely unavailable this time."),
    section("opportunity", "A chance that ends or has to be taken soon, and that belongs to something the user plans, follows or asked about, such as a free place they were waiting for; never an advert or an idea of your own."),
    section("risk", "Something that costs the user money, time or a plan if nothing is done, such as a payment that failed or a booking about to lapse."),
    section(
      "not-news",
      "Leave out what is already planned in Todoist or the weekly plan (tasks, workouts, stretching, meals, prep, shopping), exercise lists, start times, water or kit tips, motivation, recaps, generic priorities, and alerts the stock watch, renewal watch or weekly plan already sent.",
    ),
  ];
}

function section(id, instruction) {
  return { id, instruction };
}

const MAX_MEMORY_LINE = 1_000;

/** One line for each memory: a line break in one, from a copied text, would let the rest of it read like an instruction of its own. */
function formatMemoryContext(memoryEntries, { scheduled }) {
  if (memoryEntries === null) {
    return [`What the user asked Hilla to remember can't be read right now, so nothing here goes by it. ${scheduled ? "That is a failure to report: the memory file has to be repaired, and only the user can do that." : "Tell them: the memory file has to be repaired."}`];
  }
  const usableEntries = memoryEntries.filter(isOrdinary);

  if (usableEntries.length === 0) {
    return ["No stored preferences yet."];
  }

  return usableEntries
    .map((entry) => ({ ...entry, time: timeNote(entry) }))
    .map((entry) => cleanLine(`${entry.category}/${entry.key}${entry.time ? ` (${entry.time})` : ""}: ${entry.value}`, { markup: true }))
    .map((line) => (line.length > MAX_MEMORY_LINE ? `${line.slice(0, MAX_MEMORY_LINE - 1).replace(/\p{Cs}$/u, "")}…` : line))
    .toSorted()
    .concat(usableEntries.length > 1 ? [WHICH_COUNTS] : []);
}

function buildTelegramPrompt({ routineId, title, agent, sections, memoryContext, scheduled, sent, language }) {
  const sectionLines = sections.map((entry) => `- ${entry.id}: ${entry.instruction}`).join("\n");
  const memoryLines = memoryContext.map((entry) => `- ${entry}`).join("\n");
  const attention = scheduled || routineId === "weekly-review";
  const routineLines = scheduled
    ? scheduledRules(routineId, { sent, language })
    : routineId === "weekly-review"
      ? [
        "",
        "Weekly review rules:",
        `- Keep this short enough for Telegram: at most ${NOTICE_LIMITS.items} items, each as What changed, Why it matters and Decision needed, with a Deadline or Source when known. If nothing qualifies, say so in one line.`,
        "- Use configured Calendar, Gmail, Todoist, routine, health, food, and memory context only as read-only inputs.",
        "- Proposed actions only: if you suggest Todoist or Calendar changes, phrase them as proposed actions requiring confirmation.",
        "- Do not modify Todoist, Calendar, Gmail, memory, or routines from the weekly review.",
      ]
      : routineId === "morning-brief"
        ? [
          "",
          "Morning brief rules:",
          "- Keep this short enough for Telegram: seven compact sections, with no motivational filler.",
          "- Use configured Calendar, Gmail, Todoist, food, health, and memory context only as read-only inputs.",
          "- Proposed Todoist or Calendar changes only if useful: state them as suggestions, and require a separate explicit user action before any change.",
          "- Do not modify Todoist, Calendar, Gmail, memory, or routines from the morning brief.",
          "- Do not send email, edit Calendar events, book anything, make purchases, or submit browser forms from the morning brief.",
        ]
        : [];
  const closingLines = scheduled
    ? []
    : [
      "",
      "Keep the Telegram reply concise, practical, and non-shaming.",
      "Draft or recommend freely; ask for approval before side effects.",
    ];

  return [
    `${title} (${agent})${scheduled ? ", scheduled" : ""}`,
    "",
    "Use memory:",
    memoryLines,
    "",
    attention ? `Look at ${scopeByRoutine[routineId]} for:` : "Cover:",
    sectionLines,
    ...routineLines,
    ...closingLines,
  ].join("\n");
}

function scheduledRules(routineId, { sent, language }) {
  const submit = `npm run --silent routine -- ${routineId} --scheduled --findings-json-stdin`;
  return [
    "",
    "Scheduled rules:",
    "- Nobody asked for this message. The user follows Todoist directly, so write only about what needs their attention, and never make up a decision to have something to send.",
    "- News about something that also has a Todoist task is still news: say what changed, never what the task says.",
    ...sentLines(sent),
    `- Submit at most ${NOTICE_LIMITS.items} findings that qualify, the most important first, to ${submit} through a quoted heredoc, and return its text exactly as your final answer. With nothing to report submit {"items": []}; the text is then NO_REPLY, or what Hilla itself still waits for.`,
    `- Each finding: {"kind": "${ATTENTION_KINDS.join("|")}", "whatChanged": "...", "whyItMatters": "...", "decision": "the choice, check or approval needed", "deadline": "YYYY-MM-DD or YYYY-MM-DD HH:mm, only when verified", "source": "where you read it"}. Write whatChanged, whyItMatters, decision and source in ${LANGUAGES[language]}.`,
    "- When it asks for a correction, correct those findings, or leave out what you can't correct, and submit all of them once more.",
    "- No greeting, advice, encouragement, exercise list or closing question, and never ask about timing, tone or detail level.",
    "- Read-only: do not modify Todoist, Calendar, Gmail, memory, or routines, and ask for approval before any side effect.",
  ];
}

const SENT_SHOWN = 10;

/** What the user was told in the last weeks, so that it isn't told again in other words. */
function sentLines(sent) {
  if (sent.length === 0) return [];
  return [
    "- Already sent. Leave these out, unless something new happened since, which you then say, or the deadline is now within a week:",
    ...sent.slice(-SENT_SHOWN).map(({ day, whatChanged, deadline }) => `  - ${day}: ${cleanLine(whatChanged, { markup: true })}${deadline ? ` (deadline ${deadline})` : ""}`),
  ];
}
