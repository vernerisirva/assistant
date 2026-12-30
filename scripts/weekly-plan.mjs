#!/usr/bin/env node
/**
 * Weekly plan CLI.
 *
 *   propose   preview next week's plan, or store and show it (--send or --reply);
 *             complete at once, with labelled defaults for golf answers not given
 *   answer    golf answers for a plan stored before they became optional
 *             (awaiting_input): builds and shows the plan, defaults for the rest
 *   revise    store a new version from structured changes and restart the review window;
 *             holds the shown version first, and keeps it held while a question is open
 *   keep      the user keeps the shown version and drops the change they asked for
 *   reconcile        after the plan was applied: propose the exact Todoist changes a new
 *                    change needs (add, change, remove), stored for approval; changes nothing.
 *                    Plans the rest of the week again only when the user's words ask for it (replan)
 *   reconcile-apply  the user's answer to a stored proposal: make exactly its changes after an
 *                    explicit approval, close it after a no
 *   accept    apply the displayed version now after an explicit OK; for a plan whose tasks
 *             couldn't be created, all or some, get those, once the user asks for them
 *   cancel    cancel a draft or pending plan, or one that couldn't be created; nothing is created
 *   show      print the current version
 *   status    read-only summary: pending? when? which version? applied? a change waiting for approval?
 *   apply-due deterministic check used by the scheduled command job: sends an
 *             undelivered proposal again, applies plans whose window has passed, and looks
 *             after the scheduled jobs' messages that didn't arrive (outbox.mjs)
 *   install   install or update the two scheduled jobs through the Gateway cron CLI
 *   guide     the personal agent's weekly-plan guide, with the current status (text)
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTodoistClient } from "./lib/todoist.mjs";
import { resolveTodoistProject, resolveTodoistSection, targetStatuses } from "./lib/todoist-targets.mjs";
import { YES_TO, isPlainYes, readYes } from "./lib/approval-language.mjs";
import { isNo, isPlainNo } from "./lib/refusal-language.mjs";
import { resolveOpenClawCommand, resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath, readJson } from "./lib/config.mjs";
import { ON_GYM_DAYS, changeUsual, nameDaysOff } from "./lib/days-off.mjs";
import { mergedEnv } from "./lib/env.mjs";
import {
  DEFAULT_APPLY_CHECK_MINUTES,
  DEFAULT_REVIEW_WINDOW_HOURS,
  WEEKLY_PLAN_TIMEZONE,
  applyClearWeeklyPlanChanges,
  applyWeeklyPlanChanges,
  assertRevisable,
  buildInitialPlanInputs,
  buildWeeklyPlan,
  computeReviewDeadline,
  countTodoistTasks,
  countsOf,
  daysOffOnceLine,
  digestPlan,
  formatApplySummary,
  formatLocalDateTime,
  formatPlanMessage,
  formatRevisionHold,
  formatRevisionQuestion,
  formatWeekLabel,
  isoWeekId,
  nameCounts,
  nameTasks,
  nextWeekStart,
  readUsual,
  weekdayIndex,
  withSessionNames,
} from "./lib/weekly-plan.mjs";
import {
  GolfInputError,
  applyGolfChanges,
  emptyGolfInputs,
  formatGolfClarification,
  formatGolfFollowUp,
  formatGolfQuestion,
  golfInputStatus,
  readSavedGolfRoutines,
} from "./lib/golf-week.mjs";
import {
  OPEN_STATUSES,
  addPlanRevision,
  cancelPlan,
  completeAwaitingDocument,
  createPlanDocument,
  createWeeklyPlanStore,
  deliveryErrorText,
  errorInSentence,
  hasFailedAcceptance,
  holdDraftForMorning,
  holdForRevision,
  isAsShown,
  isDeliveryRetryDue,
  isPlanDue,
  isRevisionHoldReportDue,
  markPlanDisplayed,
  newPlanId,
  noteForLaterChanges,
  recordDeliveryFailure,
  recordGolfAnswer,
  recordRevisionHoldReported,
  recordRevisionQuestion,
  releaseRevisionHold,
  reopenPlan,
  summarizeWeeklyPlans,
  usualCounts,
  versionEntry,
} from "./lib/weekly-plan-store.mjs";
import { applyWeeklyPlan, createWeeklyPlanTodoistGateway, describeError, putOffApply, readOpenTasksWithRetry } from "./lib/weekly-plan-apply.mjs";
import { exactWeek } from "./lib/weekly-plan-exact.mjs";
import { asksToCreate, canCreateAsShown, countedText, lastFailedChange, missingTasks, namesMissing, planDaysLeft, recoverablePlans, withFoundList } from "./lib/weekly-plan-recovery.mjs";
import { asksToReplan } from "./lib/weekly-plan-replan.mjs";
import {
  addReconciliation,
  applyReconciliation,
  changeableOperations,
  closeInterruptedReconciliations,
  closedTaskState,
  createReconciliationRecord,
  createReconciliationTodoistGateway,
  declineReconciliation,
  describeOpenReconciliation,
  finishUnchanged,
  formatReconciliationProposal,
  gymInTodoist,
  isReconcilable,
  namedOperations,
  openReconciliations,
  planReconciliation,
  reconciliationBase,
  withPlansOwn,
} from "./lib/weekly-plan-reconcile.mjs";
import { WEEKLY_PLAN_APPLY_JOB, WEEKLY_PLAN_PROPOSE_JOB, buildWeeklyPlanCronCommands, buildWeeklyPlanCronJobs, weeklyPlanJobStatus } from "./lib/weekly-plan-cron.mjs";
import { NO_JOBS, createGatewayCron, createJobLookup, createProjectOpenClawRunner } from "./lib/live-cron.mjs";
import { untoldFailures } from "./lib/failed-turns.mjs";
import { NO_ROUTINE_LOG, createRoutineLog } from "./lib/routine-log.mjs";
import { NO_OUTBOX, createOutbox, tendOutbox } from "./lib/outbox.mjs";
import { inQuietHours, waitsForMorning } from "./lib/quiet-hours.mjs";
import { localDateInTimeZone } from "./lib/routine-skips.mjs";
import { shortWeekday, weekDates } from "./lib/weekly-plan-dates.mjs";
import { foodLimits } from "./lib/food-limits.mjs";
import { memoriesOn, savedRecipeLanguage } from "./lib/memory.mjs";
import { DEFAULT_RECIPE_LANGUAGE, RecipeInputError, formatRecipeClarification, localizedMealName } from "./lib/recipes.mjs";
import { withOutcome } from "./lib/approval-log.mjs";
import { liveQuestions } from "./lib/open-questions.mjs";
import { reportCliError } from "./lib/redact.mjs";
import { YES_PROBLEMS, afterRefusal } from "./lib/shown-proposal.mjs";
import { readTextFromStdin } from "./lib/stdin.mjs";
import { userLanguage } from "./lib/user-language.mjs";
import { LANGUAGES, inLanguage, retell, retellIfOurs, t } from "./lib/wording.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const COMMANDS = ["propose", "answer", "revise", "keep", "accept", "cancel", "show", "status", "apply-due", "reconcile", "reconcile-apply", "install", "guide", "help"];
/** How long a chat command waits for a check that is applying the same plan. */
const CHAT_LOCK_WAIT_MS = 60_000;
export const WEEKLY_PLAN_GUIDE_PATH = "agents/personal/guides/weekly-plan.md";
const GOLF_TOPIC = /\b(golf\w*|rounds?|holes?|practi[cs]\w*|putt\w*|wedges?|range|competitions?|tee times?|lessons?)\b/i;

