/**
 * A register of open decisions in a folder of its own, used through the command as the assistant uses it. Every command
 * reads the file anew, so whatever holds from one to the next holds over a restart as well. The calendar is a list the test
 * fills in (`chat.events`), or one that can't be read.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { runDecisionsCli } from "../../scripts/decisions.mjs";

/** @param run gets the chat; its day starts at 10:00 in Stockholm on `day` */
export async function withDecisions(run, { day = "2026-12-26", env = {} } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "assistant-decisions-"));
  let now = Date.parse(`${day}T09:00:00.000Z`);
  const chat = {
    stateDir,
    events: [],
    calendar: { events: async () => chat.events ?? Promise.reject(new Error("the calendar isn't signed in")) },
    file: join(stateDir, "decisions/register.json"),
    now: () => new Date(now),
    /** It is another day, as after a restart. */
    on(next, time = "09:00") {
      now = Date.parse(`${next}T${time}:00.000Z`);
      return chat;
    },
    /** Each command is a message of the user's, a minute after the last. */
    async run(command, input) {
      now += 60_000;
      const [name, ...options] = command.split(" ");
      const argv = input === undefined ? [name, ...options] : [name, "--json-stdin", ...options];
      return runDecisionsCli(argv, { root: stateDir, env: { ASSISTANT_MEMORY_PATH: join(stateDir, "memory/preferences.json"), ...env }, stateDir, now: new Date(now), stdin: Readable.from([JSON.stringify(input ?? {})]), calendar: chat.calendar, fetchImpl: chat.fetchImpl });
    },
    /** Tracks one and gives its id. */
    async track(input) {
      const { ok, decision, status, problems } = await chat.run("add", input);
      if (!ok) throw new Error(`not tracked: ${status} ${problems ?? ""}`);
      return decision.id;
    },
    say: (id, replyText, more = {}) => chat.run("answer", { id, replyText, ...more }),
    async status(id) {
      return (await chat.run(`show --id ${id}`)).decision.status;
    },
  };
  try {
    return await run(chat);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
}

/** An event as gog gives it, on the clock in Stockholm in winter. */
export const calendarEvent = (summary, day, from, to, more = {}) => ({
  id: `id-${summary}`,
  iCalUID: `${summary}@example.com`,
  summary,
  status: "confirmed",
  eventType: "default",
  start: { dateTime: `${day}T${from}:00+01:00`, timeZone: "Europe/Stockholm" },
  end: { dateTime: `${day}T${to}:00+01:00`, timeZone: "Europe/Stockholm" },
  ...more,
});

export const INSURANCE = Object.freeze({
  kind: "decision",
  subject: "Car insurance",
  question: "Renew or switch?",
  deadline: "2027-02-15",
  actBy: "2027-02-12",
  options: [{ name: "Renew", note: "6,200 kr a year" }, { name: "Switch to Example", note: "4,350 kr a year, same deductible" }],
  recommendation: { choice: "switch to Example", why: "The same cover for about 1,850 kr less a year" },
  ifNothing: "it renews for a year at 6,200 kr",
  evidence: [{ text: "Example's price for the same cover", basis: "verified", url: "https://example.com/price" }, { text: "The saving, without this year's bonus", basis: "estimate" }],
});
export const ERIK = Object.freeze({ kind: "commitment", subject: "Málaga trip", waitingFor: { who: "Erik", what: "which dates suit" }, deadline: "2027-01-11" });
export const CHAMPIONSHIP = Object.freeze({ kind: "opportunity", subject: "Club championship", question: "Sign up?", deadline: "2026-12-31", options: ["Sign up", { name: "Skip it", note: "the next one is in August" }] });
