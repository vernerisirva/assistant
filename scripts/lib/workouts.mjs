/**
 * Gym and mobility sessions for the weekly plan, rendered from the structured
 * sessions in config/weekly-plan.json. Every task names each exercise or
 * movement with its sets and repetitions or hold time, the rest, the side and
 * the session's length, so a task is never just "stretch for 15 minutes", and
 * each name leads to a page that shows how it is done.
 *
 * Load is described by repetitions in reserve, never by invented weights, and
 * nothing here adds medical advice or restrictions.
 */
import { addDays, weekdayIndex } from "./weekly-plan-dates.mjs";

const WEEKDAYS = Object.freeze(["måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag"]);
/** Approximate seconds per repetition, used only for the session length estimate. */
const SECONDS_PER_REP = 4;
const SECONDS_PER_SLOW_REP = 6;

/** "måndag" for a Monday-based weekday index. */
export function swedishWeekday(index) {
  return WEEKDAYS[index];
}

// ---------------------------------------------------------------------------
// Gym.

/**
 * The gym settings as one week has them. The programme starts on its Monday
 * and goes by the calendar from there: some weeks with the same exercises (a
 * block), then the next block, and after the last one the first again. Nothing
 * else moves it on, so a plan that is previewed, changed or made again has the
 * same block, and a week away is one of its weeks. Weeks before that Monday
 * keep the sessions they had.
 *
 * An exercise's sets, repetitions and rest belong to its place in the session,
 * so the work is the same in every block.
 *
 * @returns the settings with that week's `sessions` and, once the programme
 *   has started, its texts and `block`: its number, the week in it, and the
 *   exercises last week didn't have (`fresh`)
 */
export function gymWeek(settings, weekStart) {
  const { programme, ...before } = settings;
  const weeks = weeksSince(programme, weekStart);
  if (weeks < 0) return before;
  const { weeksPerBlock, blocks, load, progression, newExercises, afterGym } = programme;
  const exercisesOf = (week) => sessionsOf(settings, week).flatMap((session) => session.exercises.map((exercise) => exercise.name));
  const lastWeek = exercisesOf(addDays(weekStart, -7));
  return {
    ...before,
    load,
    progression,
    newExercises,
    afterGym,
    sessions: sessionsOf(settings, weekStart),
    block: {
      number: (Math.floor(weeks / weeksPerBlock) % blocks) + 1,
      of: blocks,
      week: (weeks % weeksPerBlock) + 1,
      weeks: weeksPerBlock,
      fresh: exercisesOf(weekStart).filter((name) => !lastWeek.includes(name)),
    },
  };
}

/** Whole weeks from the programme's Monday to this one; negative before it, or without a programme. */
function weeksSince(programme, weekStart) {
  return programme ? Math.floor((Date.parse(weekStart) - Date.parse(programme.startsOn)) / (7 * 86_400_000)) : -1;
}

/** A week's sessions, each exercise with its name, page and cue. One with several exercises in its place has them block by block. */
function sessionsOf({ programme, sessions }, weekStart) {
  const weeks = weeksSince(programme, weekStart);
  if (weeks < 0) return sessions;
  const block = Math.floor(weeks / programme.weeksPerBlock) % programme.blocks;
  return programme.sessions.map((session) => ({
    ...session,
    exercises: session.exercises.map(({ exercise, ...dose }) => ({ ...programme.exercises[Array.isArray(exercise) ? exercise[block] : exercise], ...dose })),
  }));
}

/**
 * One gym session as a Todoist task. The day before a round or competition the
 * leg exercises lose a set and stop further from failure, and the task says so.
 * @param settings the gym settings of its week (gymWeek)
 * @param beforeGolf "round", "competition" or null
 */
