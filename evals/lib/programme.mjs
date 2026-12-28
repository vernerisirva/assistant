/**
 * When each step of each scenario comes, over days and in real time. Everything that is known between two moments is in one
 * state that is kept in a file, so the programme goes on after a restart or after the Mac slept.
 *
 * A step has a day (`on`: a day of the programme, or its first or second Saturday and so on) or a delay after the step
 * before it (`after`: minutes, hours or days), and may have a time of day (`between`). The exact minute is chance, but the
 * same chance each time the programme runs, so two runs can be compared.
 *
 * What is late is caught up with one conversation at a time and a pause before each, never in a burst. A step that makes no
 * sense any more after a certain time says so (`latest`) and is then left out and reported as missed.
 */
import { createHash } from "node:crypto";
import { addDays, localDate, localTime, moment, nextWeekday, weekdayOf } from "./clock.mjs";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const RULES = Object.freeze({
  /** The person writes only then. */
  awake: ["07:40", "21:50"],
  /** A step without a time of its own. */
  usual: ["08:15", "20:45"],
  /** Minutes between two conversations, and before the first one after the Mac was asleep. */
  pause: [6, 16],
  afterSleep: [8, 20],
  /** A tick that comes this much late means that the Mac slept or nothing ran. */
  sleptMinutes: 6,
  mostMessagesADay: 28,
  /** How much of the ChatGPT plan may be used, by everybody together, before the programme waits. */
  mostOfWeek: 50,
  mostOfHours: 75,
});

/** When the scheduled jobs run: minute of the hour, or time and weekday. A step doesn't start just before one, so that their messages can be told apart. */
const JOBS = [{ minute: 7 }, { time: "08:40" }, { time: "09:30" }, { time: "09:00", weekday: 6 }, { time: "19:00", weekday: 0 }];

/** @returns a number from 0 up to 1, the same each time for the same words */
export function chance(...words) {
  return createHash("sha256").update(words.join("\n")).digest().readUInt32BE(0) / 2 ** 32;
}

const between = ([from, to], share) => from + (to - from) * share;

export function newProgramme({ name, startDate, days = 14, seed = name, scenarios, about = {} }) {
  const programme = { name, startDate, days, seed, ...about, status: "running", scenarios: {}, active: null, conversation: null, quietUntil: null, lastTick: null, lastSeen: 0, sent: {}, limits: null };
  for (const scenario of scenarios) programme.scenarios[scenario.id] = { next: 0, dueAt: iso(dueAt(scenario, 0, { programme, previous: null })), status: "waiting", kept: {} };
  return programme;
}

const iso = (ms) => new Date(ms).toISOString();

/** The day a step is meant for: `{ day: 3 }`, or `{ saturday: 1 }` for the programme's first Saturday. */
export function dayOf(on, startDate) {
  if (on.day) return addDays(startDate, on.day - 1);
  const [[weekday, count]] = Object.entries(on);
  return addDays(nextWeekday(startDate, weekday, { including: true }), (count - 1) * 7);
}

/** @param previous when the step before it was over, in milliseconds */
export function dueAt(scenario, index, { programme, previous }) {
  const step = scenario.steps[index];
  const share = chance(programme.seed, scenario.id, step.id);
  const window = step.between ?? RULES.usual;
  const inWindow = (date) => between(window.map((time) => moment(date, time)), share);
  if (step.on) return Math.max(inWindow(dayOf(step.on, programme.startDate)), previous ? previous + 2 * MINUTE_MS : 0);
  const { minutes, hours, days } = step.after ?? { minutes: 3 };
  if (days) return inWindow(addDays(localDate(previous), days));
  if (minutes) return previous + minutes * MINUTE_MS * (0.5 + share);
  return awake(previous + hours * HOUR_MS * (0.9 + 0.2 * share), step.between ?? RULES.awake, share);
}

/** The moment itself when the person is up then, or else the first good time after it. */
function awake(ms, [from, to], share) {
  const [date, time] = [localDate(ms), localTime(ms)];
  if (time >= from && time <= to) return ms;
  return moment(time < from ? date : addDays(date, 1), from) + share * 40 * MINUTE_MS;
}

/** A step that follows within minutes belongs to the same conversation, and nothing else comes in between. */
const goesOn = (step) => Boolean(step && !step.on && !step.after?.hours && !step.after?.days);

/**
 * What to do now.
 * @returns `{ scenario, index }` for a step to carry out, `{ missed: { scenario, index } }` for one it is too late for, or
 * `{ wait: "why" }`
 */