export function parseWeeklyPlanArgs(argv) {
  const [command = "help", ...rest] = argv;
  if (!COMMANDS.includes(command)) throw new Error(`Unknown weekly-plan command: ${command}`);
  const options = {};
  const valueFlags = {
    "--plan-id": "planId",
    "--expect-version": "expectVersion",
    "--version": "version",
    "--reply-text": "replyText",
    "--reason": "reason",
    "--proposal-id": "proposalId",
    "--input-json": "inputJson",
    "--changes-json": "changesJson",
    "--now": "now",
  };
  const booleanFlags = {
    "--send": "send",
    "--reply": "reply",
    "--reply-stdin": "replyStdin",
    "--input-json-stdin": "inputJsonStdin",
    "--changes-json-stdin": "changesJsonStdin",
    "--text": "text",
    "--json": "json",
    "--dry-run": "dryRun",
    "--jobs": "jobs",
  };

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (booleanFlags[arg]) {
      options[booleanFlags[arg]] = true;
      continue;
    }
    if (valueFlags[arg]) {
      const value = rest[index + 1];
      if (value === undefined) throw new Error(`${arg} requires a value.`);
      options[valueFlags[arg]] = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown weekly-plan option: ${arg}`);
  }

  for (const key of ["expectVersion", "version"]) {
    if (options[key] !== undefined) {
      const number = Number(options[key]);
      if (!Number.isInteger(number) || number < 1) throw new Error(`--${key === "version" ? "version" : "expect-version"} must be a positive integer.`);
      options[key] = number;
    }
  }
  if (options.send && options.reply) throw new Error("Use either --send or --reply, not both.");
  if (options.inputJson && options.inputJsonStdin) throw new Error("Use either --input-json or --input-json-stdin.");
  if (options.changesJson && options.changesJsonStdin) throw new Error("Use either --changes-json or --changes-json-stdin.");
  if (options.replyStdin) {
    if (!["accept", "cancel", "reconcile-apply"].includes(command)) throw new Error(`${command} takes no --reply-stdin.`);
    if (options.replyText !== undefined) throw new Error("Use either --reply-text or --reply-stdin.");
    if (options.reason !== undefined) throw new Error("Use either --reason or --reply-stdin.");
  }
  const replied = options.replyStdin || options.replyText !== undefined;
  if (command === "revise" && options.expectVersion === undefined) {
    throw new Error("revise requires --expect-version, the version the user was looking at.");
  }
  if (command === "accept" && (options.version === undefined || !replied)) {
    throw new Error("accept requires --version (the displayed version) and --reply-stdin or --reply-text (the user's exact reply).");
  }
  if (command === "keep" && options.version === undefined) {
    throw new Error("keep requires --version, the version the user was looking at.");
  }
  if (command === "reconcile-apply" && (options.proposalId === undefined || !replied)) {
    throw new Error("reconcile-apply requires --proposal-id (from reconcile) and --reply-stdin or --reply-text (the user's exact reply).");
  }
  if (command === "answer" && !options.inputJson && !options.inputJsonStdin) {
    throw new Error('answer requires --input-json or --input-json-stdin with {"golf": {"replyText": "...", ...}}.');
  }
  if (command === "guide" && rest.length > 0) throw new Error("guide does not accept options.");
  return { command, options };
}

export async function runWeeklyPlanCli(argv, overrides = {}) {
  const parsed = parseWeeklyPlanArgs(argv);
  const context = createContext(overrides);

  if (parsed.options.replyStdin) {
    const reply = readTextFromStdin(context.stdin, "--reply-stdin", "the user's exact reply");
    // For a cancel the words are only a note: without them the week is cancelled all the same.
    if (parsed.command === "cancel") parsed.options.reason = await reply.catch(() => undefined);
    else parsed.options.replyText = await reply;
  }

  const result = await withOutcome(context.questions, () => runCommand(parsed, context));
  noteQuestion(result, context);
  return result;
}

/** What an OK to a shown plan, or to a shown change of an applied one, is an answer to (open-questions.mjs). */
const planQuestion = (planId, version, { now }) => ({ key: `plan ${planId} v${version}`, does: "create", isOneOfMore: true, now: now(), action: "weekly-plan.create", proposal: `${planId}:v${version}` });
const changeQuestion = (planId, record, { now }) => ({ key: `change to ${planId}: ${record.digest}`, does: "change", now: now(), action: "weekly-plan.change", proposal: `${planId}:${record.id}` });
/** What the log of decisions calls the end of a plan or of a change to one (approval-log.mjs). Any other status changed nothing. */
const OUTCOMES = { applied: "done", applied_with_errors: "partly", failed: "failed" };
/** Whether a plan is shown for an OK, or says that not all of it could be created and an OK tries again. */
const asksAboutPlan = ({ status, version }) => ["pending", "failed", "applied_with_errors"].includes(status) && Boolean(version);

/** Notes what a result asks the user: whether a plan is right, whether to try again, or whether to make a change. */
function noteQuestion(result, context) {
  const { questions, store } = context;
  const { status, planId, version, proposalId } = result;
  if (asksAboutPlan(result)) questions.asked(planQuestion(planId, version, context));
  if (status === "proposed") questions.asked(changeQuestion(planId, store.readPlan(planId).reconciliations.find(({ id }) => id === proposalId), context));
}

async function runCommand(parsed, context) {
  switch (parsed.command) {
    case "help":
      return {
        commands: COMMANDS.filter((command) => command !== "help"),
        examples: [
          "npm run --silent weekly-plan -- status",
          "npm run --silent weekly-plan -- propose --send --input-json-stdin <<'JSON'\n{\"days\":{\"wednesday\":\"heavy\"}}\nJSON",
          "npm run --silent weekly-plan -- revise --expect-version 1 --changes-json-stdin <<'JSON'\n{\"golf\":{\"replyText\":\"18 holes Wednesday, focus putting\",\"addRounds\":[{\"day\":\"wednesday\",\"holes\":18}],\"focus\":[\"Putting\"]}}\nJSON",
          "npm run --silent weekly-plan -- revise --expect-version 1 --changes-json '{\"targets\":{\"gym\":3}}'",
          "npm run --silent weekly-plan -- accept --version 2 --reply-stdin <<'TEXT'\nOK\nTEXT",
          "npm run --silent weekly-plan -- cancel --reply-stdin <<'TEXT'\nSkip this week\nTEXT",
        ],
      };
    case "propose":
      return propose(parsed.options, context);
    case "answer":
      return answer(parsed.options, context);
    case "revise":
      return revise(parsed.options, context);
    case "keep":
      return keep(parsed.options, context);
    case "accept":
      return accept(parsed.options, context);
    case "cancel":
      return cancel(parsed.options, context);
    case "show":
      return show(parsed.options, context);
    case "status":
      return status(parsed.options, context);
    case "apply-due":
      return applyDue(parsed.options, context);
    case "reconcile":
      return reconcile(parsed.options, context);
    case "reconcile-apply":
      return reconcileApply(parsed.options, context);
    case "install":
      return install(parsed.options, context);
    case "guide":
      return guide(context);
    default:
      throw new Error(`Unknown weekly-plan command: ${parsed.command}`);
  }
}

function createContext({
  root = projectRoot,
  env = mergedEnv(projectPath(root, ".env")),
  stateDir,
  store,
  questions,
  loadPlanningConfig,
  schedules,
  todoistClient,
  sendMessage,
  runOpenClaw,
  memoryPath,
  now = () => new Date(),
  stdin = process.stdin,
  random,
  sleep,
  retryDelaysMs,
  lockWaitMs = CHAT_LOCK_WAIT_MS,
  nodePath = process.execPath,
  outbox = NO_OUTBOX,
  jobs = NO_JOBS,
  log = NO_ROUTINE_LOG,
} = {}) {
  const resolvedStateDir = stateDir ?? resolveOpenClawStateDir(env, root);
  const loadedSchedules = () => schedules ?? readJson(projectPath(root, "config/schedules.json"));
  let planningCache;
  let todoistCache;
  const openclawCommand = () => resolveOpenClawCommand(env);
  const execOpenClaw = runOpenClaw ?? ((args) => createProjectOpenClawRunner({ root, env, stateDir: resolvedStateDir })(args));

  const currentTime = () => {
    const value = now();
    return value instanceof Date ? value : new Date(value);
  };
  // Read-only: the golf week quotes a saved cue word and routine names, and the dishes leave out what a memory says to avoid.
  const memories = memoryPath ?? (env.ASSISTANT_MEMORY_PATH || (stateDir ? join(stateDir, "memory/preferences.json") : projectPath(root, ".openclaw/state/memory/preferences.json")));
  let language;
  const readersLanguage = () => (language ??= userLanguage({ stateDir: resolvedStateDir, memoryPath: memories }));

  const settings = () => {
    const weeklyPlan = loadedSchedules().weeklyPlan ?? {};
    return {
      timezone: loadedSchedules().timezone ?? WEEKLY_PLAN_TIMEZONE,
      reviewWindowHours: weeklyPlan.reviewWindowHours ?? DEFAULT_REVIEW_WINDOW_HOURS,
      roundMinutes: weeklyPlan.applyCheckEveryMinutes ?? DEFAULT_APPLY_CHECK_MINUTES,
      quietHours: loadedSchedules().quietHours,
    };
  };

  return {
    root,
    env,
    now: currentTime,
    stdin,
    random,
    sleep,
    retryDelaysMs,
    lockWaitMs,
    nodePath,
    settings,
    schedules: loadedSchedules,
    store: store ?? createWeeklyPlanStore({ stateDir: resolvedStateDir }),
    questions: questions ?? liveQuestions({ root, env, stateDir: resolvedStateDir }),
    memoryPath: memories,
    /** The one the user reads (user-language.mjs). */
    language: readersLanguage,
    /** What the user is about to read, worded in their language. What a plan keeps is made outside this, in English (wording.mjs). */
    forUser: (work) => inLanguage(readersLanguage(), work),
    /** The planning settings and recipes; for a week also what its dishes leave out (`food.limits`), which is never stored. */
    planning: (weekStart = null) => {
      planningCache ??= loadPlanningConfig
        ? loadPlanningConfig()
        : {
            config: readJson(projectPath(root, "config/weekly-plan.json")),
            food: readJson(projectPath(root, "config/food-planning.json")),
          };
      if (!weekStart) return planningCache;
      const today = localDateInTimeZone(currentTime(), settings().timezone);
      return { ...planningCache, food: { ...planningCache.food, limits: savedFoodLimits(memories, weekDates(weekStart).filter((day, index) => day >= today || index === 6)) } };
    },
    todoist: () => {
      todoistCache ??= todoistClient ?? createTodoistClient({ token: env.TODOIST_API_TOKEN });
      return todoistCache;
    },
    sendMessage:
      sendMessage ??
      (async (text) => {
        if (!env.TELEGRAM_USER_ID) throw new Error("TELEGRAM_USER_ID is not configured.");
        const stdout = await execOpenClaw([
          "message",
          "send",
          "--channel",
          "telegram",
          "--account",
          "main",
          "--target",
          String(env.TELEGRAM_USER_ID),
          "--message",
          text,
          "--json",
        ]);
        const parsed = parseJsonOutput(stdout);
        return { messageId: parsed?.messageId ?? parsed?.result?.messageId ?? parsed?.id ?? null };
      }),
    execOpenClaw,
    openclawCommand,
    outbox,
    jobs,
    log,
  };
}

// ---------------------------------------------------------------------------

async function propose(options, context) {
  const input = (await readJsonOption(options.inputJson, options.inputJsonStdin, context.stdin, "input")) ?? {};
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("The input must be a JSON object.");
  // Golf answers come only from the user in chat. The scheduled proposal has
  // no user words, so a golf object there is ignored and the plan uses its
  // labelled defaults. For the same reason it cannot add dishes or groceries:
  // those would be top-ups nobody chose.
  const { golf: golfAnswer, ...planInput } = input;
  if (options.send) planInput.food = withoutAdditions(planInput.food);
  const now = context.now();
  const { timezone } = context.settings();
  const today = localDateInTimeZone(now, timezone);
  const weekStart = planInput.weekStart ?? nextWeekStart(now, timezone);
  const thisMonday = mondayOf(today);
  if (typeof weekStart !== "string" || weekStart < thisMonday) {
    throw new Error(`weekStart must be a Monday from ${thisMonday} onward.`);
  }

  const store = context.store;
  const { plans, issues } = store.listPlansWithIssues();
  // A plan file for that week that can't be read may be shown or applied
  // already; a second plan beside it could double the week's tasks.
  const unreadable = issues.filter((issue) => issue.file.startsWith(`wp-${isoWeekId(weekStart)}-`));
  if (unreadable.length > 0) {
    throw new Error(
      `The stored weekly plan for ${formatWeekLabel(weekStart)} can't be read (${unreadable.map((issue) => issue.file).join(", ")}), so I won't start a second plan for that week. Nothing was created.`,
    );
  }
  const active = plans.filter((plan) => plan.weekStart === weekStart && plan.status !== "cancelled").at(-1);
  if (active) {
    // Stored before golf answers became optional: build it now, with defaults
    // for whatever is still unanswered, and show it.
    if (active.status === "awaiting_input" && (options.send || options.reply)) {
      return completeAwaiting(active.planId, options.reply && golfAnswer ? { golf: golfAnswer } : {}, options, context);
    }
    // One that couldn't be created is shown again too, before anything is.
    const isFailed = active.status === "failed";
    const saysMore = Boolean(options.reply) && Object.keys(input).some((key) => key !== "weekStart");
    if ((active.status === "draft" || (isFailed && !saysMore)) && (options.send || options.reply)) {
      return display(active.planId, options, context);
    }
    return {
      status: "exists",
      planId: active.planId,
      planStatus: active.status,
      version: active.currentVersion,
      reviewDeadline: active.reviewDeadline,
      sent: false,
      telegramText: null,
      message: isFailed
        ? `The weekly plan for ${formatWeekLabel(weekStart)} (v${active.currentVersion}) couldn't be created and is still open. Nothing was stored: what the user asks for goes into that plan with revise --expect-version ${active.currentVersion}, which shows it again before anything is created.`
        : `A weekly plan for ${formatWeekLabel(weekStart)} already exists (${active.status}, v${active.currentVersion}).`,
    };
  }

  const { config, food } = context.planning(weekStart);
  let existingTasks = planInput.existingTasks;
  let existingUnchecked = false;
  if (existingTasks === undefined) {
    const read = await readTodoistTasks(context);
    existingTasks = read.tasks ?? [];
    existingUnchecked = Boolean(read.error);
  }

  let inputs;
  try {
    inputs = buildInitialPlanInputs(
      { ...planInput, existingTasks },
      {
        config,
        food,
        weekStart,
        usual: usualCounts(plans),
        lastPlanned: dishesPlannedBefore(plans, weekStart),
        language: recipeLanguageOf(context.memoryPath, weekStart),
        asked: Boolean(options.reply),
      },
    );
  } catch (error) {
    if (error instanceof RecipeInputError) return recipeClarification(null, error, context);
    throw error;
  }
  // Not silently "no tasks".
  if (existingUnchecked) countTodoistTasks(inputs, null);

  if (config.golf?.enabled) {
    // The plan asks its own optional golf questions; a golf question the
    // scheduled job added would repeat them.
    if (inputs.question && GOLF_TOPIC.test(inputs.question)) inputs.question = null;
    // Saved golf routines shape the wording only of a plan built in chat,
    // never of the scheduled one.
    const routines = options.reply ? readSavedGolfRoutines(context.memoryPath, { day: weekStart }) : { saved: null, normalWeek: null };
    inputs.golf = { ...emptyGolfInputs(config), saved: routines.saved };
    if (options.reply && golfAnswer) {
      const result = applyGolfChanges(inputs.golf, golfAnswer, {
        weekStart,
        today,
        previousWeek: previousGolfWeek(plans, weekStart),
        normalWeekText: routines.normalWeek,
        unreadable: routines.unreadable,
        daysOff: Object.keys(inputs.days).filter((date) => inputs.days[date].load === "unavailable"),
      });
      if (result.problems.length > 0) return clarification(null, result.problems, context);
      inputs.golf = result.golf;
    }
  }

  const plan = buildWeeklyPlan(inputs, { config, food, today });
  await resolveConfiguredTarget(plan, config, context);
  const planId = newPlanId(weekStart, context.random);
  const document = createPlanDocument({ planId, inputs, plan, now, source: options.reply ? "chat" : "scheduled", timezone });

  if (!options.send && !options.reply) {
    return {
      status: "preview",
      planId: null,
      version: 1,
      sent: false,
      telegramText: context.forUser(() =>
        formatPlanMessage(document, {
          version: 1,
          deadline: computeReviewDeadline(now.toISOString(), reviewOptions(context)),
          timezone,
          today,
        }),
      ),
      message: "Preview only. Nothing was stored, so nothing will apply.",
    };
  }

  await supersedeEarlierWeeks(store, weekStart, context);
  // Written as a draft before anything is shown, so a failed send never leaves
  // a displayed plan without a stored record, and a draft never applies.
  store.writePlan(document);
  return display(planId, options, context);
}

async function answer(options, context) {
  const payload = await readJsonOption(options.inputJson, options.inputJsonStdin, context.stdin, "input");
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error('answer needs {"golf": {...}} as JSON.');
  for (const key of Object.keys(payload)) {
    if (!["golf", "changes"].includes(key)) throw new Error(`Unknown field in the answer: ${key}. Allowed: golf, changes.`);
  }
  if (!payload.golf) throw new Error('answer needs a "golf" object with the user\'s exact words as replyText.');
  const planId = resolveOpenPlanId(options.planId, context.store, ["awaiting_input"]);
  return completeAwaiting(planId, payload, { reply: true }, context);
}

