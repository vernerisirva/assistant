/**
 * An exact change to a weekly plan whose tasks already exist.
 *
 * The planner builds whole weeks, so on its own a small change can move,
 * reword or add tasks the user never mentioned: a golf week is balanced again,
 * gym sessions alternate from a new start, a missed day is caught up. Here the
 * week after a change is the week before it, plus only what the change is
 * about:
 *
 * - `golfChangeDays` says which golf days a change is about, and
 *   `holdGolfWeek` keeps every other day as the plan has it, so the golf
 *   planner decides nothing else.
 * - `exactWeek` builds the changed week and takes from it only the tasks the
 *   change adds, removes, moves or alters. Every other task keeps its title,
 *   details and date to the letter.
 * - A competition moves the gym of its day (weekly-plan.mjs), and `withLightGym`
 *   keeps leg work away from it.
 * - The grocery list follows the cooking. While its task can still change, it
 *   is updated in place. Once it is done, past or the user's own version, what
 *   a change needs on top goes on a small list of its own, never a second full
 *   one.
 *
 * When the user asks for the rest of the week to be planned again, the days
 * left are the planner's to choose once more (`replan`, weekly-plan-replan.mjs);
 * everything else holds as above. When they ask for what couldn't be created
 * (`retry`, weekly-plan-recovery.mjs), those tasks come as well, on the days
 * the plan has them.
 *
 * Nothing here reads or writes Todoist; the result is compared with it, and
 * shown for approval, in weekly-plan-reconcile.mjs.
 */
import { isDeepStrictEqual } from "node:util";
import { GOLF_ROLES_WITH_TASKS } from "./golf-week.mjs";
import { buildWeeklyPlan, hasCompetition, keepsOff, planGroceryTask, shoppingDay } from "./weekly-plan.mjs";
import { addDays, resolvePlanDay, shortWeekday, weekDates, weekdayList, weekdayName } from "./weekly-plan-dates.mjs";
import { placeAgain } from "./weekly-plan-replan.mjs";
import { t } from "./wording.mjs";
import { assignGymSessions, gymWeek } from "./workouts.mjs";

const PLAYING = new Set(["round", "competition", "lesson"]);
const dateOf = (entry) => (typeof entry === "string" ? entry : entry.date);

/**
 * The golf days a change is about. Days that have passed never are, except
 * that a session missed on one can still move to a day that hasn't.
 *
 * @param changes the whole change; its golf part is already checked against
 *   the user's words
 * @param golf the golf inputs after the change
 * @param days the golf week the plan has now
 * @param replan the rest of the week is planned again: every day left is open
 * @param daysOff days the user skips or isn't available on
 * @param leftOut days the change makes golf-free by naming the only ones for golf
 * @returns `days`: what each such day gets, "practice", "rest" or "open" (a
 *   round, a lesson, a blocked day, or a day the planner may choose);
 *   `worded`: days whose task may be reworded while it stays; `details`: true
 *   when every practice may be, because the change is about how to practise;
 *   `sessions`: the practice a day gets from another; `moves`: each session
 *   that goes to another day, `needs` naming the move it makes room for;
 *   `notes`: what the change asked for that a passed day can't have
 */
