/**
 * A register of open decisions in a folder of its own, used through the command as the assistant uses it. Every command
 * reads the file anew, so whatever holds from one to the next holds over a restart as well. The calendar (`chat.events`) and
 * Todoist (`chat.tasks`) are lists the test fills in, or `null` while they can't be read.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { DECISIONS_GUIDE_PATH, runDecisionsCli } from "../../scripts/decisions.mjs";
import { runPendingCli } from "../../scripts/pending.mjs";
import { runRoutineCli, settledIn } from "../../scripts/routine.mjs";
import { createOutbox } from "../../scripts/lib/outbox.mjs";
import { createRoutineLog } from "../../scripts/lib/routine-log.mjs";
import { userLanguage } from "../../scripts/lib/user-language.mjs";
import { runWeeklyPlanCli } from "../../scripts/weekly-plan.mjs";
import { acknowledgeAlert, createWatchStore } from "../../scripts/lib/contract-watch.mjs";
import { createContractStore, runContractAction } from "../../scripts/lib/contracts.mjs";
import { liveDecisions } from "../../scripts/lib/open-questions.mjs";
import { createAlertStore, emptyAlertState } from "../../scripts/lib/stock-alerts.mjs";
import { MONITOR_SCHEMA_VERSION, createMonitorStore } from "../../scripts/lib/stock-monitor.mjs";
import { createWatchlistStore, runStockAction } from "../../scripts/lib/stock-watchlist.mjs";
import { GOLF_ANSWER } from "./golf-answers.mjs";
import { EXAMPLE } from "./stock-world.mjs";

const SCHEDULES = JSON.parse(readFileSync("config/schedules.json", "utf8"));

/** @param run gets the chat; its day starts at 10:00 in Stockholm on `day` */
export async function withDecisions(run, { day = "2026-12-26", env = {} } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "assistant-decisions-"));
  let now = Date.parse(`${day}T09:00:00.000Z`);
  const envOf = ({ tasks }) => ({ ASSISTANT_MEMORY_PATH: join(stateDir, "memory/preferences.json"), ...(tasks === undefined ? {} : { TODOIST_API_TOKEN: "a-test-token" }), ...env });
  const chat = {
    stateDir,
    events: [],
    calendar: { events: async () => chat.events ?? Promise.reject(new Error("the calendar isn't signed in")) },
    /** Their open tasks; those they have completed are in `done`. Without a list, Todoist isn't set up. */
    tasks: undefined,
    done: [],
    /** Whether they have allowed messages about decisions. */
    allows: (isAllowed) => (chat.policy = { ...chat.policy, decisionReminders: { enabled: isAllowed } }),
    /**
     * A matter is prepared before it is brought up, by a turn that does what its message says.
     * @param finds what the turn hands in, or a function that says so from its brief; null when it hands in nothing
     */
    prepares(finds) {
      chat.policy = { ...chat.policy, decisionPreparation: { enabled: true } };
      chat.finds = finds;
      bringGuide(chat);
    },
    /** The turns there were: the `message` that started each, its `brief`, and the `answers` to what it handed in. */
    turns: [],
    policy: {},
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
      return runDecisionsCli(argv, { root: stateDir, env: envOf(chat), stateDir, now: new Date(now), stdin: Readable.from([JSON.stringify(input ?? {})]), calendar: chat.calendar, fetchImpl: (url) => answerFrom(chat, String(url)), policy: chat.policy, schedules: SCHEDULES, cron: chat.cron, runAgent: (turn) => takeTurn(chat, turn) });
    },
    /** "What's waiting on me?", which reads the same files. */
    pending: () => runPendingCli([], { root: stateDir, env: envOf(chat), stateDir, now: new Date((now += 60_000)), calendar: chat.calendar }),
    /**
     * The morning's check on a day.
     * @returns `printed`, what the job printed; and of what it noted, if anything, `text`, `reasons` (id and reason) and `held`
     */
    async check(day, time = "07:40") {
      const noted = async () => (await chat.run("check-log")).days;
      const before = JSON.stringify(await noted());
      const { text: printed } = await chat.on(day, time).run("check --scheduled");
      const days = await noted();
      const { text, told, held } = JSON.stringify(days) === before ? { text: null, told: [], held: [] } : days.at(-1);
      return { printed, text, reasons: told, held };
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

/** A chat whose project folder has the guide. */
export const withGuide = (run) =>
  withDecisions((chat) => {
    bringGuide(chat);
    return run(chat);
  });
function bringGuide({ stateDir }) {
  const path = join(stateDir, DECISIONS_GUIDE_PATH);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(DECISIONS_GUIDE_PATH, path);
}

/** The assistant's own turn. It knows nothing but the message, and runs the commands in it and in the brief as they stand. */
async function takeTurn(chat, { message, timeoutSeconds }) {
  const commandIn = (text, name) => new RegExp(`npm run --silent decisions -- (${name} --request rq-[0-9a-f]{8}(?: --selftest)?)`).exec(text)[1];
  const { text: brief } = await chat.run(commandIn(message, "prepare-brief"));
  const turn = { message, timeoutSeconds, brief, answers: [], submit: (found) => chat.run(commandIn(brief, "prepare-submit"), found) };
  chat.turns.push(turn);
  const found = typeof chat.finds === "function" ? await chat.finds(brief, turn) : chat.finds;
  if (found) turn.answers.push(await turn.submit(found));
  return { ok: true, error: null };
}
/** What the brief says about the matter. */
export const notedIn = (brief) => JSON.parse(/^\{\n[\s\S]*?^\}$/m.exec(brief)[0]);

/** Todoist's answers for `chat.tasks` and `chat.done`. */
async function answerFrom({ tasks, done }, url) {
  if (!tasks) throw new Error("offline");
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const { pathname } = new URL(url);
  if (pathname.endsWith("/tasks")) return answer({ results: tasks, next_cursor: null });
  const id = pathname.split("/").at(-1);
  const task = tasks.find((each) => each.id === id) ?? done.find((each) => each.id === id);
  return task ? answer({ ...task, checked: done.includes(task) }) : answer({ error: "Task not found" }, 404);
}

/** The user has asked for messages in a language. */
export function speaks(chat, language) {
  mkdirSync(join(chat.stateDir, "memory"), { recursive: true });
  const at = "2026-12-01T08:00:00.000Z";
  writeFileSync(join(chat.stateDir, "memory/preferences.json"), JSON.stringify({ version: 1, entries: [{ id: "m-0", category: "tone", key: "message-language", value: language, sensitivity: "low", source: "telegram", createdAt: at, updatedAt: at }] }));
}

// --- What has a record of its own elsewhere ------------------------------------------------

const sek = (amount) => ({ amount, currency: "SEK", period: "month" });
export const ELECTRICITY = Object.freeze({ category: "electricity", provider: "Exempel Energi", currentPrice: sek(399), nextPrice: sek(480), renewalDate: "2027-02-15", autoRenewal: "yes", cancellationDeadline: "2027-02-01", monitor: true });
const todayOf = (chat) => chat.now().toISOString().slice(0, 10);

/** Saves a contract as the user would, with their yes to the preview. @returns its id */
export function contract(chat, fields = ELECTRICITY) {
  const context = { store: createContractStore({ stateDir: chat.stateDir }), now: chat.now(), today: todayOf(chat) };
  const { digest } = runContractAction("add", fields, context);
  return runContractAction("add", { ...fields, approval: { digest, replyText: "yes" } }, context).contract.id;
}
export const answerContract = (chat, input) => acknowledgeAlert({ store: createContractStore({ stateDir: chat.stateDir }), watchStore: createWatchStore({ stateDir: chat.stateDir }), input, today: todayOf(chat) });

/** What the user agreed to, and how it turned out, as the helper that did it notes it. */
export const approved = (chat, action, outcome, at, proposal = "ok-abcd-0123456789abcdef") =>
  liveDecisions({ env: { ASSISTANT_MEMORY_PATH: join(chat.stateDir, "memory/preferences.json") }, stateDir: chat.stateDir }).add({ action, proposal, decision: "yes", outcome }, new Date(at));

/** The Sunday review hands in what it found, as its turn does. @returns the message it sends, or NO_REPLY */
export async function review(chat, ...items) {
  const { stateDir } = chat;
  const { text } = await runRoutineCli(["weekly-review", "--scheduled", "--findings-json-stdin"], {
    schedules: SCHEDULES,
    now: chat.now().toISOString(),
    stdin: Readable.from([JSON.stringify({ items })]),
    log: createRoutineLog({ stateDir }),
    outbox: createOutbox({ stateDir }),
    settled: (when) => settledIn({ ...when, stateDir, policy: chat.policy }),
    language: () => userLanguage({ stateDir, memoryPath: join(stateDir, "memory/preferences.json") }),
  });
  return text;
}
/** What such a review finds in the mail. */
export const REGISTRATION = Object.freeze({
  kind: "deadline",
  whatChanged: "Registration for the club championship closes on Wednesday.",
  whyItMatters: "You play it every year.",
  decision: "Sign up?",
  deadline: "2026-12-30",
  source: "email from the golf club",
});

/** A weekly plan that is shown and can still be changed. */
export function proposePlan(chat) {
  const nobody = async () => [];
  const todoistClient = { getTasks: nobody, getProjects: nobody, getSections: nobody, addTask: () => Promise.reject(new Error("nothing is created here")) };
  return runWeeklyPlanCli(["propose", "--reply", "--input-json", JSON.stringify({ golf: GOLF_ANSWER })], { stateDir: chat.stateDir, env: {}, schedules: SCHEDULES, todoistClient, now: chat.now, random: () => "abc123" });
}

/** An alert about a stock they follow, with the days its analysis checked at the source. */
export function offer(chat, { ownership = "owns", type = "rights_issue", ack, deadlines } = {}) {
  const stores = { watch: createWatchlistStore({ stateDir: chat.stateDir }), monitor: createMonitorStore({ stateDir: chat.stateDir }), alerts: createAlertStore({ stateDir: chat.stateDir }) };
  const context = { store: stores.watch, now: chat.now() };
  const { digest } = runStockAction("add", { security: EXAMPLE, ownership }, context);
  const { security } = runStockAction("add", { security: EXAMPLE, ownership, approval: { digest, replyText: "yes" } }, context);
  const event = "ev-0123456789ab";
  stores.monitor.write({ schemaVersion: MONITOR_SCHEMA_VERSION, watchId: security.id, sources: {}, calendar: { entries: [] }, events: [{ id: event, type, title: "A rights issue", sources: [], keys: [] }] });
  const result = { deadlines: deadlines ?? [{ label: "Subscription period ends", date: "2027-01-19", source: { url: "https://example.com/release" } }, { label: "Record date", date: "2026-12-20", source: { url: "https://example.com/release" } }] };
  const note = (answer) => stores.alerts.write({ ...emptyAlertState(security.id), events: { [event]: { level: "critical", route: "alert", analysis: { status: "completed", result }, ...(answer ? { ack: answer } : {}) } } });
  note(ack);
  return { answer: () => note({ decision: "seen" }) };
}

// --- What the tests talk about ----------------------------------------------------------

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
