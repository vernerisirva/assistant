/**
 * Deterministic weekly planning for Hilla.
 *
 * The model gathers context (Calendar load, preferences, questions) and hands
 * it over as structured input. Everything after that is plain code: which day
 * each activity lands on, the food plan, the shopping list and the exact
 * Todoist payloads. A revision re-runs the same code over the stored inputs
 * plus the user's structured changes, so the plan the user sees is always the
 * plan that gets stored, and applying it never needs the model again.
 *
 * Food follows one rule: every cooking session is a dish with a complete
 * recipe (recipes.mjs), every planned dish gets its own cooking task, and the
 * grocery list is derived from exactly those scaled recipes plus what the user
 * explicitly added. Nothing is bought "just in case".
 */
import { createHash } from "node:crypto";
import { isTheirs } from "./todoist-own.mjs";
import { YES_TO, isPlainYes } from "./approval-language.mjs";
import { ON_GYM_DAYS, changeUsual, datesOff, daysBack, nameDaysOff, readDaysOff, requireOnGymDays, roomIn } from "./days-off.mjs";
import { buildTodoistCreatePlan } from "./todoist-create.mjs";
import { localDateInTimeZone } from "./routine-skips.mjs";
import { isFood, namesOfIngredient, namesOfMeal } from "./food-words.mjs";
import { saysItLasts } from "./lasting-words.mjs";
import {
  DEFAULT_RECIPE_LANGUAGE,
  RecipeInputError,
  buildShoppingList,
  cookingTask,
  englishFoodWords,
  localWeekday,
  localizedIngredientName,
  localizedMealName,
  mealNames,
  normalizeCustomRecipe,
  parseRecipeLanguage,
  recipeIssues,
  resolveRecipe,
  sectionId,
  shoppingTask,
  termMatches,
} from "./recipes.mjs";
import { assignGymSessions, assignSessions, gymTask, gymWeek, legSessions, stretchTask } from "./workouts.mjs";
import {
  GOLF_ROLES_WITH_TASKS,
  GolfInputError,
  applyGolfChanges,
  allowGolf,
  callOffGolf,
  classifyGolfTitle,
  deriveGolfWeek,
  formatGolfRefinements,
  formatGolfSection,
  giveBackGolf,
  golfTask,
  keepCurrentGolfWeek,
  setOptional,
  withOff,
  withoutRefusedGolfChanges,
} from "./golf-week.mjs";
import { momentText } from "./date-words.mjs";
import {
  addDays,
  assertIsoDate,
  formatWeekLabel,
  resolvePlanDay,
  shortWeekday,
  weekDates,
  weekdayIndex,
  weekdayName,
} from "./weekly-plan-dates.mjs";
import { capital, retell, retellIfOurs, t } from "./wording.mjs";

export { addDays, formatWeekLabel, resolvePlanDay, weekDates, weekdayIndex, weekdayName };

export const WEEKLY_PLAN_TIMEZONE = "Europe/Stockholm";
export const DEFAULT_REVIEW_WINDOW_HOURS = 12;
export const DEFAULT_APPLY_CHECK_MINUTES = 15;

/** Display order for targets and messages. Golf is not a count: it is the golf week (golf-week.mjs). */
export const TARGET_KEYS = Object.freeze(["gym", "stretch", "mealPrep"]);
/**
 * Golf used to be two counts. The Saturday job's message and plans stored
 * before the golf week still name them, so they are accepted and ignored on
 * input, and refused as changes with a pointer to the golf changes instead.
 */
const LEGACY_GOLF_TARGETS = Object.freeze(["golfRound", "golfPractice"]);
/** The least flexible activities are placed first. */
export const PLACEMENT_ORDER = Object.freeze(["gym", "mealPrep", "stretch"]);
/** Order of activities inside one day and of operations inside one date. */
const DAY_ORDER = Object.freeze(["shopping", "mealPrep", "gym", "golf", "golfPractice", "golfRound", "stretch"]);
const DEMANDING = new Set(["gym", "mealPrep"]);
// What the plan stores is in English, its notes and what changed too; a message words it in the user's language (wording.mjs).
const TARGET_LABELS = Object.freeze({
  gym: t`Gym`,
  stretch: t`Stretch`,
  mealPrep: t`Meal prep`,
});
const SCHEDULE_LABELS = Object.freeze({
  shopping: t`Shop`,
  mealPrep: t`Meal prep`,
  gym: t`Gym`,
  golf: t`Golf`,
  golfPractice: t`Golf practice`,
  golfRound: t`Golf round`,
  stretch: t`Stretch`,
});
/** What a day says of a session that wasn't planned there and is ruled out all the same. */
const NONE_ON = Object.freeze({ gym: (day) => t`No gym ${day}`, stretch: (day) => t`No stretch ${day}`, mealPrep: (day) => t`No meal prep ${day}` });
const DAY_LOADS = Object.freeze({ light: t`light`, normal: t`normal`, heavy: t`heavy`, unavailable: t`unavailable` });
const LANGUAGE_NAMES = Object.freeze({ sv: t`Swedish`, fi: t`Finnish` });
const MAX_MEAL_PORTIONS = 8;

// ---------------------------------------------------------------------------
// Dates. Plan days are plain YYYY-MM-DD strings (weekly-plan-dates.mjs).

/** The Monday of the week after the one containing `now`, in the plan timezone. */
export function nextWeekStart(now = new Date(), timezone = WEEKLY_PLAN_TIMEZONE) {
  const today = localDateInTimeZone(now, timezone);
  return addDays(today, 7 - weekdayIndex(today));
}