export function golfChangeDays(changes, { golf, days, weekStart, today, replan = false, daysOff = [], leftOut = [] }) {
  const change = changes.golf ?? {};
  const scope = { days: new Map(), worded: new Set(), details: false, replan, sessions: new Map(), moves: [], notes: [] };
  const at = new Map(days.map((day) => [day.date, day]));
  const role = (date) => at.get(date).role;
  const resolve = (ref) => resolvePlanDay(ref && typeof ref === "object" ? ref.day : ref, weekStart);
  const listed = (...keys) => keys.flatMap((key) => (Array.isArray(change[key]) ? change[key].map(resolve) : []));
  const session = (date) => ({ kind: at.get(date).kind, focusIndex: at.get(date).focusIndex ?? null });
  const plays = (date) => [...golf.rounds, ...golf.lessons].some((entry) => entry.date === date);
  const passed = (date) => {
    const note = t`${shortWeekday(date)} has passed, so it stays as it is`;
    if (date < today && !scope.notes.includes(note)) scope.notes.push(note);
    return date < today;
  };
  const set = (date, what) => {
    scope.days.set(date, what);
    scope.worded.add(date);
  };

  // A new number of golf days, or a whole golf week given at once: the planner chooses among the days left.
  const wholeWeek = change.from !== undefined || change.rounds === "same-as-last-week";
  for (const { date } of days.filter((day) => day.date >= today)) {
    if (wholeWeek) set(date, "open");
    else if (change.activeDays !== undefined || replan) scope.days.set(date, "open");
  }
  scope.details = wholeWeek || change.focus !== undefined || change.technicalPriority !== undefined;
  // "Golf only on weekdays" makes the other days golf-free. (One golf-free day that moves is below.)
  if (change.restDay === undefined) for (const date of leftOut) if (date >= today && role(date) === "practice") set(date, "rest");

  // A round or lesson that is off leaves its day golf-free: a practice instead would be a session nobody asked for.
  if (!wholeWeek && !replan) for (const day of days) if (day.date >= today && PLAYING.has(day.role) && !plays(day.date)) set(day.date, "rest");
  for (const date of listed("rounds", "addRounds", "lessons", "addLessons")) {
    // A list of the week's rounds may well name the ones already played.
    if (date < today && PLAYING.has(role(date))) continue;
    if (passed(date)) continue;
    if (plays(date)) set(date, "open");
    // Only a possibility: the day keeps what it has, with a note, and a round that was certain becomes practice until it is on.
    else if (PLAYING.has(role(date))) set(date, "practice");
    else scope.worded.add(date);
  }
  for (const date of listed("practiceDays")) if (!passed(date)) set(date, plays(date) ? "open" : "practice");
  for (const date of listed("unavailableDays", "availableDays", "skip")) if (!passed(date)) set(date, "open");
  for (const date of [...Object.keys(change.minutes ?? {}), ...Object.keys(changes.dayLoads ?? {})].map(resolve)) if (!passed(date)) scope.worded.add(date);
  // A day the change takes away from the whole plan takes its golf too, unless that is to stay.
  const taken = Object.entries(changes.dayLoads ?? {}).filter(([, load]) => (load?.load ?? load) === "unavailable").map(([ref]) => ref);
  const skipped = (changes.skipDays ?? []).filter((ref) => !ref?.except?.includes("golf"));
  for (const date of [...skipped, ...taken].map(resolve)) if (date >= today) set(date, "open");

  const moves = (change.moves ?? []).map((move) => ({ from: resolve(move.from), to: resolve(move.to) })).filter(({ from, to }) => from !== to);
  const goesTo = (date) => moves.filter((move) => move.to === date);
  const leaves = (date) => moves.some((move) => move.from === date);
  const isOff = (date) => daysOff.includes(date) || golf.unavailableDays.includes(date);
  // The golf-free day that moves to another one: the practice it takes there goes to the old one.
  const golfFree = change.restDay === undefined || passed(resolve(change.restDay)) ? null : resolve(change.restDay);
  const oldRestDay = () => {
    const old = days.filter((day) => day.role === "rest" && day.date >= today && day.date !== golfFree && !scope.days.has(day.date));
    return old.length === 1 ? old[0].date : null;
  };
  for (const { from, to } of moves) {
    if (to < today) throw new Error(`${weekdayName(to)} has already passed, so nothing can move there.`);
    if (goesTo(to).length > 1) throw new Error(`Only one golf session can go to ${weekdayName(to)}.`);
    set(to, plays(to) ? "open" : "practice");
    const staysThere = role(to) === "practice" && !leaves(to);
    if (role(from) === "practice") scope.sessions.set(to, session(from));
    // A practice that stays in the week goes to the day this one leaves, so the two trade places, or to the old golf-free day
    // when the user wants the one it leaves golf-free. With no day for it, what comes takes its place.
    const trade = from === golfFree ? oldRestDay() : from;
    const takesPlace = staysThere && (!trade || (plays(to) && isOff(from)));
    // A round or lesson that was off already has no task to move.
    const hasNoTask = plays(to) && isOff(from) && !GOLF_ROLES_WITH_TASKS.includes(role(from));
    if (takesPlace || hasNoTask) continue;
    scope.moves.push({ from, to });
    if (staysThere) {
      const why = isOff(from) ? "is off" : from < today ? "has passed" : null;
      if (why) throw new Error(`${weekdayName(to)} already has golf practice, and ${weekdayName(from)} ${why}, so they can't trade places. Pick a day without golf.`);
      set(trade, "practice");
      scope.sessions.set(trade, session(to));
      scope.moves.push({ from: to, to: trade, needs: to });
    } else if (goesTo(from).length === 0 && !isOff(from)) {
      set(from, plays(from) ? "open" : "rest");
    }
  }

  if (golfFree) {
    const old = oldRestDay();
    if (!leaves(golfFree) && role(golfFree) === "practice" && at.get(golfFree).kind !== "comp-prep" && old) {
      set(old, "practice");
      scope.sessions.set(old, session(golfFree));
      scope.moves.push({ from: golfFree, to: old });
    }
    set(golfFree, "rest");
  }
  return scope;
}

