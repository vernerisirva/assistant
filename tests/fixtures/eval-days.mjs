/**
 * An evaluation on a clock that only moves when somebody waits: the real programme, runner and stand-ins, and in Hilla's
 * place something that gives the same answer to everything.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCalendar, emptyCalendar } from "../../evals/lib/calendar.mjs";
import { TIMEZONE, moment } from "../../evals/lib/clock.mjs";
import { readLines } from "../../evals/lib/files.mjs";
import { BOT, BOT_TOKEN, TODOIST_TOKEN, USER } from "../../evals/lib/places.mjs";
import { createRunner, programmeFiles } from "../../evals/lib/runner.mjs";
import { createTelegram, emptyChat } from "../../evals/lib/telegram.mjs";
import { createTodoist, emptyTodoist } from "../../evals/lib/todoist.mjs";

const MINUTE = 60_000;

/** @param answer `({ text, now }) => text`, what comes back to a message: null for a turn without a word, false for no turn, @param job `(name) => text`, what a scheduled job writes, @param limits of the ChatGPT plan, @param isBusy `(now) => boolean` */
export function evaluationDays({ scenarios, startDate, answer = () => "Okej.", job = () => null, limits = () => null, plans = () => [], isBusy = () => false }) {
  const folder = mkdtempSync(join(tmpdir(), "hilla-eval-days-"));
  let clock = moment(startDate, "06:00");
  const now = () => clock;
  const date = () => new Date(clock);
  const telegram = createTelegram({ state: emptyChat(), now: date, user: USER, bot: BOT, token: BOT_TOKEN });
  const todoist = createTodoist({ state: emptyTodoist(), now: date, timezone: TIMEZONE, token: TODOIST_TOKEN });
  const calendar = createCalendar({ state: emptyCalendar(), now: date, timezone: TIMEZONE });
  const acts = [];
  const send = (text) => new Promise((resolve) => telegram.handle({ path: `/bot${BOT_TOKEN}/sendMessage`, body: { chat_id: USER.id, text } }, resolve));
  let isUp = true;
  let turnCount = 0;

  /** The bot looks for messages and answers each. */
  function follow() {
    const turns = [];
    let seen = telegram.person.messages().at(-1)?.id ?? 0;
    return {
      read() {
        for (const { id, from, text } of telegram.person.messages({ after: seen })) {
          seen = id;
          if (from !== "user" || !isUp) continue;
          const said = answer({ text, now: clock });
          if (said === false) continue;
          const at = date().toISOString();
          turns.push({ id: `turn-${(turnCount += 1)}`, startedAt: at, endedAt: at, asked: [text], calls: [] });
          if (said) send(said);
        }
        return turns;
      },
      limits: () => limits(clock),
    };
  }

  const act = (name, ...args) => {
    acts.push({ at: date().toISOString(), name, args });
    if (name === "todoist.add") return todoist.person.add(...args);
    if (name === "todoist.complete") return todoist.person.complete(...args);
    if (name === "calendar.add") return calendar.person.add(...args);
    const told = name === "job.run" && job(...args);
    if (told) return send(told);
    return undefined;
  };
  const empty = { memory: [], decisions: [], contracts: [], stocks: [], questions: [], answers: [], sent: [], notices: [], unusualCommands: [] };
  const hilla = {
    follow,
    records: () => structuredClone({ ...empty, plans: plans(clock), tasks: todoist.state.tasks, completed: todoist.state.completed, taskChanges: todoist.state.changes, events: calendar.state.events, calendarChanges: calendar.state.changes }),
    isHealthy: async () => isUp,
    isBusy: () => isBusy(clock),
    limits: () => limits(clock),
  };
  const wait = async (ms) => void (clock += ms);
  const start = () => createRunner({ folder, scenarios, act, person: telegram.person, hilla, now, wait });
  let runner = start();

  return {
    folder,
    now,
    telegram,
    todoist,
    acts,
    send,
    runner: () => runner,
    results: () => readLines(programmeFiles(folder).results),
    log: () => readLines(programmeFiles(folder).log),
    /** The supervisor starts again, with what is in the files. */
    restart: () => (runner = start()),
    /** Nothing runs until then. */
    sleepUntil: (day, time) => (clock = Math.max(clock, moment(day, time))),
    down: (isDown) => (isUp = !isDown),
    /** Looks for something to do every few minutes, up to a moment. */
    async until(day, time, { everyMs = 4 * MINUTE, each = async () => {} } = {}) {
      const end = moment(day, time);
      while (clock < end) {
        await runner.next();
        await each(clock);
        clock += everyMs;
      }
    },
    close: () => rmSync(folder, { recursive: true, force: true }),
  };
}