/**
 * Builds the plan of a week stored before golf answers became optional
 * (`awaiting_input`): the answers it has, plus the user's words in
 * `payload.golf` when there are any, with labelled defaults for the rest. Golf
 * values not found in the user's words are refused and nothing is stored.
 * Todoist is read again, nothing is planned on days that have passed, and the
 * plan is shown (the chat reply, or sent with --send), which is when its
 * 12-hour window starts.
 */
async function completeAwaiting(planId, payload, options, context) {
  const { timezone } = context.settings();
  const store = context.store;
  const chat = !options.send;
  const refused = await store.withPlanLock(planId, async () => {
    let document = store.readPlan(planId);
    const { config, food } = context.planning(document.weekStart);
    const week = formatWeekLabel(document.weekStart);
    if (document.status !== "awaiting_input") {
      throw new Error(
        ["draft", "pending"].includes(document.status)
          ? `The plan for ${week} is already built (v${document.currentVersion}); change it with revise.`
          : `The weekly plan for ${week} is ${document.status}.`,
      );
    }
    const now = context.now();
    const today = localDateInTimeZone(now, timezone);
    const routines = chat ? readSavedGolfRoutines(context.memoryPath, { day: document.weekStart }) : { saved: null, normalWeek: null };
    const golfContext = { today, previousWeek: previousGolfWeek(store.listPlans(), document.weekStart), normalWeekText: routines.normalWeek, unreadable: routines.unreadable };
    let golf = document.awaiting.golf;
    if (payload.golf) {
      const result = applyGolfChanges(golf, payload.golf, { ...golfContext, weekStart: document.weekStart });
      if (result.problems.length > 0) return clarification(planId, result.problems, context);
      golf = result.golf;
      document = recordGolfAnswer(document, {
        golf,
        replyText: payload.golf.replyText,
        fields: Object.keys(payload.golf).filter((key) => key !== "replyText"),
        now,
      });
    }

    // The stored context, today's Todoist tasks and the answers so far.
    const base = structuredClone(document.awaiting.baseInputs);
    // Stored before the scheduled run lost its food additions, or before recipes had a language.
    if (document.awaiting.source === "scheduled") base.food = { ...base.food, addedMeals: [], customMeals: [], extraShopping: [], portions: {} };
    base.food.language ??= recipeLanguageOf(context.memoryPath, document.weekStart) ?? food.weeklyMealPlan?.defaultLanguage ?? DEFAULT_RECIPE_LANGUAGE;
    countTodoistTasks(base, (await readTodoistTasks(context)).tasks);
    let inputs = { ...base, golf: { ...golf, saved: routines.saved } };
    let plan = buildWeeklyPlan(inputs, { config, food, today });
    if (payload.changes) {
      try {
        ({ inputs } = applyWeeklyPlanChanges(inputs, plan, payload.changes, { config, food, golfContext, usual: usualCounts(store.listPlans()), now }));
      } catch (error) {
        if (error instanceof GolfInputError) return clarification(planId, error.problems, context);
        if (error instanceof RecipeInputError) return recipeClarification(planId, error, context);
        throw error;
      }
      plan = buildWeeklyPlan(inputs, { config, food, today });
    }
    await resolveConfiguredTarget(plan, config, context);
    store.writePlan(completeAwaitingDocument(document, { inputs, plan, now }));
    return null;
  });
  if (refused) return refused;
  return display(planId, chat ? { reply: true } : { send: true }, context);
}

/** Open Todoist tasks for planning, `{ tasks, error }`; a missing client counts as unreadable. */
async function readTodoistTasks(context) {
  try {
    return await readOpenTasksWithRetry(createWeeklyPlanTodoistGateway(context.todoist()), {
      ...(context.sleep ? { sleep: context.sleep } : {}),
      ...(context.retryDelaysMs ? { retryDelaysMs: context.retryDelaysMs } : {}),
    });
  } catch (error) {
    return { tasks: null, error };
  }
}

/** A recipe the user supplied is missing something: ask for exactly that, and store nothing. */
function recipeClarification(planId, error, { forUser }) {
  return {
    status: "clarify",
    planId,
    changed: false,
    problems: error.problems,
    telegramText: forUser(() => formatRecipeClarification(error)),
    message:
      "Nothing was stored. Ask the user telegramText. Never fill in an amount, unit or step the user's recipe does not give; one of the catalog recipes can be used instead if they prefer.",
  };
}

/** The scheduled run's food input without dishes, groceries or portions chosen on the user's behalf. */
function withoutAdditions(food) {
  if (!food || typeof food !== "object" || Array.isArray(food)) return food;
  const { addMeals, customMeals, addShopping, portions, ...rest } = food;
  return rest;
}

/** The saved language of recipes that counts in the plan's week, or null. */
function recipeLanguageOf(memoryPath, weekStart) {
  try {
    return savedRecipeLanguage(memoryPath, { day: weekStart });
  } catch {
    // The plan says that the memories couldn't be read (savedFoodLimits).
    return null;
  }
}

/**
 * What the user's memories mean for the dishes of a week: all that count on any
 * of its days, since a dish made on Sunday is eaten all week. For this alone
 * the planner goes through sensitive ones too, and all that comes of those is
 * which dishes don't fit (food-limits.mjs).
 */
function savedFoodLimits(memoryPath, days) {
  try {
    return foodLimits([...new Map(days.flatMap((day) => memoriesOn(memoryPath, day)).map((entry) => [entry.id, entry])).values()]);
  } catch {
    // Then the plan says that it couldn't check.
    return foodLimits(null);
  }
}

function clarification(planId, problems, { forUser }) {
  return {
    status: "clarify",
    planId,
    changed: false,
    problems: problems.map((problem) => problem.reason),
    telegramText: forUser(() => retell(formatGolfClarification(problems))),
    message:
      "Nothing was stored. Use only what the user said: leave out values they did not give and run the command again, or ask them telegramText.",
  };
}

/** The plans of earlier weeks that the user has seen and not cancelled, oldest first, each with the version that counts. */
function shownBefore(plans, weekStart) {
  const shown = new Set(["pending", "applying", "applied", "applied_with_errors", "failed"]);
  return plans
    .filter((plan) => plan.weekStart < weekStart && shown.has(plan.status))
    .map((plan) => {
      const version = plan.apply?.version ?? plan.displayedVersion ?? plan.currentVersion;
      return { plan, entry: plan.versions.find((entry) => entry.version === version) };
    });
}

/** The most recent earlier week whose golf answers were shown in a plan: "same as last week". */
function previousGolfWeek(plans, weekStart) {
  const last = shownBefore(plans, weekStart).findLast(({ entry }) => entry?.inputs?.golf);
  return last ? { weekStart: last.plan.weekStart, golf: last.entry.inputs.golf } : null;
}

/** The day each dish was last planned before this week, `{ mealId: date }`, with the changes made after a plan's tasks were created. */
function dishesPlannedBefore(plans, weekStart) {
  const last = {};
  for (const { plan, entry } of shownBefore(plans, weekStart)) {
    // A change stored before plans were kept with it can't tell.
    const { food } = (isReconcilable(plan) && reconciliationBase(plan).plan) || entry?.plan || {};
    for (const { mealId, date } of food?.prep ?? []) last[mealId] = date;
  }
  return last;
}

/**
 * Earlier weeks that can no longer go anywhere are closed when a new week's
 * plan starts: a week still waiting for golf answers (stored before they became
 * optional), and, once their week is over, a draft that was never shown or a
 * plan that waited for an OK that never came. None of them ever applied.
 */
async function supersedeEarlierWeeks(store, weekStart, context) {
  const today = localDateInTimeZone(context.now(), context.settings().timezone);
  const reasonFor = (plan) => {
    if (plan.status === "awaiting_input") return "No golf answers before the next week's plan.";
    if (plan.weekEnd >= today) return null;
    if (plan.status === "draft") return "Never shown before its week ended.";
    if (plan.status === "pending" && plan.applyHold?.version === plan.currentVersion) return "No OK before its week ended.";
    if (plan.status === "pending" && plan.revisionHold) return "The change asked for wasn't finished before its week ended.";
    return null;
  };
  for (const plan of store.listPlans()) {
    if (plan.weekStart >= weekStart || !reasonFor(plan)) continue;
    try {
      await store.mutatePlan(plan.planId, async (current) => {
        const reason = reasonFor(current);
        return reason ? cancelPlan(current, { now: context.now(), reason }) : null;
      });
    } catch (error) {
      if (error.code !== "PLAN_LOCKED") throw error;
    }
  }
}

/**
 * Shows the current version: sends it (--send) or hands it back for the chat
 * reply (--reply). Only a send that reached Telegram, or the reply itself,
 * makes it pending and starts its review window. A failed send leaves the
 * draft unshown and records it, so the apply check sends it again later. At
 * night nothing is sent: the draft waits, and has its whole window from the
 * morning. A plan that couldn't be created is opened again for it (`reopen`).
 */
async function display(planId, options, context) {
  const { timezone, reviewWindowHours, roundMinutes, quietHours } = context.settings();
  return context.store.withPlanLock(planId, async () => {
    let document = context.store.readPlan(planId);
    if (document.status === "failed" || document.revisionHold?.reopened) document = await reopen(document, options, context);
    const version = document.currentVersion;
    const now = context.now();
    if (options.send && (await waitsForMorning(now, { quietHours, timezone, cronOf: () => context.jobs.cronOf(WEEKLY_PLAN_PROPOSE_JOB) }))) {
      context.store.writePlan(holdDraftForMorning(document, { now }));
      return {
        status: "draft",
        planId,
        version,
        reviewDeadline: null,
        sent: false,
        telegramText: null,
        message: "It is night for the user, so the plan is stored, and the first check in the morning sends it; its review window starts then. Return NO_REPLY.",
      };
    }
    const displayedAt = now.toISOString();
    const deadline = computeReviewDeadline(displayedAt, { hours: reviewWindowHours, roundMinutes });
    const text = context.forUser(() =>
      formatPlanMessage(document, {
        version,
        deadline,
        changeSummary: versionEntry(document, version).changeSummary,
        timezone,
        today: localDateInTimeZone(now, timezone),
      }),
    );

    let messageId = null;
    if (options.send) {
      try {
        ({ messageId } = await context.sendMessage(text));
      } catch (error) {
        if (document.status === "draft") context.store.writePlan(recordDeliveryFailure(document, { error: error.message, now }));
        const failure = new Error(
          `Could not send the weekly plan to Telegram: ${errorInSentence(error.message)}. It stays a draft and will not apply until it has been shown; the apply check sends it again.`,
        );
        failure.planId = planId;
        failure.deliveryFailed = true;
        throw failure;
      }
    }

    document = markPlanDisplayed(document, {
      version,
      displayedAt,
      channel: options.send ? "telegram-send" : "chat-reply",
      messageId,
      reviewWindowHours,
      roundMinutes,
    });
    context.store.writePlan(document);
    return {
      status: "pending",
      planId,
      version,
      reviewDeadline: document.reviewDeadline,
      reviewDeadlineLocal: formatLocalDateTime(document.reviewDeadline, timezone),
      sent: Boolean(options.send),
      telegramText: options.send ? null : text,
      message: options.send
        ? "Sent to Telegram. Return NO_REPLY."
        : "Reply to the user with telegramText exactly.",
    };
  }, { waitMs: options.reply ? context.lockWaitMs : 0 });
}

/**
 * A plan that couldn't be created, ready to be shown again: the version the
 * user saw while that still is the plan for the days left, else a new one.
 * Nothing is created before they have seen it.
 */
async function reopen(document, { tasks }, context) {
  const now = context.now();
  const again = await planAgain(document, tasks ?? (await readTodoistTasks(context)).tasks, context);
  const open = document.status === "failed" ? reopenPlan(document, { now }) : releaseRevisionHold(document, { now, outcome: "kept" });
  // One planned without Todoist's tasks says so, which no longer holds.
  if (again.asShown && !versionEntry(document, document.currentVersion).inputs.existingUnchecked) return open;
  return addPlanRevision(open, { expectedVersion: open.currentVersion, inputs: again.inputs, plan: again.plan, changeSummary: again.changes, now });
}

/** The plan for the days left (planDaysLeft), and whether it is exactly what the user saw (`asShown`). */
async function planAgain(document, tasks, context) {
  const { config, food } = context.planning(document.weekStart);
  const today = localDateInTimeZone(context.now(), context.settings().timezone);
  const plan = async (options) => {
    const again = planDaysLeft(document, { tasks, today, config, food, ...options });
    await resolveConfiguredTarget(again.plan, config, context);
    return again;
  };
  const same = await plan({ own: true });
  if (isAsShown(document, document.currentVersion) && digestPlan(same.plan) === document.displayedDigest) return { ...same, asShown: true };
  // When the plan is another one, a task of the old one that did get through is there to plan around.
  const other = await plan();
  return { ...other, changes: other.changes.length > 0 ? other.changes : [t`Planned again since you saw it`], asShown: false };
}

