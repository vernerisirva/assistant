#!/usr/bin/env node
/**
 * Open decisions CLI: what the user has to choose or waits for, kept until it is settled.
 *
 *   guide    what is open, with the ids, and how to go about it (agents/personal/guides/decisions.md; text)
 *   list     what is open, with what has a record elsewhere: contracts, the weekly plan, offers to holders of a stock,
 *            failed actions and clashes in the calendar (--week: what needs the user within a week; --waiting: what they
 *            wait for from others; --all: with what was settled lately)
 *   show     one of them with its choices, consequences and sources (--id)
 *   add      track one
 *   update   note what is new about one, such as a recommendation or another last day
 *   answer   what the user said about one: later, watch it, handled, not again, or what they chose
 *   outcome  how something they decided turned out, once that was checked
 *   forget   delete one for good, when the user asks for that (--id)
 *   status   counts and permissions, without what the decisions are about
 *   check    what there is reason to bring up today (decision-check.mjs). By hand it only looks; the daily job runs it with
 *            --scheduled, and until the user has allowed reminders that sends nothing and notes what it would have sent
 *   check-log      what the check brought up in the last weeks, or would have, and what it held back
 *   check-install  set up or update the daily job (--dry-run)
 *
 * What was said or found arrives as JSON on stdin through a quoted heredoc, so it never enters a shell argument. What is
 * kept is one private local file. Todoist and the calendar are only read: nothing here creates a task, writes to anybody,
 * buys, books or cancels.
 */
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { withOutcome } from "./lib/approval-log.mjs";
import { createCalendar } from "./lib/calendar-conflicts.mjs";
import { installCommandJob } from "./lib/command-job.mjs";
import { resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath, readJson } from "./lib/config.mjs";
import { CONTRACT_TIMEZONE, addDays, localDate } from "./lib/contract-dates.mjs";
import { DECISION_CHECK, DECISION_CHECK_JOB, buildDecisionCheckJob, createCheckMemory, decisionsToTell, formatCheckLog, lastMessage, mayRemind, unreadableRegister, writeMessage } from "./lib/decision-check.mjs";
import { DECISION_ID, STATUSES, applyOutcome, isOpen, likeness, statusOf, withTold } from "./lib/decision-record.mjs";
import { DECISION_ACTIONS, createDecisionStore, forgetDecision, runDecisionAction, viewOf } from "./lib/decision-register.mjs";
import { contractAbout, readSources, together } from "./lib/decision-sources.mjs";
import { formatDecision, formatDecisions, thisWeek } from "./lib/decision-view.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { NO_JOBS, createGatewayCron, createJobLookup } from "./lib/live-cron.mjs";
import { liveDecisions, liveQuestions } from "./lib/open-questions.mjs";
import { createOutbox } from "./lib/outbox.mjs";
import { waitsForMorning } from "./lib/quiet-hours.mjs";
import { privateValues, reportCliError } from "./lib/redact.mjs";
import { createRoutineLog } from "./lib/routine-log.mjs";
import { cleanLine } from "./lib/text-safety.mjs";
import { isOpenTask } from "./lib/todoist-duplicates.mjs";
import { createTodoistClient, todoistTokenStatus } from "./lib/todoist.mjs";
import { languageOf, readUserLanguage } from "./lib/user-language.mjs";
import { inLanguage, t } from "./lib/wording.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
export const DECISIONS_GUIDE_PATH = "agents/personal/guides/decisions.md";
const FLAGS = { "--json-stdin": "jsonStdin", "--all": "all", "--week": "week", "--waiting": "waiting", "--scheduled": "scheduled", "--dry-run": "dryRun" };
const FLAG_OF = Object.fromEntries(Object.entries(FLAGS).map(([flag, key]) => [key, flag]));
const ALLOWED = { list: ["all", "week", "waiting"], show: ["id"], forget: ["id"], status: [], guide: [], check: ["scheduled"], "check-log": [], "check-install": ["dryRun"], help: [], ...Object.fromEntries(DECISION_ACTIONS.map((action) => [action, ["jsonStdin"]])) };

const NO_CALENDAR = Object.freeze({ events: () => Promise.reject(new Error("There is no calendar here.")) });