/**
 * The golf inputs to build the changed week from: a day the change isn't about
 * gets exactly what the plan has there, whatever the planner would choose now,
 * and so does a day that has passed.
 *
 * @param golf the golf inputs after the change
 * @param before the golf inputs the plan has now
 */
export function holdGolfWeek(golf, { before, days, scope, today }) {
  const held = structuredClone(golf);
  const put = (key, date, entries) => {
    held[key] = [...(held[key] ?? []).filter((entry) => dateOf(entry) !== date), ...entries].sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  };
  for (const day of days) {
    const { date } = day;
    const what = scope.days.get(date);
    const role = what ?? day.role;
    if (what === undefined && date < today) for (const key of ["rounds", "lessons"]) put(key, date, (before[key] ?? []).filter((entry) => entry.date === date));
    if (role !== "open") {
      put("practiceDays", date, role === "practice" ? [date] : []);
      put("restDays", date, role === "rest" ? [date] : []);
      put("unavailableDays", date, role === "off" ? [date] : []);
    }
    // Each practice stays the one it is, unless the change is about how to practise. Preparation follows from the competition after it, so it is never pinned.
    const moved = scope.sessions.get(date);
    const chosen = moved ?? (day.role === "practice" && (date < today || !scope.details) ? { kind: day.kind, focusIndex: day.focusIndex ?? null } : null);
    if (chosen) put("pins", date, chosen.kind === "comp-prep" ? [] : [{ date, ...chosen, ...(moved ? { explicit: true } : {}) }]);
  }
  return held;
}

/**
 * The week after a change to an applied plan.
 *
 * @param base what the plan has now: its `inputs`, its `plan` and its
 *   `operations`, the tasks as they were last approved
 * @param changed what applyWeeklyPlanChanges made of the change
 * @param named the operations the change names by day (namedOperations)
 * @param canChange the operations whose task is the plan's own, still open and
 *   as the plan left it
 * @param replan the user asked for the rest of the week to be planned again
 * @param retry the user asked for the tasks that couldn't be created
 * @param openTasks the user's open Todoist tasks, to plan around
 * @returns `{ inputs, plan, operations, moves, tied, dropped, notes }`: the week
 *   a later change starts from, its tasks, the sessions that go to another day,
 *   those that only go because another does, tasks of a day that has passed
 *   which nothing needs any more, and what the change asked for that the week
 *   can't have
 */