/**
 * A change to the shown plan. It is recorded on the plan first and on its own
 * (`revisionHold`), before anything that can take time or fail, so the version
 * the user asked to change cannot apply on its own while the change is worked
 * out, asked about, or stopped by an error, a crash or a restart; the apply
 * check reads that from the plan file, not from the conversation.
 *
 * Then everything the user's words make clear is applied. A value they don't
 * support, an incomplete recipe, or a question of the agent's own (`ask`)
 * becomes the one question to ask; what was clear waits on the plan with it,
 * so the answer completes the change without the user repeating it. A
 * complete change is shown as a new version: that restarts the 12-hour window
 * and ends the hold. A change that alters nothing ends it too and keeps the
 * deadline. A plan that was applied first is reported as such, never revised.
 * One that couldn't be created is opened again for the change, for the days
 * that are left, and is shown whatever comes of it.
 */
async function revise(options, context) {
  const raw = await readJsonOption(options.changesJson, options.changesJsonStdin, context.stdin, "changes");
  if (!raw) throw new Error("revise needs --changes-json or --changes-json-stdin.");
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("The changes must be a JSON object.");
  const { ask, ...changes } = raw;
  const asked = ask === undefined ? null : requireQuestion(ask);
  const store = context.store;
  const planId = resolveRevisablePlanId(options.planId, context);
  const { timezone, reviewWindowHours, roundMinutes } = context.settings();
  const lock = { waitMs: context.lockWaitMs };

  const held = await store.mutatePlan(
    planId,
    async (current) => {
      const isOpen = current.status === "pending" || (current.status === "failed" && current.weekEnd >= localDateInTimeZone(context.now(), timezone));
      if (!isOpen || current.revisionHold) return null;
      // A plan that can never be changed has no change to wait for.
      assertRevisable(versionEntry(current, current.currentVersion).inputs);
      return holdForRevision(current, { now: context.now(), fromVersion: options.expectVersion });
    },
    lock,
  );
  if (!["draft", "pending"].includes(held.status)) return notRevisable(held, timezone);

  let outcome = null;
  const document = await store.mutatePlan(
    planId,
    async (current) => {
      if (!["draft", "pending"].includes(current.status)) {
        outcome = { closed: true };
        return null;
      }
      if (options.expectVersion !== current.currentVersion) {
        throw new Error(
          `The user was looking at v${options.expectVersion}, but the current version is v${current.currentVersion}. Show the current version first.`,
        );
      }
      const { config, food } = context.planning(current.weekStart);
      const entry = versionEntry(current, current.currentVersion);
      const hold = current.revisionHold ?? null;
      const now = context.now();
      const today = localDateInTimeZone(now, timezone);
      // A golf reply in chat may word the golf tasks with the user's saved
      // routines (read only) when it replaces the defaults, and is read
      // together with the question it answers.
      const routines = changes.golf ? readSavedGolfRoutines(context.memoryPath, { day: current.weekStart }) : null;
      const golfContext = routines
        ? {
            today,
            previousWeek: previousGolfWeek(store.listPlans(), current.weekStart),
            normalWeekText: routines.normalWeek,
            unreadable: routines.unreadable,
            saved: routines.saved,
            question: hold?.question ?? null,
          }
        : { today };
      // What an earlier message of this change already made clear, else the shown version.
      let previousInputs = hold?.pendingInputs ?? entry.inputs;
      let previousPlan = entry.plan;
      const checked = [];
      if (hold?.reopened && !hold.pendingInputs) {
        const again = await planAgain(current, (await readTodoistTasks(context)).tasks, context);
        previousInputs = again.inputs;
        previousPlan = again.plan;
        checked.push(...again.changes.filter(() => !again.asShown));
      } else if (previousInputs.existingUnchecked) {
        // A plan made while Todoist could not be read counts its tasks now if it can.
        const read = await readTodoistTasks(context);
        if (!read.error) {
          previousInputs = countTodoistTasks(structuredClone(previousInputs), read.tasks);
          const found = previousInputs.existing.length;
          checked.push(found > 0 ? countedText(found) : t`Todoist checked: nothing to count`);
        }
      }
      if (hold?.pendingInputs) previousPlan = buildWeeklyPlan(previousInputs, { config, food, today });
      const applied = applyClearWeeklyPlanChanges(previousInputs, previousPlan, changes, { config, food, golfContext, usual: usualCounts(store.listPlans()), now });
      const understood = [...(hold?.understood ?? []), ...applied.summary, ...checked];
      const question =
        asked ?? (applied.recipe ? formatRecipeClarification(applied.recipe) : applied.refused.length > 0 ? formatGolfClarification(applied.refused) : null);
      if (question) {
        outcome = { question, understood, problems: [...applied.refused.map((problem) => problem.reason), ...(applied.recipe?.problems ?? [])] };
        // A draft never applies on its own, so nothing about it is held or stored.
        if (current.status !== "pending") return null;
        const clear = applied.summary.length > 0 || checked.length > 0;
        return recordRevisionQuestion(current, { question, understood, pendingInputs: clear ? applied.inputs : hold?.pendingInputs ?? null, now });
      }
      const plan = buildWeeklyPlan(applied.inputs, { config, food, today });
      await resolveConfiguredTarget(plan, config, context);
      const isSame = digestPlan(plan) === entry.digest && isAsShown(current, current.currentVersion);
      if (isSame && !hold?.reopened) {
        outcome = { unchanged: true, noted: understood, once: () => (changes.usual?.daysOff ? daysOffOnceLine(applied.inputs) : []) };
        if (understood.length === 0) return hold ? releaseRevisionHold(current, { now, outcome: "no-change" }) : null;
        return releaseRevisionHold(noteForLaterChanges(current, { inputs: applied.inputs, changeSummary: understood, now }), { now, outcome: "no-change" });
      }
      outcome = { changed: !isSame, understood };
      const revised = isSame
        ? noteForLaterChanges(current, { inputs: applied.inputs, changeSummary: understood, now })
        : addPlanRevision(current, {
            expectedVersion: options.expectVersion,
            inputs: applied.inputs,
            plan,
            changeSummary: understood,
            note: applied.note,
            now,
          });
      // The revised plan is the chat reply, so it is displayed now and its
      // review window starts over; that ends the hold.
      return markPlanDisplayed(releaseRevisionHold(revised, { now, outcome: "revised" }), {
        version: revised.currentVersion,
        displayedAt: now,
        channel: "chat-reply",
        reviewWindowHours,
        roundMinutes,
      });
    },
    lock,
  );

  const version = document.currentVersion;
  if (outcome.closed) return notRevisable(document, timezone);
  if (outcome.question) {
    const stored = document.status === "pending";
    return {
      status: "clarify",
      planId,
      version,
      changed: false,
      held: stored,
      understood: outcome.understood,
      problems: outcome.problems,
      telegramText: context.forUser(() => (stored ? formatRevisionQuestion({ question: outcome.question, understood: outcome.understood }) : retellIfOurs(outcome.question))),
      message: stored
        ? `The change isn't finished, so v${version} is on hold: it won't apply on its own until the change is shown, kept or cancelled. What the user's words made clear is kept (understood); values they didn't give were left out (problems). Ask the user telegramText. When they answer, run revise --expect-version ${version} with only what the answer says; the kept part is added. If they want the plan as it was, run keep --version ${version}. If the question is only there because you added something the user didn't say, run revise --expect-version ${version} --changes-json '{}' to show the change without it.`
        : "Nothing was stored. Use only what the user said: leave out values they did not give and run the command again, or ask them telegramText.",
    };
  }
  if (outcome.unchanged) {
    const next = () => {
      if (document.applyHold?.version === version) return [t`It's waiting for your OK before anything is created.`];
      return document.reviewDeadline ? [t`I'll create the tasks at ${formatLocalDateTime(applyTime(document, context), timezone)} unless you change or cancel it.`] : [];
    };
    return {
      status: document.status,
      planId,
      version,
      changed: false,
      reviewDeadline: document.reviewDeadline,
      telegramText: context.forUser(() => {
        const noted = outcome.noted.map(retell).join(" · ");
        const same = noted ? t`That doesn't change the plan (still v${version}), but it's noted: ${noted}.` : t`That doesn't change the plan (still v${version}).`;
        return [same, ...outcome.once(), ...next()].join(" ");
      }),
    };
  }
  return {
    status: document.status,
    planId,
    version,
    changed: outcome.changed,
    reviewDeadline: document.reviewDeadline,
    reviewDeadlineLocal: formatLocalDateTime(document.reviewDeadline, timezone),
    telegramText: context.forUser(() =>
      formatPlanMessage(document, {
        version,
        deadline: document.reviewDeadline,
        changeSummary: outcome.understood,
        timezone,
        today: localDateInTimeZone(context.now(), timezone),
      }),
    ),
  };
}

/**
 * The user keeps the shown version as it is (`Keep the plan`, `Forget the
 * change`): the change they asked for is dropped, and the plan applies at its
 * deadline, or at the next check if that has passed. One that couldn't be
 * created before is shown again instead.
 */
async function keep(options, context) {
  const planId = resolveOpenPlanId(options.planId, context.store, ["pending"]);
  const { timezone } = context.settings();
  let dropped = false;
  const document = await context.store.mutatePlan(
    planId,
    async (current) => {
      if (current.status !== "pending") throw new Error(`The weekly plan for ${formatWeekLabel(current.weekStart)} is ${current.status}.`);
      if (options.version !== current.currentVersion || current.displayedVersion !== current.currentVersion) {
        throw new Error(`The user was looking at v${options.version}, but the shown version is v${current.displayedVersion ?? "none"}. Show the current version first.`);
      }
      if (!current.revisionHold) return null;
      dropped = true;
      return current.revisionHold.reopened ? null : releaseRevisionHold(current, { now: context.now(), outcome: "kept" });
    },
    { waitMs: context.lockWaitMs },
  );
  if (document.revisionHold?.reopened) return { ...(await display(planId, { reply: true }, context)), kept: dropped };
  const version = document.currentVersion;
  const count = versionEntry(document, version).plan.operations.length;
  const next = () => {
    const when = formatLocalDateTime(applyTime(document, context), timezone);
    if (document.applyHold?.version === version) return t`It's waiting for your OK before anything is created.`;
    if (count === 0) return t`There's nothing to add to Todoist; I'll close it at ${when}.`;
    return count === 1 ? t`I'll create its ${count} Todoist task at ${when} unless you change or cancel it.` : t`I'll create its ${count} Todoist tasks at ${when} unless you change or cancel it.`;
  };
  return {
    status: document.status,
    planId,
    version,
    kept: dropped,
    reviewDeadline: document.reviewDeadline,
    telegramText: context.forUser(() => `${dropped ? t`OK, I've dropped that change and kept the plan as shown (v${version}).` : t`Nothing was waiting to change, so the plan stays as shown (v${version}).`} ${next()}`),
  };
}

/** When a pending plan's tasks are created: its deadline, or the next check once that has passed. */
function applyTime(document, context) {
  const now = context.now().getTime();
  if (Date.parse(document.reviewDeadline) > now) return document.reviewDeadline;
  const step = context.settings().roundMinutes * 60_000;
  return new Date(Math.ceil((now + 1) / step) * step).toISOString();
}

/**
 * The change came after the plan stopped being open: it is being applied, was
 * applied, or was cancelled. Nothing is rolled back or pretended away.
 */
function notRevisable(document, timezone) {
  const week = formatWeekLabel(document.weekStart);
  const base = { status: document.status, planId: document.planId, version: document.currentVersion, changed: false, telegramText: null };
  if (document.status === "applying") {
    return { ...base, message: `The plan for ${week} is being applied right now, before this change could be made. Tell the user, check status in a minute, then follow the guide's "After A Plan Was Applied" section.` };
  }
  if (document.status === "cancelled") {
    return { ...base, message: `The plan for ${week} was cancelled, so there is nothing to change. Ask whether they want a new plan for that week.` };
  }
  if (document.status === "failed") {
    return { ...base, message: `The plan for ${week} couldn't be created, and that week is over, so there is nothing to change.` };
  }
  const counts = document.apply ? countCreated(document) : null;
  return {
    ...base,
    appliedAt: document.apply?.finishedAt ?? null,
    appliedVersion: document.apply?.version ?? null,
    message: `v${document.apply?.version ?? document.currentVersion} of the plan for ${week} was applied at ${formatLocalDateTime(document.apply?.finishedAt ?? document.updatedAt, timezone)}${counts === null ? "" : ` (${counts} task${counts === 1 ? "" : "s"} created)`} before this change could be made, so revise can't change it and nothing was undone. Say so plainly, then follow the guide's "After A Plan Was Applied" section.`,
  };
}

function countCreated(document) {
  return Object.values(document.apply?.outcomes ?? {}).filter((outcome) => outcome.status === "created").length;
}

function requireQuestion(value) {
  if (typeof value !== "string" || value.trim() === "") throw new Error("ask must be the one question to ask the user, as text.");
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length > 300) throw new Error("ask must be at most 300 characters.");
  return text;
}

