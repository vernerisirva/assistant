#!/usr/bin/env node
/**
 * Open decisions CLI: what the user has to choose or waits for, kept until it is settled.
 *
 *   list     what is open (--week: what needs the user within a week; --waiting: what they wait for from others;
 *            --all: with what was settled lately)
 *   show     one of them with its choices, consequences and sources (--id)
 *   add      track one
 *   update   note what is new about one, such as a recommendation or another last day
 *   answer   what the user said about one: later, watch it, handled, not again, or what they chose
 *   outcome  how something they decided turned out, once that was checked
 *   forget   delete one for good, when the user asks for that (--id)
 *   status   counts and permissions, without what the decisions are about
 *
 * What was said or found arrives as JSON on stdin through a quoted heredoc, so it never enters a shell argument. All of it
 * is one private local file: nothing here creates a task, writes to anybody, buys, books or cancels.
 */
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { withOutcome } from "./lib/approval-log.mjs";
import { resolveOpenClawStateDir } from "./lib/commands.mjs";
import { projectPath } from "./lib/config.mjs";
import { CONTRACT_TIMEZONE, localDate } from "./lib/contract-dates.mjs";
import { DECISION_ID, STATUSES, isOpen, statusOf } from "./lib/decision-record.mjs";
import { DECISION_ACTIONS, createDecisionStore, forgetDecision, runDecisionAction, viewOf } from "./lib/decision-register.mjs";
import { formatDecision, formatDecisions, thisWeek } from "./lib/decision-view.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { liveQuestions } from "./lib/open-questions.mjs";
import { reportCliError } from "./lib/redact.mjs";
import { languageOf, userLanguage } from "./lib/user-language.mjs";
import { inLanguage } from "./lib/wording.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const FLAGS = { "--json-stdin": "jsonStdin", "--all": "all", "--week": "week", "--waiting": "waiting" };
const ALLOWED = { list: ["all", "week", "waiting"], show: ["id"], forget: ["id"], status: [], help: [], ...Object.fromEntries(DECISION_ACTIONS.map((action) => [action, ["jsonStdin"]])) };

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

/** Everything is injectable for tests; left out, it is this checkout's own. */
export async function runDecisionsCli(argv, { root = projectRoot, env, stateDir, now = new Date(), stdin = process.stdin } = {}) {
  const { command, options } = parseDecisionsArgs(argv);
  if (command === "help") return help();
  const resolvedEnv = env ?? mergedEnv(projectPath(root, ".env"));
  const state = stateDir ?? resolveOpenClawStateDir(resolvedEnv, root);
  const today = localDate(now, resolvedEnv.ASSISTANT_TIMEZONE || CONTRACT_TIMEZONE);
  const store = createDecisionStore({ stateDir: state });
  const language = () => userLanguage({ stateDir: state, memoryPath: resolvedEnv.ASSISTANT_MEMORY_PATH || join(state, "memory/preferences.json") });

  if (DECISION_ACTIONS.includes(command)) {
    const input = await readJsonInput(stdin);
    const questions = liveQuestions({ root, env: resolvedEnv, stateDir: state });
    const spoken = languageOf(input.replyText ?? input.approval?.replyText) ?? language();
    return withOutcome(questions, () => inLanguage(spoken, () => runDecisionAction(command, input, { store, now, today, language: spoken, questions })));
  }
  if (command === "forget") return inLanguage(language(), () => forgetDecision(options.id, { store, today }));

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
  const open = decisions.filter((record) => isOpen(record, { today })).map((record) => viewOf(record, { today }));
  const settled = decisions.filter((record) => !isOpen(record, { today })).map((record) => viewOf(record, { today }));
  const shown = { week: () => thisWeek(open, { today }), waiting: () => open.filter(({ status }) => status === "waiting_for_information") }[only]?.() ?? open;
  return { decisions: shown, ...(options.all ? { settled } : {}), telegramText: inLanguage(language(), () => formatDecisions(open, { today, only, settled: options.all ? settled : [] })) };
}

function help() {
  return {
    commands: Object.keys(ALLOWED).filter((command) => command !== "help"),
    examples: [
      "npm run --silent decisions -- list",
      "npm run --silent decisions -- list --week",
      "npm run --silent decisions -- show --id dc-1a2b3c4d",
      `npm run --silent decisions -- add --json-stdin <<'JSON'\n{"kind":"decision","subject":"Club championship","question":"Sign up?","deadline":"2027-05-31","options":["Sign up",{"name":"Skip it","note":"the next one is in August"}],"ifNothing":"the registration closes"}\nJSON`,
      `npm run --silent decisions -- add --json-stdin <<'JSON'\n{"kind":"commitment","subject":"Málaga trip","waitingFor":{"who":"Erik","what":"which dates suit"},"deadline":"2027-01-15"}\nJSON`,
      `npm run --silent decisions -- update --json-stdin <<'JSON'\n{"id":"dc-1a2b3c4d","recommendation":{"choice":"Sign up","why":"the week is free"},"evidence":[{"text":"the calendar is empty that Saturday","basis":"verified"}]}\nJSON`,
      `npm run --silent decisions -- answer --json-stdin <<'JSON'\n{"id":"dc-1a2b3c4d","replyText":"Let's wait until Friday"}\nJSON`,
      `npm run --silent decisions -- outcome --json-stdin <<'JSON'\n{"id":"dc-1a2b3c4d","result":"done","how":"the confirmation came by email"}\nJSON`,
    ],
    safety: "One private local file. Nothing here creates a task, writes to anybody, buys, books or cancels; what the user decides is still done under the approval rules of whatever does it.",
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
    console.log(JSON.stringify(await runDecisionsCli(process.argv.slice(2)), null, 2));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
