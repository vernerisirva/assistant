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
import { resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath } from "./lib/config.mjs";
import { CONTRACT_TIMEZONE, localDate } from "./lib/contract-dates.mjs";
import { DECISION_ID, STATUSES, isOpen, likeness, statusOf } from "./lib/decision-record.mjs";
import { DECISION_ACTIONS, createDecisionStore, forgetDecision, runDecisionAction, viewOf } from "./lib/decision-register.mjs";
import { contractAbout, readSources, together } from "./lib/decision-sources.mjs";
import { formatDecision, formatDecisions, thisWeek } from "./lib/decision-view.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { liveDecisions, liveQuestions } from "./lib/open-questions.mjs";
import { privateValues, reportCliError } from "./lib/redact.mjs";
import { cleanLine } from "./lib/text-safety.mjs";
import { isOpenTask } from "./lib/todoist-duplicates.mjs";
import { createTodoistClient, todoistTokenStatus } from "./lib/todoist.mjs";
import { languageOf, userLanguage } from "./lib/user-language.mjs";
import { inLanguage } from "./lib/wording.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
export const DECISIONS_GUIDE_PATH = "agents/personal/guides/decisions.md";
const FLAGS = { "--json-stdin": "jsonStdin", "--all": "all", "--week": "week", "--waiting": "waiting" };
const ALLOWED = { list: ["all", "week", "waiting"], show: ["id"], forget: ["id"], status: [], guide: [], help: [], ...Object.fromEntries(DECISION_ACTIONS.map((action) => [action, ["jsonStdin"]])) };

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
  for (const key of Object.keys(options)) if (!ALLOWED[command].includes(key)) throw new Error(`${command} does not take ${key === "jsonStdin" ? "--json-stdin" : `--${key}`}.`);
  if (["show", "forget"].includes(command) && !DECISION_ID.test(options.id ?? "")) throw new Error(`${command} requires --id with a decision id such as dc-1a2b3c4d.`);
  if (DECISION_ACTIONS.includes(command) && !options.jsonStdin) throw new Error(`${command} reads its JSON from stdin: npm run --silent decisions -- ${command} --json-stdin <<'JSON' ... JSON`);
  if (["all", "week", "waiting"].filter((key) => options[key]).length > 1) throw new Error("list takes one of --week, --waiting and --all.");
  return { command, options };
}

/**
 * Everything is injectable for tests; left out, it is this checkout's own.
 * @param calendar the user's calendar (calendar-conflicts.mjs). Only the command itself has it, so a test can't touch it.
 */
export async function runDecisionsCli(argv, { root = projectRoot, env, stateDir, now = new Date(), stdin = process.stdin, calendar = NO_CALENDAR, fetchImpl } = {}) {
  const { command, options } = parseDecisionsArgs(argv);
  if (command === "help") return help();
  const resolvedEnv = env ?? mergedEnv(projectPath(root, ".env"));
  const state = stateDir ?? resolveOpenClawStateDir(resolvedEnv, root);
  const timezone = resolvedEnv.ASSISTANT_TIMEZONE || CONTRACT_TIMEZONE;
  const today = localDate(now, timezone);
  const store = createDecisionStore({ stateDir: state });
  const language = () => userLanguage({ stateDir: state, memoryPath: resolvedEnv.ASSISTANT_MEMORY_PATH || join(state, "memory/preferences.json") });
  const place = { root, env: resolvedEnv, stateDir: state };
  const sources = () => readSources({ stateDir: state, now, today, timezone, secrets: privateValues({ env: resolvedEnv }), approvals: liveDecisions(place), calendar });

  if (DECISION_ACTIONS.includes(command)) {
    const input = await readJsonInput(stdin);
    const questions = liveQuestions(place);
    const spoken = languageOf(input.replyText ?? input.approval?.replyText) ?? language();
    return inLanguage(spoken, async () => {
      const isElsewhere = ["answer", "outcome"].includes(command) && typeof input.id === "string" && !DECISION_ID.test(input.id);
      const { views, unread } = isElsewhere ? await sources() : { views: [], unread: [] };
      if (isElsewhere && unread.length > 0 && !views.some(({ id }) => id === input.id)) return { ok: false, status: "unavailable", unread, message: "It isn't among what could be read now, so nothing was noted. Say what couldn't be read, and try again later." };
      const result = await withOutcome(questions, () =>
        runDecisionAction(command, input, { store, now, today, language: spoken, questions, elsewhere: views, contractAbout: (name) => contractAbout(name, { stateDir: state, today }) }),
      );
      return result.status === "tracked" ? { ...result, ...(await inTodoist(result.decision, { env: resolvedEnv, fetchImpl })) } : result;
    });
  }
  if (command === "forget") return inLanguage(language(), () => forgetDecision(options.id, { store, today }));

  /** What is open, from here and elsewhere, in the language of now. */
  const listed = (decisions, only, settled = []) =>
    inLanguage(language(), async () => {
      const own = decisions.filter((record) => isOpen(record, { today })).map((record) => viewOf(record, { today }));
      // Nothing kept elsewhere waits for somebody else.
      const { views, unread } = only === "waiting" ? { views: [], unread: [] } : await sources();
      const open = together(own, views, decisions, { today });
      return { open, unread, telegramText: formatDecisions(open, { today, only, settled, unread }) };
    });
  if (command === "guide") return { text: await guide({ root, open: () => listed(store.read({ today }), null) }) };

  const decisions = store.read({ today });
  if (command === "status") {
    const count = (status) => decisions.filter((record) => statusOf(record, { today }) === status).length;
    return { counts: Object.fromEntries(STATUSES.map((status) => [status, count(status)])), permissionProblems: store.permissionProblems() };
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

/** The guide always prints; a register that can't be read is reported, never hidden. */
async function guide({ root, open }) {
  const text = readFileSync(projectPath(root, DECISIONS_GUIDE_PATH), "utf8").trim();
  try {
    const { open: views, telegramText } = await open();
    const ids = views.map(({ id, subject, status, keptBy }) => `- ${id}: ${subject} (${status}${keptBy ? `; answered with ${keptBy}` : ""})`);
    return `What is open, as the user reads it:\n\n${telegramText}\n\n${ids.length > 0 ? `Its ids, which aren't for the user:\n${ids.join("\n")}\n\n` : ""}${text}`;
  } catch (error) {
    return `${error.message}\n\n${text}`;
  }
}

export const formatDecisionsResult = (command, result) => (command === "guide" ? result.text : JSON.stringify(result, null, 2));

const TASKS_SHOWN = 3;
/** The user's open tasks that may be about the same, for the assistant to judge. Without Todoist nothing is said about it. */
async function inTodoist({ subject }, { env, fetchImpl }) {
  if (!todoistTokenStatus(env).configured) return {};
  try {
    const tasks = await createTodoistClient({ token: env.TODOIST_API_TOKEN, timeoutMs: 8_000, ...(fetchImpl ? { fetchImpl } : {}) }).getTasks();
    const alike = tasks.filter((task) => isOpenTask(task) && likeness(subject, task.content) >= 0.75).slice(0, TASKS_SHOWN);
    if (alike.length === 0) return {};
    return {
      inTodoist: alike.map(({ id, content, due }) => ({ id, title: cleanLine(content), due: due?.date ?? null })),
      message: 'The user may have a task for this already. If one of these is the same thing, link it with update and "links": ["todoist:<its id>"], and don\'t offer them another.',
    };
  } catch {
    return {};
  }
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
    console.log(formatDecisionsResult(parseDecisionsArgs(argv).command, await runDecisionsCli(argv, { calendar: createCalendar() })));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