export function parseDecisionsArgs(argv) {
  const [first = "help", ...rest] = argv;
  const command = ["--help", "-h"].includes(first) ? "help" : first;
  if (!Object.hasOwn(ALLOWED, command)) throw new Error(`Unknown decisions command: ${command}. Run help for the commands.`);
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (["--help", "-h"].includes(arg)) return { command: "help", options: {} };
    if (Object.hasOwn(FLAGS, arg)) options[FLAGS[arg]] = true;
    else if (arg === "--id") options.id = rest[(index += 1)];
    else throw new Error(`Unknown decisions option: ${arg}`);
  }
  for (const key of Object.keys(options)) if (!ALLOWED[command].includes(key)) throw new Error(`${command} does not take ${FLAG_OF[key] ?? `--${key}`}.`);
  if (["show", "forget"].includes(command) && !DECISION_ID.test(options.id ?? "")) throw new Error(`${command} requires --id with a decision id such as dc-1a2b3c4d.`);
  if (DECISION_ACTIONS.includes(command) && !options.jsonStdin) throw new Error(`${command} reads its JSON from stdin: npm run --silent decisions -- ${command} --json-stdin <<'JSON' ... JSON`);
  if (["all", "week", "waiting"].filter((key) => options[key]).length > 1) throw new Error("list takes one of --week, --waiting and --all.");
  return { command, options };
}

/**
 * Everything is injectable for tests; left out, it is this checkout's own.
 * @param calendar the user's calendar (calendar-conflicts.mjs). Only the command itself has it, so a test can't touch it.
 * @param jobs when a scheduled job runs (live-cron.mjs), likewise
 * @param policy what the user has allowed. One that can't be read allows nothing.
 */