export function isoWeekId(monday) {
  assertIsoDate(monday);
  const thursday = addDays(monday, 3 - weekdayIndex(monday));
  const year = Number(thursday.slice(0, 4));
  const ordinal = Math.round((Date.parse(`${thursday}T00:00:00.000Z`) - Date.UTC(year, 0, 1)) / 86_400_000) + 1;
  const week = Math.floor((ordinal - 1) / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * Exactly `hours` elapsed after display, then rounded up to the next apply
 * check. Elapsed time, not wall-clock time, so a DST night can never shorten
 * the review window; rounding up means the stated time is when the task
 * creation really happens. Stockholm offsets are whole hours, so rounding in
 * UTC lands on the same local quarter hour.
 */
export function computeReviewDeadline(
  displayedAt,
  { hours = DEFAULT_REVIEW_WINDOW_HOURS, roundMinutes = DEFAULT_APPLY_CHECK_MINUTES } = {},
) {
  const displayedMs = Date.parse(displayedAt);
  if (!Number.isFinite(displayedMs)) throw new Error(`Invalid display time: ${displayedAt}`);
  const step = roundMinutes * 60_000;
  return new Date(Math.ceil((displayedMs + hours * 3_600_000) / step) * step).toISOString();
}

/** "21:00 on Saturday 26 Sep" in the plan timezone. */
export function formatLocalDateTime(iso, timezone = WEEKLY_PLAN_TIMEZONE) {
  return momentText(iso, { timezone });
}

// ---------------------------------------------------------------------------
// Inputs.

/**
 * Builds the stored planner inputs for a new proposal. Targets come from the
 * agent when it supplied them, then from the user's usual counts, then from
 * config, so a normal week needs no questions at all. The usual counts are kept
 * beside them (`usual`), so what one week gets never becomes the next week's
 * start. `stretchOnGymDays` says that this week's mobility goes with its gym:
 * one on each gym day, and none elsewhere. `gymOffCompetitions` keeps gym off
 * the days the user competes on; a plan made before that hasn't got it, and
 * keeps its gym where it was. The golf week is not part of
 * these inputs: it comes from the user's own answers (golf-week.mjs), and
 * `golf` stays null until they are complete. A saved practice focus passed as
 * golfPracticeFocus is not that week's focus, so it is accepted and ignored.
 *
 * @param food the food config, needed to give dishes the user added their
 *   own cooking sessions; the foods in its `limits.avoided`, from the user's
 *   memories, are left out as if they had said so for this week
 * @param usual the user's usual week, `{ targets, daysOff?, stretchOnGymDays?, since }` (usualCounts)
 * @param lastPlanned the day each dish was last planned in the weeks before,
 *   `{ mealId: date }`. The catalog takes turns by it (planMenu), and it is
 *   kept here so that a later change to the plan goes by the same
 * @param language the recipe language when the input names none: a saved
 *   preference, else the food config's default
 * @param asked the user asked for this plan in chat, so the counts and dishes
 *   in the input are their request and beat the preferences beside them
 */
export function buildInitialPlanInputs(rawInput = {}, { config, food: foodConfig, weekStart, usual, lastPlanned = {}, language, asked = false } = {}) {
  const input = requireObject(rawInput ?? {}, "Weekly plan input");
  rejectUnknownKeys(input, [
    "weekStart",
    "targets",
    "days",
    "preferences",
    "food",
    "existingTasks",
    "golfPracticeFocus",
    "question",
    "notes",
  ], "weekly plan input");

  const start = input.weekStart ?? weekStart;
  weekDates(start);

  const usualTargets = Object.fromEntries(
    TARGET_KEYS.map((key) => [key, requireTargetCount(usual?.targets[key] ?? config.defaultTargets[key] ?? 0, key, config)]),
  );
  const targets = { ...usualTargets };
  const isOnGymDays = (key) => key === "stretch" && input.targets?.stretch === ON_GYM_DAYS;
  for (const [key, value] of Object.entries(input.targets ?? {})) {
    if (LEGACY_GOLF_TARGETS.includes(key) || isOnGymDays(key)) continue;
    // Unless the user asked for it, a number leaves out the days they never want the activity on.
    targets[requireTargetKey(key)] = Math.min(requireTargetCount(value, key, config), asked ? Infinity : roomIn(usual?.daysOff, key));
  }
  normalizeTextList(input.golfPracticeFocus, "golfPracticeFocus", { max: 5 });
  const preferences = normalizePreferences(input.preferences ?? {}, start, config);
  // Mobility that goes with the gym, from now on or this week, has no days or number of its own, whatever the scheduled job makes of a memory, unless the user asked for another number.
  const goesWithGym = Boolean(usual?.stretchOnGymDays);
  if (goesWithGym || isOnGymDays("stretch")) preferences.stretch = { preferredDays: [], avoidDays: [] };
  const stretchOnGymDays = isOnGymDays("stretch") || (goesWithGym && !(asked && input.targets?.stretch !== undefined && targets.stretch !== targets.gym));
  if (stretchOnGymDays) targets.stretch = targets.gym;

  const inputs = {
    weekStart: start,
    targets,
    usual: {
      targets: usualTargets,
      ...(usual?.daysOff ? { daysOff: structuredClone(usual.daysOff) } : {}),
      ...(goesWithGym ? { stretchOnGymDays: true } : {}),
      since: usual?.since ?? null,
    },
    ...(stretchOnGymDays ? { stretchOnGymDays } : {}),
    gymOffCompetitions: true,
    days: normalizeDayLoads(input.days ?? {}, start),
    skipDays: [],
    preferences: withDaysOff(preferences, usual?.daysOff, start),
    pins: [],
    existing: normalizeExistingTasks(input.existingTasks ?? [], start),
    food: normalizeFoodInput(input.food ?? {}, { language: language ?? defaultLanguage(foodConfig), avoided: foodConfig?.limits?.avoided }),
    golf: null,
    question: normalizeOptionalText(input.question, "question", 280),
    notes: normalizeTextList(input.notes, "notes", { max: 5 }),
  };
  if (asked) {
    setOptional(inputs, "askedCounts", TARGET_KEYS.filter((key) => input.targets?.[key] !== undefined && !isOnGymDays(key)));
    setOptional(inputs, "daysNamed", TARGET_KEYS.filter(isOnGymDays));
  }
  if (foodConfig) {
    const known = [...foodConfig.weeklyMealPlan.meals, ...inputs.food.customMeals, ...inputs.food.addedMeals.filter((meal) => typeof meal === "object")];
    const resolve = (ref) => {
      const meal = known.find((candidate) => candidate.id === ref) ?? findMealByTerm(known, ref);
      if (!meal) throw new Error(`Unknown meal: ${ref}. Use a meal id or pass a complete recipe.`);
      return meal.id;
    };
    inputs.food.addedMeals = inputs.food.addedMeals.map((ref) => (typeof ref === "string" ? resolve(ref) : ref));
    inputs.food.portions = Object.fromEntries(Object.entries(inputs.food.portions).map(([ref, count]) => [resolve(ref), count]));
    const hadBefore = foodConfig.weeklyMealPlan.meals.filter(({ id }) => lastPlanned[id]);
    if (hadBefore.length > 0) inputs.food.lastPlanned = Object.fromEntries(hadBefore.map(({ id }) => [id, lastPlanned[id]]));
    if (asked) for (const ref of inputs.food.addedMeals) wantByName(inputs.food, typeof ref === "string" ? known.find((meal) => meal.id === ref) : ref);
    if (input.targets?.mealPrep === undefined) makeRoomForAddedMeals(inputs, foodConfig, { config, summary: [] });
  }
  return inputs;
}

function defaultLanguage(foodConfig) {
  return foodConfig?.weeklyMealPlan?.defaultLanguage ?? DEFAULT_RECIPE_LANGUAGE;
}

function normalizeDayLoads(days, weekStart) {
  requireObject(days, "days");
  const result = {};
  for (const [ref, value] of Object.entries(days)) {
    const date = resolvePlanDay(ref, weekStart);
    const entry = typeof value === "string" ? { load: value } : requireObject(value, `days.${ref}`);
    rejectUnknownKeys(entry, ["load", "note"], `days.${ref}`);
    const load = String(entry.load ?? "normal").toLowerCase();
    if (!Object.hasOwn(DAY_LOADS, load)) throw new Error(`Unknown day load for ${ref}: ${entry.load}`);
    result[date] = { load, ...(entry.note ? { note: normalizeOptionalText(entry.note, "day note", 120) } : {}) };
  }
  return result;
}

function normalizePreferences(preferences, weekStart, config) {
  requireObject(preferences, "preferences");
  const result = {};
  for (const key of TARGET_KEYS) {
    const fromConfig = config.preferences?.[key] ?? {};
    const supplied = preferences[key] === undefined ? null : requireObject(preferences[key], `preferences.${key}`);
    if (supplied) rejectUnknownKeys(supplied, ["preferredDays", "avoidDays"], `preferences.${key}`);
    result[key] = {
      preferredDays: (supplied?.preferredDays ?? fromConfig.preferredDays ?? []).map((ref) => resolvePlanDay(ref, weekStart)),
      avoidDays: (supplied?.avoidDays ?? fromConfig.avoidDays ?? []).map((ref) => resolvePlanDay(ref, weekStart)),
    };
  }
  for (const key of Object.keys(preferences)) {
    if (!LEGACY_GOLF_TARGETS.includes(key)) requireTargetKey(key);
  }
  return result;
}

/** The preferences with the days the user never wants an activity on. */
function withDaysOff(preferences, daysOff, weekStart) {
  for (const activity of Object.keys(daysOff ?? {})) {
    const off = datesOff(daysOff, activity, weekStart);
    const { preferredDays, avoidDays } = preferences[activity];
    preferences[activity] = { preferredDays: preferredDays.filter((date) => !off.includes(date)), avoidDays: [...new Set([...avoidDays, ...off])].sort() };
  }
  return preferences;
}

const EXISTING_PATTERNS = [
  ["shopping", /^(grocery shopping|groceries|grocery|food shopping|shopping list|buy groceries|matinköp|veckohandla|veckohandling|ruokaostokset|viikon ruokaostokset)\b/],
  ["mealPrep", /^(meal ?prep|matlagning|ruoanlaitto)\b/],
  ["golf", /^(golf|play golf|\d+ holes|driving range|range session|short game|putting practice|chipping practice)\b/],
  ["gym", /^(gym|strength|workout|weights|lifting|styrketräning|kuntosali)\b/],
  ["stretch", /^(stretch|stretching|mobility|yoga|rörlighet|liikkuvuus|venyttely)\b/],
];

/**
 * Conservative: only a title that starts with the activity counts, so "Buy a
 * new gym card" is not mistaken for a gym session. Unrecognized tasks are
 * ignored rather than guessed.
 */
export function classifyExistingTask(title) {
  const normalized = String(title ?? "")
    .toLowerCase()
    .replace(/[—–]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const [activity, pattern] of EXISTING_PATTERNS) {
    if (pattern.test(normalized)) return activity;
  }
  return null;
}

/** Accepts raw Todoist tasks or `{ title, date }` pairs; keeps the user's own open, classified tasks due in the week (todoist-own.mjs). */
export function normalizeExistingTasks(tasks, weekStart) {
  if (!Array.isArray(tasks)) throw new Error("existingTasks must be a list.");
  const dates = new Set(weekDates(weekStart));
  const result = [];
  for (const task of tasks) {
    if (!task || typeof task !== "object") continue;
    if (task.checked === true || task.is_completed === true || task.completed_at || !isTheirs(task)) continue;
    const title = String(task.title ?? task.content ?? "").trim();
    const date = String(task.date ?? task.due?.date ?? "").slice(0, 10);
    if (!title || !dates.has(date)) continue;
    const activity = classifyExistingTask(title);
    if (!activity) continue;
    result.push({ activity, date, title: title.slice(0, 120), ...(activity === "golf" ? { golfKind: classifyGolfTitle(title) } : {}) });
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

const TODOIST_UNREADABLE_NOTE =
  t`I couldn't retrieve your Todoist tasks, so I can't safely rule out duplicates. I'll check again before creating anything, and ask you first if that week already has tasks this plan didn't account for.`;
/** Earlier wordings of the same note, still in stored plans. */
const TODOIST_UNREADABLE_NOTES = Object.freeze([TODOIST_UNREADABLE_NOTE, t`I couldn't read Todoist just now; duplicates are re-checked before anything is created.`]);

/**
 * Has these inputs planned around the user's open Todoist tasks. When those
 * can't be read (null) the plan says so, and its automatic apply waits for an
 * OK if the week turns out to have tasks it didn't count (`existingUnchecked`).
 */
export function countTodoistTasks(inputs, tasks) {
  inputs.notes = inputs.notes.filter((note) => !TODOIST_UNREADABLE_NOTES.includes(note));
  delete inputs.existingUnchecked;
  if (tasks) {
    inputs.existing = normalizeExistingTasks(tasks, inputs.weekStart);
  } else {
    inputs.notes.push(TODOIST_UNREADABLE_NOTE);
    inputs.existingUnchecked = true;
  }
  return inputs;
}

/**
 * A custom meal must be a complete recipe in the week's recipe language
 * (recipes.mjs refuses anything less, saying what is missing). Shopping items
 * here are the user's own explicit additions.
 */
function normalizeFoodInput(food, { language, avoided = [] }) {
  requireObject(food, "food");
  rejectUnknownKeys(food, ["mealIds", "customMeals", "excludeIngredients", "addMeals", "addShopping", "language", "portions"], "food");
  const recipeLanguage = food.language === undefined || food.language === null ? language : requireRecipeLanguage(food.language);
  return {
    language: recipeLanguage,
    mealIds: normalizeTextList(food.mealIds, "food.mealIds", { max: 7 }),
    customMeals: (food.customMeals ?? []).map((meal) => normalizeCustomRecipe(meal, { language: recipeLanguage })),
    excludeIngredients: [...new Set([...normalizeTextList(food.excludeIngredients, "food.excludeIngredients", { max: 20 }).map((term) => term.toLowerCase()), ...avoided])],
    addedMeals: (food.addMeals ?? []).map((ref) => normalizeMealRef(ref, recipeLanguage)),
    removedMealIds: [],
    extraShopping: (food.addShopping ?? []).map((item) => normalizeShoppingItem(item, { language: recipeLanguage })),
    removedShopping: [],
    portions: normalizePortionMap(food.portions ?? {}, "food.portions"),
  };
}

function normalizeMealRef(ref, language) {
  if (typeof ref === "string") return normalizeOptionalText(ref, "meal id", 60);
  return normalizeCustomRecipe(ref, { language });
}

function normalizePortionMap(value, label) {
  requireObject(value, label);
  const result = {};
  for (const [ref, count] of Object.entries(value)) result[ref] = requirePortions(count, ref);
  return result;
}

function requirePortions(value, ref) {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > MAX_MEAL_PORTIONS) {
    throw new Error(`Portions for ${ref} must be a whole number from 1 to ${MAX_MEAL_PORTIONS}.`);
  }
  return count;
}

function requireRecipeLanguage(value) {
  const language = parseRecipeLanguage(value);
  if (!language) throw new Error(`Recipes can be in Swedish (sv) or Finnish (fi), not ${value}.`);
  return language;
}

function normalizeShoppingItem(item, { language } = {}) {
  const value = typeof item === "string" ? { name: item } : requireObject(item, "shopping item");
  rejectUnknownKeys(value, ["name", "section", "quantity"], "shopping item");
  const name = normalizeOptionalText(value.name, "shopping item name", 60);
  if (!name) throw new Error("A shopping item needs a name.");
  // The grocery list is in the recipe language; the user's request may not be.
  if (englishFoodWords(name).length > 0) {
    throw new Error(`Shopping items are written in ${LANGUAGE_NAMES[language] ?? "Swedish"} like the rest of the list: translate "${name}" and run the change again.`);
  }
  return {
    name: capitalize(name),
    section: sectionId(value.section),
    ...(value.quantity ? { quantity: normalizeOptionalText(value.quantity, "shopping quantity", 30) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Planning.

/**
 * @param today the local date the plan is built on, or null. Nothing new is
 *   placed before it, which matters when golf answers arrive after the week
 *   has started.
 * @param newFrom for a plan whose tasks exist: the sessions it has stay on
 *   their days, passed ones too, and only new ones start from this date
 * @param keepDishes for such a plan, when the change is not about the menu:
 *   every session keeps its dish, also one the menu wouldn't offer now
 * @param food the food config, with what the user's memories say about food in
 *   `limits` (food-limits.mjs)
 * @returns the complete plan for one version: targets, the golf week,
 *   day-by-day schedule, food, shopping list and the exact Todoist operations
 *   to create.
 */
export function buildWeeklyPlan(inputs, { config, food: foodConfig, today = null, newFrom = null, keepDishes = false }) {
  const dates = weekDates(inputs.weekStart);
  const notes = [...inputs.notes];
  const golf = golfWeekOf(inputs, { config, today });
  const golfDays = new Map((golf?.days ?? []).map((day) => [day.date, day]));
  // Every meal-prep session cooks a dish with a complete recipe, so there are
  // never more sessions than such dishes.
  const menu = planMenu(inputs, foodConfig, { newFrom, keepDishes });
  const wantedMealPrep = Math.max(0, inputs.targets.mealPrep - inputs.existing.filter((entry) => entry.activity === "mealPrep").length);
  if (wantedMealPrep > menu.dishes) {
    const left = menu.dishes === 1 ? t`Only ${menu.dishes} dish with a complete recipe is left` : t`Only ${menu.dishes} dishes with a complete recipe are left`;
    notes.push(t`${menu.unfit.size > 0 ? left : t`${left} after your changes`}, so meal prep is ${menu.dishes} instead of ${wantedMealPrep}. Name a dish or send me a recipe to add one.`);
  }
  const placements = schedulePlacements({ dates, inputs, notes, golfDays, today, newFrom, menu });
  const mealPrepDates = placements.filter((entry) => entry.activity === "mealPrep").map((entry) => entry.date).sort();
  const { food: foodPlan, recipes } = planFood({ placements, menu, notes, target: inputs.targets.mealPrep });
  const shopping = planShopping({ inputs, foodPlan, recipes });
  const existingShopping = inputs.existing.find((entry) => entry.activity === "shopping");
  const shoppingDate = shopping.itemCount > 0 ? shoppingDay({ dates, inputs, golf, cooking: mealPrepDates[0], today }) : null;
  shopping.date = shoppingDate;
  if (shoppingDate && !existingShopping) shopping.later = listsForLater({ inputs, foodPlan, recipes });
  if (shoppingDate && existingShopping) {
    notes.push(t`A grocery task is already in Todoist (${existingShopping.title}), so no new one is added.`);
  }

  const schedule = dates.map((date) => ({
    date,
    weekday: weekdayName(date),
    activities: [
      ...inputs.existing
        .filter((entry) => entry.date === date)
        .map((entry) => ({ activity: entry.activity, status: "existing", title: entry.title })),
      ...(GOLF_ROLES_WITH_TASKS.includes(golfDays.get(date)?.role) ? [{ activity: "golf", status: "new" }] : []),
      ...placements
        .filter((entry) => entry.date === date)
        .map((entry) => ({ activity: entry.activity, status: "new" })),
      ...(shoppingDate === date && !existingShopping ? [{ activity: "shopping", status: "new" }] : []),
    ].sort((a, b) => DAY_ORDER.indexOf(a.activity) - DAY_ORDER.indexOf(b.activity)),
  }));

  const operations = buildOperations({
    inputs,
    config,
    placements,
    golf,
    golfDays,
    recipes,
    shopping,
    createShoppingTask: Boolean(shoppingDate && !existingShopping),
    areTasks: Boolean(newFrom),
  });

  return {
    weekStart: inputs.weekStart,
    weekEnd: dates[6],
    targets: { ...inputs.targets, ...(inputs.stretchOnGymDays ? { stretch: [...inputs.existing, ...placements].filter((entry) => entry.activity === "stretch").length } : {}) },
    ...(golf ? { golf } : {}),
    placements,
    schedule,
    food: foodPlan,
    shopping,
    operations,
    notes,
    question: inputs.question,
  };
}

/** The golf week for these inputs, or null for a plan without one. */
export function golfWeekOf(inputs, { config, today = null }) {
  return inputs.golf
    ? deriveGolfWeek({
        golf: inputs.golf,
        weekStart: inputs.weekStart,
        existing: inputs.existing.filter((entry) => entry.activity === "golf"),
        dayLoads: inputs.days,
        skipDays: inputs.skipDays,
        today,
        config,
      })
    : null;
}

function schedulePlacements({ dates, inputs, notes, golfDays, today, newFrom, menu }) {
  const shopDays = shoppingDays({ dates, inputs, from: newFrom ?? today });
  const occupancy = new Map(dates.map((date) => [date, new Set()]));
  for (const entry of inputs.existing) {
    if (entry.activity !== "shopping") occupancy.get(entry.date)?.add(entry.activity);
  }
  const placements = [];

  const blocked = (activity, date, { explicit = false, task = false } = {}) => {
    if (!occupancy.has(date) || occupancy.get(date).has(activity)) return true;
    if (task) return false;
    if ((today && date < today) || (newFrom && date < newFrom)) return true;
    return !explicit && keepsOff(inputs, activity, date);
  };
  // A meal-prep session keeps its dish across revisions, and a gym or
  // stretching session that is already a task keeps its exercises.
  const place = (activity, date, explicit, { mealId = null, session = null } = {}) => {
    occupancy.get(date).add(activity);
    placements.push({ activity, date, ...(explicit ? { explicit: true } : {}), ...(mealId ? { mealId } : {}), ...(session ? { session } : {}) });
  };
  const keepsDish = (pin) => Number(menu.keeps(pin));
  // Mobility that goes with the gym is on every day that has gym, the user's own session too, and nowhere else but where
  // they put it themselves. What is a task already stays: a change takes away what no longer belongs there.
  const placeOnGymDays = () => {
    for (const date of dates) {
      const pin = inputs.pins.find((entry) => entry.activity === "stretch" && entry.date === date);
      const task = Boolean(newFrom && pin);
      if (!task && !pin?.explicit && !occupancy.get(date).has("gym")) continue;
      if (!blocked("stretch", date, { explicit: pin?.explicit, task })) place("stretch", date, pin?.explicit, { session: pin?.session });
    }
  };

  for (const activity of PLACEMENT_ORDER) {
    if (activity === "stretch" && inputs.stretchOnGymDays) {
      placeOnGymDays();
      continue;
    }
    const target = inputs.targets[activity];
    const existingCount = inputs.existing.filter((entry) => entry.activity === activity).length;
    let need = Math.max(0, target - existingCount);
    if (activity === "mealPrep") need = Math.min(need, menu.dishes);

    const pins = inputs.pins
      .filter((pin) => pin.activity === activity)
      .sort(
        (a, b) =>
          keepsDish(b) - keepsDish(a) ||
          Number(Boolean(b.explicit)) - Number(Boolean(a.explicit)) ||
          a.date.localeCompare(b.date),
      );
    for (const pin of pins) {
      if (need === 0) break;
      if (blocked(activity, pin.date, { explicit: pin.explicit, task: Boolean(newFrom) })) continue;
      place(activity, pin.date, pin.explicit, { mealId: activity === "mealPrep" ? pin.mealId : null, session: pin.session });
      need -= 1;
    }

    const reluctant = [];
    const room = () => (activity === "gym" ? gymRoom(inputs, dates.filter((date) => occupancy.get(date).has("gym"))) : Infinity);
    const isShort = need > room();
    while (need > 0) {
      const isFull = room() === 0;
      const open = rankDays(activity, dates.filter((date) => !isFull && !blocked(activity, date)), { dates, inputs, occupancy, golfDays, shopDays });
      if (open.length === 0) {
        const count = placements.filter((entry) => entry.activity === activity).length + existingCount;
        const skipped = dates.filter((date) => !occupancy.get(date).has(activity) && isSkipped(inputs, activity, date));
        const label = SCHEDULE_LABELS[activity].toLowerCase();
        notes.push(
          activity === "gym" && competitionDays(inputs).length > 0
            ? fewerForCompetitions(count, target, { inputs, isFull })
            : skipped.length > 0
              ? t`Only room for ${count} of ${target} ${label} sessions, as you skip ${skipped.map(shortWeekday).join(", ")}.`
              : t`Only room for ${count} of ${target} ${label} sessions.`,
        );
        break;
      }
      // In a week that can't have them all, the day before a competition is the last to get one.
      const date = (isShort && open.find((day) => !hasCompetition(inputs, addDays(day, 1)))) || open[0];
      place(activity, date, false);
      if (isAvoided(inputs, activity, date)) reluctant.push(date);
      need -= 1;
    }
    const [competing, avoided] = [true, false].map((competes) => reluctant.filter((date) => (activity === "gym" && hasCompetition(inputs, date)) === competes).sort());
    if (competing.length > 0) notes.push(alsoOnCompetition(competing, target));
    if (avoided.length > 0) notes.push(t`${SCHEDULE_LABELS[activity]} is on ${avoided.map(shortWeekday).join(", ")} too, which you usually avoid: ${target} sessions don't fit otherwise.`);
  }

  return placements.sort(
    (a, b) => a.date.localeCompare(b.date) || DAY_ORDER.indexOf(a.activity) - DAY_ORDER.indexOf(b.activity),
  );
}

/** The days a session could go on, the best first. */
function rankDays(activity, days, context) {
  const preferred = context.inputs.preferences[activity]?.preferredDays ?? [];
  return days
    .map((date) => ({ date, cost: placementCost(activity, date, context), preferenceRank: rankOf(preferred, date) }))
    .filter((candidate) => Number.isFinite(candidate.cost))
    .sort((a, b) => a.cost - b.cost || a.preferenceRank - b.preferenceRank || weekdayIndex(a.date) - weekdayIndex(b.date))
    .map((candidate) => candidate.date);
}

/** Whether the user skips the whole day, or just this activity on it. */
const isSkipped = (inputs, activity, date) => inputs.skipDays.includes(date) || (inputs.skipped?.[activity]?.includes(date) ?? false);
const isAvoided = (inputs, activity, date) => (activity === "gym" && hasCompetition(inputs, date)) || (inputs.preferences[activity]?.avoidDays.includes(date) ?? false);

/**
 * Whether the user competes on a day, so that gym keeps off it
 * (`gymOffCompetitions`): they said so, or a golf task of theirs in Todoist
 * does. One they only might play doesn't count.
 */
export function hasCompetition(inputs, date) {
  if (!inputs.gymOffCompetitions) return false;
  const isSaid = inputs.golf?.rounds.some((round) => round.date === date && round.competition);
  return isSaid || inputs.existing.some((entry) => entry.activity === "golf" && entry.date === date && entry.golfKind === "competition");
}

const competitionDays = (inputs) => weekDates(inputs.weekStart).filter((date) => hasCompetition(inputs, date));

/** The most days a week has with gym or a competition: one stays free from both. */
const MOST_BUSY_DAYS = 6;

/**
 * How many more gym sessions the planner may put in the week beside its
 * competitions. There is no limit in a week without any, nor when the user
 * asked for their number of sessions in it.
 * @param gymDays the days that have gym already
 */
function gymRoom(inputs, gymDays) {
  const competitions = competitionDays(inputs);
  if (competitions.length === 0 || inputs.askedCounts?.includes("gym")) return Infinity;
  return Math.max(0, MOST_BUSY_DAYS - new Set([...competitions, ...gymDays]).size);
}

/** Why a week with competitions has fewer gym sessions than it should: another day would leave none free (`isFull`), or there is none. */
function fewerForCompetitions(count, target, { inputs, isFull }) {
  const days = competitionDays(inputs).map(shortWeekday).join(", ");
  return isFull
    ? t`Only ${count} of ${target} gym sessions: you compete on ${days}, and one day stays free for recovery.`
    : t`Only room for ${count} of ${target} gym sessions, as you compete on ${days}.`;
}

/** Why gym is on a competition day: the user asked for a number of sessions that needs it. */
export const alsoOnCompetition = (dates, target) => t`Gym is on ${dates.map(shortWeekday).join(", ")} too, although you compete then: ${target} sessions don't fit otherwise.`;

/**
 * Another day for the gym on days the user now competes on. Each session keeps
 * its exercises, and those with much leg work choose first: the day before a
 * competition, or beside another of them, only when no other day is left. Then
 * it still trades exercises with a lighter one (assignGymSessions).
 *
 * @param sessions the gym sessions on those days
 * @param others everything else the week has, `{ activity, date, session }`
 * @param isOpen whether a day can have gym at all
 * @param coming how many more sessions this change asks for: they need a day
 *   as well
 * @returns `{ session, to, isFull }` for each, `to` null when the week has no
 *   day for it
 */
function gymAroundCompetitions(sessions, others, { inputs, config, isOpen, coming }) {
  const dates = weekDates(inputs.weekStart);
  const golfDays = new Map((golfWeekOf(inputs, { config })?.days ?? []).map((day) => [day.date, day]));
  const occupancy = new Map(dates.map((date) => [date, new Set(others.filter((entry) => entry.date === date && entry.activity !== "shopping").map((entry) => entry.activity))]));
  const names = legSessions(gymWeek(config.activities.gym, inputs.weekStart).sessions);
  const hasLegs = (entry) => entry.activity === "gym" && names.has(entry.session);
  const legDays = others.filter(hasLegs).map((entry) => entry.date);
  return [...sessions]
    .sort((a, b) => Number(hasLegs(b)) - Number(hasLegs(a)) || a.date.localeCompare(b.date))
    .map((session) => {
      const legs = hasLegs(session);
      const isFull = gymRoom(inputs, dates.filter((date) => occupancy.get(date).has("gym"))) === 0;
      const suits = (date) => isOpen(date) && !occupancy.get(date).has("gym") && !hasCompetition(inputs, date);
      const days = isFull ? [] : rankDays("gym", dates.filter(suits), { dates, inputs, occupancy, golfDays });
      const forLegs = legs ? days.filter((date) => !hasCompetition(inputs, addDays(date, 1))) : [];
      const isBeside = (date) => [-1, 1].some((step) => legDays.includes(addDays(date, step)));
      const to = days.length > coming ? (forLegs.find((date) => !isBeside(date)) ?? forLegs[0] ?? days[0]) : null;
      if (to) occupancy.get(to).add("gym");
      if (to && legs) legDays.push(to);
      return { session, to, isFull };
    });
}

/** Whether the whole day is off this week: the user skips it, or isn't available. */
const isDayOff = (inputs, date) => inputs.skipDays.includes(date) || inputs.days[date]?.load === "unavailable";
/** Whether they don't want this one activity on a day: they skip it there, or usually avoid it and asked for no number of it. */
const isUnwanted = (inputs, activity, date) => (inputs.skipped?.[activity]?.includes(date) ?? false) || (isAvoided(inputs, activity, date) && !inputs.askedCounts?.includes(activity));

/**
 * Whether the planner puts nothing of an activity on a day: the user skips it,
 * isn't available or usually avoids it. A number of sessions they asked for
 * comes before what they usually avoid: then such a day is only the last
 * choice (placementCost). What they put on a day themselves always stands.
 */
export const keepsOff = (inputs, activity, date) => isDayOff(inputs, date) || isUnwanted(inputs, activity, date);

/**
 * How well a session fits a day, lower is better.
 *
 * @param occupancy date → the activities planned that day so far
 * @param golfDays date → the golf week's day
 * @param shopDays the days the groceries can be bought on
 */
export function placementCost(activity, date, { dates, inputs, occupancy, golfDays, shopDays = null }) {
  const index = weekdayIndex(date);
  const on = (offset, type) => occupancy.get(addDays(date, offset))?.has(type) ?? false;
  const golf = (offset) => golfLoad(addDays(date, offset), { golfDays, occupancy });
  const golfToday = golf(0);
  const golfBefore = golf(-1);
  const golfAfter = golf(1);
  const activitiesToday = occupancy.get(date).size + (golfToday.load && !on(0, "golf") ? 1 : 0);
  const sameTypeGaps = dates
    .filter((other) => other !== date && occupancy.get(other).has(activity))
    .map((other) => Math.abs(weekdayIndex(other) - index));
  const load = inputs.days[date]?.load ?? "normal";
  let cost = 0.5 * activitiesToday;

  if (load === "heavy") cost += DEMANDING.has(activity) ? 6 : 2;
  if (load === "light" && DEMANDING.has(activity)) cost -= 1;
  if (inputs.preferences[activity]?.preferredDays.includes(date)) cost -= 4;
  if (isAvoided(inputs, activity, date)) cost += 100;

  // Golf is physical load: no gym on a round day or the day before a
  // competition, little next to a full round, and the golf-free day stays a
  // recovery day when the week allows it.
  switch (activity) {
    case "gym":
      if (golfToday.load === "high") cost += 8;
      if (golfAfter.competition) cost += 8;
      else if (golfBefore.load === "high" || golfAfter.load === "high") cost += 3;
      if (golfToday.load === "medium") cost += 2;
      if (golfToday.rest) cost += 3;
      for (const gap of sameTypeGaps) cost += gap === 1 ? 5 : gap === 2 ? 1 : 0;
      // Two gym days in a row straight into a competition come after every other choice.
      if ((on(-1, "gym") && hasCompetition(inputs, addDays(date, 1))) || (on(1, "gym") && hasCompetition(inputs, addDays(date, 2)))) cost += 6;
      break;
    case "mealPrep": {
      if (on(0, "gym")) cost += 2;
      if (golfToday.load === "high") cost += 2;
      for (const gap of sameTypeGaps) cost += gap < 2 ? 6 : gap === 2 ? 1 : 0;
      // Spread sessions evenly with the first one early in the week.
      const ideal = Math.round((sameTypeGaps.length * 7) / Math.max(1, inputs.targets.mealPrep));
      cost += 0.75 * Math.abs(index - ideal);
      // The groceries are bought the day before, unless the user likes to cook on just this day.
      if (shopDays && !shopDays.some((day) => day < date) && !inputs.preferences.mealPrep?.preferredDays.includes(date)) cost += 5;
      break;
    }
    case "stretch":
      if (on(-1, "gym") || golfBefore.load === "high") cost -= 1;
      if (activitiesToday >= 2) cost += 1;
      for (const gap of sameTypeGaps) cost += gap === 1 ? 2 : 0;
      break;
    default:
      break;
  }

  return cost;
}

/**
 * How much golf a day carries: `high` for a full round or competition,
 * `medium` for a 9-hole round, a lesson or a full practice, `low` for a light
 * one. A golf task already in Todoist counts too, by its title.
 */
function golfLoad(date, { golfDays, occupancy }) {
  const day = golfDays.get(date);
  if (!day) return { load: occupancy.get(date)?.has("golf") ? "medium" : null, competition: false, rest: false };
  switch (day.role) {
    case "competition":
      return { load: "high", competition: true, rest: false };
    case "round":
      return { load: (day.holes ?? 18) >= 18 ? "high" : "medium", competition: false, rest: false };
    case "existing": {
      // The user's own words about that day beat the task title.
      const round = day.round;
      const playing = round ? round.competition || (round.holes ?? 18) >= 18 : ["round", "competition"].includes(day.existingKind);
      return {
        load: playing ? "high" : "medium",
        competition: round ? round.competition : day.existingKind === "competition",
        rest: false,
      };
    }
    case "lesson":
      return { load: "medium", competition: false, rest: false };
    case "practice":
      return { load: day.intensity === "light" || day.intensity === "prep" ? "low" : "medium", competition: false, rest: false };
    case "rest":
      return { load: null, competition: false, rest: true };
    default:
      return { load: null, competition: false, rest: false };
  }
}

/** The days the week's groceries can be bought on: the day of the user's own grocery task, or every one that isn't off. */
function shoppingDays({ dates, inputs, from }) {
  const own = inputs.existing.filter((entry) => entry.activity === "shopping").map((entry) => entry.date);
  return own.length > 0 ? own : dates.filter((date) => (!from || date >= from) && !keepsOff(inputs, "shopping", date));
}

/**
 * The day to shop: in time for the first cooking, so the last good day before
 * it. A busy day, or one with a full round or a competition, is taken only
 * when the cooking's own day is no better; one that is off never is. Without
 * cooking, the first free day.
 */
export function shoppingDay({ dates, inputs, golf, cooking, today }) {
  const open = dates.filter((date) => !today || date >= today);
  const free = open.filter((date) => !keepsOff(inputs, "shopping", date));
  if (!cooking) return free[0] ?? open[0] ?? dates[6];
  const golfDays = new Map((golf?.days ?? []).map((day) => [day.date, day]));
  const isFull = (date) => inputs.days[date]?.load === "heavy" || golfLoad(date, { golfDays, occupancy: new Map() }).load === "high";
  const good = free.filter((date) => date <= cooking && !isFull(date));
  return good.findLast((date) => date < cooking) ?? good[0] ?? free.findLast((date) => date < cooking) ?? cooking;
}

/**
 * Which dishes this week can be cooked: every recipe that is complete in the
 * week's language and not removed or excluded. The queue fills free sessions
 * in order: dishes the user added, then their preferred meals, then the
 * catalog, which takes turns: a dish never planned, then the one planned
 * longest ago (`food.lastPlanned`). Dishes the user added that cannot be
 * cooked are reported, never planned without a recipe.
 *
 * A dish with a food the user's sensitive memories rule out (`unfit`) is left
 * out too, unless they want it anyway. The plan never says which food it is.
 */
function planMenu(inputs, foodConfig, { newFrom = null, keepDishes = false } = {}) {
  const language = inputs.food.language ?? defaultLanguage(foodConfig);
  const catalog = foodConfig.weeklyMealPlan.meals;
  const known = [...catalog, ...inputs.food.customMeals, ...inputs.food.addedMeals.filter((meal) => typeof meal === "object")];
  const byId = new Map(known.map((meal) => [meal.id, meal]));
  const removed = new Set(inputs.food.removedMealIds);
  const issues = [];
  const wantedAnyway = inputs.food.anywayMealIds ?? [];
  const ruledOut = foodConfig.limits?.unfitAmong(known) ?? [];
  const unfit = new Set(ruledOut.filter((id) => !wantedAnyway.includes(id)));
  const nameOf = (id) => localizedMealName(byId.get(id), language);
  const unfitNote = (id) => t`${nameOf(id)} isn't planned: it has a food you've asked me to leave out. Say "Cook ${nameOf(id)} anyway" to have it.`;
  const isWanted = (id) => !removed.has(id) && !exclusionOf(byId.get(id), inputs.food) && recipeIssues(byId.get(id), language).length === 0;

  const added = [];
  for (const ref of inputs.food.addedMeals) {
    const meal = typeof ref === "string" ? byId.get(ref) ?? findMealByTerm(known, ref) : ref;
    if (!meal) throw new Error(`Unknown meal: ${ref}. Use a meal id or pass a complete recipe.`);
    if (removed.has(meal.id) || added.includes(meal.id)) continue;
    const problems = recipeIssues(meal, language);
    if (problems.length > 0) {
      issues.push(t`${problems[0]} Send me the whole recipe (ingredients with amounts and the steps) to cook it.`);
      continue;
    }
    const exclusion = exclusionOf(meal, inputs.food);
    if (exclusion) {
      const { term, ingredient } = exclusion;
      const name = localizedMealName(meal, language);
      issues.push(
        ingredient
          ? t`${name} isn't planned: it has ${localizedIngredientName(ingredient, language)}, and you said no ${term}. Say "Allow ${term}" to cook it.`
          : t`${name} isn't planned: you said no ${term}. Say "Allow ${term}" to cook it.`,
      );
      continue;
    }
    if (unfit.has(meal.id)) {
      issues.push(unfitNote(meal.id));
      continue;
    }
    added.push(meal.id);
  }
  const preferred = inputs.food.mealIds.filter((id) => byId.has(id));
  for (const id of preferred) {
    const meal = byId.get(id);
    if (meal.custom === undefined && typeof meal.name === "string" && !removed.has(id)) {
      issues.push(t`${recipeIssues(meal, language)[0]} Send me the whole recipe to cook it.`);
    }
  }
  const { lastPlanned = {} } = inputs.food;
  const inTurn = catalog.map((meal) => meal.id).sort((a, b) => (lastPlanned[a] ?? "").localeCompare(lastPlanned[b] ?? ""));
  const queue = [...new Set([...added, ...preferred, ...inTurn])].filter((id) => isWanted(id) && !unfit.has(id));
  const eligible = new Set(queue);
  // What has been cooked was cooked, whatever the menu is now, and what a memory says since changes no task by itself.
  const keeps = ({ date, mealId }) => eligible.has(mealId) || Boolean(newFrom && byId.has(mealId) && (keepDishes || date < newFrom || isWanted(mealId)));
  const cooking = (inputs.pins ?? []).filter((pin) => pin.activity === "mealPrep");
  const kept = cooking.filter(keeps).map((pin) => pin.mealId);
  for (const { mealId } of cooking.filter((pin) => unfit.has(pin.mealId) && isWanted(pin.mealId) && !(newFrom && pin.date < newFrom))) {
    issues.push(newFrom ? t`${nameOf(mealId)} has a food you've asked me to leave out, but its task is already there. Say "Swap ${nameOf(mealId)}" for another dish.` : unfitNote(mealId));
  }
  return {
    language,
    byId,
    known,
    added,
    queue,
    unfit,
    anyway: ruledOut.filter((id) => !unfit.has(id)),
    limitsNote: foodConfig.limits?.note ?? null,
    /** Whether a session (`date`, `mealId`) keeps the dish it has. */
    keeps,
    /** How many sessions there are dishes for. */
    dishes: new Set([...queue, ...kept]).size,
    issues: [...new Set(issues)],
    portionsFor: (meal) => inputs.food.portions?.[meal.id] ?? meal.portions ?? meal.servings,
  };
}

/**
 * Gives each meal-prep session its dish: a session keeps the dish it had in
 * the version the user saw while that dish is still possible, so changing one
 * meal changes only that session. Then each recipe is scaled once; the cooking
 * task and the grocery list both use the result.
 */
function planFood({ placements, menu, notes, target }) {
  const sessions = placements.filter((entry) => entry.activity === "mealPrep");
  const used = new Set();
  for (const session of sessions) {
    if (menu.keeps(session) && !used.has(session.mealId)) used.add(session.mealId);
    else delete session.mealId;
  }
  for (const session of sessions) {
    if (session.mealId) continue;
    // There are never more sessions than dishes in the queue (schedulePlacements caps them).
    session.mealId = menu.queue.find((id) => !used.has(id));
    used.add(session.mealId);
  }

  const recipes = new Map();
  const prep = sessions.map((session) => {
    const meal = menu.byId.get(session.mealId);
    const recipe = resolveRecipe(meal, { language: menu.language, portions: menu.portionsFor(meal) });
    recipes.set(session.date, recipe);
    return {
      date: session.date,
      mealId: meal.id,
      name: recipe.name,
      portions: recipe.portions,
      ...(recipe.minutes ? { minutes: recipe.minutes } : {}),
      ingredients: recipe.ingredients
        .filter((ingredient) => !ingredient.water)
        .map((ingredient) => ({
          name: capitalize(ingredient.forms[0]),
          ...(ingredient.toTaste ? { toTaste: true } : { amount: ingredient.amount, unit: ingredient.unit }),
        })),
    };
  });

  for (const id of menu.added) {
    if (!used.has(id)) {
      notes.push(t`${localizedMealName(menu.byId.get(id), menu.language)} isn't planned: there's no free meal-prep session. Say "Meal prep ${target + 1} times" to cook it too.`);
    }
  }
  notes.push(...menu.issues);
  for (const { mealId, name } of prep) if (menu.anyway.includes(mealId)) notes.push(t`${name} has a food you've asked me to leave out. It's here because you want it anyway.`);
  if (prep.length > 0 && menu.limitsNote) notes.push(menu.limitsNote);
  return { food: { language: menu.language, prep }, recipes };
}

/** The dish a word names, also inflected or by its kind ("laxen", "fish") when that can only be one of them. */
function findMealByTerm(meals, term) {
  const named = meals.find((meal) => termMatches(term, mealNames(meal)));
  if (named) return named;
  const possible = meals.filter((meal) => isFood(term, namesOfMeal(meal)));
  return possible.length === 1 ? possible[0] : null;
}

/**
 * What rules a dish out: a food the user excluded, and the ingredient that is
 * it, or null when only the dish is called that. An ingredient they allowed
 * doesn't count ("no meat, but chicken is fine"), nor does what a dish they
 * asked for is called ("the salmon after all"), nor anything in one they want
 * whatever is in it.
 *
 * @returns `{ term, ingredient }`, or null for a dish that can be cooked
 */
function exclusionOf(meal, { excludeIngredients, allowIngredients = [], exemptMealIds = [], anywayMealIds = [] }) {
  if (anywayMealIds.includes(meal.id)) return null;
  const isCalled = (term) => isFood(term, namesOfMeal(meal));
  for (const term of excludeIngredients) {
    if (exemptMealIds.includes(meal.id) && isCalled(term)) continue;
    const found = (meal.ingredients ?? []).filter((ingredient) => isFood(term, namesOfIngredient(ingredient)));
    const ingredient = found.find((entry) => !allowIngredients.some((allowed) => isFood(allowed, namesOfIngredient(entry)))) ?? null;
    if (ingredient || (found.length === 0 && isCalled(term))) return { term, ingredient };
  }
  return null;
}

/** A dish the user asks for is wanted whatever they said before about what it is called. Something else in it they may not have thought of. */
function wantByName(food, meal) {
  if (!food.excludeIngredients.some((term) => isFood(term, namesOfMeal(meal)))) return;
  food.exemptMealIds = [...new Set([...(food.exemptMealIds ?? []), meal.id])];
}

/** The user rules a food out: the newest word, so it also ends what was allowed or asked for before. */
function excludeFood(food, term, meals) {
  const about = foodIn(meals, term);
  food.excludeIngredients = [...new Set([...food.excludeIngredients, term])];
  setOptional(food, "allowIngredients", (food.allowIngredients ?? []).filter((allowed) => !foodIn(meals, allowed).some((entry) => about.includes(entry))));
  const isRuledOut = (id) => meals.some((meal) => meal.id === id && exclusionOf(meal, { excludeIngredients: [term] }));
  setOptional(food, "exemptMealIds", (food.exemptMealIds ?? []).filter((id) => !isRuledOut(id)));
  setOptional(food, "anywayMealIds", (food.anywayMealIds ?? []).filter((id) => !isRuledOut(id)));
}

/**
 * The user allows a food again. What was excluded for it alone is lifted, in
 * whatever words ("lax", then "salmon is fine"); a wider exclusion stays for
 * the rest ("no meat", then "chicken is fine").
 *
 * @returns whether anything had excluded it
 */
function allowFood(food, term, meals) {
  const allowed = foodIn(meals, term);
  const isAllowed = (entry) => allowed.includes(entry);
  const lifted = food.excludeIngredients.filter((excluded) => {
    const about = foodIn(meals, excluded);
    return excluded === term || (about.length > 0 && about.every(isAllowed));
  });
  food.excludeIngredients = food.excludeIngredients.filter((excluded) => !lifted.includes(excluded));
  const isStillExcluded = food.excludeIngredients.some((excluded) => foodIn(meals, excluded).some(isAllowed));
  if (isStillExcluded) food.allowIngredients = [...new Set([...(food.allowIngredients ?? []), term])];
  return lifted.length > 0 || isStillExcluded;
}

/** The ingredients of these meals that are the food a term names. */
const foodIn = (meals, term) => meals.flatMap((meal) => meal.ingredients ?? []).filter((ingredient) => isFood(term, namesOfIngredient(ingredient)));

/** The week's one grocery list: the scaled recipes, the user's additions, minus what they already have. */
function planShopping({ inputs, foodPlan, recipes, sessions = foodPlan.prep }) {
  return buildShoppingList({
    dishes: sessions.map((session) => ({ mealId: session.mealId, date: session.date, recipe: recipes.get(session.date) })),
    extras: inputs.food.extraShopping,
    removed: inputs.food.removedShopping,
    language: foodPlan.language,
  });
}

/**
 * The same list for a plan that is only created once some of its days have
 * passed: from each cooking on (`cooking`), and the user's own items alone
 * (null). They are stored with the plan, so what is created late is as fixed
 * as the rest of it.
 */
function listsForLater({ inputs, foodPlan, recipes }) {
  const { prep, language } = foodPlan;
  const items = inputs.food.extraShopping.map((item) => item.name);
  const from = [...prep.map((session) => session.date).sort(), ...(items.length > 0 ? [null] : [])];
  return from.map((cooking) => {
    const sessions = cooking ? prep.filter((session) => session.date >= cooking) : [];
    const task = shoppingTask(planShopping({ inputs, foodPlan, recipes, sessions }), { weekdayOf: (date) => localWeekday(weekdayIndex(date), language) });
    return { cooking, ...task, dishes: Object.fromEntries(sessions.map(({ mealId, portions }) => [mealId, portions])), items };
  });
}

/**
 * The grocery list of a plan whose day for it has passed: what the cooking
 * that is left needs, on a day in time for that. Null while the list isn't
 * late, and when nothing is left to buy.
 *
 * @returns `{ opId, date, payload, dishes, items }`
 */
export function lateGroceries({ plan, inputs }, today) {
  const { date: shown, later = [] } = plan.shopping;
  if (!shown || shown >= today || today > plan.weekEnd) return null;
  const cooking = plan.food.prep.map((session) => session.date).filter((date) => date >= today).sort()[0] ?? null;
  const list = later.find((entry) => entry.cooking === cooking);
  if (!list) return null;
  const { content, description, dishes, items } = list;
  const date = shoppingDay({ dates: weekDates(plan.weekStart), inputs, golf: plan.golf, cooking, today });
  return { opId: `shopping:${date}`, date, payload: buildTodoistCreatePlan({ content, description, dueString: date }).payload, dishes, items };
}

/**
 * The grocery task for some cooking sessions (`mealId`, `date`, `portions`) and
 * some of the user's own items, in a plan whose tasks exist. `extra` when it
 * adds to a list that can't change any more.
 */
export function planGroceryTask({ inputs, sessions, items, food: foodConfig, extra = false }) {
  const { byId, language } = planMenu(inputs, foodConfig);
  const shopping = buildShoppingList({
    dishes: sessions.map(({ mealId, date, portions }) => ({ mealId, date, recipe: resolveRecipe(byId.get(mealId), { language, portions }) })),
    extras: items,
    removed: inputs.food.removedShopping,
    language,
  });
  return shoppingTask(shopping, { weekdayOf: (date) => localWeekday(weekdayIndex(date), language), extra });
}

/** "round" or "competition" when golf of that kind is planned or already in Todoist on `date`. */
function golfEventOn(date, { golfDays, inputs }) {
  const day = golfDays.get(date);
  if (day) {
    if (day.role === "competition" || day.role === "round") return day.role;
    if (day.role === "existing") {
      if (day.round) return day.round.competition ? "competition" : "round";
      if (["round", "competition"].includes(day.existingKind)) return day.existingKind;
    }
    return null;
  }
  const entry = inputs.existing.find(
    (candidate) => candidate.date === date && candidate.activity === "golf" && ["round", "competition"].includes(candidate.golfKind),
  );
  return entry?.golfKind ?? null;
}

function buildOperations({ inputs, config, placements, golf, golfDays, recipes, shopping, createShoppingTask, areTasks }) {
  const activities = config.activities;
  const operations = [];
  const golfTomorrow = (date) => golfEventOn(addDays(date, 1), { golfDays, inputs });
  const daysOf = (activity) => placements.filter((entry) => entry.activity === activity).map((entry) => entry.date);
  const keptOf = (activity) => new Map(placements.filter((entry) => entry.activity === activity && entry.session).map((entry) => [entry.date, entry.session]));
  const gym = gymWeek(activities.gym, inputs.weekStart);
  const keptGym = keptOf("gym");
  // In a plan that has gym on competition days as well, one is like any other round here.
  const golfNear = (date) => ([date, addDays(date, 1)].some((day) => hasCompetition(inputs, day)) ? "competition" : golfTomorrow(date) && "round");
  const gymSessions = assignGymSessions(daysOf("gym"), gym.sessions, { golfNear, kept: keptGym, isFixed: (date) => areTasks && keptGym.has(date) });
  // A session has a mobility routine that goes with it; a task keeps the one it has.
  const nameOf = (id) => activities.stretch.routines.find((routine) => routine.id === id)?.name;
  const paired = [...gymSessions].filter(([, session]) => session.mobility).map(([date, session]) => [date, nameOf(session.mobility)]);
  const routines = assignSessions(daysOf("stretch"), activities.stretch.routines, new Map(areTasks ? [...paired, ...keptOf("stretch")] : [...keptOf("stretch"), ...paired]));
  const hasGym = (date) => gymSessions.has(date) || inputs.existing.some((entry) => entry.activity === "gym" && entry.date === date);

  const add = (activity, date, content, description) => {
    const plan = buildTodoistCreatePlan({ content, description, dueString: date });
    operations.push({
      opId: `${activity}:${date}`,
      kind: "create-task",
      activity,
      date,
      payload: plan.payload,
    });
  };

  if (createShoppingTask) {
    const task = shoppingTask(shopping, { weekdayOf: (date, language) => localWeekday(weekdayIndex(date), language) });
    add("shopping", shopping.date, task.content, task.description);
  }

  // One main golf task per golf day; existing golf tasks are never touched.
  for (const day of golf?.days ?? []) {
    if (!GOLF_ROLES_WITH_TASKS.includes(day.role)) continue;
    const task = golfTask(day, golf, config.golf);
    add("golf", day.date, task.content, task.description);
  }

  for (const entry of placements) {
    const { activity, date } = entry;
    switch (activity) {
      case "gym": {
        const task = gymTask(gymSessions.get(date), gym, { weekdayIndex: weekdayIndex(date), beforeGolf: golfTomorrow(date) });
        add(activity, date, task.content, task.description);
        break;
      }
      case "stretch": {
        const task = stretchTask(routines.get(date), activities.stretch, { weekdayIndex: weekdayIndex(date), when: hasGym(date) ? gym.afterGym : null });
        add(activity, date, task.content, task.description);
        break;
      }
      case "mealPrep": {
        const task = cookingTask(recipes.get(date), { shopFirst: createShoppingTask && shopping.date === date });
        add(activity, date, task.content, task.description);
        break;
      }
      default:
        break;
    }
  }

  return operations.sort(
    (a, b) => a.date.localeCompare(b.date) || DAY_ORDER.indexOf(a.activity) - DAY_ORDER.indexOf(b.activity),
  );
}

// ---------------------------------------------------------------------------
// Revisions.

const CHANGE_KEYS = Object.freeze([
  "targets",
  "usual",
  "moves",
  "activityDays",
  "skip",
  "add",
  "skipDays",
  "unskipDays",
  "dayLoads",
  "excludeIngredients",
  "allowIngredients",
  "addMeals",
  "cookAnyway",
  "removeMeals",
  "addShopping",
  "removeShopping",
  "mealPortions",
  "recipeLanguage",
  "golf",
  "note",
]);

const GOLF_CHANGE_HINT =
  'Golf is planned as a golf week: change it with {"golf": {"replyText": "EXACT USER WORDS", ...}}, for example "activeDays": 0 for no golf, "addRounds", "restDay", "skip" or "moves" (see the weekly-plan guide).';

/**
 * Applies one structured modification to the stored inputs of the current
 * version. Placements that the change does not touch stay pinned, so "gym 3
 * times" adds a session instead of reshuffling the week; the golf week keeps
 * its sessions and golf-free day the same way.
 *
 * A dish the user adds is cooked in a free meal-prep session, or gets a new
 * one (meal prep +1, shown in the change summary), so no dish is ever on the
 * food plan or the shopping list without its own cooking task.
 *
 * What the user asks for holds for this week. Only a number they say should
 * hold from now on (`usual`, with their words) is where the next weeks start,
 * too. An open plan gets it at once, unless the same message says something
 * else for its week; an applied one only through `targets`. When their words
 * don't clearly say that it should last, it doesn't, and the reply says how to
 * make it last.
 *
 * What the user asks for now beats their preferences and what they said
 * before: a number of sessions uses the days they usually avoid when it must
 * (`askedCounts`), and a dish they name is cooked although they had ruled out
 * what it is called (`exemptMealIds`). Knowing that it has something they want
 * left out, they can still want it (`cookAnyway`), for this plan.
 *
 * Three ways to say a session won't be on its day differ. `moves` gives it
 * another day. `skip` takes that one session out of the week and leaves the
 * rest of the day (`add` puts one in). `skipDays`, or a day load of
 * "unavailable", clears the whole day, golf included, but for what is named to
 * stay (`{ day, except }`): the plan's sessions go to other days, and what the
 * user puts on such a day afterwards stands there by itself.
 *
 * In a week where mobility goes with the gym (`stretchOnGymDays`), a gym
 * session takes the mobility of its day along when it moves, also to a day
 * that is off, and out of the week when it goes. What the user says of mobility
 * itself comes first: a session of it stays where they put it, and a number or
 * days of its own end this for the week, unless they come to the same.
 *
 * When they now compete on a day with gym (`hasCompetition`), that gym goes to
 * the best other day of the week, or out of it when there is none, and every
 * other session stays. It is also the first to go when they want fewer. A gym
 * day they chose themselves stays, and the summary says so.
 *
 * In a plan whose tasks exist (`applied`), only what the change is about
 * moves. The days before `applied.today` are over: what they had stays and
 * counts, so nothing missed is caught up, and a change can't put anything
 * there. A session the change takes away is not placed on another day, unless
 * the rest of the week is planned again along with it (`applied.replan`,
 * weekly-plan-replan.mjs). Then a change of its own isn't needed, nor when it
 * is only about the tasks that couldn't be created (`applied.retry`).
 *
 * @param golfContext `{ today, previousWeek, normalWeekText }` for golf changes
 * @param usual the user's usual counts as last kept (usualCounts); `now` dates a change to them
 * @param applied `{ today, replan, retry, gym }` when the plan's tasks already exist; `gym`, what Todoist says of the gym days (gymInTodoist), once it is read
 * @returns `{ inputs, summary, note, moves, named, golfLeftOut, usualStays }`: the changed inputs,
 *   what changed in the user's terms, each session that goes to another day,
 *   those this change puts or keeps on a day (`gym:2026-09-29`), and the days
 *   "golf only on …" leaves out
 * @throws GolfInputError when a golf change cannot be traced to the user's words
 * @throws RecipeInputError when a recipe the user supplied is incomplete
 */
export function applyWeeklyPlanChanges(previousInputs, previousPlan, rawChanges, { config, food, golfContext = {}, applied = null, usual = null, now = null } = {}) {
  const changes = requireObject(rawChanges ?? {}, "Weekly plan changes");
  rejectUnknownKeys(changes, CHANGE_KEYS, "weekly plan changes");
  const substantive = Object.keys(changes).filter((key) => key !== "note");
  if (substantive.length === 0 && !applied?.replan && !applied?.retry) throw new Error("A weekly plan revision needs at least one change.");
  assertRevisable(previousInputs);

  if (!food?.weeklyMealPlan) throw new Error("The food config is required to change a weekly plan.");

  const inputs = structuredClone(previousInputs);
  const weekStart = inputs.weekStart;
  const summary = [];
  const { lasting, unclear, daysOff } = readUsual(changes.usual, config);
  const known = newerUsual(inputs.usual, usual);
  if (known) inputs.usual = structuredClone(known);
  const since = new Date(now ?? Date.now()).toISOString();
  if (Object.keys({ ...lasting, ...daysOff.lasting }).length > 0) inputs.usual = changeUsual(known, { counts: lasting, daysOff: daysOff.lasting, since });
  // Plans stored before recipes were required have no language or portions,
  // and keep each session's dish only in food.prep.
  inputs.food.language ??= defaultLanguage(food);
  inputs.food.portions ??= {};
  const shown = keepShownWeek(inputs, previousPlan);
  let pins = shown.pins.map((pin) => ({ ...pin, was: pin.date }));
  if (shown.golf) inputs.golf = shown.golf;
  const addedIds = () => inputs.food.addedMeals.map((meal) => (typeof meal === "string" ? meal : meal.id));

  const over = (date) => Boolean(applied) && date < applied.today;
  const passed = (date) => {
    if (over(date)) summary.push(t`${shortWeekday(date)} has passed, so it stays as it is`);
    return over(date);
  };
  const existingOf = (activity) => inputs.existing.filter((entry) => entry.activity === activity).length;
  let settled = pins.filter((pin) => over(pin.date));
  pins = pins.filter((pin) => !over(pin.date));
  const settledOf = (activity) => settled.filter((pin) => pin.activity === activity).length;
  const noLongerSkipped = (activity, dates) => {
    if (inputs.skipped?.[activity]) inputs.skipped[activity] = inputs.skipped[activity].filter((date) => !dates.includes(date));
  };
  // A change to an applied plan starts from the sessions the plan has: "gym 3 times" counts them, and none is added to make up a number. Mobility that goes with the gym has as many as were placed.
  for (const key of TARGET_KEYS) {
    if (applied || (key === "stretch" && inputs.stretchOnGymDays)) inputs.targets[key] = existingOf(key) + settledOf(key) + pins.filter((pin) => pin.activity === key).length;
  }
  const isSaidOfWeek = (activity) => changes.targets?.[activity] !== undefined || changes.activityDays?.[activity] !== undefined;
  const ofOpenWeek = applied ? [] : Object.entries({ ...lasting, ...unclear }).filter(([activity]) => !isSaidOfWeek(activity));
  const targets = { ...changes.targets, ...Object.fromEntries(ofOpenWeek) };
  const counted = new Set([...Object.keys(targets), ...Object.keys(changes.activityDays ?? {})]);
  // The newest word wins: a day that is off loses what the user had put there too, except what this same change puts there or says stays.
  const comingNow = new Set();
  const clearedNow = new Set();
  const offWithDay = [];
  const golfOn = (date) => previousPlan.golf?.days.find((day) => day.date === date && [...GOLF_ROLES_WITH_TASKS, "existing"].includes(day.role));
  const clearDay = (date, line, except = []) => {
    clearedNow.add(date);
    const there = pins.filter((pin) => pin.date === date);
    const stays = there.filter((pin) => comingNow.has(pin) || except.includes(pin.activity));
    for (const pin of stays) {
      pin.explicit = true;
      comingNow.add(pin);
    }
    pins = pins.filter((pin) => pin.date !== date || stays.includes(pin));
    if (applied && !applied.replan) for (const pin of there) if (!stays.includes(pin) && !counted.has(pin.activity)) inputs.targets[pin.activity] -= 1;
    const golfStays = Boolean(inputs.golf) && except.includes("golf") && golfOn(date);
    if (golfStays && golfStays.role === "practice") setOptional(inputs.golf, "practiceDays", [...new Set([...(inputs.golf.practiceDays ?? []), date])].sort());
    if (inputs.golf && !golfStays) offWithDay.push({ date, at: summary.length, off: callOffGolf(inputs.golf, date) });
    const kept = [...(golfStays ? ["golf"] : []), ...stays.map((pin) => SCHEDULE_LABELS[pin.activity].toLowerCase())];
    summary.push(kept.length > 0 ? t`${line} except ${kept.join(" and ")}` : line);
  };
  const isOff = (date) => isDayOff(inputs, date);
  // A day that is back has its round or lesson again, unless its golf was off by itself. In an applied plan nothing comes back by itself.
  const reopenDay = (date) => {
    if (inputs.golf && !isOff(date) && !inputs.golf.unavailableDays.includes(date) && (!applied || applied.replan)) giveBackGolf(inputs.golf, date);
  };

  // "No stretching on Mondays" is about this week too, as the newest word on that day. What this same change says of the week, a number or a session, comes after.
  const offNow = applied ? {} : { ...daysOff.unclear, ...daysOff.lasting };
  for (const [activity, days] of Object.entries(offNow)) {
    const lasts = daysOff.lasting[activity] !== undefined;
    const off = datesOff(offNow, activity, weekStart);
    const were = datesOff({ [activity]: [...(known?.daysOff?.[activity] ?? []), ...(inputs.daysOffOnce?.[activity] ?? [])] }, activity, weekStart);
    const { preferredDays, avoidDays } = inputs.preferences[activity];
    inputs.preferences[activity] = { preferredDays: preferredDays.filter((date) => !off.includes(date)), avoidDays: [...new Set([...avoidDays.filter((date) => !were.includes(date)), ...off])].sort() };
    pins = pins.filter((pin) => pin.activity !== activity || !off.includes(pin.date));
    const { [activity]: _, ...once } = inputs.daysOffOnce ?? {};
    if (!lasts && days.length > 0) once[activity] = days;
    inputs.daysOffOnce = once;
    if (Object.keys(once).length === 0) delete inputs.daysOffOnce;
    if (changes.targets?.[activity] === undefined && (targets[activity] ?? inputs.targets[activity]) > roomIn(offNow, activity)) targets[activity] = roomIn(offNow, activity);
    const said = capital(nameDaysOff({ [activity]: days }, { once: !lasts }));
    summary.push(lasts ? t`${said} from now on` : said);
  }

  // The gym a lower number takes out of the week.
  let fewerGym = [];
  for (const [key, value] of Object.entries(targets)) {
    if (LEGACY_GOLF_TARGETS.includes(key)) throw new Error(GOLF_CHANGE_HINT);
    const activity = requireTargetKey(key);
    if (activity === "stretch" && value === ON_GYM_DAYS) {
      // Its days are the gym's now, so what it had by itself is over, except a day off for this week or from now on.
      inputs.stretchOnGymDays = true;
      const off = { stretch: [...(inputs.usual?.daysOff?.stretch ?? []), ...(inputs.daysOffOnce?.stretch ?? [])] };
      inputs.preferences.stretch = { preferredDays: [], avoidDays: datesOff(off, activity, weekStart) };
      if (inputs.askedCounts) inputs.askedCounts = inputs.askedCounts.filter((key) => key !== activity);
      inputs.daysNamed = [...new Set([...(inputs.daysNamed ?? []), activity])];
      for (const pin of pins) if (pin.activity === activity) delete pin.explicit;
      const lasts = !applied && lasting[activity] === ON_GYM_DAYS;
      const line = capital(nameCounts({ stretch: ON_GYM_DAYS }));
      const back = daysBack(known, inputs.usual, activity);
      summary.push(!lasts ? line : back ? t`${line} from now on, ${back} too` : t`${line} from now on`);
      if (lasts) delete lasting[activity];
      continue;
    }
    const next = requireTargetCount(value, key, config);
    const before = inputs.targets[activity];
    inputs.askedCounts = [...new Set([...(inputs.askedCounts ?? []), activity])];
    if (next === before) continue;
    inputs.targets[activity] = next;
    const lasts = !applied && (lasting[activity] !== undefined || daysOff.lasting[activity] !== undefined) && inputs.usual.targets[activity] === next;
    const line = `${TARGET_LABELS[activity]} ${before} → ${next}`;
    const back = daysBack(known, inputs.usual, activity);
    summary.push(!lasts ? line : back ? t`${line} from now on, ${back} too` : t`${line} from now on`);
    if (lasts) delete lasting[activity];
    if (next < before) {
      // Sessions cooking a dish the user asked for go last.
      const asked = new Set(addedIds());
      const keep = pins
        .filter((pin) => pin.activity === activity)
        .sort(
          (a, b) =>
            Number(asked.has(b.mealId)) - Number(asked.has(a.mealId)) ||
            Number(Boolean(b.explicit)) - Number(Boolean(a.explicit)) ||
            Number(isAvoided(inputs, activity, a.date)) - Number(isAvoided(inputs, activity, b.date)) ||
            a.date.localeCompare(b.date),
        )
        .slice(0, Math.max(0, next - existingOf(activity) - settledOf(activity)));
      if (activity === "gym") fewerGym = pins.filter((pin) => pin.activity === activity && !keep.includes(pin));
      pins = pins.filter((pin) => pin.activity !== activity || keep.includes(pin));
    }
  }

  for (const move of changes.moves ?? []) {
    requireObject(move, "move");
    rejectUnknownKeys(move, ["activity", "from", "to"], "move");
    if (move.activity === "golf" || LEGACY_GOLF_TARGETS.includes(move.activity)) throw new Error(GOLF_CHANGE_HINT);
    const activity = requireTargetKey(move.activity);
    const from = resolvePlanDay(move.from, weekStart);
    const to = resolvePlanDay(move.to, weekStart);
    if (over(to)) throw new Error(`${weekdayName(to)} has already passed, so nothing can move there.`);
    const pin = [...pins, ...settled].find((candidate) => candidate.activity === activity && candidate.date === from);
    if (!pin) {
      const existing = inputs.existing.find((entry) => entry.activity === activity && entry.date === from);
      throw new Error(
        existing
          ? `The ${SCHEDULE_LABELS[activity].toLowerCase()} on ${weekdayName(from)} is an existing Todoist task; the weekly plan does not move existing tasks.`
          : `There is no planned ${SCHEDULE_LABELS[activity].toLowerCase()} on ${weekdayName(from)} to move.`,
      );
    }
    if (pins.some((candidate) => candidate !== pin && candidate.activity === activity && candidate.date === to) ||
        inputs.existing.some((entry) => entry.activity === activity && entry.date === to)) {
      throw new Error(`${weekdayName(to)} already has ${SCHEDULE_LABELS[activity].toLowerCase()}.`);
    }
    // A session missed on a day that has passed can still be moved to one that hasn't.
    if (settled.includes(pin)) {
      settled = settled.filter((candidate) => candidate !== pin);
      pins.push(pin);
    }
    pin.date = to;
    pin.explicit = true;
    comingNow.add(pin);
    noLongerSkipped(activity, [to]);
    summary.push(`${SCHEDULE_LABELS[activity]} ${shortWeekday(from)} → ${shortWeekday(to)}`);
  }

  // The day off is newer than a number they asked for before it, which would use that day as well.
  for (const activity of Object.keys(offNow).filter((key) => changes.targets?.[key] === undefined && inputs.askedCounts?.includes(key))) {
    inputs.askedCounts = inputs.askedCounts.filter((key) => key !== activity);
    inputs.daysNamed = [...new Set([...(inputs.daysNamed ?? []), activity])];
  }

  // The rest of what should last. The tasks of an applied week wait for their own approval; this doesn't.
  const kept = [nameCounts(lasting), applied ? nameDaysOff(daysOff.lasting) : ""].filter(Boolean).join(", ");
  if (kept) summary.push(applied ? t`Saved for the weeks after: ${kept}` : t`${capital(kept)} from now on`);

  // "Gym on Tuesday and Thursday": that activity's sessions go exactly on the
  // named days, whatever the planner chose, and a session already in Todoist
  // on another day still counts.
  if (changes.activityDays !== undefined) {
    for (const [key, refs] of Object.entries(requireObject(changes.activityDays, "activityDays"))) {
      if (key === "golf" || LEGACY_GOLF_TARGETS.includes(key)) throw new Error(GOLF_CHANGE_HINT);
      const activity = requireTargetKey(key);
      const named = [...new Set(normalizeTextList(refs, `activityDays.${key}`, { max: 7 }).map((ref) => resolvePlanDay(ref, weekStart)))].sort();
      if (named.length === 0) throw new Error(`activityDays.${key} needs at least one day; set the count to 0 with targets for none.`);
      if (named.every(over)) throw new Error(`${named.map(weekdayName).join(" and ")} ${named.length === 1 ? "has" : "have"} already passed, so nothing can go there.`);
      const dates = named.filter((date) => !passed(date));
      const existingDates = inputs.existing.filter((entry) => entry.activity === activity).map((entry) => entry.date);
      const next = requireTargetCount(dates.length + existingDates.filter((date) => !dates.includes(date)).length + settledOf(activity), key, config);
      const kept = new Map(pins.filter((pin) => pin.activity === activity).map((pin) => [pin.date, pin]));
      // In an applied plan the nearest session that leaves its day is the one that goes to a new day.
      const leaving = applied ? [...kept.values()].filter((pin) => !dates.includes(pin.date)) : [];
      const nearest = (date) => {
        const gap = (pin) => Math.abs(weekdayIndex(pin.date) - weekdayIndex(date));
        const pin = [...leaving].sort((a, b) => gap(a) - gap(b) || a.date.localeCompare(b.date))[0];
        return pin && leaving.splice(leaving.indexOf(pin), 1)[0];
      };
      pins = [
        ...pins.filter((pin) => pin.activity !== activity),
        ...dates.filter((date) => !existingDates.includes(date)).map((date) => ({ ...(kept.get(date) ?? nearest(date)), activity, date, explicit: true })),
      ];
      for (const pin of pins) if (pin.activity === activity) comingNow.add(pin);
      noLongerSkipped(activity, dates);
      inputs.targets[activity] = next;
      inputs.daysNamed = [...new Set([...(inputs.daysNamed ?? []), activity])];
      summary.push(`${TARGET_LABELS[activity]} ${dates.map(shortWeekday).join(", ")}`);
    }
  }

  // "Skip Thursday's gym": that one session goes, no other day gets it, and the rest of the day stays. Another day for it is a move.
  const readSession = (entry, key) => {
    requireObject(entry, key);
    rejectUnknownKeys(entry, ["activity", "day"], key);
    if (entry.activity === "golf" || LEGACY_GOLF_TARGETS.includes(entry.activity)) throw new Error(GOLF_CHANGE_HINT);
    return { activity: requireTargetKey(entry.activity), date: resolvePlanDay(entry.day, weekStart) };
  };
  const isOn = (entry, activity, date) => entry.activity === activity && entry.date === date;
  const sessionOn = (activity, date) => pins.find((pin) => isOn(pin, activity, date));
  // The plan's sessions are counted again after one less (Math.min) or more (Math.max), so no other day makes up for it.
  const countAgain = (activity, pick) => {
    if (counted.has(activity)) return;
    const planned = existingOf(activity) + settledOf(activity) + pins.filter((pin) => pin.activity === activity).length;
    inputs.targets[activity] = requireTargetCount(pick(inputs.targets[activity], planned), activity, config);
  };
  for (const entry of changes.skip ?? []) {
    const { activity, date } = readSession(entry, "skip");
    const label = SCHEDULE_LABELS[activity];
    if (passed(date)) continue;
    if (inputs.existing.some((task) => isOn(task, activity, date))) {
      throw new Error(`The ${label.toLowerCase()} on ${weekdayName(date)} is an existing Todoist task; the weekly plan does not remove existing tasks.`);
    }
    const session = sessionOn(activity, date);
    inputs.skipped = { ...inputs.skipped, [activity]: [...new Set([...(inputs.skipped?.[activity] ?? []), date])].sort() };
    summary.push(session ? t`${`${label} ${shortWeekday(date)}`} skipped` : NONE_ON[activity](shortWeekday(date)));
    if (!session) continue;
    pins = pins.filter((pin) => pin !== session);
    if (session.mealId) inputs.food.addedMeals = inputs.food.addedMeals.filter((meal) => (typeof meal === "string" ? meal : meal.id) !== session.mealId);
    countAgain(activity, Math.min);
  }
  // "Thursday's gym after all", "add stretching on Friday": one session on that day, beside the others. One that is there
  // already stays. In an applied plan its task may never have been made, or be gone: comparing with Todoist tells.
  for (const entry of changes.add ?? []) {
    const { activity, date } = readSession(entry, "add");
    const named = `${SCHEDULE_LABELS[activity]} ${shortWeekday(date)}`;
    if (over(date)) throw new Error(`${weekdayName(date)} has already passed, so nothing can go there.`);
    noLongerSkipped(activity, [date]);
    const own = inputs.existing.filter((task) => isOn(task, activity, date));
    if (own.length > 0 && !applied) {
      summary.push(t`${named} is already in Todoist`);
      continue;
    }
    const session = sessionOn(activity, date) ?? { activity, date };
    if (!pins.includes(session)) {
      pins.push(session);
      inputs.existing = inputs.existing.filter((task) => !own.includes(task));
      countAgain(activity, Math.max);
      summary.push(t`${named} added`);
    } else {
      summary.push(applied ? named : t`${named} stays`);
    }
    session.explicit = true;
    comingNow.add(session);
  }

  // A whole day off, golf included, but for what the user says stays: "skip Friday except the gym".
  for (const ref of changes.skipDays ?? []) {
    const { day, except = [] } = ref && typeof ref === "object" ? ref : { day: ref };
    if (ref && typeof ref === "object") rejectUnknownKeys(ref, ["day", "except"], "skipDays");
    if (!Array.isArray(except)) throw new Error('What stays on a skipped day is a list, such as "except": ["gym"].');
    const date = resolvePlanDay(day, weekStart);
    const kept = except.map((activity) => (activity === "golf" ? activity : requireTargetKey(activity)));
    if (passed(date)) continue;
    if (!inputs.skipDays.includes(date)) inputs.skipDays.push(date);
    clearDay(date, t`Nothing planned on ${shortWeekday(date)}`, kept);
  }
  for (const ref of changes.unskipDays ?? []) {
    const date = resolvePlanDay(ref, weekStart);
    // "Friday works after all" is about its golf when nothing else was off.
    if (inputs.golf && !isOff(date)) allowGolf(inputs.golf, date);
    inputs.skipDays = inputs.skipDays.filter((candidate) => candidate !== date);
    reopenDay(date);
    summary.push(applied && !applied.replan ? t`${shortWeekday(date)} available again, with nothing added by itself` : t`${shortWeekday(date)} available again`);
  }
  inputs.skipDays.sort();

  if (changes.dayLoads !== undefined) {
    const loads = normalizeDayLoads(changes.dayLoads, weekStart);
    for (const [date, entry] of Object.entries(loads)) {
      if (passed(date)) continue;
      inputs.days[date] = entry;
      const line = `${shortWeekday(date)}: ${DAY_LOADS[entry.load]}`;
      if (entry.load === "unavailable") clearDay(date, line);
      else summary.push(line);
      reopenDay(date);
    }
  }

  const knownMeals = () => [...food.weeklyMealPlan.meals, ...inputs.food.customMeals, ...inputs.food.addedMeals.filter((meal) => typeof meal === "object")];
  for (const term of normalizeTextList(changes.excludeIngredients, "excludeIngredients", { max: 20 })) {
    const lower = term.toLowerCase();
    excludeFood(inputs.food, lower, knownMeals());
    // Said, not silently ignored: it may be a word the recipes don't use.
    const isKnown = knownMeals().some((meal) => exclusionOf(meal, { excludeIngredients: [lower] }));
    summary.push(isKnown ? t`No ${lower}` : t`No ${lower} (no dish lists it)`);
  }
  for (const term of normalizeTextList(changes.allowIngredients, "allowIngredients", { max: 20 })) {
    const lower = term.toLowerCase();
    if (allowFood(inputs.food, lower, knownMeals())) summary.push(t`${capitalize(lower)} allowed again`);
  }
  const resolveMealId = (ref) => {
    const meals = knownMeals();
    return meals.find((meal) => meal.id === ref)?.id ?? findMealByTerm(meals, ref)?.id ?? null;
  };
  const mealName = (id) => {
    const meal = knownMeals().find((candidate) => candidate.id === id);
    return meal ? localizedMealName(meal, inputs.food.language) : id;
  };

  // The language first, so a recipe added in the same change is checked against it.
  if (changes.recipeLanguage !== undefined) {
    const next = requireRecipeLanguage(changes.recipeLanguage);
    if (next !== inputs.food.language) {
      const planned = new Set([...inputs.food.mealIds, ...addedIds()]);
      const written = knownMeals().filter((meal) => meal.custom && meal.language !== next && planned.has(meal.id) && !inputs.food.removedMealIds.includes(meal.id));
      if (written.length > 0) {
        throw new Error(
          `${written.map((meal) => meal.name).join(" and ")} ${written.length === 1 ? "is" : "are"} written in ${LANGUAGE_NAMES[inputs.food.language]}. Send ${written.length === 1 ? "it" : "them"} again in ${LANGUAGE_NAMES[next]}, or remove ${written.length === 1 ? "it" : "them"}, before the recipes switch to ${LANGUAGE_NAMES[next]}.`,
        );
      }
      inputs.food.language = next;
      summary.push(t`Recipes in ${LANGUAGE_NAMES[next]}`);
    }
  }

  const newlyAdded = [];
  const cookAnyway = normalizeTextList(changes.cookAnyway, "cookAnyway", { max: 10 });
  for (const ref of [...(changes.addMeals ?? []), ...cookAnyway]) {
    const meal = normalizeMealRef(ref, inputs.food.language);
    let id;
    if (typeof meal === "string") {
      id = resolveMealId(meal);
      if (!id) throw new Error(`Unknown meal: ${meal}. Use a meal id or pass a complete recipe.`);
      if (!addedIds().includes(id)) inputs.food.addedMeals.push(id);
    } else {
      id = meal.id;
      inputs.food.addedMeals = inputs.food.addedMeals.filter((entry) => (typeof entry === "string" ? entry : entry.id) !== id);
      inputs.food.addedMeals.push(meal);
    }
    inputs.food.removedMealIds = inputs.food.removedMealIds.filter((entry) => entry !== id);
    wantByName(inputs.food, knownMeals().find((entry) => entry.id === id));
    if (cookAnyway.includes(ref)) inputs.food.anywayMealIds = [...new Set([...(inputs.food.anywayMealIds ?? []), id])];
    newlyAdded.push(id);
    summary.push(t`Added ${mealName(id)}`);
  }
  for (const ref of normalizeTextList(changes.removeMeals, "removeMeals", { max: 10 })) {
    const id = resolveMealId(ref);
    if (!id) throw new Error(`Unknown meal: ${ref}. Use a meal id, or excludeIngredients for something they don't want in any dish.`);
    const name = mealName(id);
    if (!inputs.food.removedMealIds.includes(id)) inputs.food.removedMealIds.push(id);
    inputs.food.addedMeals = inputs.food.addedMeals.filter((meal) => (typeof meal === "string" ? meal : meal.id) !== id);
    summary.push(t`Removed ${name}`);
  }
  if (changes.mealPortions !== undefined) {
    for (const [ref, count] of Object.entries(requireObject(changes.mealPortions, "mealPortions"))) {
      const id = resolveMealId(ref);
      if (!id) throw new Error(`Unknown meal: ${ref}.`);
      inputs.food.portions[id] = requirePortions(count, ref);
      summary.push(`${mealName(id)} ×${inputs.food.portions[id]}`);
    }
  }
  for (const item of changes.addShopping ?? []) {
    const normalized = normalizeShoppingItem(item, { language: inputs.food.language });
    inputs.food.extraShopping.push(normalized);
    inputs.food.removedShopping = inputs.food.removedShopping.filter(
      (name) => name.toLowerCase() !== normalized.name.toLowerCase(),
    );
    summary.push(t`Shopping + ${normalized.name}`);
  }
  for (const name of normalizeTextList(changes.removeShopping, "removeShopping", { max: 20 })) {
    inputs.food.removedShopping.push(name);
    inputs.food.extraShopping = inputs.food.extraShopping.filter(
      (item) => item.name.toLowerCase() !== name.toLowerCase(),
    );
    summary.push(t`Shopping − ${capitalize(name)}`);
  }

  let golfLeftOut = [];
  if (changes.golf !== undefined) {
    if (!inputs.golf) throw new Error("This plan has no golf week to change.");
    const daysOff = weekDates(weekStart).filter(isOff);
    const result = applyGolfChanges(inputs.golf, changes.golf, { ...golfContext, weekStart, plan: previousPlan.golf ?? null, daysOff });
    if (result.problems.length > 0) throw new GolfInputError(result.problems);
    inputs.golf = result.golf;
    golfLeftOut = result.leftOut;
    summary.push(...result.summary);
  }
  // Gym leaves a day the user now competes on, unless they chose that day. In a plan whose tasks exist, only the tasks that are still the plan's do.
  const isTold = (date) => hasCompetition(inputs, date) && !hasCompetition(previousInputs, date);
  const onCompetition = pins.filter((pin) => pin.activity === "gym" && !comingNow.has(pin) && isTold(pin.date) && (!applied || applied.gym?.movable.includes(pin.date)));
  for (const pin of onCompetition.filter((pin) => pin.explicit)) summary.push(t`Gym stays on ${shortWeekday(pin.date)}, as you chose that day`);
  const leaving = onCompetition.filter((pin) => !pin.explicit);
  if (leaving.length > 0) {
    const from = applied?.today ?? golfContext.today ?? "";
    const isOpen = (date) => date >= from && !keepsOff(inputs, "gym", date) && !pins.some((pin) => isOn(pin, "gym", date));
    // When they want fewer sessions as well, these are the ones to go, and what the number took stays.
    for (const pin of fewerGym.filter(({ date }) => isOpen(date) && !hasCompetition(inputs, date)).slice(0, leaving.length)) {
      const goes = leaving.pop();
      pins = [...pins.filter((other) => other !== goes), pin];
    }
    const { gone, taken } = applied?.gym ?? { gone: [], taken: [] };
    const isGone = (entry) => entry.activity === "gym" && gone.includes(entry.was ?? entry.date);
    const others = [...inputs.existing, ...settled, ...pins, ...taken.map((date) => ({ activity: "gym", date }))].filter((entry) => !isGone(entry) && !leaving.some((pin) => isOn(entry, "gym", pin.date)));
    const coming = applied ? Math.max(0, inputs.targets.gym - existingOf("gym") - settledOf("gym") - pins.filter((pin) => pin.activity === "gym").length) : 0;
    const found = gymAroundCompetitions(leaving, others, { inputs, config, isOpen, coming });
    for (const { session, to } of found.filter(({ to }) => to)) {
      summary.push(`${SCHEDULE_LABELS.gym} ${shortWeekday(session.date)} → ${shortWeekday(to)}`);
      session.date = to;
    }
    // One without a day goes, unless they asked for as many. A plan that waits says so itself, and has it again when the competition is off.
    const left = found.filter(({ to }) => !to);
    const target = inputs.targets.gym;
    if (applied && left.length > 0 && inputs.askedCounts?.includes("gym")) {
      summary.push(alsoOnCompetition(left.map(({ session }) => session.date).sort(), target));
    } else {
      pins = pins.filter((pin) => !left.some(({ session }) => session === pin));
      if (applied && left.length > 0) {
        inputs.targets.gym -= left.length;
        summary.push(fewerForCompetitions(inputs.targets.gym, target, { inputs, isFull: left.at(-1).isFull }));
      }
    }
  }
  // A round the same change moves or names again says so itself.
  for (const { date, at, off } of offWithDay) if (inputs.golf.calledOff?.some(({ entry }) => entry.date === date)) summary[at] = withOff(summary[at], off);

  // A dish added before every dish needed its own session (a plan's "extras")
  // gets one now, as if it had just been added.
  const waiting = [...newlyAdded, ...(previousPlan.food?.extras ?? []).map((extra) => extra.mealId)];
  if (waiting.length > 0) {
    pins = makeRoomForAddedMeals(inputs, food, {
      config,
      newFrom: applied?.today,
      pins,
      onlyIds: waiting,
      explicitTarget: changes.targets?.mealPrep !== undefined,
      settled: settled.filter((pin) => pin.activity === "mealPrep"),
      summary,
    });
  }

  // Where mobility goes with the gym, it gets the gym's days when the week is built (schedulePlacements). A number or days of its own end that for this week, unless they come to the same.
  const daysWith = (activity, sessions = [...inputs.existing, ...settled, ...pins]) => [...new Set(sessions.filter((entry) => entry.activity === activity).map((entry) => entry.date))].sort();
  const askedStretch = counted.has("stretch") && targets.stretch !== ON_GYM_DAYS;
  if (inputs.stretchOnGymDays && (askedStretch || offNow.stretch?.length === 0)) {
    const asOften = inputs.targets.stretch === inputs.targets.gym - daysWith("gym").filter((date) => inputs.skipped?.stretch?.includes(date)).length;
    const sameDays = changes.activityDays?.stretch === undefined || String(daysWith("stretch")) === String(daysWith("gym"));
    if (!asOften || !sameDays || offNow.stretch?.length === 0) delete inputs.stretchOnGymDays;
  }
  if (inputs.stretchOnGymDays) {
    const begins = !previousInputs.stretchOnGymDays || targets.stretch === ON_GYM_DAYS;
    const gymDays = daysWith("gym");
    const [hadGym, hadStretch] = ["gym", "stretch"].map((activity) => daysWith(activity, shown.pins));
    // The mobility of a day the gym leaves doesn't stay behind, except where the user has it now.
    const leaves = (pin) => pin.activity === "stretch" && !comingNow.has(pin) && !gymDays.includes(pin.date) && (begins ? !over(pin.date) : hadGym.includes(pin.date));
    settled = settled.filter((pin) => !leaves(pin));
    pins = pins.filter((pin) => !leaves(pin));
    // A session without mobility stays without on another day: they skipped it, have it on a day of its own, or it is no longer one of the plan's tasks.
    const isElsewhere = (date) => pins.some((pin) => pin.activity === "stretch" && pin.was === date && (pin.date !== date || !gymDays.includes(date)));
    const hadNone = (date) => !begins && (previousInputs.skipped?.stretch?.includes(date) || (Boolean(applied) && !askedStretch && !hadStretch.includes(date) && !keepsOff(previousInputs, "stretch", date)));
    const without = pins.filter((pin) => pin.activity === "gym" && pin.was && (isElsewhere(pin.was) || hadNone(pin.was)) && !sessionOn("stretch", pin.date)).map((pin) => pin.date);
    if (without.length > 0) inputs.skipped = { ...inputs.skipped, stretch: [...new Set([...(inputs.skipped?.stretch ?? []), ...without])].sort() };
    // Gym they put on a day that was off has its mobility there too. A day this same change takes off has only what they say stays.
    const onDayOff = pins.filter((pin) => pin.activity === "gym" && (begins || comingNow.has(pin)) && isOff(pin.date) && !clearedNow.has(pin.date));
    for (const { date } of onDayOff.filter((pin) => !isUnwanted(inputs, "stretch", pin.date))) {
      const there = sessionOn("stretch", date);
      if (there) there.explicit = true;
      else pins.push({ activity: "stretch", date, explicit: true });
    }
  }

  inputs.pins = [...settled, ...pins].map(({ activity, date, explicit, mealId, session }) => ({
    activity,
    date,
    ...(explicit ? { explicit: true } : {}),
    ...(mealId ? { mealId } : {}),
    ...(session ? { session } : {}),
  }));
  return {
    inputs,
    summary,
    note: normalizeOptionalText(changes.note, "note", 200),
    moves: pins.filter((pin) => pin.was && pin.was !== pin.date).map(({ activity, was, date }) => ({ activity, from: was, to: date })),
    named: [...comingNow].map(({ activity, date }) => `${activity}:${date}`),
    golfLeftOut,
    usualStays: applied ? usualBesides({ ...countsOf(inputs), ...unclear }, [...counted, ...Object.keys(unclear)], inputs.usual) : {},
  };
}

/**
 * The plan with each gym and stretching session's exercises by name, read from
 * its task, so it stays the same session when others come, go or move.
 */
export function withSessionNames(plan, operations) {
  const names = sessionNames(operations);
  return {
    ...plan,
    placements: plan.placements.map((entry) => {
      const session = names.get(`${entry.activity}:${entry.date}`);
      return session ? { ...entry, session } : entry;
    }),
  };
}

/** The inputs with every session of a plan, golf included, on the day it has there and with its own exercises. */
export function keepShownWeek(inputs, plan) {
  const dishOn = (date) => plan.food?.prep?.find((session) => session.date === date)?.mealId;
  const pins = withSessionNames(plan, plan.operations ?? []).placements.map((entry) => {
    const mealId = entry.activity === "mealPrep" ? entry.mealId ?? dishOn(entry.date) : null;
    return { ...entry, ...(mealId ? { mealId } : {}) };
  });
  return { ...inputs, pins, golf: inputs.golf && plan.golf ? keepCurrentGolfWeek(inputs.golf, plan.golf) : inputs.golf };
}

/** A plan made before the golf week planner can be accepted or cancelled, never changed. */
export function assertRevisable(inputs) {
  if (inputs.golf === undefined && LEGACY_GOLF_TARGETS.some((key) => inputs.targets?.[key] > 0)) {
    throw new Error(
      "This plan was made before the golf week planner, so it can still be accepted or cancelled but not changed. Cancel it and ask for a new plan to change it.",
    );
  }
}

/**
 * What the user says should hold from now on, from
 * `{ replyText, gym?, stretch?, mealPrep?, daysOff? }`: the numbers that are
 * `lasting`, as their words clearly say so (lasting-words.mjs), and those that
 * are `unclear`. A number of times a week alone is for the week it is said of.
 * For `stretch`, ON_GYM_DAYS says that it goes with the gym.
 * `daysOff` has the same two for the days they never want something on.
 */
export function readUsual(raw, config) {
  if (raw === undefined) return { lasting: {}, unclear: {}, daysOff: readDaysOff() };
  const { replyText, daysOff, ...counts } = requireObject(raw, "usual");
  if (Object.keys(counts).some((key) => key === "golf" || LEGACY_GOLF_TARGETS.includes(key))) {
    throw new Error("usual holds how many gym, stretch and mealPrep sessions a week has. Golf that should last is their normal golf week, saved in memory (golf/normal-week).");
  }
  if (typeof replyText !== "string" || !replyText.trim() || (Object.keys(counts).length === 0 && daysOff === undefined)) {
    throw new Error('usual needs the user\'s exact words and what should hold from now on: {"replyText": "EXACT USER WORDS", "gym": 4}.');
  }
  const read = (key, value) => (key === "stretch" && value === ON_GYM_DAYS ? requireOnGymDays(replyText) : requireTargetCount(value, key, config));
  const said = Object.entries(counts).map(([key, value]) => [requireTargetKey(key), read(key, value)]);
  const lasts = ([activity, count]) => saysItLasts(replyText, { activity, none: count === 0 });
  return { lasting: Object.fromEntries(said.filter(lasts)), unclear: Object.fromEntries(said.filter((entry) => !lasts(entry))), daysOff: readDaysOff(daysOff, replyText) };
}

/** Of the activities with a number of their own for one week, those whose usual number is another: `{ gym: 2 }`. */
const usualBesides = (counts, activities, usual) =>
  Object.fromEntries(Object.entries(usual ? countsOf(usual) : {}).filter(([key, count]) => activities.includes(key) && counts[key] !== count));

/** How often a week, or their usual one, has each activity: ON_GYM_DAYS for mobility that goes with the gym. */
export const countsOf = ({ targets, stretchOnGymDays }) => ({ ...targets, ...(stretchOnGymDays ? { stretch: ON_GYM_DAYS } : {}) });

/** "gym 4, stretch 5", or "gym 4, stretching on the gym days", in the language of now. */
export const nameCounts = (counts) =>
  TARGET_KEYS.filter((key) => counts[key] !== undefined)
    .map((key) => (counts[key] === ON_GYM_DAYS ? t`stretching on the gym days` : `${retell(TARGET_LABELS[key]).toLowerCase()} ${counts[key]}`))
    .join(", ");

/** What to say when a number holds for one week and their usual one is another. */
export const usualStaysLine = (counts) => t`Your usual stays ${nameCounts(counts)}; say “from now on” to change it.`;

/** The newer of two notes of the usual counts. One without a date is from before the user said anything about them. */
export const newerUsual = (one, other) => (!one || (other && String(other.since ?? "") > String(one.since ?? "")) ? other : one);

/**
 * applyWeeklyPlanChanges for a change that may be partly unclear. A golf value
 * the user's words don't support doesn't stop the rest: it is left out and
 * comes back in `refused`, each with the question to ask, while everything the
 * user did say is applied. An incomplete recipe is left out the same way and
 * comes back as `recipe`. Nothing is guessed: what is left out stays as it was.
 *
 * @returns `{ inputs, summary, note, refused, recipe }`; with nothing clear
 *   left, the previous inputs unchanged
 */
export function applyClearWeeklyPlanChanges(previousInputs, previousPlan, rawChanges, options) {
  let changes = rawChanges;
  const refused = [];
  let recipe = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (!Object.keys(changes).some((key) => key !== "note")) return { inputs: previousInputs, summary: [], note: null, refused, recipe };
    try {
      return { ...applyWeeklyPlanChanges(previousInputs, previousPlan, changes, options), refused, recipe };
    } catch (error) {
      if (error instanceof RecipeInputError && !recipe && changes.addMeals !== undefined) {
        recipe = error;
        const { addMeals, ...rest } = changes;
        changes = rest;
        continue;
      }
      if (!(error instanceof GolfInputError)) throw error;
      refused.push(...error.problems);
      const { golf, ...rest } = changes;
      const clear = withoutRefusedGolfChanges(golf, error.problems);
      changes = clear ? { ...rest, golf: clear } : rest;
    }
  }
  throw new GolfInputError(refused);
}

/**
 * Dishes the user added need a session each. Free sessions are used first;
 * when there are none, meal prep grows by the missing number. When the same
 * change also set the number of sessions, that number stands: the latest
 * sessions give up their automatically chosen dish instead.
 * @param onlyIds the dishes added in this change; all added dishes when null
 * @param settled the sessions on days that are over: none of them is free
 * @param newFrom for a plan whose tasks exist, as in buildWeeklyPlan
 * @returns the pins, possibly with dishes released
 */
function makeRoomForAddedMeals(inputs, foodConfig, { config, pins = [], onlyIds = null, explicitTarget = false, settled = [], newFrom = null, summary }) {
  const menu = planMenu(inputs, foodConfig, { newFrom });
  const sessions = Math.max(0, inputs.targets.mealPrep - inputs.existing.filter((entry) => entry.activity === "mealPrep").length - settled.length);
  const mealPins = pins.filter((pin) => pin.activity === "mealPrep");
  const kept = new Set(mealPins.filter(menu.keeps).map((pin) => pin.mealId));
  const waiting = menu.added.filter((id) => !kept.has(id) && !settled.some((pin) => pin.mealId === id) && (!onlyIds || onlyIds.includes(id)));
  const missing = waiting.length - (sessions - kept.size);
  if (missing <= 0) return pins;
  if (!explicitTarget) {
    const next = inputs.targets.mealPrep + missing;
    const max = config.maxSessionsPerActivity ?? 7;
    if (next > max) throw new Error(`There's no room for another meal-prep session (at most ${max}). Remove a meal first.`);
    summary.push(`${TARGET_LABELS.mealPrep} ${inputs.targets.mealPrep} → ${next}`);
    inputs.targets.mealPrep = next;
    return pins;
  }
  const released = mealPins
    .filter((pin) => pin.mealId && !menu.added.includes(pin.mealId))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, missing);
  return pins.map((pin) => {
    if (!released.includes(pin)) return pin;
    const { mealId, ...rest } = pin;
    return rest;
  });
}

// ---------------------------------------------------------------------------
// Integrity.

/** A plan stored before the golf week has no `golf`, which JSON leaves out, so its digest is unchanged. */
export function digestPlan(plan) {
  const canonical = JSON.stringify({
    weekStart: plan.weekStart,
    targets: plan.targets,
    golf: plan.golf,
    schedule: plan.schedule,
    food: plan.food,
    shopping: plan.shopping,
    operations: plan.operations,
  });
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

/** Deterministic request id per operation, so a retried create can be recognized by Todoist. */
export function operationRequestId(planId, version, opId) {
  const hex = createHash("sha256").update(`${planId}|v${version}|${opId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// ---------------------------------------------------------------------------
// Authorization.

/**
 * The standing authorization for this routine, mirrored in
 * config/approval-policy.json. It covers creating the user's own Todoist tasks
 * from the displayed plan and nothing else.
 */
export const WEEKLY_PLAN_AUTHORIZATION = Object.freeze({
  routineId: "weekly-plan",
  allowedOperationKinds: Object.freeze(["create-task"]),
  allowedPayloadFields: Object.freeze(["content", "description", "due_string", "project_id", "section_id"]),
  reviewWindowHours: DEFAULT_REVIEW_WINDOW_HOURS,
});

export function checkWeeklyPlanOperation(operation) {
  if (!operation || typeof operation !== "object") return deny("not an operation");
  if (!WEEKLY_PLAN_AUTHORIZATION.allowedOperationKinds.includes(operation.kind)) {
    return deny(`operation kind "${operation.kind}" is not covered by the weekly-plan authorization`);
  }
  const payload = operation.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return deny("missing task payload");
  for (const field of Object.keys(payload)) {
    if (!WEEKLY_PLAN_AUTHORIZATION.allowedPayloadFields.includes(field)) {
      return deny(`task field "${field}" is not covered by the weekly-plan authorization`);
    }
  }
  if (typeof payload.content !== "string" || payload.content.trim() === "") return deny("missing task title");
  return { allowed: true, reason: null };
}

function deny(reason) {
  return { allowed: false, reason };
}

/**
 * Explicit acceptance of the displayed plan: a plain yes, or "create it".
 * Questions, hedges, denials and acceptance mixed with a change ("ok but no
 * salmon") are not.
 */
export const isWeeklyPlanAcceptance = (message) => isPlainYes(message, YES_TO.create);

// ---------------------------------------------------------------------------
// Messages.

/**
 * The plan as the user sees it. The first version asks the golf questions it
 * assumed answers to, once; every version says when its tasks are created if
 * the user does nothing, and how to change, accept or cancel it.
 * @param today the local date it is shown on: a week that has started is "This week's plan"
 * @param held true while a change the user asked for is open: then nothing applies on its own
 */
export function formatPlanMessage(document, { version, deadline, changeSummary = [], timezone = WEEKLY_PLAN_TIMEZONE, today = null, held = false }) {
  const entry = document.versions.find((candidate) => candidate.version === version);
  if (!entry) throw new Error(`Plan ${document.planId} has no version ${version}.`);
  const plan = entry.plan;
  const started = Boolean(today) && today >= plan.weekStart;
  const title = version > 1 ? t`Updated plan` : started ? t`This week's plan` : t`Next week's plan`;
  const lines = [`${title} · ${formatWeekLabel(plan.weekStart)} · v${version}`];
  if (changeSummary.length > 0) lines.push(t`Changes: ${changeSummary.map(retell).join(" · ")}`, ...forThisPlanOnly(entry));
  else if (version === 1) lines.push(t`Here is your plan. I've used your existing tasks, preferences and sensible defaults.`);
  // Plans stored before recipes were required have no food language; they
  // show their extras, breakfast and backup lines exactly as before.
  const recipePlan = Boolean(plan.food.language);
  // Gym is counted as the week has it, like the mobility that goes with it: when that is fewer than it should be, a note says why.
  const gymDays = plan.schedule.filter((day) => day.activities.some(({ activity }) => activity === "gym")).length;
  const shown = plan.golf ? { ...plan.targets, gym: Math.min(plan.targets.gym, gymDays) } : plan.targets;
  const targets = TARGET_KEYS.map((key) => `${retell(TARGET_LABELS[key])} ${shown[key]}`).join(" · ");
  // Which gym session and mobility routine each day gets, read from the tasks themselves.
  const sessions = recipePlan ? sessionNames(plan.operations) : new Map();
  const labelsOf = (day, { withGolf }) =>
    day.activities
      .filter((activity) => withGolf || activity.activity !== "golf")
      .map((activity) => {
        const session = activity.status === "new" ? sessions.get(`${activity.activity}:${day.date}`) : null;
        const label = `${retell(SCHEDULE_LABELS[activity.activity])}${session ? ` (${session})` : ""}`;
        return activity.status === "existing" ? t`${label} (in Todoist)` : label;
      });
  const dayLine = (day, labels) => `${capital(shortWeekday(day.date))} — ${labels.join(" · ")}`;

  if (plan.golf) {
    // The golf week has its own section; the schedule below lists the rest.
    lines.push("", ...formatGolfSection(plan.golf));
    lines.push("", t`Gym, stretching and meal prep`, targets);
    for (const day of plan.schedule) {
      const labels = labelsOf(day, { withGolf: false });
      if (labels.length > 0) lines.push(dayLine(day, labels));
    }
  } else {
    lines.push("", t`Targets`, targets, "", t`Schedule`);
    for (const day of plan.schedule) {
      const labels = labelsOf(day, { withGolf: true });
      lines.push(dayLine(day, labels.length > 0 ? labels : [t`Rest`]));
    }
  }

  lines.push("", t`Food`);
  for (const session of plan.food.prep) {
    const dish = session.mealId ? `${session.name} ×${session.portions}` : t`Meal of your choice`;
    lines.push(t`• ${dish} (prep ${shortWeekday(session.date)})`);
  }
  for (const extra of plan.food.extras ?? []) lines.push(`• ${extra.name} ×${extra.portions}`);
  if (plan.food.breakfast?.length > 0) lines.push(t`• Breakfast: ${plan.food.breakfast.join(" / ")}`);
  if (plan.food.backup) lines.push(t`• Backup: ${plan.food.backup}`);
  if (recipePlan && plan.food.prep.length === 0) lines.push(t`• No meal prep this week`);
  if (recipePlan && plan.food.language !== DEFAULT_RECIPE_LANGUAGE) lines.push(`• ${t`Recipes in ${retell(LANGUAGE_NAMES[plan.food.language])}`}`);

  if (plan.shopping.sections.length > 0) {
    const names = (sections) => sections.flatMap((section) => section.items.map((item) => item.name));
    const toBuy = recipePlan ? names(plan.shopping.sections.filter((section) => section.id !== "staples")) : names(plan.shopping.sections);
    const staples = recipePlan ? names(plan.shopping.sections.filter((section) => section.id === "staples")) : [];
    lines.push("", `${t`Shopping`}${plan.shopping.date ? ` (${shortWeekday(plan.shopping.date)})` : ""}`);
    if (toBuy.length > 0) lines.push(toBuy.join(", "));
    if (staples.length > 0) lines.push(t`Check you have: ${staples.join(", ")}`);
  }

  if (plan.notes.length > 0) {
    // One that came with the input is in the words of whoever wrote it.
    const given = new Set(entry.inputs?.notes ?? []);
    lines.push("", ...plan.notes.map((note) => t`Note: ${given.has(note) ? retellIfOurs(note) : retell(note)}`));
  }
  if (plan.question) lines.push("", t`Question: ${plan.question}`);
  const revised = changeSummary.length > 0;
  if (version === 1 && !revised && plan.golf?.assumed?.length > 0) lines.push("", ...formatGolfRefinements(plan.golf.assumed));

  const count = plan.operations.length;
  if (held) {
    lines.push("", t`Nothing is created on its own while the change you asked for is open. Answer my question, say Keep the plan to keep this version, or Skip this week.`);
    return lines.join("\n");
  }
  const when = formatLocalDateTime(deadline, timezone);
  lines.push("");
  if (count === 0) lines.push(t`Nothing new to add to Todoist; I'll close this plan at ${when} unless you change it.`);
  else if (revised) lines.push(count === 1 ? t`I'll create ${count} Todoist task at ${when} unless you change or cancel the plan.` : t`I'll create ${count} Todoist tasks at ${when} unless you change or cancel the plan.`);
  else lines.push(count === 1 ? t`If you don't reply, that's fine: I'll create ${count} Todoist task at ${when}.` : t`If you don't reply, that's fine: I'll create ${count} Todoist tasks at ${when}.`);
  // Shown late in a day, the window ends after that day: its tasks would be overdue then.
  const deadlineDate = localDateInTimeZone(new Date(deadline), timezone);
  const lateDate = plan.operations.map((operation) => operation.date).filter((date) => date < deadlineDate).sort()[0];
  if (lateDate) {
    const list = lateGroceries(entry, deadlineDate);
    const late = capital(t`${weekdayName(lateDate)}'s tasks would be overdue by then, so they are only created if you reply OK before ${weekdayName(lateDate)} ends.`);
    lines.push(list ? `${late} ${t`The grocery list comes anyway, on ${weekdayName(list.date)}.`}` : late);
  }
  if (!revised) lines.push(t`Reply with changes, OK to apply now, or Skip this week to cancel.`);
  else if (count > 0) lines.push(t`The 12-hour review window restarted with this change. Reply OK to create them now, or tell me what else to change.`);
  else lines.push(t`The 12-hour review window restarted with this change. Reply OK to close it now, or tell me what else to change.`);

  return lines.join("\n");
}

/** Another number of sessions than usual, because the user set it: whose week it is for, and how to make it last. */
function forThisPlanOnly({ inputs, plan }) {
  const counts = countsOf({ ...inputs, targets: plan.targets });
  const usual = usualBesides(counts, [...(inputs.askedCounts ?? []), ...(inputs.daysNamed ?? [])], inputs.usual);
  for (const activity of Object.keys(inputs.daysOffOnce ?? {})) delete usual[activity];
  const own = Object.fromEntries(Object.keys(usual).map((key) => [key, counts[key]]));
  return [
    ...(Object.keys(usual).length > 0 ? [`${t`For this plan only: ${nameCounts(own)}.`} ${usualStaysLine(usual)}`] : []),
    ...daysOffOnceLine(inputs),
  ];
}

/** The days off that hold for this week alone, and how to make them last. */
export const daysOffOnceLine = ({ daysOffOnce }) => (daysOffOnce ? [`${t`For this plan only: ${nameDaysOff(daysOffOnce, { once: true })}.`} ${t`Say “from now on” if that should hold every week.`}`] : []);

/** "Helkropp A" for each new gym task and the routine's name for each mobility task, by `activity:date`. */
function sessionNames(operations) {
  const names = new Map();
  for (const operation of operations) {
    if (operation.activity !== "gym" && operation.activity !== "stretch") continue;
    const [first = ""] = String(operation.payload?.description ?? "").split("\n");
    const name = first.split(/ [–·] /)[0].trim();
    if (name) names.set(`${operation.activity}:${operation.date}`, name);
  }
  return names;
}

/**
 * The reply when a change needs the user's answer: what is already clear, the
 * one question, and that nothing applies meanwhile.
 */
export function formatRevisionQuestion({ question, understood = [] }) {
  const lines = [];
  if (understood.length > 0) lines.push(t`Got it: ${understood.map(retell).join(" · ")}.`, "");
  lines.push(retellIfOurs(question), "", t`Until you answer, your plan is on hold and nothing is created. Say Keep the plan to leave it as it was, or Skip this week.`);
  return lines.join("\n");
}

/** The one message when a change the user asked for kept the shown version from applying at its deadline. */
export function formatRevisionHold(document, { timezone = WEEKLY_PLAN_TIMEZONE } = {}) {
  const hold = document.revisionHold;
  const question = hold.question ? retellIfOurs(hold.question).replace(/\s+/g, " ").trim() : null;
  const quoted = question && question.length > 160 ? `${question.slice(0, 157)}…` : question;
  const asked = formatLocalDateTime(hold.requestedAt, timezone);
  const due = formatLocalDateTime(document.reviewDeadline, timezone);
  return [
    nothingYet(document),
    quoted
      ? t`You asked to change this plan at ${asked}, and that change isn't finished: I still need your answer to “${quoted}”. So its tasks weren't created at ${due}.`
      : t`You asked to change this plan at ${asked}, and that change isn't finished. So its tasks weren't created at ${due}.`,
    t`Answer, tell me the change again, say Keep the plan to create it as shown, or Skip this week to cancel.`,
  ].join("\n");
}

const nothingYet = (document) => t`Weekly plan · ${formatWeekLabel(document.weekStart)} · v${document.currentVersion}: nothing created yet`;

const TASK_LABELS = Object.freeze({ shopping: t`groceries`, mealPrep: t`cooking`, gym: "gym", golf: "golf", stretch: t`stretching` });

/** "groceries Tue, gym Thu", for tasks given as `{ activity, date }`; one without a date is named without a day. In the language of now. */
export function nameTasks(tasks) {
  return [...new Set(tasks.map(({ activity, date }) => `${retell(TASK_LABELS[activity] ?? activity)}${date ? ` ${shortWeekday(date)}` : ""}`))].join(", ");
}

/** The one message for a plan held at its deadline: it was built without Todoist, and that week has tasks it didn't count. */
export function formatApplyHold(document) {
  return [
    nothingYet(document),
    t`I couldn't read Todoist when I made this plan, and that week already has tasks it didn't account for (${nameTasks(document.applyHold?.unaccounted ?? [])}). To avoid doubling up, I didn't create anything automatically.`,
    t`Reply OK to create the plan as shown anyway, tell me what to change, or Skip this week to cancel.`,
  ].join("\n");
}

/**
 * What an apply did, task by task, and what the user can do about what failed:
 * nothing is tried again before they say so.
 *
 * @param only the operations a second try was for; all of them by default
 * @param offer false once there is nothing left to create
 */
export function formatApplySummary(document, { only = null, offer = true } = {}) {
  const entry = document.versions.find((candidate) => candidate.version === document.apply?.version);
  const outcomes = document.apply?.outcomes ?? {};
  const all = entry?.plan.operations ?? [];
  const operations = only ? all.filter((operation) => only.includes(operation.opId)) : all;
  const others = all.length - operations.length;
  const byStatus = (status) => operations.filter((operation) => outcomes[operation.opId]?.status === status);
  const created = byStatus("created");
  const existing = byStatus("already_exists");
  const failed = byStatus("failed");
  const past = byStatus("skipped_past_date");
  const title = {
    applied: others > 0 ? t`Created what was missing` : t`Applied weekly plan`,
    applied_with_errors: others > 0 ? t`Created what was missing, but not all` : t`Applied weekly plan, with errors`,
  }[document.status] ?? t`Weekly plan could not be applied`;

  const counts = [t`Created: ${created.length}`, t`Already existed: ${existing.length}`, t`Failed: ${failed.length}`];
  if (past.length > 0) counts.push(t`Skipped (date passed): ${past.length}`);
  const lines = [`${title} · ${formatWeekLabel(document.weekStart)} · v${document.apply.version}`, counts.join(" · ")];
  for (const operation of created) {
    const { instead } = outcomes[operation.opId];
    if (instead) lines.push(t`The grocery list is on ${weekdayName(instead.date)}, since ${weekdayName(operation.date)} has passed.`);
  }
  if (others > 0) lines.push(others === 1 ? t`The plan's other ${others} task stays as it is.` : t`The plan's other ${others} tasks stay as they are.`);
  const errors = new Set(failed.map((operation) => outcomes[operation.opId].error));
  const shared = failed.length > 1 && errors.size === 1;
  // When nothing was created, what is missing is the plan itself.
  const nothing = document.status === "failed";
  if (failed.length > 0 && !(nothing && shared)) {
    lines.push("", t`Not created:`);
    for (const operation of failed) {
      const { instead, error } = outcomes[operation.opId];
      lines.push(`- ${capital(shortWeekday(instead?.date ?? operation.date))} ${operation.payload.content}${shared ? "" : `: ${retell(error)}`}`);
    }
  }
  if (shared) lines.push(...(nothing ? [""] : []), t`Reason: ${retell([...errors][0])}`);
  else if (failed.length === 0 && document.failureReason) lines.push("", t`Reason: ${retell(document.failureReason)}`);
  if (failed.length > 0 && offer) {
    const missing = failed.length === 1 ? t`Reply OK and I'll create the missing one now.` : t`Reply OK and I'll create the missing ones now.`;
    lines.push("", `${t`Nothing is tried again by itself.`} ${nothing ? t`Reply OK and I'll create it now, tell me what to change, or Skip this week.` : missing}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Small validators.

function requireTargetKey(key) {
  if (!TARGET_KEYS.includes(key)) {
    throw new Error(`Unknown activity: ${key}. Use one of ${TARGET_KEYS.join(", ")}.`);
  }
  return key;
}

function requireTargetCount(value, key, config) {
  const max = config?.maxSessionsPerActivity ?? 7;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 0 || count > max) {
    throw new Error(`Target for ${key} must be an integer from 0 to ${max}.`);
  }
  return count;
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be a JSON object.`);
  return value;
}

function rejectUnknownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unknown field in ${label}: ${key}. Allowed: ${allowed.join(", ")}.`);
  }
}

function normalizeTextList(value, label, { max }) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be a list.`);
  if (value.length > max) throw new Error(`${label} accepts at most ${max} entries.`);
  return value.map((entry) => normalizeOptionalText(entry, label, 120)).filter(Boolean);
}

function normalizeOptionalText(value, label, maxLength) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length > maxLength) throw new Error(`${label} must be at most ${maxLength} characters.`);
  return text || null;
}

function rankOf(list, value) {
  const index = list.indexOf(value);
  return index < 0 ? 99 : index;
}

function capitalize(value) {
  const text = String(value);
  return text.charAt(0).toUpperCase() + text.slice(1);
}