async function accept(options, context) {
  const planId = resolveAcceptedPlanId(options, context);
  const shown = context.store.readPlan(planId);
  const question = { ...planQuestion(planId, shown.currentVersion, context), askedAt: shown.apply?.finishedAt ?? shown.displayedAt };
  const yes = readYes(options.replyText, YES_TO.create);
  // Once an OK couldn't be carried out, "try again" is one too, and can be for nothing else.
  const isYes = yes !== null || asksToCreate(options.replyText);
  const problem = yes && context.questions.problemWith({ ...question, yes });
  if (problem) {
    context.questions.uncounted?.(question, problem);
    const isSeen = problem !== "unseen";
    if (isSeen) context.questions.asked(question);
    return {
      status: "not_accepted",
      planId,
      applied: false,
      telegramText: null,
      message: `${YES_PROBLEMS[problem]}Nothing was created. ${isSeen ? `Ask in one short sentence whether to create the plan for ${formatWeekLabel(shown.weekStart)} as it was shown, and` : "Send them the plan as it is now, wait for their OK to it, and"} run accept again with their answer.`,
    };
  }
  if (["failed", "applied", "applied_with_errors"].includes(shown.status)) return createMissing(shown, options, context);
  if (shown.status === "pending" && !shown.revisionHold && isPlainNo(options.replyText, "create")) {
    // Turned down and left open, it would still be created when its window ends.
    const held = await revise({ planId, expectVersion: shown.currentVersion, changesJson: JSON.stringify({ ask: t`What should I change?` }) }, context);
    context.questions.refused(question);
    return {
      ...held,
      status: "not_accepted",
      applied: false,
      message: `The user said no to the plan for ${formatWeekLabel(shown.weekStart)}, so it is on hold: nothing is created until they change it, keep it or skip the week. Reply with telegramText.`,
    };
  }
  // "Create the tasks" could be about this week's missing ones as well as the plan that waits. "OK" is about what they saw last.
  const today = localDateInTimeZone(question.now, context.settings().timezone);
  const isAboutEither = !options.planId && yes?.named && recoverablePlans(context.store.listPlans(), today).length > 0;
  if (hasFailedAcceptance(shown) ? !isYes : !yes || isAboutEither) {
    return {
      status: "not_accepted",
      planId,
      applied: false,
      telegramText: null,
      message: isAboutEither
        ? "Nothing was created: the reply could be about the plan that waits, or about tasks of this week that couldn't be created. Ask which they mean, then run accept again with that plan's --plan-id."
        : "The reply is not an explicit acceptance. Treat it as a change or ask one short question; nothing was created.",
    };
  }
  return applyNow(planId, { trigger: "accepted", expectedVersion: options.version }, context);
}

async function applyNow(planId, { trigger, expectedVersion }, context) {
  context.questions.agreed(planQuestion(planId, expectedVersion, context));
  const result = await applyWeeklyPlan({
    store: context.store,
    planId,
    trigger,
    expectedVersion,
    todoist: createWeeklyPlanTodoistGateway(context.todoist()),
    now: context.now,
    ...(context.sleep ? { sleep: context.sleep } : {}),
    ...(context.retryDelaysMs ? { retryDelaysMs: context.retryDelaysMs } : {}),
    timezone: context.settings().timezone,
    lockWaitMs: context.lockWaitMs,
    language: context.language(),
  });
  context.questions.finished?.(OUTCOMES[result.document.status] ?? "not_done");
  if (result.reason === "change-open") {
    const hold = result.document.revisionHold;
    return {
      status: "not_accepted",
      planId,
      applied: false,
      telegramText: null,
      message: `The user asked to change v${result.document.currentVersion} at ${formatLocalDateTime(hold.requestedAt, context.settings().timezone)} and that change isn't finished, so this reply is not taken as acceptance${hold.question ? `: it most likely answers your question (${hold.question.replace(/\s+/g, " ")}), so finish the change with revise` : ""}. Nothing was created. If they clearly want the plan as shown without their change, run keep --version ${result.document.currentVersion}; after that an OK applies it.`,
    };
  }
  return {
    status: result.document.status,
    planId,
    applied: result.applied,
    reason: result.reason,
    telegramText:
      result.summary ??
      context.forUser(() => {
        if (result.document.status === "cancelled") return t`The weekly plan for ${formatWeekLabel(result.document.weekStart)} was cancelled, so nothing was created.`;
        return result.document.apply ? `${t`This plan was already handled; nothing new was created.`}\n\n${formatApplySummary(result.document)}` : null;
      }),
  };
}

/**
 * The user's go-ahead for a plan whose tasks couldn't be created, all of them
 * or some. They are created as they were shown while that still fits the
 * week. Else the user sees first what would be: a plan with no tasks yet as a
 * new version, and what a week with tasks still misses as a proposal, like
 * any change to it.
 */
async function createMissing(document, options, context) {
  const { planId, status } = document;
  const { version } = document.apply;
  const today = localDateInTimeZone(context.now(), context.settings().timezone);
  const week = formatWeekLabel(document.weekStart);
  const nothingDone = (words) => ({ status, planId, applied: false, telegramText: context.forUser(words) });
  const theirWeek = () => formatWeekLabel(document.weekStart);
  if (!asksToCreate(options.replyText)) {
    return {
      status: "not_accepted",
      planId,
      applied: false,
      telegramText: null,
      message: `The reply is not a plain go-ahead to create ${status === "failed" ? `v${version} of the plan for ${week}` : `what is missing from the plan for ${week}`}, so nothing was created. A change goes through ${status === "failed" ? `revise --expect-version ${version}, and if they don't want the plan, cancel it` : "reconcile"}; else ask one short question.`,
    };
  }
  if (options.version !== version) throw new Error(`The user was looking at v${options.version}, but v${version} is the plan for ${week} whose tasks couldn't be created. Show it first; nothing was created.`);
  if (document.weekEnd < today) return nothingDone(() => t`The week of ${theirWeek()} is over, so nothing was created.`);
  const missing = missingTasks(document, today);
  if (status !== "failed" && missing.length === 0) {
    const change = lastFailedChange(document);
    if (change) {
      return {
        ...nothingDone(() => null),
        message: `Every task of the plan for ${week} was created, but part of the user's last change (${change.summary.join(" · ")}) wasn't made. If they mean that, run reconcile with the same change again: it proposes what is left of it. Nothing was created.`,
      };
    }
    return nothingDone(() => `${t`Nothing is missing from the plan for ${theirWeek()}, so nothing new was created.`}\n\n${formatApplySummary(document, { offer: false })}`);
  }
  const { tasks, error } = await readTodoistTasks(context);
  if (error) return nothingDone(() => t`I still can't read Todoist (${errorInSentence(retell(deliveryErrorText(error.message)))}), so nothing was created and the plan for ${theirWeek()} stays as it is. Say “try again” when it works.`);
  if (status === "failed") {
    const { asShown } = await planAgain(document, tasks, context);
    if (!asShown) return { ...(await display(planId, { reply: true, tasks }, context)), applied: false };
  } else {
    if (withFoundList(document, tasks, { now: context.now() })) {
      await context.store.mutatePlan(planId, async (current) => withFoundList(current, tasks, { now: context.now() }), { waitMs: context.lockWaitMs });
      return createMissing(context.store.readPlan(planId), options, context);
    }
    const { asShown, own } = canCreateAsShown(document, { missing, tasks, today });
    const notes = own.map((task) => t`${shortWeekday(task.date)} has your own ${task.title}`);
    if (!asShown) return { ...(await proposeChanges({ planId, changes: {}, retry: true, notes }, context)), applied: false };
  }
  return applyNow(planId, { trigger: "retry", expectedVersion: version }, context);
}

async function cancel(options, context) {
  const planId = resolvePlanId(options.planId, context, ["awaiting_input", "draft", "pending"]);
  let failed = false;
  const document = await context.store.mutatePlan(
    planId,
    async (current) => {
      failed = current.status === "failed";
      return cancelPlan(current, { now: context.now(), reason: options.reason ?? null });
    },
    { waitMs: context.lockWaitMs },
  );
  context.questions.refused(planQuestion(planId, document.currentVersion, context));
  return {
    status: document.status,
    planId,
    telegramText: context.forUser(() => {
      const week = formatWeekLabel(document.weekStart);
      const cancelled = document.currentVersion === 0 ? t`Cancelled the weekly plan for ${week}.` : t`Cancelled the weekly plan for ${week} (v${document.currentVersion}).`;
      return `${cancelled} ${failed ? t`Its tasks couldn't be created, and I won't try again.` : t`Nothing was created in Todoist.`}`;
    }),
  };
}

async function show(options, context) {
  const store = context.store;
  const plans = store.listPlans();
  const document = options.planId
    ? store.readPlan(options.planId)
    : plans.filter((plan) => OPEN_STATUSES.includes(plan.status)).at(-1) ?? plans.at(-1);
  if (!document) return { status: "none", telegramText: "There is no weekly plan yet." };
  if (document.status === "awaiting_input" || (document.status === "cancelled" && document.currentVersion === 0)) {
    const { missing } = golfInputStatus(document.awaiting.golf);
    const answered = document.history.some((entry) => entry.event === "golf-answered");
    return {
      status: document.status,
      planId: document.planId,
      version: null,
      reviewDeadline: null,
      telegramText:
        document.status === "cancelled"
          ? `The weekly plan for ${formatWeekLabel(document.weekStart)} was cancelled before it was built.`
          : answered
            ? formatGolfFollowUp({ golf: document.awaiting.golf, missing })
            : formatGolfQuestion({ weekStart: document.weekStart, previousWeek: previousGolfWeek(plans, document.weekStart) }),
    };
  }
  const version = document.currentVersion;
  if (document.status === "draft") {
    // Showing a draft here would not start its window, and an OK to it could not apply.
    return {
      status: document.status,
      planId: document.planId,
      version,
      reviewDeadline: null,
      telegramText: null,
      message: `This plan was never shown, so it will not apply. To show it, run npm run --silent weekly-plan -- propose --reply --input-json '{"weekStart":"${document.weekStart}"}' and reply with its telegramText exactly; that starts its 12-hour review window.`,
    };
  }
  const { timezone } = context.settings();
  const deadline = document.reviewDeadline ?? computeReviewDeadline(context.now().toISOString(), reviewOptions(context));
  const { status, revisionHold: hold, apply } = document;
  const changeOpen = status === "pending" && Boolean(hold);
  const header = () => {
    if (changeOpen) {
      const asked = formatLocalDateTime(hold.requestedAt, timezone);
      return hold.question
        ? t`On hold: you asked for a change at ${asked} that isn't finished (I asked: ${retellIfOurs(hold.question)}), so nothing is created on its own.`
        : t`On hold: you asked for a change at ${asked} that isn't finished, so nothing is created on its own.`;
    }
    if (status !== "pending") return apply ? t`Status: ${statusText(status)} (v${apply.version}).` : t`Status: ${statusText(status)}.`;
    return document.applyHold?.version === version
      ? t`Waiting for your OK: I couldn't read Todoist when I made this plan, and that week has tasks it didn't account for, so nothing is created automatically.`
      : null;
  };
  const today = localDateInTimeZone(context.now(), timezone);
  const text = () =>
    apply
      ? formatApplySummary(document, { offer: recoverablePlans([document], today).length > 0 })
      : formatPlanMessage(document, {
          version,
          deadline,
          changeSummary: versionEntry(document, version).changeSummary,
          timezone,
          today,
          held: changeOpen,
        });
  return {
    status: document.status,
    planId: document.planId,
    version,
    reviewDeadline: document.reviewDeadline,
    telegramText: context.forUser(() => [header(), text()].filter(Boolean).join("\n\n")),
  };
}

const statusText = (status) => ({ applying: t`being applied`, applied: t`applied`, applied_with_errors: t`applied with errors`, failed: t`not applied (failed)`, cancelled: t`cancelled` })[status] ?? status;

/** Everything the plans' status says, and its text. */
function readStatus(context) {
  const { timezone, roundMinutes: checkMinutes } = context.settings();
  const { isBusy } = context.store;
  const now = context.now();
  const { plans, issues } = context.store.listPlansWithIssues();
  const today = localDateInTimeZone(now, timezone);
  const summary = summarizeWeeklyPlans(plans, { now, currentWeekStart: nextWeekStart(now, timezone), isBusy, timezone, checkMinutes });
  const recoverable = recoverablePlans(plans, today);
  const openChanges = openReconciliations(plans, { today, isBusy });
  return { summary, recoverable, openChanges, issues, today, timezone, text: describeStatus(summary, { timezone, today, recoverable, openChanges }) };
}