export function exactWeek({ base, changes, changed: asked, named, canChange, today, config, food, replan = false, retry = false, openTasks = [] }) {
  const { plan: before } = base;
  const golfDays = new Map((before.golf?.days ?? []).map((day) => [day.date, day]));
  const daysOff = [...golfDays.keys()].filter((date) => keepsOff(asked.inputs, "golf", date));
  const scope = before.golf ? golfChangeDays(changes, { golf: asked.inputs.golf, days: before.golf.days, weekStart: before.weekStart, today, replan, daysOff, leftOut: asked.golfLeftOut }) : null;
  const golf = scope ? holdGolfWeek(asked.inputs.golf, { before: base.inputs.golf, days: before.golf.days, scope, today }) : asked.inputs.golf;
  const changed = withLightGym(replan ? placeAgain({ base, changes, changed: asked, golf, canChange, openTasks, today, config }) : asked, { base, canChange, today, config, replan });
  // Only a change to the menu gives a session another dish.
  const keepDishes = !["excludeIngredients", "removeMeals", "addMeals"].some((key) => changes[key] !== undefined);
  const built = buildWeeklyPlan({ ...changed.inputs, golf }, { config, food, newFrom: today, keepDishes });
  // Whether a golf day that stays a golf day gets the planner's new words.
  const golfReworded = (date) => {
    const [was, is] = [golfDays.get(date), built.golf.days.find((day) => day.date === date)];
    if (date < today) return false;
    if (scope.worded.has(date)) return true;
    if (was.role !== "practice" || is.role !== "practice") return false;
    // Without the competition it prepared for, or with its session ruled out, a practice is another one. A new competition's
    // preparation day, or less practice next to a new round, is left to the user, unless they want the week planned again.
    const parts = ["kind", "focusIndex", ...(replan ? ["intensity"] : [])];
    return scope.details || ((replan || is.kind !== "comp-prep") && parts.some((part) => (was[part] ?? null) !== (is[part] ?? null)));
  };
  // The planner's golf week only where the change is about it.
  const golfWeek = scope ? { ...built.golf, days: built.golf.days.map((day) => (scope.days.has(day.date) || golfReworded(day.date) ? day : golfDays.get(day.date))) } : null;
  const after = golfWeek ? { ...built, golf: golfWeek } : built;
  const had = taskIds(before);
  const has = taskIds(after);

  const move = (activity, { from, to, needs }) => {
    if (!has.has(`${activity}:${to}`)) throw new Error(`${weekdayName(to)} isn't free for that this week.`);
    return { from: `${activity}:${from}`, to: `${activity}:${to}`, ...(needs ? { needs: `${activity}:${needs}` } : {}) };
  };
  // A cooking session the planner would move has no place when there is no dish left for it.
  const placed = changed.moves.filter((entry) => !entry.chosen || has.has(`${entry.activity}:${entry.to}`));
  const { along, tied } = changed.inputs.stretchOnGymDays ? withTheGym(placed, { had, has, inputs: changed.inputs }) : { along: [], tied: new Map() };
  const moves = [...placed.map((entry) => move(entry.activity, entry)), ...along, ...(scope?.moves ?? []).map((entry) => move("golf", entry))];
  // A day a session goes to or leaves has another one, if it has any.
  const swapped = new Set(moves.flatMap(({ from, to }) => [from, to]));

  // Whether a task that stays on its day may get new words.
  const reworded = {
    golf: golfReworded,
    gym: (date) => Boolean(changed.traded?.includes(date)),
    mealPrep: (date) => {
      const [was, is] = [before, after].map((plan) => plan.food.prep.find((entry) => entry.date === date));
      const rewritten = (changes.addMeals ?? []).some((meal) => typeof meal === "object") && changed.inputs.food.addedMeals.some((meal) => meal.id === is.mealId);
      return rewritten || before.food.language !== after.food.language || was?.mealId !== is.mealId || was?.portions !== is.portions;
    },
  };
  const altered = ({ opId, activity, date }) => swapped.has(opId) || Boolean(reworded[activity]?.(date));
  // Mobility that stays when its gym goes keeps its routine, and only no longer says that it comes after the gym.
  const { afterGym } = gymWeek(config.activities.gym, before.weekStart);
  const linesOf = ({ payload }) => payload.description.split("\n");
  const withoutGym = (operation) => ({ ...operation, payload: { ...operation.payload, description: linesOf(operation).filter((line) => line !== afterGym).join("\n") } });

  const known = new Set(base.operations.map((operation) => operation.opId));
  const wanted = new Map(after.operations.filter((operation) => operation.activity !== "shopping").map((operation) => [operation.opId, operation]));
  const groceries = groceryTasks({ base, after, inputs: changed.inputs, canChange, today, food, replan, retry, asked: isAboutFood(changes) });
  const operations = [
    ...base.operations
      .filter(({ opId, activity }) => activity !== "shopping" && (has.has(opId) || !had.has(opId)))
      .map((operation) => {
        if (operation.date < today || !has.has(operation.opId)) return operation;
        const now = wanted.get(operation.opId);
        if (altered(operation)) return now;
        return operation.activity === "stretch" && !linesOf(now).includes(afterGym) ? withoutGym(operation) : operation;
      }),
    // A task the plan should already have but doesn't was never created; it comes only when the change names it, or the whole rest of the week, or when they ask for what is missing.
    ...[...wanted.values()].filter(({ opId }) => !known.has(opId) && (!had.has(opId) || named.has(opId) || replan || retry)),
    ...groceries.operations,
  ];
  return {
    // The user's own choices are kept; what was only held for this change isn't.
    inputs: scope ? { ...changed.inputs, golf: { ...changed.inputs.golf, rounds: golf.rounds, lessons: golf.lessons } } : changed.inputs,
    plan: {
      weekStart: after.weekStart,
      weekEnd: after.weekEnd,
      targets: after.targets,
      ...(golfWeek ? { golf: golfWeek } : {}),
      placements: after.placements,
      food: after.food,
      shopping: { lists: groceries.lists },
      notes: after.notes,
    },
    operations: operations.sort((a, b) => a.date.localeCompare(b.date) || a.opId.localeCompare(b.opId)),
    moves: [...moves, ...(groceries.moves ?? [])],
    tied,
    dropped: groceries.dropped ?? [],
    notes: [...(scope?.notes ?? []), ...(changed.notes ?? []), ...after.notes.filter((note) => !(before.notes ?? []).includes(note))],
  };
}

