/**
 * Two things in the user's calendar that can't both happen, because they are at the same time.
 *
 * They are found by the events' own times, without a model. What only looks like a clash is left out: a day without times,
 * what is marked as free, an invitation the user declined, one event that is there twice, a few minutes of overlap, and a
 * long block that says where the user is, such as a working day with a meeting in it.
 *
 * The same two at the same times are one matter with one id, however often they repeat. When one of them is moved, it is
 * another matter, or none.
 *
 * Reading is all this does: `gog` runs with only its command for reading events, and with every change refused.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { onClock } from "./date-words.mjs";
import { likeness } from "./decision-record.mjs";
import { cleanLine, comparableText, readsLikeInstructions, word } from "./text-safety.mjs";
import { t } from "./wording.mjs";

/** How far ahead it looks. */
export const CLASH_DAYS = 14;
const MINUTE_MS = 60_000;
const LEAST_OVERLAP_MS = 15 * MINUTE_MS;
const LONG_BLOCK_MS = 5 * 60 * MINUTE_MS;
/** Whatever takes a night as well is where the user is, whether or not its name says so: "Málaga", Friday to Sunday. */
const OVER_NIGHT_MS = 16 * 60 * MINUTE_MS;
const LONGEST_NAME = 60;
// What Google keeps in a calendar besides events: birthdays, focus time, where somebody works. A booking read from an email is one.
const EVENT_TYPES = ["default", "fromGmail"];
/** What a long block is called that says where the user is, not what they do. A tournament is none of these. */
const WHEREABOUTS = word(
  ["work(?:ing)?(?: ?day)?", "(?:home )?office", "shift", "on call", "conference", "fair", "holidays?", "vacation", "\\p{L}*trip", "travel(?:l?ing)?", "away"],
  ["jobb\\p{L}*", "arbet\\p{L}*", "\\p{L}*kontor\\p{L}*", "\\p{L}*jour", "\\p{L}*konferens\\p{L}*", "\\p{L}*massa", "\\p{L}*semester\\p{L}*", "ledig\\p{L}*", "\\p{L}*resan?", "borta", "hemma"],
  ["\\p{L}*tyo(?:t|paiva|vuoro)?", "eta(?:paiva|na)", "\\p{L}*toimisto\\p{L}*", "\\p{L}*paivystys", "\\p{L}*konferenssi", "\\p{L}*messut", "\\p{L}*loma", "\\p{L}*matka", "poissa"],
);

/** For a caller that has none, such as a test. */
export const NO_CALENDAR = Object.freeze({ events: () => Promise.reject(new Error("There is no calendar here.")) });

/** The user's main calendar, as `gog` is signed in to it on this computer. @param run starts a program, as execFile does */
export function createCalendar({ env = process.env, run = promisify(execFile) } = {}) {
  return {
    /** Every event from one day to another, both included. @throws when they can't be read */
    async events({ from, to }) {
      const args = ["calendar", "events", "--from", from, "--to", to, "--all-pages", "--json", "--readonly", "--no-input", "--enable-commands-exact=calendar.events"];
      const { stdout } = await run(gogCommand(env), args, { encoding: "utf8", env, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
      const { events } = JSON.parse(stdout);
      if (!Array.isArray(events)) throw new Error("The calendar gave no list of events.");
      return events;
    },
  };
}

/** A scheduled job's PATH may lack the folders Homebrew uses. */
const gogCommand = ({ PATH = "" }) => [...PATH.split(":"), "/opt/homebrew/bin", "/usr/local/bin"].map((folder) => `${folder}/gog`).find((path) => existsSync(path)) ?? "gog";

/**
 * The clashes that haven't begun yet, the soonest first.
 * @returns `{ id, names, from, to, day, isCertain }` for each; `isCertain` is false when the user hasn't said yes to one of the two
 */
export function findClashes(events, { now, timezone }) {
  const times = events.flatMap(timeOf).sort((a, b) => a.from - b.from || a.to - b.to);
  const clashes = new Map();
  for (const [index, first] of times.entries()) {
    for (const second of times.slice(index + 1)) {
      if (second.from >= first.to) break;
      const [from, to] = [second.from, Math.min(first.to, second.to)];
      if (from <= now.getTime() || to - from < LEAST_OVERLAP_MS || isSameEvent(first, second) || isWithinBlock(first, second)) continue;
      const id = `clash:${createHash("sha256").update([first, second].map((time) => keyOf(time, { timezone })).sort().join("|")).digest("hex").slice(0, 12)}`;
      if (!clashes.has(id)) clashes.set(id, { id, names: [first.name, second.name], from, to, day: onClock(from, { timezone }).day, isCertain: first.isCertain && second.isCertain });
    }
  }
  return [...clashes.values()];
}

/** An event as a time the user is taken, or nothing when they aren't. */
function timeOf(event) {
  const [from, to] = [event?.start, event?.end].map((moment) => Date.parse(moment?.dateTime ?? ""));
  const answer = event?.attendees?.find(({ self }) => self)?.responseStatus ?? "accepted";
  if (!(to > from) || event.status === "cancelled" || event.transparency === "transparent" || answer === "declined" || !EVENT_TYPES.includes(event.eventType ?? "default")) return [];
  const host = event.organizer?.self ? null : event.organizer?.email;
  return [{ id: event.id, series: event.recurringEventId, uid: event.iCalUID, host, name: nameOf(event.summary), from, to, isCertain: answer === "accepted" && event.status !== "tentative" }];
}

/** What it is called. Anybody can send an invitation, so one that talks to the assistant is only "an event". */
function nameOf(summary) {
  const name = cleanLine(summary);
  if (!name || readsLikeInstructions(summary)) return t`an event`;
  return name.length > LONGEST_NAME ? `${name.slice(0, LONGEST_NAME - 1).trimEnd()}…` : name;
}

/**
 * One event that is there twice, such as a flight put in by hand and read from its confirmation as well: the same start and
 * a like name, whatever the ends say. Invitations from two people are two events, also when both are called "Meeting".
 */
function isSameEvent(one, other) {
  if (one.uid && one.uid === other.uid) return true;
  const areFromTwo = one.host && other.host && one.host !== other.host;
  return one.from === other.from && !areFromTwo && likeness(one.name, other.name) >= 0.75;
}

function isWithinBlock(one, other) {
  const [short, long] = [one, other].sort((a, b) => a.to - a.from - (b.to - b.from));
  const length = long.to - long.from;
  return long.from <= short.from && long.to >= short.to && (length >= OVER_NIGHT_MS || (length >= LONG_BLOCK_MS && WHEREABOUTS.test(comparableText(long.name))));
}

/** A weekly event is itself with its time of day, and any other with its day as well. */
function keyOf({ id, series, from, to }, { timezone }) {
  const [start, end] = [from, to].map((moment) => onClock(moment, { timezone }));
  return [series ?? id, series ? null : start.day, start.time, end.time].join(" ");
}