export function whatNow(programme, scenarios, now) {
  if (programme.status !== "running") return { wait: programme.status };
  if (programme.active) return { wait: "a step is being carried out" };
  const time = localTime(now);
  const all = scenarios.map((scenario) => ({ scenario, state: programme.scenarios[scenario.id] })).filter(({ state }) => state?.status === "waiting");
  if (all.length === 0) return { wait: "everything is done" };
  const tooLate = all.find(({ scenario, state }) => isTooLate(scenario.steps[state.next], state, now));
  if (tooLate) return { missed: { scenario: tooLate.scenario, index: tooLate.state.next } };
  if (time < RULES.awake[0] || time > RULES.awake[1]) return { wait: "the person is asleep" };
  if (programme.quietUntil && now < Date.parse(programme.quietUntil)) return { wait: "a pause" };
  if (isNearJob(now)) return { wait: "a scheduled job is about to run" };
  const left = RULES.mostMessagesADay - (programme.sent[localDate(now)] ?? 0);
  const spent = overLimit(programme.limits, now);
  if (spent) return { wait: spent };
  const going = programme.conversation && all.find(({ scenario }) => scenario.id === programme.conversation);
  const due = (going ? [going] : all).filter(({ state }) => Date.parse(state.dueAt) <= now).sort((one, other) => Date.parse(one.state.dueAt) - Date.parse(other.state.dueAt));
  if (due.length === 0) return { wait: "nothing is due" };
  const [{ scenario, state }] = due;
  return mostMessages(scenario.steps[state.next]) > left ? { wait: "enough for today" } : { scenario, index: state.next };
}

/** A person answers a few times at most, whatever is asked. */
export const MOST_ANSWERS = 3;
const mostMessages = ({ say, press, replies = [] }) => (say || press ? [say].flat().length + Math.min(MOST_ANSWERS, replies.length) : 0);

function isTooLate(step, state, now) {
  if (!step.latest) return false;
  const planned = localDate(Date.parse(state.dueAt));
  return now > moment(planned, step.latest);
}

/** From three minutes before a job until three after. */
export function isNearJob(now) {
  return JOBS.some(({ minute, time, weekday }) => {
    const [date, hour] = [localDate(now), localTime(now).slice(0, 2)];
    if (weekday !== undefined && weekdayOf(date) !== weekday) return false;
    return Math.abs(now - moment(date, time ?? `${hour}:${String(minute).padStart(2, "0")}`)) < 3 * MINUTE_MS;
  });
}

/**
 * The ChatGPT plan is shared with the Hilla in daily use, which has to keep enough of it.
 * @param limits as the model's answers have them: `{ primary: { used_percent, window_minutes, resets_at } , secondary }`
 */
export function overLimit(limits, now) {
  for (const window of [limits?.primary, limits?.secondary]) {
    if (!window || (window.resets_at && window.resets_at * 1000 <= now)) continue;
    const most = window.window_minutes > 1_440 ? RULES.mostOfWeek : RULES.mostOfHours;
    if (window.used_percent >= most) return `${window.used_percent} % of the ChatGPT plan is used (until ${window.resets_at ? iso(window.resets_at * 1000) : "it resets"})`;
  }
  return null;
}

/** Notes that time has passed. After a long gap nothing is written for a while, so that the Gateway can come to itself. */
export function tick(programme, now) {
  const slept = programme.lastTick && now - Date.parse(programme.lastTick) > RULES.sleptMinutes * MINUTE_MS;
  programme.lastTick = iso(now);
  if (slept) pause(programme, now, between(RULES.afterSleep, chance(programme.seed, "slept", localDate(now), localTime(now))));
  return Boolean(slept);
}

function pause(programme, now, minutes) {
  programme.quietUntil = iso(Math.max(now + minutes * MINUTE_MS, Date.parse(programme.quietUntil ?? 0)));
}

/** A step is about to be carried out. */
export function begin(programme, { scenario, index }, now) {
  programme.active = { scenario: scenario.id, index, since: iso(now) };
}

/**
 * A step is over, one way or another.
 * @param messages how many the person wrote, @param stop true when the rest of the scenario makes no sense any more
 */
export function finish(programme, { scenario, index }, { now, messages = 0, kept = {}, stop = false }) {
  const state = programme.scenarios[scenario.id];
  const following = scenario.steps[index + 1];
  programme.active = null;
  programme.sent[localDate(now)] = (programme.sent[localDate(now)] ?? 0) + messages;
  Object.assign(state.kept, kept);
  state.next = index + 1;
  if (!following || stop) Object.assign(state, { status: stop ? "stopped" : "done", dueAt: null });
  else state.dueAt = iso(dueAt(scenario, index + 1, { programme, previous: now }));
  const isGoingOn = !stop && goesOn(following);
  programme.conversation = isGoingOn ? scenario.id : null;
  if (!isGoingOn && messages > 0) pause(programme, now, between(RULES.pause, chance(programme.seed, scenario.id, index, "pause")));
}

/** @returns the steps still to come with their times, the next one first, as far as the times are known already */
export function upcoming(programme, scenarios) {
  return scenarios
    .flatMap((scenario) => {
      const state = programme.scenarios[scenario.id];
      return state?.status === "waiting" ? [{ at: state.dueAt, scenario: scenario.id, step: scenario.steps[state.next].id }] : [];
    })
    .sort((one, other) => one.at.localeCompare(other.at));
}
