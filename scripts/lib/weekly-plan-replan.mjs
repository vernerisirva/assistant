/**
 * Planning the rest of an applied week again.
 *
 * A change to an applied plan is exact: only what the user asked for changes
 * (weekly-plan-exact.mjs). Only when they ask for the rest of the week to be
 * planned again may the planner choose new days, and then only for what is
 * the plan's to move:
 *
 * - `asksToReplan` says whether the user's words ask for it. Moving a session,
 *   or doing one again, doesn't.
 * - `placeAgain` gives the gym, stretching and cooking sessions new days among
 *   those left: the ones missed on days that have passed, and the ones on a
 *   day that no longer suits them. A session keeps its day while that still
 *   fits. One that is done, that the user changed, removed or made, or whose
 *   day they chose, stays where it is and is planned around. Gym is on a
 *   competition day only for a number they asked for, and the notes say so.
 *
 * Mobility that goes with the gym has no days of its own to choose: it is on
 * the gym days again, and goes along with a session that moves.
 *
 * The golf week and the groceries follow in weekly-plan-exact.mjs: practice
 * keeps its days, fits the rounds and days off around it, and fills golf days
 * that fall away; golf that was missed isn't caught up. Nothing here reads or
 * writes Todoist: the result is a proposal like any other, and changes nothing
 * before the user approves it.
 */
import { isTheirs } from "./todoist-own.mjs";
import { clausesOf, saysNo, word } from "./plan-words.mjs";
import { PLACEMENT_ORDER, alsoOnCompetition, classifyExistingTask, golfWeekOf, hasCompetition, keepsOff, placementCost } from "./weekly-plan.mjs";
import { weekDates } from "./weekly-plan-dates.mjs";
import { t } from "./wording.mjs";