/**
 * Gym the day before a competition, or the same day, has little leg work, as in
 * a plan that isn't created yet (assignGymSessions): it trades exercises with
 * another session, as far as both tasks are still the plan's to change. That
 * goes for a competition the change tells of, and for any when the rest of the
 * week is planned again.
 * @returns `changed` with the sessions as they are then, the days whose
 *   exercises that changes (`traded`), and a note of it
 */
function withLightGym(changed, { base, canChange, today, config, replan }) {
  const { inputs, moves } = changed;
  const isNear = (date) => [date, addDays(date, 1)].some((day) => hasCompetition(inputs, day) && (replan || !hasCompetition(base.inputs, day)));
  const gym = inputs.pins.filter((pin) => pin.activity === "gym");
  if (!gym.some(({ date }) => isNear(date))) return changed;
  const known = new Set(base.operations.map((operation) => operation.opId));
  const idOf = (date) => `gym:${moves.find((move) => move.activity === "gym" && move.to === date)?.from ?? date}`;
  const isOpen = (date) => date >= today && (!known.has(idOf(date)) || (canChange.has(idOf(date)) && Boolean(base.expected[idOf(date)])));
  const sessions = assignGymSessions(gym.map(({ date }) => date).sort(), gymWeek(config.activities.gym, inputs.weekStart).sessions, {
    golfNear: (date) => (isNear(date) ? "competition" : null),
    kept: new Map(gym.map(({ date, session }) => [date, session])),
    isFixed: (date) => !isOpen(date),
  });
  const traded = gym.filter(({ date, session }) => session && sessions.get(date).name !== session).map(({ date }) => date);
  const eased = traded.filter(isNear);
  return {
    ...changed,
    traded,
    inputs: { ...inputs, pins: inputs.pins.map((pin) => (pin.activity === "gym" ? { ...pin, session: sessions.get(pin.date).name } : pin)) },
    notes: [...(changed.notes ?? []), ...(eased.length > 0 ? [t`Less leg work in the gym on ${weekdayList(eased)}, so close to a competition`] : [])],
  };
}