async function status(options, context) {
  const { summary, recoverable, openChanges, issues, today, timezone, text } = readStatus(context);
  const localize = (entry) =>
    entry && {
      ...entry,
      reviewDeadlineLocal: entry.reviewDeadline ? formatLocalDateTime(entry.reviewDeadline, timezone) : null,
      appliedAtLocal: entry.appliedAt ? formatLocalDateTime(entry.appliedAt, timezone) : null,
    };
  const result = {
    ...summary,
    pending: summary.pending.map(localize),
    latest: localize(summary.latest),
    upcomingWeek: localize(summary.upcomingWeek),
    ...(recoverable.length > 0
      ? { notCreated: recoverable.map((plan) => ({ planId: plan.planId, weekStart: plan.weekStart, status: plan.status, version: plan.apply.version, tasks: plan.status === "failed" ? "all" : nameTasks(missingTasks(plan, today)) })) }
      : {}),
    ...(openChanges.length > 0
      ? {
          openChanges: openChanges.map(({ document, record, state }) => ({
            planId: document.planId,
            weekStart: document.weekStart,
            proposalId: record.id,
            state,
            since: record.approvedAt ?? record.createdAt,
            proposalText: context.forUser(() => formatReconciliationProposal(document, record)),
          })),
        }
      : {}),
    unreadablePlanFiles: issues,
    telegramText: [
      text,
      ...(issues.length > 0 ? [`${issues.length} weekly plan file(s) could not be read and are ignored.`] : []),
    ].join("\n"),
    ...(summary.pending.length + recoverable.length + openChanges.length > 0
      ? { guidance: "Before answering, changing, accepting or cancelling, run npm run --silent weekly-plan -- guide and follow it." }
      : {}),
    // For the Saturday proposal, which reads this first: there is no message of theirs to go by.
    writeQuestionAndNotesIn: LANGUAGES[context.language()],
  };
  if (options.jobs) {
    result.jobs = weeklyPlanJobStatus(await listCronJobs(context));
  }
  return result;
}

/**
 * @param recoverable this and next week's plans with tasks that couldn't be created (recoverablePlans)
 * @param openChanges changes to applied plans that still need the user (openReconciliations)
 */
function describeStatus(summary, { timezone, today, recoverable, openChanges }) {
  const lines = [];
  for (const plan of summary.pending) {
    const week = formatWeekLabel(plan.weekStart);
    if (plan.status === "awaiting_input") {
      const missing = (plan.golfMissing ?? []).map((field) => (field === "rounds" ? "which days you're playing" : "what to focus on"));
      lines.push(
        plan.golfQuestionsAskedAt
          ? `Weekly plan for ${week} is waiting for your golf answers${missing.length > 0 ? ` (${missing.join(" and ")})` : ""}; nothing is created until you've seen the full plan. Answer, or ask for the plan and I'll use defaults for the rest.`
          : `Weekly plan for ${week} couldn't ask its golf questions yet; nothing will be created. Ask for the plan and I'll build it with defaults.`,
      );
    } else if (plan.status === "draft") {
      lines.push(
        plan.deliveryAttempts
          ? `Weekly plan for ${week} (v${plan.currentVersion}) couldn't be delivered yet (${plan.deliveryAttempts} ${plan.deliveryAttempts === 1 ? "try" : "tries"}; last error: ${errorInSentence(plan.deliveryError)}). It won't apply until you've seen it; the next try is at ${formatLocalDateTime(plan.nextDeliveryAt, timezone)}.`
          : plan.heldForMorning
            ? `Weekly plan for ${week} is ready (v${plan.currentVersion}). I'll show it in the morning, and nothing is created before you've had your time to look at it.`
            : `Weekly plan for ${week} is a draft (v${plan.currentVersion}); it was not shown yet and will not apply.`,
      );
    } else if (plan.status === "applying") {
      lines.push(`Weekly plan for ${week} (v${plan.currentVersion}) ${plan.stopped ? "was being created when that run stopped. The next check goes on with it, and creates nothing twice." : "is being applied now."}`);
    } else if (plan.changeOnHold) {
      lines.push(
        `Weekly plan for ${week} (v${plan.currentVersion}) is on hold: you asked for a change at ${formatLocalDateTime(plan.changeOnHold.requestedAt, timezone)} that isn't finished${plan.changeOnHold.question ? ` (I asked: ${plan.changeOnHold.question.replace(/\s+/g, " ")})` : ""}. Nothing is created on its own until you finish the change, keep the plan as shown, or skip the week.`,
      );
    } else if (plan.waitingForOk) {
      lines.push(
        `Weekly plan for ${week} (v${plan.currentVersion}) is waiting for your OK: I couldn't read Todoist when I made it, and that week has tasks it didn't account for. Nothing is created until you reply OK, change it or skip it.`,
      );
    } else if (plan.late) lines.push(`Weekly plan for ${week} (v${plan.currentVersion}) ${plan.late.text} ${plan.late.action}`);
    else lines.push(`Weekly plan for ${week} is pending (v${plan.currentVersion}); I'll create its tasks at ${formatLocalDateTime(plan.reviewDeadline, timezone)} unless you change or cancel it.`);
  }
  const failed = recoverable.filter((plan) => plan.status === "failed");
  for (const plan of failed) {
    const outcomes = Object.values(plan.apply.outcomes);
    lines.push(
      `Weekly plan for ${formatWeekLabel(plan.weekStart)} (v${plan.currentVersion}) couldn't be created at ${formatLocalDateTime(plan.apply.finishedAt, timezone)}, so none of its ${outcomes.length} tasks exist. It's still open, but nothing is tried again by itself. Reply OK to create it now, tell me what to change, or skip the week.`,
      `Reason: ${plan.failureReason ?? outcomes.find((outcome) => outcome.error)?.error}`,
    );
  }
  for (const change of openChanges) {
    const { summary: what, detail, action } = describeOpenReconciliation(change, { timezone });
    lines.push([`${what}.`, detail, action].filter(Boolean).join(" "));
  }
  if (summary.pending.length + failed.length + openChanges.length === 0) lines.push("No weekly plan is pending.");
  const latest = summary.latest;
  if (latest && !OPEN_STATUSES.includes(latest.status) && !failed.some((plan) => plan.planId === latest.planId)) {
    const week = formatWeekLabel(latest.weekStart);
    const outcome = {
      applied: "applied",
      applied_with_errors: "applied with errors",
      failed: "not applied (failed)",
      cancelled: "cancelled",
    }[latest.status];
    lines.push(
      latest.appliedAt
        ? `Last plan (${week}) was ${outcome} at ${formatLocalDateTime(latest.appliedAt, timezone)} (v${latest.appliedVersion}).`
        : `Last plan (${week}) was ${outcome}${latest.currentVersion === 0 ? " before it was built" : ""}.`,
    );
    if (latest.failureReason) lines.push(`Reason: ${latest.failureReason}`);
  }
  for (const plan of recoverable.filter((entry) => entry.status !== "failed")) {
    const of = plan.planId === latest.planId ? "" : ` from the plan for ${formatWeekLabel(plan.weekStart)}`;
    lines.push(`Still missing in Todoist${of}: ${nameTasks(missingTasks(plan, today))}. Say “create the missing ones” to get them.`);
  }
  return lines.join("\n");
}

async function applyDue(options, context) {
  const store = context.store;
  const now = context.now();
  const { timezone, quietHours, roundMinutes } = context.settings();
  const today = localDateInTimeZone(now, timezone);
  const quiet = inQuietHours(now, { quietHours, timezone });
  const unkept = [];
  /** Kept at once, so that nothing that goes wrong later loses it. */
  const say = (text, questions = []) => {
    if (!context.outbox.keep({ from: WEEKLY_PLAN_APPLY_JOB, text, questions, status: "held", now })) unkept.push({ text, questions });
  };
  let failures = 0;
  const trouble = [];
  // A proposal the scheduled job could not deliver is sent again, though not
  // at night. Only a send that reaches Telegram shows it and starts its
  // 12-hour window; a failed one is recorded on the draft quietly, since
  // Telegram is what is failing.
  const unshown = quiet ? [] : store.listPlans().filter((document) => isDeliveryRetryDue(document, now, { today }));
  for (const document of unshown) {
    try {
      noteQuestion(await display(document.planId, { send: true }, context), context);
    } catch (error) {
      if (error.code === "PLAN_LOCKED" || error.deliveryFailed) continue;
      const what = describeError(error);
      const text = context.forUser(() => t`Weekly plan ${document.weekId} could not be sent: ${retell(what)}`);
      // Anything else pauses like a failed send, and the same error is reported once, not at every check.
      try {
        await store.mutatePlan(document.planId, async (current) => (current.status === "draft" ? recordDeliveryFailure(current, { error: what, now }) : null));
      } catch {
        failures += 1;
        trouble.push(text);
        continue;
      }
      if (document.delivery?.lastError !== deliveryErrorText(what)) {
        failures += 1;
        say(text);
      }
    }
  }
  // At night too: the plan is created on time, and only its message waits.
  for (const document of store.listPlans()) {
    if (document.status !== "applying" && !isPlanDue(document, now)) continue;
    const { planId } = document;
    let result;
    try {
      result = await applyWeeklyPlan({
        store,
        planId,
        trigger: "deadline",
        todoist: createWeeklyPlanTodoistGateway(context.todoist()),
        now: context.now,
        ...(context.sleep ? { sleep: context.sleep } : {}),
        ...(context.retryDelaysMs ? { retryDelaysMs: context.retryDelaysMs } : {}),
        timezone,
        language: context.language(),
      });
    } catch (error) {
      if (error.code === "PLAN_LOCKED") continue;
      // A plan that is put off holds the error itself. Only one that can't be makes this a failed
      // run: after a few of those the scheduler comes by once an hour, for every plan and message.
      try {
        result = await putOffApply({ store, planId, error, now: context.now, language: context.language() });
      } catch (second) {
        if (second.code === "PLAN_LOCKED") continue;
        failures += 1;
        trouble.push(context.forUser(() => t`Weekly plan ${document.weekId} could not be applied: ${retell(describeError(error))}`));
        continue;
      }
    }
    const { status, currentVersion: version, apply } = result.document;
    const question = planQuestion(planId, version, context);
    // It may be one the user had said OK to, in a run that was cut off.
    if (OUTCOMES[status]) context.questions.settled?.(question, apply?.trigger === "deadline" ? "no_objection" : "yes", OUTCOMES[status]);
    if (!result.summary) continue;
    const { key, does } = question;
    say(result.summary, asksAboutPlan({ status, version }) ? [{ key, does }] : []);
  }
  // A change the user asked for that was never finished kept a shown plan
  // from applying. That is said once, so silence never looks like a created
  // plan; the old version never resumes on its own.
  for (const document of store.listPlans()) {
    if (!isRevisionHoldReportDue(document, now)) continue;
    try {
      const reported = await store.mutatePlan(document.planId, async (current) =>
        isRevisionHoldReportDue(current, now) ? recordRevisionHoldReported(current, { now }) : null,
      );
      if (reported.revisionHold?.reportedAt === now.toISOString()) say(context.forUser(() => formatRevisionHold(reported, { timezone })));
    } catch (error) {
      if (error.code === "PLAN_LOCKED") continue;
      failures += 1;
      trouble.push(context.forUser(() => t`Weekly plan ${document.weekId} is on hold for a change, and that couldn't be recorded: ${retell(describeError(error))}`));
    }
  }
  // The scheduled turns that failed. Once an hour is often enough, and at night nobody would be told.
  if (!quiet && now.getUTCMinutes() < roundMinutes) {
    for (const { text, failure } of await failedTurns(context, { now, timezone })) {
      if (context.log.noteFailure({ failure, now })) {
        say(text);
        continue;
      }
      failures += 1;
      trouble.push(text);
    }
  }
  // What couldn't even be noted comes back at every check, but is told once a day.
  if (trouble.length > 0 && !(await toldOfTrouble(context, now))) for (const text of trouble) say(text);
  const text = await tendOutbox(context.outbox, {
    unkept,
    by: WEEKLY_PLAN_APPLY_JOB,
    now,
    quiet,
    timezone,
    language: context.language(),
    runsOf: context.jobs.runsOf,
    send: context.sendMessage,
    asked: (question) => context.questions.asked({ ...question, now: context.now() }),
  });
  return { text, failures };
}