export async function runDecisionsCli(argv, { root = projectRoot, env, stateDir, now = new Date(), stdin = process.stdin, calendar = NO_CALENDAR, jobs = NO_JOBS, cron, fetchImpl, policy = readPolicy(root), schedules, nodePath = process.execPath } = {}) {
  const { command, options } = parseDecisionsArgs(argv);
  if (command === "help") return help();
  const resolvedEnv = env ?? mergedEnv(projectPath(root, ".env"));
  const state = stateDir ?? resolveOpenClawStateDir(resolvedEnv, root);
  const timezone = resolvedEnv.ASSISTANT_TIMEZONE || CONTRACT_TIMEZONE;
  const today = localDate(now, timezone);
  const store = createDecisionStore({ stateDir: state });
  const userLanguage = () => readUserLanguage({ stateDir: state, memoryPath: resolvedEnv.ASSISTANT_MEMORY_PATH || join(state, "memory/preferences.json") });
  const language = () => userLanguage().language;
  const place = { root, env: resolvedEnv, stateDir: state };
  const sources = () => readSources({ stateDir: state, now, today, timezone, secrets: privateValues({ env: resolvedEnv }), approvals: liveDecisions(place), calendar });
  const isLive = mayRemind(policy, { today });
  const memory = createCheckMemory({ stateDir: state, mode: isLive ? "live" : "shadow" });
  // Only a check that runs brings anything back, so nothing is promised while its job is switched off.
  const reminds = () => isLive && memory.read().days.at(-1)?.on >= addDays(today, -2);
  const aboutContract = (name) => contractAbout(name, { stateDir: state, today });

  if (DECISION_ACTIONS.includes(command)) {
    const input = await readJsonInput(stdin);
    const questions = liveQuestions(place);
    const spoken = languageOf(input.replyText ?? input.approval?.replyText) ?? language();
    return inLanguage(spoken, async () => {
      const isElsewhere = ["answer", "outcome"].includes(command) && typeof input.id === "string" && !DECISION_ID.test(input.id);
      const { views, unread } = isElsewhere ? await sources() : { views: [], unread: [] };
      if (isElsewhere && unread.length > 0 && !views.some(({ id }) => id === input.id)) return { ok: false, status: "unavailable", unread, message: "It isn't among what could be read now, so nothing was noted. Say what couldn't be read, and try again later." };
      const result = await withOutcome(questions, () =>
        runDecisionAction(command, input, { store, now, today, language: spoken, questions, elsewhere: views, contractAbout: aboutContract, reminds: reminds() }),
      );
      return result.status === "tracked" ? { ...result, ...(await inTodoist(result.decision, { env: resolvedEnv, fetchImpl })) } : result;
    });
  }
  if (command === "forget") {
    const links = store.read({ today }).find(({ id }) => id === options.id)?.links ?? [];
    const result = inLanguage(language(), () => forgetDecision(options.id, { store, today }));
    if (result.ok) memory.forget([options.id, ...links]);
    return result;
  }

  /** What is open, from here and elsewhere, in the language of now. */
  const listed = (decisions, only, settled = []) =>
    inLanguage(language(), async () => {
      const own = decisions.filter((record) => isOpen(record, { today })).map((record) => viewOf(record, { today }));
      // Nothing kept elsewhere waits for somebody else.
      const { views, unread } = only === "waiting" ? { views: [], unread: [] } : await sources();
      const open = together(own, views, decisions, { today });
      return { open, unread, telegramText: formatDecisions(open, { today, only, settled, unread }) };
    });
  if (command === "guide") return { text: await guide({ root, open: () => listed(store.read({ today }), null), sent: isLive ? lastMessage(memory.read(), { today }) : null }) };
  if (command === "check") {
    const todoist = connectTodoist({ env: resolvedEnv, fetchImpl });
    const log = createRoutineLog({ stateDir: state });
    const { quietHours } = schedules ?? readSchedules(root);
    const isQuiet = () => waitsForMorning(now, { quietHours, timezone, cronOf: () => jobs.cronOf(DECISION_CHECK_JOB) });
    return check({ isScheduled: options.scheduled === true, isLive, store, memory, listed, todoist, log, outbox: createOutbox({ stateDir: state }), isQuiet, contractAbout: aboutContract, spoken: userLanguage(), now, today, timezone });
  }
  if (command === "check-log") {
    const notes = memory.read();
    return { mode: memory.mode, days: notes.days, telegramText: inLanguage(language(), () => formatCheckLog(notes, { mode: memory.mode })) };
  }
  if (command === "check-install") {
    const job = buildDecisionCheckJob(schedules ?? readSchedules(root), { isLive, telegramUserId: resolvedEnv.TELEGRAM_USER_ID, projectRoot: root, nodePath });
    return installCommandJob(cron ?? createGatewayCron({ root, env: resolvedEnv }), job, { dryRun: options.dryRun === true });
  }

  const decisions = store.read({ today });
  if (command === "status") {
    const count = (status) => decisions.filter((record) => statusOf(record, { today }) === status).length;
    const { days } = memory.read();
    const reminders = { allowed: isLive, lastCheckOn: days.at(-1)?.on ?? null, daysWithSomethingToSay: days.filter(({ text }) => text).length };
    return { counts: Object.fromEntries(STATUSES.map((status) => [status, count(status)])), reminders, permissionProblems: store.permissionProblems() };
  }
  if (command === "show") {
    const record = decisions.find(({ id }) => id === options.id);
    if (!record) return { ok: false, status: "not_found", message: "There is no such decision. Run list for what there is." };
    const view = viewOf(record, { today });
    return { ok: true, decision: view, telegramText: inLanguage(language(), () => formatDecision(view)) };
  }
  const only = options.week ? "week" : options.waiting ? "waiting" : null;
  const settled = options.all ? decisions.filter((record) => !isOpen(record, { today })).map((record) => viewOf(record, { today })) : [];
  const { open, unread, telegramText } = await listed(decisions, only, settled);
  const shown = { week: () => thisWeek(open, { today }), waiting: () => open.filter(({ status }) => status === "waiting_for_information") }[only]?.() ?? open;
  return { decisions: shown.map(withoutRecord), ...(options.all ? { settled } : {}), unread, telegramText };
}
const withoutRecord = ({ asRecord, ...view }) => view;

/** The user's switches. Without them nothing is allowed, so nothing is sent. */
function readPolicy(root) {
  try {
    return readJson(projectPath(root, "config/approval-policy.json"));
  } catch {
    return {};
  }
}
const readSchedules = (root) => readJson(projectPath(root, "config/schedules.json"));