export function gymTask(session, settings, { weekdayIndex, beforeGolf = null }) {
  const { block } = settings;
  const reduce = Boolean(beforeGolf);
  const exercises = session.exercises.map((exercise) => (reduce && exercise.legs ? { ...exercise, sets: Math.max(1, exercise.sets - 1) } : exercise));
  const lines = [`${session.name} – ${session.focus} · cirka ${estimateGymMinutes(session, { beforeGolf: reduce })} minuter`];
  if (block) lines.push(`Block ${block.number} av ${block.of} · vecka ${block.week} av ${block.weeks}`);
  if (reduce) {
    const legs = session.exercises.filter((exercise) => exercise.legs).map((exercise) => lowerFirst(exercise.name));
    const heading = settings.beforeGolf[beforeGolf];
    if (legs.length > 0) lines.push("", `${heading}: ${settings.beforeGolf.text.replace("{exercises}", legs.join(", "))}`);
  }
  lines.push("", `Uppvärmning – ${session.warmUp.minutes} minuter`, ...session.warmUp.items.map((item) => `- ${item}`));
  lines.push("", "Styrka", ...exercises.map((exercise, index) => `${index + 1}. ${exerciseLine(exercise)}`));
  lines.push("", `Belastning: ${settings.load}`);
  const fresh = session.exercises.filter((exercise) => block?.fresh.includes(exercise.name)).map((exercise) => lowerFirst(exercise.name));
  if (fresh.length > 0) lines.push(settings.newExercises.replace("{exercises}", fresh.join(", ")));
  if (settings.progression) lines.push(`Progression: ${settings.progression}`);
  lines.push(`Mål: ${settings.goal}`);
  return {
    content: `${settings.label} – ${session.name}${block ? "" : `, ${swedishWeekday(weekdayIndex)}`}`,
    description: lines.join("\n"),
  };
}

/** "[Knäböj](https://…) – 3 × 8, vila 2 min. Bröstet upp … Alternativ: goblet squat med hantel." */
export function exerciseLine(exercise) {
  const parts = [`${linkedName(exercise)} – ${volume(exercise)}, vila ${restText(exercise.restSeconds)}.`];
  if (exercise.cue) parts.push(exercise.cue);
  if (exercise.alternative) parts.push(`Alternativ: ${linkedName({ name: exercise.alternative, link: exercise.alternativeLink })}.`);
  return parts.join(" ");
}

/** The name, as a Markdown link when there is a page that shows it. */
function linkedName({ name, link }) {
  return link ? `[${name}](${link})` : name;
}

function volume(exercise) {
  const side = exercise.perSide ? " per sida" : "";
  if (exercise.seconds) return `${exercise.sets} × ${exercise.seconds} sek${side}`;
  return `${exercise.sets} × ${exercise.reps}${side}`;
}