/** The scheduled turns the user doesn't know have failed (failed-turns.mjs). While the scheduler doesn't answer, there are none to tell. */
async function failedTurns({ jobs, log, store, language }, { now, timezone }) {
  try {
    const weeks = new Set(store.listPlans().map(({ weekStart }) => weekStart));
    return await untoldFailures({ jobs, log, hasPlan: (weekStart) => weeks.has(weekStart), now, timezone, language: language() });
  } catch {
    return [];
  }
}

/** Whether a check that went wrong has reached the user within a day, as the scheduler's own history shows. */
async function toldOfTrouble({ jobs }, now) {
  try {
    return (await jobs.runsOf(WEEKLY_PLAN_APPLY_JOB)).some((run) => run.status === "error" && run.reached && now.getTime() - run.runAtMs < 24 * 60 * 60_000);
  } catch {
    return false;
  }
}

/**
 * A change after the plan was applied. Its tasks exist, so nothing is
 * revised or undone: the week the user now wants is the plan's own tasks plus
 * exactly their change (grounded in their words, weekly-plan-exact.mjs), and
 * nothing else is planned again, unless they ask for the rest of the week to
 * be (`replan`, weekly-plan-replan.mjs). It is compared with the plan's tasks
 * as Todoist holds them now, and the exact changes are stored as one proposal
 * for the user's approval. Nothing in Todoist changes here.
 *
 * What the user says should hold from now on (`usual`) is saved with it, for
 * the plans to come: that needs no approval and is the same whatever they
 * answer. By itself it leaves this week's tasks alone.
 */
async function reconcile(options, context) {
  const given = await readJsonOption(options.changesJson, options.changesJsonStdin, context.stdin, "changes");
  if (!given || typeof given !== "object" || Array.isArray(given)) {
    throw new Error("reconcile needs --changes-json or --changes-json-stdin with a JSON object.");
  }
  // Planning the rest of the week again is only ever the user's own request.
  const { replan: words, ...changes } = given;
  const replan = words !== undefined;
  if (replan && !asksToReplan(words)) {
    throw new Error("replan holds the user's exact words asking for the rest of the week to be planned again, and these don't ask for that. Leave it out, so only what the user asked for changes.");
  }
  const today = localDateInTimeZone(context.now(), context.settings().timezone);
  if (changes.usual !== undefined) {
    const open = context.store.listPlans().findLast((plan) => ["draft", "pending"].includes(plan.status) || (plan.status === "failed" && plan.weekEnd >= today));
    if (open) {
      throw new Error(
        `The plan for ${formatWeekLabel(open.weekStart)} is still open, and what should hold from now on starts with it: run revise --expect-version ${open.currentVersion} with usual. If they also want tasks of an applied week changed, run reconcile for that without usual.`,
      );
    }
    if (!replan && Object.keys(changes).every((key) => key === "usual" || key === "note")) return saveUsual(changes.usual, context);
  }
  const planId = options.planId ?? resolveAppliedPlanId(context.store, today);
  return proposeChanges({ planId, changes, replan }, context);
}

/** What the user says should hold from now on, with no plan open to change: the next plan starts from it, and no task changes. */
async function saveUsual(raw, context) {
  const { store } = context;
  const now = context.now();
  const today = localDateInTimeZone(now, context.settings().timezone);
  const { lasting, unclear, daysOff } = readUsual(raw, context.planning().config);
  const last = store.listPlans().findLast((plan) => plan.versions.length > 0);
  if (!last) throw new Error("There is no weekly plan yet to keep this with, so nothing was saved. Tell the user, and run it again with revise once they have a plan.");
  const isThisWeek = last.weekEnd >= today && last.status !== "cancelled";
  const { stretch, ...others } = lasting;
  const [counts, rest] = stretch === ON_GYM_DAYS ? [others, { stretch }] : [lasting, {}];
  const saved = () => [nameCounts(counts) && t`${nameCounts(counts)} a week`, nameCounts(rest), nameDaysOff(daysOff.lasting)].filter(Boolean).join(", ");
  const asked = () => [nameCounts(unclear), nameDaysOff(daysOff.unclear)].filter(Boolean).join(", ");
  const said = saved();
  if (said) {
    const change = { counts: lasting, daysOff: daysOff.lasting, since: now.toISOString() };
    await store.mutatePlan(last.planId, (current) => keepUsual(current, changeUsual(usualCounts(store.listPlans()), change), { said, now }), { waitMs: context.lockWaitMs });
  }
  return {
    status: said ? "saved" : "unclear",
    planId: last.planId,
    usual: usualCounts(store.listPlans()).targets,
    telegramText: context.forUser(() => {
      const week = formatWeekLabel(last.weekStart);
      const lines = [];
      if (said) lines.push([t`Saved: ${saved()} from now on, starting with the next plan.`, ...(isThisWeek && !asked() ? [t`The tasks for ${week} stay as they are; tell me if you want those changed too.`] : [])].join(" "));
      if (asked()) {
        const question = isThisWeek ? t`Is it ${asked()} every week from now on, or only for ${week}? Say “from now on” or “only this time”.` : t`Is it ${asked()} every week from now on? Say “from now on” if so.`;
        lines.push(`${question} ${t`Nothing is changed until then.`}`);
      }
      return lines.join("\n");
    }),
  };
}

/** The plan with the user's usual counts as they are now, whatever its own week has. */
function keepUsual(document, usual, { said, now }) {
  const { inputs } = versionEntry(document, document.currentVersion);
  return noteForLaterChanges(document, { inputs: { ...inputs, usual }, changeSummary: [t`From now on: ${said}`], now });
}

/**
 * @param retry the user asked for the tasks that couldn't be created
 *   (weekly-plan-recovery.mjs), which come along with the changes
 * @param notes what the proposal should say besides
 */
async function proposeChanges({ planId, changes, replan = false, retry = false, notes = [] }, context) {
  const store = context.store;
  const { timezone } = context.settings();
  const now = context.now();
  const today = localDateInTimeZone(now, timezone);
  let document = store.readPlan(planId);
  const { config, food } = context.planning(document.weekStart);
  if (!isReconcilable(document)) {
    throw new Error(
      ["draft", "pending", "failed"].includes(document.status) ? notAppliedYet(document) : `The weekly plan for ${formatWeekLabel(document.weekStart)} is ${document.status}, so its tasks can't be reconciled.`,
    );
  }
  // An approval that was cut off ends here, so this comparison starts from what it did and it is never resumed on top of it.
  const cutOff = (current) => (current.reconciliations ?? []).some((record) => record.status === "applying");
  if (cutOff(document)) {
    document = await store.mutatePlan(planId, (current) => (cutOff(current) ? closeInterruptedReconciliations(current, now) : null), { waitMs: context.lockWaitMs });
  }
  const base = reconciliationBase(document);
  // As it was made, so without what a memory says since.
  base.plan ??= buildWeeklyPlan(base.inputs, { config, food: context.planning().food, today: localDateInTimeZone(new Date(base.plannedAt), timezone) });
  // A session that was never created keeps the workout it was shown with.
  base.plan = withSessionNames(base.plan, [...versionEntry(document, document.apply.version).plan.operations, ...base.operations]);
  const routines = changes.golf ? readSavedGolfRoutines(context.memoryPath, { day: document.weekStart }) : null;
  const golfContext = routines
    ? { today, previousWeek: previousGolfWeek(store.listPlans(), document.weekStart), normalWeekText: routines.normalWeek, unreadable: routines.unreadable, saved: routines.saved }
    : { today };
  const usual = usualCounts(store.listPlans());
  const apply = (known) => applyWeeklyPlanChanges(base.inputs, base.plan, changes, { config, food, golfContext, applied: { today, replan, retry, ...known }, usual, now });
  let changed;
  try {
    changed = apply();
  } catch (error) {
    if (error instanceof GolfInputError) return clarification(planId, error.problems, context);
    if (error instanceof RecipeInputError) return recipeClarification(planId, error, context);
    throw error;
  }

  const todoist = createReconciliationTodoistGateway(context.todoist());
  const read = await readOpenTasksWithRetry(todoist, {
    ...(context.sleep ? { sleep: context.sleep } : {}),
    ...(context.retryDelaysMs ? { retryDelaysMs: context.retryDelaysMs } : {}),
  });
  if (read.error) throw new Error(`I couldn't read Todoist, so I can't compare the plan's tasks: ${errorInSentence(read.error.message)}. Nothing was changed.`);
  const openTasks = withPlansOwn(read.tasks, base);
  const open = new Set(openTasks.map((task) => String(task.id)));
  const closed = await closedTaskStates(todoist, Object.values(base.expected).map((entry) => entry.taskId).filter((taskId) => !open.has(taskId)));
  const named = namedOperations(changes, document.weekStart);
  const canChange = changeableOperations(base, openTasks);
  // Only now is it known which gym sessions may leave a day the user competes on, and where they can go.
  changed = apply({ gym: gymInTodoist(base, { canChange, openTasks, closed, today }) });
  const week = exactWeek({ base, changes, changed, named, canChange, today, config, food, replan, retry, openTasks });
  await resolveConfiguredTarget(week, config, context);
  const planned = planReconciliation({ expected: base.expected, target: week.operations, openTasks, closed, named, moves: week.moves, tied: week.tied, dropped: week.dropped, today });
  const asked = [...(replan ? [t`The rest of the week, planned again`] : []), ...(retry ? [t`The tasks that couldn't be created`] : [])];
  const summary = [...new Set([...changed.summary, ...asked, ...notes, ...week.notes])];
  const record = createReconciliationRecord(document, { base, summary, usualStays: changed.usualStays, targetInputs: week.inputs, targetPlan: week.plan, targetOperations: week.operations, planned, now });
  const { lasting, daysOff } = readUsual(changes.usual, config);
  const said = [nameCounts(lasting), nameDaysOff(daysOff.lasting)].filter(Boolean).join(", ");
  const withUsual = (current) => (said ? keepUsual(current, changed.inputs.usual, { said, now }) : current);
  if (record.changes.length === 0) {
    if (changed.summary.length > 0 || retry) {
      const isSame = (current) => isReconcilable(current) && reconciliationBase(current).from === base.from && !cutOff(current);
      await store.mutatePlan(planId, (current) => (isSame(current) ? finishUnchanged(withUsual(current), record, { now }) : said ? withUsual(current) : null), { waitMs: context.lockWaitMs });
    }
    return { status: "unchanged", planId, proposalId: null, changes: 0, telegramText: context.forUser(() => formatReconciliationProposal(document, record)) };
  }
  let proposal = record;
  const stored = await store.mutatePlan(
    planId,
    async (current) => {
      if (!isReconcilable(current) || reconciliationBase(current).from !== base.from || cutOff(current)) {
        throw new Error("The plan's tasks changed while I compared them. Nothing was changed; ask again.");
      }
      proposal = { ...record, id: `r${(current.reconciliations ?? []).length + 1}` };
      return addReconciliation(withUsual(current), proposal);
    },
    { waitMs: context.lockWaitMs },
  );
  return {
    status: "proposed",
    planId,
    proposalId: proposal.id,
    changes: proposal.changes.length,
    telegramText: context.forUser(() => formatReconciliationProposal(stored, proposal)),
    message: `Reply with telegramText exactly. Only an explicit approval of it (Approve, Yes, OK) is carried out, with reconcile-apply --plan-id ${planId} --proposal-id ${proposal.id} --reply-stdin and their exact reply on stdin. Pass a no on the same way, which closes it; anything else changes nothing.`,
  };
}

/** The user's answer to a stored proposal: makes exactly its changes after an explicit approval, and closes it after a no. */
async function reconcileApply(options, context) {
  const store = context.store;
  const planId = options.planId ?? resolveProposalPlanId(store, options.proposalId);
  const document = store.readPlan(planId);
  const record = document.reconciliations?.find(({ id, status }) => id === options.proposalId && ["proposed", "applying"].includes(status));
  const question = record && changeQuestion(planId, record, context);
  const yes = record && readYes(options.replyText, YES_TO.change);
  const problem = yes && context.questions.problemWith({ ...question, askedAt: record.createdAt, yes });
  if (problem) {
    context.questions.uncounted?.(question, problem);
    if (problem === "refused") return { status: "not_approved", planId, telegramText: null, message: afterRefusal({ problem }) };
    return {
      status: "proposed",
      planId,
      proposalId: record.id,
      changes: record.changes.length,
      telegramText: context.forUser(() => formatReconciliationProposal(document, record)),
      message: `${YES_PROBLEMS[problem]}Nothing was changed. Show them telegramText again, and run this command again with their answer to it.`,
    };
  }
  if (yes) context.questions.agreed(question);
  // Any no in it closes the question; only a plain one closes the proposal, since "no, on Sunday" asks for another.
  if (record && !yes && isNo(options.replyText, "change")) context.questions.refused(question);
  if (isPlainNo(options.replyText, "change")) {
    return { planId, proposalId: options.proposalId, ...(await declineReconciliation({ store, planId, proposalId: options.proposalId, now: context.now, lockWaitMs: context.lockWaitMs, language: context.language() })) };
  }
  const result = await applyReconciliation({
    store,
    planId,
    proposalId: options.proposalId,
    replyText: options.replyText,
    todoist: createReconciliationTodoistGateway(context.todoist()),
    now: context.now,
    ...(context.sleep ? { sleep: context.sleep } : {}),
    ...(context.retryDelaysMs ? { retryDelaysMs: context.retryDelaysMs } : {}),
    timezone: context.settings().timezone,
    lockWaitMs: context.lockWaitMs,
    language: context.language(),
  });
  context.questions.finished?.(OUTCOMES[result.status] ?? "not_done");
  if (result.status === "not_approved") {
    return {
      status: "not_approved",
      planId,
      telegramText: null,
      message: "The reply is neither a plain yes nor a plain no to this change, so nothing was changed. If they want something else, run reconcile with that: it takes this one's place. Otherwise ask one short question.",
    };
  }
  return { status: result.status, planId, proposalId: options.proposalId, telegramText: result.telegramText };
}