/**
 * The daily check. By hand it says what there would be to say, and changes nothing. As the scheduled job it prints the message,
 * or NO_REPLY; while reminders aren't allowed, it is NO_REPLY whatever there is, and only noted. At night, when the job runs
 * late, it does nothing: a "tomorrow" that waits for the morning would be wrong by then, so the next check looks anew.
 */
async function check({ isScheduled, isLive, store, memory, listed, todoist, log, outbox, isQuiet, contractAbout: aboutContract, spoken, now, today, timezone }) {
  if (isScheduled && (await isQuiet())) return { text: "NO_REPLY" };
  const { language } = spoken;
  const tasks = await todoist.tasks();
  const { views, records, unread } = await openNow({ isScheduled, store, listed, todoist, tasks, language, today });
  const sent = log.sentBefore({ routineId: DECISION_CHECK, now, timezone });
  const found = decisionsToTell(views, { records, memory: memory.read().matters, sent, tasks, contractAbout: aboutContract, today, timezone });
  // The one they have asked for goes before the one a decision was written down in.
  const languageFor = (record) => (spoken.from === "memory" ? language : (record?.language ?? language));
  const { text, told, held, notice } = writeMessage(found.told, { today, now, timezone, language, languageFor });
  const heldBack = [...found.held, ...held];
  if (!isScheduled) return { mode: memory.mode, message: text, told: told.map(({ view, reason }) => ({ id: view.id, reason })), held: heldBack, unread };

  const note = () => memory.note({ today, told, held: heldBack, text, unread });
  if (!isLive || !text) {
    note();
    return { text: "NO_REPLY" };
  }
  // What the outbox keeps is sent until it has arrived, so it counts as told. What it can't keep is said again tomorrow: twice
  // is better than never.
  if (outbox.keep({ from: DECISION_CHECK_JOB, text, status: "printed", now })) {
    log.note({ routineId: DECISION_CHECK, notice, submitted: found.told.length, status: "printed", kept: true, now });
    note();
    const heard = told.flatMap(({ record }) => (record ? [record.id] : []));
    if (heard.length > 0) store.change((current) => ({ records: current.map((record) => (heard.includes(record.id) ? withTold(record, today) : record)) }), { today });
  }
  return { text };
}

/** What is open today, after what the user completed in Todoist. A register that can't be read is a matter of its own. */
async function openNow({ isScheduled, store, listed, todoist, tasks, language, today }) {
  try {
    if (isScheduled) await settleDoneTasks({ store, todoist, tasks, language, today });
    const records = store.read({ today });
    const { open, unread } = await listed(records, null);
    return { views: open, records, unread };
  } catch (error) {
    if (error.code !== "REGISTER_UNREADABLE") throw error;
    return { views: [inLanguage(language, unreadableRegister)], records: [], unread: [] };
  }
}

/** A task the user has completed settles the decision it is linked to. */
async function settleDoneTasks({ store, todoist, tasks, language, today }) {
  if (tasks === null) return;
  const done = [];
  for (const { id, links } of store.read({ today }).filter((record) => isOpen(record, { today }))) {
    for (const link of links.filter((each) => each.startsWith("todoist:"))) {
      const taskId = link.slice("todoist:".length);
      if (!tasks.some((task) => String(task.id) === taskId) && (await todoist.isDone(taskId))) done.push(id);
    }
  }
  if (done.length === 0) return;
  const how = inLanguage(language, () => t`its task in Todoist is completed`);
  store.change((records) => ({ records: records.map((record) => (done.includes(record.id) ? applyOutcome(record, { result: "done", how }, { today }).record : record)) }), { today });
}

/** Todoist as the check needs it. Where it isn't set up, it has no tasks; where it doesn't answer, they are `null`. */
function connectTodoist({ env, fetchImpl }) {
  if (!todoistTokenStatus(env).configured) return { tasks: async () => [], isDone: async () => false };
  const client = createTodoistClient({ token: env.TODOIST_API_TOKEN, timeoutMs: 8_000, ...(fetchImpl ? { fetchImpl } : {}) });
  return {
    tasks: async () => {
      const tasks = await client.getTasks().catch(() => null);
      return Array.isArray(tasks) ? tasks : null;
    },
    isDone: async (id) => {
      const task = await client.getTask(id).catch(() => null);
      return task?.checked === true || Boolean(task?.completed_at);
    },
  };
}