function restText(seconds) {
  return seconds >= 120 && seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} sek`;
}

/**
 * Warm-up plus every set's work and rest, plus a minute to set up each
 * exercise, rounded up to five minutes. An estimate, stated as "cirka".
 */
export function estimateGymMinutes(session, { beforeGolf = false } = {}) {
  let seconds = session.warmUp.minutes * 60;
  for (const exercise of session.exercises) {
    const sets = beforeGolf && exercise.legs ? Math.max(1, exercise.sets - 1) : exercise.sets;
    const sides = exercise.perSide ? 2 : 1;
    const work = exercise.seconds ? exercise.seconds * sides : exercise.reps * SECONDS_PER_REP * sides;
    seconds += sets * (work + exercise.restSeconds) + 60;
  }
  return Math.ceil(seconds / 300) * 5;
}

/**
 * Which configured session each day gets: the one the week has there already,
 * and for another day the one the week doesn't have yet or has furthest from
 * it. So a new week goes through them in turn.
 * @param kept the sessions the week has, their names by date
 * @param isHeavy the sessions that shouldn't follow each other from one day to
 *   the next, when the week leaves a choice
 */
export function assignSessions(dates, sessions, kept = new Map(), { isHeavy = () => false } = {}) {
  const chosen = new Map(dates.map((date) => [date, sessions.find((session) => session.name === kept.get(date)) ?? null]));
  const daysApart = (date, other) => (Date.parse(date) - Date.parse(other)) / 86_400_000;
  for (const date of dates) {
    if (chosen.get(date)) continue;
    const nearness = (session) => dates.filter((other) => chosen.get(other) === session).reduce((total, other) => total + 1 / daysApart(date, other) ** 2, 0);
    const heavyBeside = dates.some((other) => Math.abs(daysApart(date, other)) === 1 && chosen.get(other) && isHeavy(chosen.get(other)));
    const strain = (session) => Number(heavyBeside && isHeavy(session));
    chosen.set(date, [...sessions].sort((a, b) => nearness(a) - nearness(b) || strain(a) - strain(b))[0]);
  }
  return chosen;
}

const legSets = (session) => session.exercises.filter((exercise) => exercise.legs).reduce((total, exercise) => total + exercise.sets, 0);

/** The names of the sessions with more leg work than the least: not for the day before golf. */
export function legSessions(sessions) {
  const least = Math.min(...sessions.map(legSets));
  return new Set(sessions.filter((session) => legSets(session) > least).map((session) => session.name));
}

/**
 * The same for gym days, except that a day near golf gets a session with the
 * least leg work: swapped with another gym day when possible, the one that
 * keeps the leg sessions furthest apart in weeks like this one, and rather
 * after a competition than before it. Otherwise it is replaced by one,
 * preferably one the week doesn't have yet. Near a competition it is replaced
 * as well when a swap would put two leg sessions side by side, if the week has
 * a light session left or this leg session twice.
 * @param golfNear `(date) => "round" | "competition" | null`: golf the day
 *   after, or a competition the same day
 * @param isFixed `(date) => boolean`: a day whose session stays what it is, as
 *   it is a task already
 */
export function assignGymSessions(dates, sessions, { golfNear, kept = new Map(), isFixed = () => false }) {
  const least = Math.min(...sessions.map(legSets));
  const light = sessions.filter((session) => legSets(session) === least);
  const assigned = assignSessions(dates, sessions, kept, { isHeavy: (session) => legSets(session) > least });
  const legsOn = (date) => legSets(assigned.get(date));
  const open = dates.filter((date) => !isFixed(date));
  const daysApart = (date, other) => {
    const days = Math.abs(Date.parse(date) - Date.parse(other)) / 86_400_000;
    return Math.min(days, 7 - days);
  };
  const trade = (date, other) => {
    const session = assigned.get(date);
    assigned.set(date, assigned.get(other));
    assigned.set(other, session);
  };
  for (const date of open.filter(golfNear)) {
    const legs = legsOn(date);
    if (legs === least) continue;
    const others = dates.filter((day) => day !== date && legsOn(day) >= legs);
    const nearest = (day) => Math.min(...others.map((other) => daysApart(day, other)));
    const competes = golfNear(date) === "competition";
    const isAfter = (day) => Number(competes && day > date);
    const other = open.filter((day) => !golfNear(day) && legsOn(day) < legs).sort((a, b) => (others.length > 0 ? nearest(b) - nearest(a) : 0) || isAfter(b) - isAfter(a))[0];
    const chosen = [...assigned.values()];
    const spare = light.find((candidate) => !chosen.includes(candidate));
    const isTwice = chosen.filter((session) => session === assigned.get(date)).length > 1;
    if (other && !(competes && (spare || isTwice) && nearest(other) === 1)) trade(date, other);
    else assigned.set(date, spare ?? light[0]);
  }
  if (kept.size > 0 || !dates.some(golfNear)) return assigned;
  // In a week the user hasn't seen yet, leg sessions that golf left side by side are spread as well, and each kind of session comes in its own order.
  const isBeside = (day, date) => dates.some((other) => other !== date && legsOn(other) > least && daysApart(day, other) === 1);
  for (const date of dates.filter((day) => legsOn(day) > least)) {
    const other = isBeside(date, date) && dates.find((day) => legsOn(day) === least && !golfNear(day) && !isBeside(day, date));
    if (other) trade(date, other);
  }
  for (const kind of [light, sessions.filter((session) => !light.includes(session))]) {
    const days = dates.filter((date) => kind.includes(assigned.get(date)));
    for (const [date, session] of assignSessions(days, kind)) assigned.set(date, session);
  }
  return assigned;
}

// ---------------------------------------------------------------------------
// Mobility.

/**
 * One mobility routine as a Todoist task: every movement with its dose and side.
 * @param when when to do it that day, as on a gym day
 */
export function stretchTask(routine, settings, { weekdayIndex, when = null }) {
  const lines = [
    `${routine.name} · ${settings.minutes} minuter`,
    ...(when ? [when] : []),
    "",
    ...routine.movements.map((movement, index) => `${index + 1}. ${movementLine(movement)}`),
    "",
    settings.closing,
  ];
  return {
    content: `${settings.label} – ${capitalize(swedishWeekday(weekdayIndex))}, ${settings.minutes} minuter`,
    description: lines.join("\n"),
  };
}

/** "[Höftböjarstretch](https://…) – 2 × 45 sek per sida. Håll bäckenet neutralt." */
export function movementLine(movement) {
  const side = movement.perSide ? " per sida" : "";
  const sets = movement.sets && movement.sets > 1 ? `${movement.sets} × ` : "";
  const dose = movement.seconds
    ? `${sets}${movement.seconds} sek${side}`
    : `${sets}${movement.reps} ${movement.slow ? "långsamma " : ""}repetitioner${side}`;
  return `${linkedName(movement)} – ${dose}.${movement.cue ? ` ${movement.cue}` : ""}`;
}

/** Holds and repetitions on each side, with a little time to switch and set up, in minutes. */
export function estimateStretchMinutes(routine) {
  let seconds = 0;
  for (const movement of routine.movements) {
    const sides = movement.perSide ? 2 : 1;
    const sets = movement.sets ?? 1;
    if (movement.seconds) {
      seconds += sets * movement.seconds * sides + sets * sides * 5;
    } else {
      const perRep = movement.secondsPerRep ?? (movement.slow ? SECONDS_PER_SLOW_REP : SECONDS_PER_REP);
      seconds += sets * movement.reps * perRep * sides;
    }
    seconds += 20;
  }
  return Math.round(seconds / 60);
}

// ---------------------------------------------------------------------------
// Config checks, shared by the tests.

/** What would make a configured session vague or incomplete; [] when every task will be specific. */
export function workoutConfigProblems(activities) {
  const { gym, stretch } = activities;
  const problems = programmeProblems(activities);
  if (!gym?.sessions?.length) problems.push("gym: no sessions");
  for (const session of [...(gym?.sessions ?? []), ...blockStarts(gym?.programme).flatMap((week) => gymWeek(gym, week).sessions)]) {
    if (!session.name || !session.focus) problems.push(`gym: a session has no name or focus`);
    if (!(session.warmUp?.minutes > 0) || !(session.warmUp?.items?.length > 0)) problems.push(`gym ${session.name}: no warm-up`);
    if (!(session.exercises?.length >= 4)) problems.push(`gym ${session.name}: fewer than four exercises`);
    for (const exercise of session.exercises ?? []) {
      if (!exercise.name) problems.push(`gym ${session.name}: an exercise has no name`);
      if (!Number.isInteger(exercise.sets) || exercise.sets < 1) problems.push(`gym ${exercise.name}: no sets`);
      if (!(Number.isInteger(exercise.reps) && exercise.reps > 0) && !(Number.isInteger(exercise.seconds) && exercise.seconds > 0)) {
        problems.push(`gym ${exercise.name}: no repetitions or time`);
      }
      if (!Number.isInteger(exercise.restSeconds) || exercise.restSeconds < 15) problems.push(`gym ${exercise.name}: no rest`);
      if (!showsExercise(exercise.link)) problems.push(`gym ${exercise.name}: no page that shows it`);
      if (exercise.alternativeLink !== undefined && !showsExercise(exercise.alternativeLink)) problems.push(`gym ${exercise.name}: its alternative's page doesn't show it`);
    }
  }
  if (!gym?.load || !gym?.goal || !gym?.beforeGolf?.text?.includes("{exercises}")) problems.push("gym: load, goal or before-golf text missing");
  if (!Number.isInteger(stretch?.minutes)) problems.push("stretch: no length");
  if (!stretch?.routines?.length) problems.push("stretch: no routines");
  for (const routine of stretch?.routines ?? []) {
    if (!routine.name) problems.push("stretch: a routine has no name");
    if (!(routine.movements?.length >= 5)) problems.push(`stretch ${routine.name}: fewer than five movements`);
    for (const movement of routine.movements ?? []) {
      if (!movement.name || !movement.cue) problems.push(`stretch ${routine.name}: a movement has no name or cue`);
      if (!(Number.isInteger(movement.seconds) && movement.seconds > 0) && !(Number.isInteger(movement.reps) && movement.reps > 0)) {
        problems.push(`stretch ${movement.name}: no hold time or repetitions`);
      }
      if (!showsExercise(movement.link)) problems.push(`stretch ${movement.name}: no page that shows it`);
    }
    const minutes = estimateStretchMinutes(routine);
    if (Math.abs(minutes - stretch.minutes) > 2) problems.push(`stretch ${routine.name}: about ${minutes} min, not ${stretch.minutes}`);
  }
  return problems;
}

/** What would make the programme's blocks unclear: when they start, what each has, and which mobility goes with a session. */
function programmeProblems({ gym, stretch }) {
  const { programme } = gym ?? {};
  if (!programme) return [];
  const problems = [];
  if (weekdayIndex(programme.startsOn) !== 0) problems.push("gym programme: it doesn't start on a Monday");
  if (![programme.weeksPerBlock, programme.blocks].every((count) => Number.isInteger(count) && count > 0)) problems.push("gym programme: no length");
  if (!programme.load || !programme.progression || !programme.afterGym || !programme.newExercises?.includes("{exercises}")) problems.push("gym programme: a text is missing");
  for (const session of programme.sessions) {
    if (!stretch?.routines?.some((routine) => routine.id === session.mobility)) problems.push(`gym ${session.name}: no mobility routine`);
    for (const { exercise } of session.exercises) {
      if (Array.isArray(exercise) && exercise.length !== programme.blocks) problems.push(`gym ${session.name}: ${exercise.join(", ")} for ${programme.blocks} blocks`);
      for (const id of [exercise].flat()) if (!programme.exercises[id]) problems.push(`gym ${session.name}: no exercise ${id}`);
    }
  }
  return problems;
}

/** The Monday each of the programme's blocks starts on, the first time round. */
export function blockStarts(programme) {
  return programme ? Array.from({ length: programme.blocks }, (_, block) => addDays(programme.startsOn, block * programme.weeksPerBlock * 7)) : [];
}

/** Whether a link can be the page for one exercise: an https address that fits in a Markdown link, and not a search. */
function showsExercise(link) {
  if (!URL.canParse(link ?? "") || /[\s()]/.test(link)) return false;
  const { protocol, pathname, searchParams } = new URL(link);
  const isSearch = /\/(?:search|results|sok|haku)\b/i.test(pathname) || ["q", "s", "query", "search_query"].some((key) => searchParams.has(key));
  return protocol === "https:" && !isSearch;
}

function capitalize(value) {
  const text = String(value);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function lowerFirst(value) {
  const text = String(value);
  return text.charAt(0).toLowerCase() + text.slice(1);
}