/** Whether each plan task that is no longer open was completed ("done") or removed ("gone"); "unknown" when Todoist doesn't say. */
async function closedTaskStates(todoist, taskIds) {
  const states = new Map();
  for (const taskId of taskIds) states.set(taskId, await closedTaskState(todoist, taskId));
  return states;
}

/** This or next week's applied plan: the one a change after the apply is about. */
function resolveAppliedPlanId(store, today) {
  const current = store.listPlans().filter((plan) => plan.weekEnd >= today);
  const plans = current.filter(isReconcilable);
  if (plans.length === 1) return plans[0].planId;
  if (plans.length > 1) throw new Error(`Several applied weekly plans are current (${plans.map((plan) => plan.planId).join(", ")}); pass --plan-id.`);
  const open = current.findLast((plan) => ["draft", "pending"].includes(plan.status)) ?? current.findLast((plan) => plan.status === "failed");
  throw new Error(open ? notAppliedYet(open) : "There is no applied weekly plan for this or next week.");
}

const notAppliedYet = (plan) =>
  plan.status === "failed"
    ? `The weekly plan for ${formatWeekLabel(plan.weekStart)} couldn't be created, so it has no tasks to change; change the plan with revise --expect-version ${plan.currentVersion}.`
    : "That plan hasn't been applied yet; change it with revise.";

/** The plan a proposal belongs to: the one where it is open, else the only one that has it (so a repeat says what became of it). */
function resolveProposalPlanId(store, proposalId) {
  const plans = store.listPlans().filter((plan) => (plan.reconciliations ?? []).some((record) => record.id === proposalId));
  const open = plans.filter((plan) => plan.reconciliations.some((record) => record.id === proposalId && ["proposed", "applying"].includes(record.status)));
  if (open.length === 1) return open[0].planId;
  if (open.length > 1 || plans.length > 1) throw new Error(`Several weekly plans have a proposal ${proposalId}; pass --plan-id.`);
  if (plans.length === 1) return plans[0].planId;
  throw new Error(`There is no open proposal ${proposalId}. Ask again and I'll compare the tasks afresh.`);
}

async function install(options, context) {
  const env = context.env;
  const jobs = buildWeeklyPlanCronJobs(context.schedules(), {
    telegramUserId: env.TELEGRAM_USER_ID,
    projectRoot: context.root,
    nodePath: context.nodePath,
  });
  const existingJobs = await listCronJobs(context);
  const commands = buildWeeklyPlanCronCommands(jobs, { existingJobs, openclawCommand: context.openclawCommand() });
  const preview = commands.map(({ action, jobName, display }) => ({ action, jobName, display }));
  if (options.dryRun) return { dryRun: true, jobs: jobs.map(describeJob), commands: preview };

  const results = [];
  for (const command of commands) {
    await context.execOpenClaw(command.args);
    results.push({ action: command.action, jobName: command.jobName });
  }
  return {
    dryRun: false,
    results,
    installed: weeklyPlanJobStatus(await listCronJobs(context)),
  };
}

function describeJob(job) {
  return {
    name: job.name,
    kind: job.kind,
    schedule: job.schedule,
    ...(job.kind === "command" ? { argv: job.argv, cwd: job.cwd } : { agentId: job.agentId }),
    delivery: { channel: job.delivery.channel, to: "<the allowlisted Telegram user>" },
    enabled: job.enabled,
  };
}

async function listCronJobs(context) {
  const parsed = parseJsonOutput(await context.execOpenClaw(["cron", "list", "--all", "--json"]));
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.jobs)) return parsed.jobs;
  throw new Error("Could not read the installed cron jobs from the Gateway.");
}

/**
 * Resolves the configured Todoist project/section once at proposal time with
 * the existing resolver, so the stored payload already carries the ids. A name
 * that does not resolve stops the proposal instead of falling back to the Inbox.
 */
async function resolveConfiguredTarget(plan, config, context) {
  const projectName = config.todoist?.projectName;
  const sectionName = config.todoist?.sectionName;
  if (!projectName && !sectionName) return;
  const client = context.todoist();
  const target = {};
  if (projectName) {
    const resolved = resolveTodoistProject(projectName, await client.getProjects());
    if (resolved.status !== targetStatuses.resolved) throw new Error(resolved.reason);
    target.project_id = resolved.projectId;
  }
  if (sectionName) {
    const resolved = resolveTodoistSection(sectionName, await client.getSections(target.project_id ? { projectId: target.project_id } : {}), {
      projectId: target.project_id,
    });
    if (resolved.status !== targetStatuses.resolved) throw new Error(resolved.reason);
    target.section_id = resolved.sectionId;
    target.project_id ??= resolved.projectId;
  }
  for (const operation of plan.operations) Object.assign(operation.payload, target);
}

/**
 * The plan a go-ahead is for: the open one, or, when none is open or the user
 * asks for "the missing ones", this or next week's whose tasks couldn't be
 * created. With neither, it may be about a change that couldn't be made.
 */
function resolveAcceptedPlanId({ planId, replyText }, context) {
  if (planId) return planId;
  const plans = context.store.listPlans();
  const today = localDateInTimeZone(context.now(), context.settings().timezone);
  const statuses = ["awaiting_input", "draft", "pending"];
  const isOpen = plans.some((plan) => statuses.includes(plan.status));
  const recoverable = recoverablePlans(plans, today);
  const changed = plans.findLast((plan) => plan.weekEnd >= today && lastFailedChange(plan));
  if (!isOpen && recoverable.length === 0 && changed) return changed.planId;
  if (recoverable.length === 0 || (isOpen && !namesMissing(replyText))) return resolveOpenPlanId(null, context.store, statuses);
  if (recoverable.length > 1) throw new Error(`Several weekly plans have tasks that couldn't be created (${recoverable.map((plan) => plan.planId).join(", ")}); pass --plan-id.`);
  return recoverable[0].planId;
}

/** The open plan, or, when none is open, this or next week's that couldn't be created. */
function resolvePlanId(planId, context, statuses) {
  if (planId) return planId;
  const plans = context.store.listPlans();
  const today = localDateInTimeZone(context.now(), context.settings().timezone);
  const failed = plans.filter((plan) => plan.status === "failed" && plan.weekEnd >= today);
  return failed.length === 1 && !plans.some((plan) => statuses.includes(plan.status)) ? failed[0].planId : resolveOpenPlanId(null, context.store, statuses);
}

/**
 * The plan a change is for: the open one, or, when none is open, this or next
 * week's plan that was applied (or is being applied) before the change came,
 * so the reply can say so instead of "no pending plan".
 */
function resolveRevisablePlanId(planId, context) {
  if (planId) return planId;
  const store = context.store;
  try {
    return resolveOpenPlanId(null, store, ["draft", "pending"]);
  } catch (error) {
    const plans = store.listPlans();
    if (plans.some((plan) => ["awaiting_input", "draft", "pending"].includes(plan.status))) throw error;
    const today = localDateInTimeZone(context.now(), context.settings().timezone);
    const closed = plans.filter((plan) => plan.weekEnd >= today && ["applying", "applied", "applied_with_errors", "failed"].includes(plan.status)).at(-1);
    if (!closed) throw error;
    return closed.planId;
  }
}

function resolveOpenPlanId(planId, store, statuses) {
  if (planId) return planId;
  const plans = store.listPlans();
  const open = plans.filter((plan) => statuses.includes(plan.status));
  if (open.length === 1) return open[0].planId;
  if (open.length > 1) throw new Error(`Several weekly plans are open (${open.map((plan) => plan.planId).join(", ")}); pass --plan-id.`);
  if (!statuses.includes("awaiting_input") && plans.some((plan) => plan.status === "awaiting_input")) {
    throw new Error("The weekly plan is still waiting for golf answers; use answer (a change can go along with it).");
  }
  if (statuses.length === 1 && statuses[0] === "awaiting_input") {
    throw new Error(
      plans.some((plan) => ["draft", "pending"].includes(plan.status))
        ? "The plan is already built; change it with revise."
        : "No weekly plan is waiting for golf answers.",
    );
  }
  throw new Error("There is no pending weekly plan.");
}

/** The guide always prints; an unreadable plan store is reported, never hidden. */
function guide(context) {
  let text = readFileSync(projectPath(context.root, WEEKLY_PLAN_GUIDE_PATH), "utf8").trim();
  try {
    const meals = context.planning().food.weeklyMealPlan.meals;
    text += `\n\n## Recipe Ids\n\n${meals.map((meal) => `- \`${meal.id}\`: ${localizedMealName(meal, "sv")} / ${localizedMealName(meal, "fi")}`).join("\n")}`;
  } catch (error) {
    text += `\n\nThe recipe catalog could not be read: ${error.message}`;
  }
  let statusText;
  try {
    const { text: current, openChanges } = readStatus(context);
    // The answer to a change that waits needs its ids, also in a chat that never showed it.
    const answers = openChanges.filter(({ state }) => state !== "running").map(({ document, record }) => `Their answer to that change goes to reconcile-apply --plan-id ${document.planId} --proposal-id ${record.id}.`);
    const usual = usualCounts(context.store.listPlans());
    statusText = [current, ...answers, ...(usual ? [`Their usual week, unless they say otherwise: ${[nameCounts(countsOf(usual)), nameDaysOff(usual.daysOff)].filter(Boolean).join(", ")}.`] : [])].join("\n");
  } catch (error) {
    statusText = `The weekly plan store could not be read: ${error.message}`;
  }
  return { text: `Current weekly plan status:\n${statusText}\n\n${text}` };
}

function reviewOptions(context) {
  const { reviewWindowHours, roundMinutes } = context.settings();
  return { hours: reviewWindowHours, roundMinutes };
}

function mondayOf(date) {
  const offset = weekdayIndex(date);
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - offset * 86_400_000).toISOString().slice(0, 10);
}

async function readJsonOption(inline, fromStdin, stdin, label) {
  if (inline !== undefined) return parseJson(inline, label);
  if (!fromStdin) return null;
  const chunks = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? parseJson(text, label) : null;
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`The ${label} is not valid JSON: ${error.message}`);
  }
}

function parseJsonOutput(stdout) {
  const text = String(stdout ?? "");
  const starts = [text.indexOf("{"), text.indexOf("[")].filter((index) => index >= 0);
  if (starts.length === 0) return null;
  try {
    return JSON.parse(text.slice(Math.min(...starts)));
  } catch {
    return null;
  }
}

/** The messages, the scheduled jobs and the routines' log of this checkout. Only the command itself uses them, so a test can't touch them. */
function live() {
  const env = mergedEnv(projectPath(projectRoot, ".env"));
  const stateDir = resolveOpenClawStateDir(env, projectRoot);
  return {
    outbox: createOutbox({ stateDir }),
    jobs: createJobLookup(createGatewayCron({ root: projectRoot, env })),
    log: createRoutineLog({ stateDir }),
  };
}

export function formatWeeklyPlanCliResult(command, result, { json = false, text = false } = {}) {
  if (command === "apply-due" || command === "guide") return result.text;
  if (json) return JSON.stringify(result, null, 2);
  if (text && typeof result.telegramText === "string") return result.telegramText;
  return JSON.stringify(result, null, 2);
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const argv = process.argv.slice(2);
    const parsed = parseWeeklyPlanArgs(argv);
    const result = await runWeeklyPlanCli(argv, live());
    console.log(formatWeeklyPlanCliResult(parsed.command, result, parsed.options));
    if (parsed.command === "apply-due" && result.failures > 0) process.exitCode = 1;
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