/** The guide always prints; a register that can't be read is reported, never hidden. */
async function guide({ root, open, sent }) {
  const text = [sent && `What the daily check sent them last, on ${sent.on}. A short answer may be about this:\n\n${sent.text}`, readFileSync(projectPath(root, DECISIONS_GUIDE_PATH), "utf8").trim()].filter(Boolean).join("\n\n");
  try {
    const { open: views, telegramText } = await open();
    const ids = views.map(({ id, subject, status, keptBy }) => `- ${id}: ${subject} (${status}${keptBy ? `; answered with ${keptBy}` : ""})`);
    return `What is open, as the user reads it:\n\n${telegramText}\n\n${ids.length > 0 ? `Its ids, which aren't for the user:\n${ids.join("\n")}\n\n` : ""}${text}`;
  } catch (error) {
    return `${error.message}\n\n${text}`;
  }
}

export const formatDecisionsResult = (command, result) => (["guide", "check"].includes(command) && result.text ? result.text : JSON.stringify(result, null, 2));

const TASKS_SHOWN = 3;
/** The user's open tasks that may be about the same, for the assistant to judge. Without Todoist nothing is said about it. */
async function inTodoist({ subject }, { env, fetchImpl }) {
  const tasks = (await connectTodoist({ env, fetchImpl }).tasks()) ?? [];
  const alike = tasks.filter((task) => isOpenTask(task) && likeness(subject, task.content) >= 0.75).slice(0, TASKS_SHOWN);
  if (alike.length === 0) return {};
  return {
    inTodoist: alike.map(({ id, content, due }) => ({ id, title: cleanLine(content), due: due?.date ?? null })),
    message: 'The user may have a task for this already. If one of these is the same thing, link it with update and "links": ["todoist:<its id>"], and don\'t offer them another.',
  };
}

function help() {
  return {
    commands: Object.keys(ALLOWED).filter((command) => command !== "help"),
    examples: [
      "npm run --silent decisions -- guide",
      "npm run --silent decisions -- list",
      "npm run --silent decisions -- list --week",
      "npm run --silent decisions -- show --id dc-1a2b3c4d",
      `npm run --silent decisions -- add --json-stdin <<'JSON'\n{"kind":"decision","subject":"Club championship","question":"Sign up?","deadline":"2027-05-31","options":["Sign up",{"name":"Skip it","note":"the next one is in August"}],"ifNothing":"the registration closes"}\nJSON`,
      `npm run --silent decisions -- add --json-stdin <<'JSON'\n{"kind":"commitment","subject":"Málaga trip","waitingFor":{"who":"Erik","what":"which dates suit"},"deadline":"2027-01-15"}\nJSON`,
      `npm run --silent decisions -- update --json-stdin <<'JSON'\n{"id":"dc-1a2b3c4d","recommendation":{"choice":"Sign up","why":"the week is free"},"evidence":[{"text":"the calendar is empty that Saturday","basis":"verified"}]}\nJSON`,
      `npm run --silent decisions -- answer --json-stdin <<'JSON'\n{"id":"dc-1a2b3c4d","replyText":"Let's wait until Friday"}\nJSON`,
      `npm run --silent decisions -- outcome --json-stdin <<'JSON'\n{"id":"dc-1a2b3c4d","result":"done","how":"the confirmation came by email"}\nJSON`,
    ],
    safety: "One private local file; Todoist and the calendar are only read. Nothing here creates a task, writes to anybody, buys, books or cancels; what the user decides is still done under the approval rules of whatever does it.",
  };
}

async function readJsonInput(stdin) {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    // Node's message quotes the input around the error.
    const position = /position (\d+)/.exec(error.message)?.[1];
    throw new Error(`The decision isn't valid JSON${position ? ` (at character ${position})` : ""}.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The decision must be a JSON object.");
  return parsed;
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const argv = process.argv.slice(2);
    const jobs = createJobLookup(createGatewayCron({ root: projectRoot, env: mergedEnv(projectPath(projectRoot, ".env")) }));
    console.log(formatDecisionsResult(parseDecisionsArgs(argv).command, await runDecisionsCli(argv, { calendar: createCalendar(), jobs })));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