/**
 * What mobility that goes with the gym does because of it.
 *
 * @param sessions the sessions that go to another day, `{ activity, from, to }`
 * @param had the tasks of the plan before the change (taskIds), `has` after it
 * @returns `along`, the mobility each gym session that moves takes from its old
 *   day to its new one, only if the session itself can go (`needs`): not when
 *   the user moves it themself, and not where the new day has one that stays.
 *   And `tied`, by operation id, the gym session without which mobility leaves
 *   its day: where that has to stay, so does this
 */
function withTheGym(sessions, { had, has, inputs }) {
  const of = (activity) => sessions.filter((entry) => entry.activity === activity);
  const [gym, stretch] = [of("gym"), of("stretch")];
  const at = (date) => `stretch:${date}`;
  let along = gym.filter(
    ({ from, to }) =>
      had.has(at(from)) && has.has(at(to)) && (!has.has(at(from)) || gym.some((other) => other.to === from)) && !stretch.some((other) => other.from === from || other.to === to),
  );
  // Sessions may follow each other from day to day: one goes where another leaves, but not where one is left after all.
  for (let count; count !== along.length; ) {
    count = along.length;
    along = along.filter(({ to }) => !had.has(at(to)) || along.some((other) => other.from === to));
  }
  const left = (activity, date) => had.has(`${activity}:${date}`) && !has.has(`${activity}:${date}`);
  const dates = weekDates(inputs.weekStart).filter((date) => left("stretch", date) && left("gym", date) && !keepsOff(inputs, "stretch", date));
  return {
    along: along.map(({ from, to }) => ({ from: at(from), to: at(to), needs: `gym:${to}`, along: true })),
    tied: new Map(dates.map((date) => [at(date), `gym:${date}`])),
  };
}

/** The tasks a plan says it has, other than groceries: its sessions and its golf days. */
export function taskIds(plan) {
  return new Set([
    ...plan.placements.map((entry) => `${entry.activity}:${entry.date}`),
    ...(plan.golf?.days ?? []).filter((day) => GOLF_ROLES_WITH_TASKS.includes(day.role)).map((day) => `golf:${day.date}`),
  ]);
}

const FOOD_CHANGES = Object.freeze(["excludeIngredients", "allowIngredients", "addMeals", "cookAnyway", "removeMeals", "addShopping", "removeShopping", "mealPortions", "recipeLanguage"]);

/** Whether a change is about what is cooked or bought, or when. */
function isAboutFood(changes) {
  const sessions = [...(changes.add ?? []), ...(changes.skip ?? []), ...(changes.moves ?? [])];
  const counts = [changes.targets, changes.activityDays].some((entry) => entry?.mealPrep !== undefined);
  return counts || FOOD_CHANGES.some((key) => changes[key] !== undefined) || sessions.some((entry) => entry?.activity === "mealPrep");
}

/**
 * The grocery tasks after a change. Each of the plan's lists records what it
 * covers, so the one that can still change holds what the week needs beyond
 * the ones that can't, and nothing is ever listed twice. One whose day has
 * passed can still change while nothing on it was to be cooked yet, and then
 * gets a new day: it is open, so it still waits to be bought. When the rest of
 * the week is planned again, any list that wasn't bought in time goes with it.
 *
 * What an earlier change needed but couldn't put on a list is still not on
 * one: it comes when they ask for that change again (`asked`: this one is
 * about food), for the rest of the week or for what is missing.
 */