// "Again", for planning: in one word ("redo", "omplanera", "uusiksi"), or as a verb with it. English, Swedish and Finnish.
const AGAIN = word(
  [
    "re[- ]?plan\\p{L}*|re-?(?:do|work|arrang|organi[sz]|schedul|shuffl|build|balanc|mak|think)\\p{L}*",
    "(?:plan|do|mak|build|start|arrang|organi[sz]|schedul|work|set)\\p{L}* .*?(?:again|afresh|anew|over|from scratch)",
    "new (?:weekly )?(?:plan|schedule)",
    "om-?(?:planer|lägg|organiser|disponer|strukturer)\\p{L}*",
    "(?:planer|gör|lägg|organiser|strukturer|bygg|börja)\\p{L}*(?: (?:gärna|bara|du|nu|också))? om",
    "på nytt|från (?:början|grunden)|(?:planer|gör|lägg)\\p{L}* .*?igen",
    "ny(?:tt)? (?:\\p{L}*plan|\\p{L}*planering|\\p{L}*schema|upplägg)",
    "uusiksi?|uudelleen\\p{L}*|uudestaan|(?:suunnit|aloit|tee|teh|laadi)\\p{L}* .*?alusta",
    "uu(?:si|s|den|tta) (?:\\p{L}*suunnitelma|\\p{L}*aikataulu|\\p{L}*ohjelma)\\p{L}*",
  ].join("|"),
);
const ADJUST = word("adjust\\p{L}*|adapt\\p{L}*|fix\\p{L}*|sort out|anpassa\\p{L}*|justera\\p{L}*|muok\\p{L}*|sovita\\p{L}*|säädä\\p{L}*|järjest\\p{L}*");
const REST_OF_WEEK = word(
  [
    "(?:rest|remainder|what['’]?s left|what is left) of (?:(?:the|my|this|our) )?(?:week|plan|days)\\p{L}*",
    "remaining (?:days|week|part of the week)|(?:days|week) (?:that (?:are|is|['’]?s) )?(?:left|remaining)|(?:whole|entire) week|everything",
    "from (?:now|tomorrow|\\p{L}+day) on(?:wards?)?",
    "(?:resten|återstoden|det som är kvar) av (?:\\p{L}+ )?veck\\p{L}*|dagar\\p{L}* som (?:är kvar|återstår)|(?:återstående|kvarvarande|resterande) (?:dagar\\p{L}*|veck\\p{L}*)",
    "hela veckan|allting|allt|från och med \\p{L}+",
    "loppu ?viik\\p{L}*|lop(?:ut|un) viiko\\p{L}*|viikon loppuosa\\p{L}*|jäljellä ole\\p{L}* (?:päiv|viik)\\p{L}*|koko viik\\p{L}*|kaik(?:ki|en|kea)|\\p{L}+sta (?:eteenpäin|alkaen|lähtien)",
  ].join("|"),
);
const WEEK = word("week|(?:weekly )?(?:plan|schedule)|veck\\p{L}*|plan(?:en|eringen)?|schema\\p{L}*|viik\\p{L}*|suunnitelm\\p{L}*|aikataul\\p{L}*");
const ONE_ACTIVITY = word(
  "gym\\p{L}*|train\\p{L}*|workouts?|sessions?|golf\\p{L}*|rounds?|lessons?|practi[cs]e\\p{L}*|stretch\\p{L}*|cook\\p{L}*|meals?|dish\\p{L}*|shopping|groceries|trän\\p{L}*|pass\\p{L}*|rund\\p{L}*|lektion\\p{L}*|matlag\\p{L}*|handl\\p{L}*|sali\\p{L}*|treeni\\p{L}*|kierro\\p{L}*|venyt\\p{L}*|ruoanlait\\p{L}*|ostok\\p{L}*",
);
const ONE_DAY = word("\\p{L}+day|tomorrow|idag|imorgon|\\p{L}+dag\\p{L}*|tänään|huomen\\p{L}*|(?:maanan|tiis|tors|perjan|lauan|sunnun)tai\\p{L}*|keskiviik\\p{L}*");
// Said of the planning itself, after it: "re-planning the week isn't necessary", but not "re-plan the week, I'm not well".
const NOT_WANTED = /^(?:\s+(?!(?:i|we|you|jag|vi|du)(?!\p{L}))\p{L}+){0,3}?\s*(?:(?:is|was|would|will|does|should|feels|seems)(?:n['’]?t| not| un\p{L}+| point\p{L}+)|(?:behövs|är|känns|verkar|låter) (?:inte|onödig\p{L}*)|(?:ei|eivät|tuntuu turhalta|on turha\p{L}*))(?!\p{L})/iu;
// Something that happened isn't something to do.
const HAPPENED = word("(?:did|have|has|had) (?:you|it|we|i)|(?:you|we|i)(?: (?:just|already|have|had)|['’]ve)* re-?\\p{L}+ed|har (?:du|vi|jag)|(?:du|vi|jag)(?: har)?(?: redan)? (?:om)?planera(?:de|t)|suunnitteli(?:t|n|mme|tte)|olet\\p{L}*|olen|olemme");

/** Whether the user's own words ask for the rest of the week to be planned again. */
export function asksToReplan(words) {
  if (typeof words !== "string") return false;
  // "Re-plan the week? No, just move the gym."
  const text = words.replace(/[^.!?\n]*\?\s*(?:no|nope|nah|nej|nä|ei)\s*(?=[,.!–—-]|$)/giu, " ");
  return clausesOf(text).some((clause) => {
    const rest = REST_OF_WEEK.exec(clause);
    const again = AGAIN.exec(clause) ?? (rest ? ADJUST.exec(clause) : null);
    if (!again) return false;
    const asked = [again, rest].filter(Boolean).map((match) => match.index + match[0].length);
    if (saysNo(clause, again.index) || HAPPENED.test(clause) || NOT_WANTED.test(clause.slice(Math.max(...asked)))) return false;
    if (rest) {
      // "Reschedule gym to the rest of the week" is about the gym.
      const [first, second] = again.index < rest.index ? [again, rest] : [rest, again];
      return !ONE_ACTIVITY.test(clause.slice(first.index + first[0].length, second.index));
    }
    if (ONE_ACTIVITY.test(clause)) return false;
    // "Re-plan" alone is about the plan; "re-plan Thursday" is about that day.
    const named = clause.replace(/(?<!\p{L})(?:re[- ]|new |ny |uusi? )\p{L}+/giu, " ");
    return WEEK.test(named) || (/plan|suunnit/iu.test(clause) && !ONE_DAY.test(clause));
  });
}

const LABELS = Object.freeze({ gym: "gym", stretch: t`stretching`, mealPrep: t`cooking` });
/** What another day must gain a session before it leaves a day that still suits it (placementCost). */
const MOVE_COST = 3;
const opIdOf = ({ activity, date }) => `${activity}:${date}`;
const dueOf = (task) => String(task?.due?.date ?? "").slice(0, 10);
const byDate = (a, b) => a.date.localeCompare(b.date);

/**
 * New days for the sessions that are the plan's to move.
 *
 * @param base what the plan has now (reconciliationBase)
 * @param changes the exact changes asked for along with it
 * @param changed what applyWeeklyPlanChanges made of those
 * @param golf the golf inputs the week is built from
 * @param canChange the operations whose task is the plan's own, still open and
 *   as the plan left it
 * @param openTasks the user's open Todoist tasks
 * @returns `changed` with the sessions on their days, each that goes to
 *   another day in `moves` (`chosen`, as the user didn't name that day), and
 *   `notes`: what found no day
 */
export function placeAgain({ base, changes, changed, golf, canChange, openTasks, today, config }) {
  const { inputs } = changed;
  const dates = weekDates(inputs.weekStart);
  const golfDays = new Map((golfWeekOf({ ...inputs, golf }, { config })?.days ?? []).map((day) => [day.date, day]));
  const made = new Set(base.operations.map((operation) => operation.opId));
  const open = new Map(openTasks.map((task) => [String(task.id), task]));
  const taskOf = (session) => open.get(String(base.expected[opIdOf(session)]?.taskId));
  const movable = (session) => canChange.has(opIdOf(session)) || !made.has(opIdOf(session));
  const usable = (activity, date) => date >= today && !keepsOff(inputs, activity, date);

  const weeks = PLACEMENT_ORDER.filter((activity) => !(activity === "stretch" && inputs.stretchOnGymDays)).map((activity) => {
    const own = inputs.existing.filter((entry) => entry.activity === activity);
    const pins = inputs.pins.filter((pin) => pin.activity === activity);
    const placed = new Set([...pins.map((pin) => pin.date), ...changed.moves.filter((move) => move.activity === activity).map((move) => move.from)]);
    // What the change took off its day is placed again too, unless it is done or the user's: then it isn't the plan's any more.
    const taken = base.plan.placements.filter((entry) => entry.activity === activity && !placed.has(entry.date)).map((entry) => withDish(entry, base.plan));
    const counted = changes.targets?.[activity] !== undefined;
    // Days the user gave the activity are its days, so nothing goes anywhere else.
    const given = changes.activityDays?.[activity] !== undefined;
    // What the change itself moved stays there: a day the user chose, or gym off a competition.
    const isMoved = (pin) => changed.moves.some((move) => move.activity === activity && move.to === pin.date);
    const fixed = given ? pins : pins.filter((pin) => ((pin.explicit || isMoved(pin)) && pin.date >= today) || !movable(pin));
    const free = given ? [] : [...pins.filter((pin) => !fixed.includes(pin)), ...taken.filter(movable)].sort(byDate);
    const wanted = inputs.targets[activity] - own.length - (counted ? 0 : taken.filter((entry) => !movable(entry)).length);
    // A session the user moved in Todoist counts on the day it is on now.
    const standing = new Set([...own, ...fixed].map((entry) => entry.date));
    for (const pin of fixed) {
      const now = dueOf(taskOf(pin));
      if (now === pin.date || !dates.includes(now) || standing.has(now)) continue;
      standing.delete(pin.date);
      standing.add(now);
    }
    // No day gets a second session, whoever made the first.
    const mine = new Set(free.map(taskOf).filter(Boolean));
    const others = openTasks.filter((task) => !mine.has(task) && isTheirs(task) && classifyExistingTask(task.content) === activity).map(dueOf);
    const full = new Set([...standing, ...fixed.map((pin) => pin.date), ...others]);
    const days = dates.filter((date) => usable(activity, date) && !full.has(date));
    return { activity, own: own.length, fixed, free, standing, days, counted, need: given ? 0 : Math.max(0, wanted - fixed.length) };
  });

  // Each activity's days are chosen around the others as they stand, first where they are now, until no choice changes.
  const occupancy = new Map(dates.map((date) => [date, new Set()]));
  const put = (activity, chosen) => {
    for (const date of dates) occupancy.get(date).delete(activity);
    for (const date of chosen) occupancy.get(date).add(activity);
  };
  for (const week of weeks) {
    week.now = week.free.map((session) => session.date).filter((date) => week.days.includes(date));
    week.chosen = week.now;
    put(week.activity, [...week.standing, ...week.chosen]);
  }
  const choose = ({ activity, standing, days, now, need }) => {
    const costOf = (chosen) => {
      const stay = now.filter((date) => chosen.includes(date)).length;
      let cost = MOVE_COST * Math.max(0, Math.min(need, now.length) - stay);
      put(activity, []);
      for (const date of [...standing, ...chosen].sort()) {
        cost += placementCost(activity, date, { dates, inputs, occupancy, golfDays });
        occupancy.get(date).add(activity);
      }
      return cost;
    };
    let best = null;
    for (const chosen of combinations(days, Math.min(need, days.length))) {
      const cost = costOf(chosen);
      if (!best || cost < best.cost - 1e-9) best = { chosen, cost };
    }
    put(activity, [...standing, ...best.chosen]);
    return best.chosen;
  };
  for (let settled = false, round = 0; !settled && round < 5; round += 1) {
    settled = true;
    for (const week of weeks) {
      const chosen = choose(week);
      if (String(chosen) !== String(week.chosen)) settled = false;
      week.chosen = chosen;
    }
  }

  const result = { ...changed, inputs: { ...inputs, targets: { ...inputs.targets }, pins: [] }, moves: [...changed.moves], notes: [] };
  for (const { activity, own, fixed, free, now, chosen, counted } of weeks) {
    const staying = free.filter((session) => chosen.includes(session.date));
    const going = free.filter((session) => !staying.includes(session));
    const sessions = [...fixed, ...staying];
    for (const date of chosen.filter((day) => !now.includes(day))) {
      const session = going.shift();
      const { explicit, ...kept } = session ?? { activity };
      sessions.push({ ...kept, date });
      if (session) result.moves.push({ activity, from: session.date, to: date, chosen: true });
    }
    const competing = activity === "gym" ? chosen.filter((date) => !now.includes(date) && hasCompetition(inputs, date)) : [];
    if (competing.length > 0) result.notes.push(alsoOnCompetition(competing, inputs.targets.gym));
    // One that finds no day stays where it was missed.
    const missed = going.filter((session) => session.date < today);
    if (missed.length > 0 && !counted) {
      result.notes.push(missed.length === 1 ? t`No day left for ${missed.length} missed ${LABELS[activity]} session` : t`No day left for ${missed.length} missed ${LABELS[activity]} sessions`);
    }
    result.inputs.pins.push(...sessions, ...missed);
    result.inputs.targets[activity] = own + sessions.length + missed.length;
  }
  if (inputs.stretchOnGymDays) {
    // Mobility leaves a day with its gym, unless the user put it there in this same change. The gym's new days get theirs when the week is built.
    const gymDays = (pins) => [...inputs.existing, ...pins].filter((entry) => entry.activity === "gym").map((entry) => entry.date);
    const [had, has] = [gymDays(inputs.pins), gymDays(result.inputs.pins)];
    const stays = (pin) => has.includes(pin.date) || !had.includes(pin.date) || changed.named.includes(opIdOf(pin));
    result.inputs.pins.push(...inputs.pins.filter((pin) => pin.activity === "stretch" && stays(pin)));
  }
  const missedGolf = base.operations.some(({ opId, activity, date }) => activity === "golf" && date < today && canChange.has(opId));
  if (missedGolf) result.notes.push(t`Missed golf isn't caught up`);
  result.inputs.pins.sort(byDate);
  return result;
}

const withDish = (session, plan) => {
  const mealId = session.mealId ?? (session.activity === "mealPrep" ? plan.food.prep.find((entry) => entry.date === session.date)?.mealId : null);
  return mealId ? { ...session, mealId } : session;
};

/** Every choice of `count` of the days, each in order, the earliest first. */
function combinations(days, count) {
  if (count === 0) return [[]];
  return days.flatMap((day, index) => combinations(days.slice(index + 1), count - 1).map((rest) => [day, ...rest]));
}