function groceryTasks({ base, after, inputs, canChange, today, food, replan, retry, asked }) {
  const tasks = base.operations.filter((operation) => operation.activity === "shopping");
  const lists = groceryLists(base.plan, base.inputs);
  // A list that was never made covers nothing once what is missing is wanted.
  const unmade = (list) => (replan || retry) && !tasks.some((operation) => operation.opId === list.opId);
  const waits = (list) => base.plan.food.prep.every((entry) => entry.date >= today || !(entry.mealId in list.dishes));
  const open = lists.findLast((list) => unmade(list) || ((list.date >= today || replan || waits(list)) && canChange.has(list.opId))) ?? null;
  const overdue = Boolean(open) && open.date < today;
  const free = (date, from = inputs) => !keepsOff(from, "shopping", date);
  const displaced = (overdue && (replan || unmade(open))) || (Boolean(open) && !free(open.date) && free(open.date, base.inputs));
  // The same cooking and the same own items need the same groceries. The user's own grocery task, if they made one, covers the week.
  const needs = (plan, { food: { extraShopping, removedShopping } }) => JSON.stringify([plan.food.language, plan.food.prep.map(({ date, mealId, portions }) => [date, mealId, portions]), extraShopping, removedShopping]);
  const same = needs(base.plan, base.inputs) === needs(after, inputs) && !displaced && !(open && unmade(open));
  const closed = lists.filter((list) => list !== open && !unmade(list));
  const others = tasks.filter((operation) => operation.opId !== open?.opId);
  const missing = (entry) => entry.portions - closed.reduce((total, list) => total + (list.dishes[entry.mealId] ?? 0), 0);
  const sessions = after.food.prep.filter((entry) => entry.date >= today && missing(entry) > 0).map((entry) => ({ ...entry, portions: missing(entry) }));
  const items = inputs.food.extraShopping.filter((item) => !closed.some((list) => list.items.includes(item.name)));
  const covers = { dishes: portionsOf(sessions), items: items.map((item) => item.name) };
  const isListed = isDeepStrictEqual(covers, { dishes: open?.dishes ?? {}, items: open?.items ?? [] });
  if ((same && (isListed || !(asked || replan || retry))) || inputs.existing.some((entry) => entry.activity === "shopping")) return { operations: tasks, lists };
  if (sessions.length === 0 && items.length === 0) return overdue && !waits(open) ? { operations: tasks, lists } : { operations: others, lists: closed, ...(overdue ? { dropped: [open.opId] } : {}) };

  // The list keeps its day while the change leaves that free, but shopping comes no later than the first cooking it is for.
  const cooking = sessions[0]?.date;
  const day = shoppingDay({ dates: after.schedule.map((entry) => entry.date), inputs, golf: after.golf, cooking, today });
  const date = !open || overdue || displaced || (cooking && day < open.date) ? day : open.date;
  const opId = freeOpId(`shopping:${date}`, (id) => closed.some((list) => list.opId === id));
  const extra = closed.length > 0;
  const task = planGroceryTask({ inputs, sessions, items, food, extra });
  return {
    operations: [...others, { opId, kind: "create-task", activity: "shopping", date, payload: { ...task, due_string: date } }],
    lists: [...closed, { opId, date, ...covers }],
    ...(overdue ? { moves: [{ from: open.opId, to: opId }] } : {}),
  };
}

const portionsOf = (sessions) => Object.fromEntries(sessions.map((entry) => [entry.mealId, entry.portions]));

/** `opId`, or with a number after it when `taken` says a day already has that one. */
export function freeOpId(opId, taken) {
  for (let nth = 1; ; nth += 1) {
    const id = nth === 1 ? opId : `${opId}:${nth}`;
    if (!taken(id)) return id;
  }
}

/** The plan's grocery lists and what each covers. A plan as it was applied has one, for the whole week. */
export function groceryLists(plan, inputs) {
  if (plan.shopping.lists) return plan.shopping.lists;
  const { date } = plan.shopping;
  if (!date) return [];
  return [{ opId: `shopping:${date}`, date, dishes: portionsOf(plan.food.prep), items: inputs.food.extraShopping.map((item) => item.name) }];
}
