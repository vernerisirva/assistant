#!/usr/bin/env node
/**
 * Memory CLI: what the user asked Hilla to remember.
 *
 *   list       ordinary memories that still hold; with --all every one: also
 *              sensitive ones, and those whose last day has passed
 *   remember   save or change one memory
 *   forget     delete one memory by id
 *   unprotect  make one sensitive memory an ordinary one
 *
 * The assistant says how sensitive a memory is, because it understands hints no
 * word list does, and the store checks (scripts/lib/memory.mjs). A sensitive
 * write first returns what to show the user, and is carried out only when it
 * comes back with their plain yes and the proposal's id. In the same way it says
 * until when a memory holds, and is asked when one sounds temporary. The user's
 * words arrive as JSON through a quoted heredoc, so the shell never reads them.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildMemoryApprovalPrompt,
  forgetMemoryEntry,
  isOrdinary,
  listMemoryEntries,
  memoryCategories,
  saveMemory,
  unprotectMemory,
} from "./lib/memory.mjs";
import { projectPath } from "./lib/config.mjs";
import { longDay, memoryDay } from "./lib/memory-time.mjs";
import { liveQuestions } from "./lib/open-questions.mjs";
import { YES_PROBLEMS } from "./lib/shown-proposal.mjs";
import { reportCliError } from "./lib/redact.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const defaultMemoryPath = projectPath(projectRoot, ".openclaw/state/memory/preferences.json");
const JSON_FIELDS = Object.freeze({
  remember: ["category", "key", "value", "sensitivity", "until", "source", "replyText", "proposal"],
  unprotect: ["id", "replyText", "proposal"],
});

export function parseMemoryArgs(argv) {
  const [command = "help", ...rest] = argv;
  const options = {};
  const flags = {};
  let dryRun = false;
  let approved = false;

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--approved") {
      approved = true;
      continue;
    }
    if (arg === "--json-stdin") {
      if (!JSON_FIELDS[command]) throw new Error(`${command} does not read --json-stdin.`);
      flags.jsonStdin = true;
      continue;
    }
    // --include-sensitive is the older name.
    if (arg === "--all" || arg === "--include-sensitive") {
      flags.all = true;
      continue;
    }

    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${arg} requires a value.`);
    }
    index += 1;

    switch (arg) {
      case "--category":
        options.category = value;
        break;
      case "--key":
        options.key = value;
        break;
      case "--value":
        options.value = value;
        break;
      case "--sensitivity":
        options.sensitivity = value;
        break;
      case "--until":
        options.until = value;
        break;
      case "--source":
        options.source = value;
        break;
      case "--id":
        options.id = value;
        break;
      default:
        throw new Error(`Unknown memory option: ${arg}`);
    }
  }

  if (flags.jsonStdin && Object.keys(options).length > 0) throw new Error("Use either --json-stdin or field options, not both.");
  if (["forget", "unprotect"].includes(command) && !options.id && !flags.jsonStdin) {
    throw new Error("--id is required.");
  }

  return { command, options, dryRun, approved, ...flags };
}

export async function runMemoryCli(
  argv,
  {
    memoryPath = process.env.ASSISTANT_MEMORY_PATH || defaultMemoryPath,
    stdin = process.stdin,
    now,
    idGenerator,
    questions,
  } = {},
) {
  const parsed = parseMemoryArgs(argv);

  if (parsed.command === "help") {
    return {
      commands: ["list", "remember", "forget", "unprotect"],
      examples: [
        "npm run memory -- remember --json-stdin <<'JSON'\n{\"category\":\"food\",\"key\":\"breakfast\",\"value\":\"likes Greek yogurt\",\"sensitivity\":\"low\"}\nJSON",
        "npm run memory -- remember --json-stdin <<'JSON'\n{\"category\":\"schedule\",\"key\":\"away\",\"value\":\"away for work\",\"until\":\"YYYY-MM-DD\",\"sensitivity\":\"low\"}\nJSON",
        "npm run memory -- list",
        "npm run memory -- list --all",
        "npm run memory -- forget --id MEMORY_ID",
        "npm run memory -- unprotect --id MEMORY_ID",
      ],
      categories: [...memoryCategories],
      safety:
        "Ordinary preferences (\"sensitivity\": \"low\") are saved when the user explicitly asks. Health, money, account numbers, feelings and whatever is already sensitive need the user's yes to exactly what they were shown, and stay sensitive. Passwords, codes and judgements of the user are never stored. What holds only for a while has its last day in \"until\"; after it nothing uses the memory, and list --all still shows it until it is forgotten.",
    };
  }

  if (parsed.command === "list" || parsed.command === "review") {
    return listForReader(listMemoryEntries(memoryPath, { ...parsed.options, now, includeOver: parsed.all }), parsed);
  }

  if (parsed.command === "remember") {
    const { replyText, proposal, ...input } = parsed.jsonStdin ? { source: "telegram", ...(await readJson(stdin, "remember")) } : parsed.options;
    const result = saveMemory(memoryPath, input, { replyText, proposal, questions, mustClassify: true, dryRun: parsed.dryRun, now, idGenerator });
    if (["unclassified", "undated"].includes(result.status)) return { remembered: false, status: result.status, guidance: askTheWriter(result, memoryDay(now)) };
    const asked = result.status === "saved" ? null : askFor(result, buildMemoryApprovalPrompt(input, { replaces: result.replaces, now }), "remember");
    if (parsed.dryRun) {
      return {
        dryRun: true,
        action: "remember",
        approvalRequired: asked !== null,
        approvalPrompt: null,
        ...asked,
        entry: {
          category: input.category,
          key: input.key,
          value: input.value,
          sensitivity: asked ? "sensitive" : "low",
          source: input.source ?? "manual",
          ...(result.entry?.until ? { until: result.entry.until } : {}),
        },
      };
    }
    if (asked) return { remembered: false, ...asked };
    const note = noteOnTime(result);
    return { remembered: true, ...(result.unchanged ? { unchanged: true } : {}), entry: result.entry, ...(note ? { note } : {}) };
  }

  if (parsed.command === "forget") {
    if (parsed.dryRun) {
      return { dryRun: true, action: "forget", target: parsed.options.id };
    }
    const { forgotten, entry } = forgetMemoryEntry(memoryPath, parsed.options.id);
    const { value, ...rest } = entry;
    return { forgotten, entry: isOrdinary(entry) ? entry : rest };
  }

  if (parsed.command === "unprotect") {
    const { id, replyText, proposal } = parsed.jsonStdin ? await readJson(stdin, "unprotect") : parsed.options;
    const result = unprotectMemory(memoryPath, id, { replyText, proposal, questions, now });
    if (result.status !== "saved") return { unprotected: false, ...askFor(result, result.entry && buildMemoryApprovalPrompt(result.entry, { unprotect: true }), "unprotect") };
    return result.unchanged ? { unprotected: false, unchanged: true, entry: result.entry } : { unprotected: true, entry: result.entry };
  }

  throw new Error(`Unknown memory command: ${parsed.command}`);
}

const NOTHING_YET = "Nothing is stored yet.";
const CLASSIFY =
  "Run it again with \"sensitivity\": \"sensitive\" if it says or only hints at health, treatment, pregnancy, addiction, disability, money, feelings, character or another private matter, of the user or anyone else, and \"low\" if it is a plain preference or routine. When unsure, sensitive.";

/** What the assistant still has to say about a memory: until when it holds, how private it is, or both. */
function askTheWriter({ status, undated, holdsUntil }, today) {
  return [
    NOTHING_YET,
    ...(undated
      ? [
          holdsUntil ? `What is saved under this name holds until ${holdsUntil}.` : "This sounds like something that holds only for a while.",
          `Run it again with "until": its last day as YYYY-MM-DD (today is ${longDay(today)}, ${today}), or "until": "none" if the user means it to last. If they didn't say until when, ask them.`,
        ]
      : []),
    ...(status === "unclassified" ? [CLASSIFY] : []),
  ].join(" ");
}

/** What to tell the user about the time of what was just saved, and about the other entry with its name. */
function noteOnTime({ entry, beside }) {
  const other = beside && `${beside.category}/${beside.key}`;
  if (entry.until) {
    return `It holds until ${longDay(entry.until)}, and nothing uses it after that. Say so in the reply.${beside ? ` What was saved as ${other} before stays, and counts again afterwards.` : ""}`;
  }
  return beside ? `${other} also has an entry that holds until ${longDay(beside.until)} (id ${beside.id}), and until then that one counts. Forget it if this takes its place now.` : null;
}

/** Sensitive entries stay out of a list nobody asked to include them in: a scheduled run reads the same list. */
function listForReader(entries, { all = false }) {
  const hidden = all ? [] : entries.filter((entry) => !isOrdinary(entry));
  if (hidden.length === 0) return { entries };
  const byCategory = {};
  for (const { category } of hidden) byCategory[category] = (byCategory[category] ?? 0) + 1;
  return {
    entries: entries.filter(isOrdinary),
    sensitiveHidden: {
      byCategory,
      note: "Not shown. When the user asks in chat what is remembered, or about one of these, run the same command with --all. Never in a scheduled run.",
    },
  };
}

const KINDS = { health: " (health)", money: " (private finances)", account: " (account or identity number)", feelings: " (feelings)" };
const QUESTIONS = {
  remember: ({ replaces }, kind) => (replaces === undefined ? `Remember this as a sensitive memory${kind}?` : `Change this, and keep it as a sensitive memory${kind}?`),
  unprotect: () => "Treat this as an ordinary memory from now on?",
};
const ALLERGY = /allerg|intoler|celia|keliak|gluten|lakto|lacto/iu;

/** What to show the user, and what to run after their yes. */
function askFor(result, prompt, command) {
  if (result.status === "not_approved") {
    return {
      status: "not_approved",
      text: "Nothing was changed.",
      guidance: "The reply isn't a plain yes to what was shown. Leave it as it is, or ask once if the reply was unclear. Store it nowhere else.",
    };
  }
  const { target, stores, until, replaces, replacesUntil } = prompt;
  const isFood = command === "remember" && result.reason !== "money" && (target.startsWith("food/") || ALLERGY.test(`${target} ${stores}`));
  return {
    status: "approval_required",
    approvalPrompt: prompt,
    text: [
      QUESTIONS[command](prompt, KINDS[result.reason] ?? ""),
      `${target}: ${stores}${until ? ` (until ${longDay(until)})` : ""}`,
      ...(replaces === undefined ? [] : [`Now: ${replaces}${replacesUntil ? ` (until ${longDay(replacesUntil)})` : ""}`]),
      command === "remember" ? "Lists and routines leave it out." : "Lists, routines and plans will then show and use it like any other preference.",
      ...(isFood ? ["Meal plans don't see it either, so a plan can still include this food."] : []),
    ].join("\n"),
    proposal: result.proposal,
    guidance: `${YES_PROBLEMS[result.problem] ?? ""}${NOTHING_YET} Show the user the text, in their language, and wait. After a plain yes or no, run npm run --silent memory -- ${command} --json-stdin with ${command === "remember" ? `the same category, key${until ? ", value and until" : " and value"}` : "the same id"}, their exact reply as "replyText" and "proposal": "${result.proposal}". Store it nowhere else.`,
  };
}

async function readJson(stdin, command) {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) throw new Error("--json-stdin needs a JSON object on stdin.");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`The memory JSON is not valid: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The memory JSON must be an object.");
  const unknown = Object.keys(parsed).filter((field) => !JSON_FIELDS[command].includes(field));
  if (unknown.length > 0) throw new Error(`${command} reads ${JSON_FIELDS[command].join(", ")}; not ${unknown.join(", ")}.`);
  return parsed;
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const result = await runMemoryCli(process.argv.slice(2), { questions: liveQuestions({ root: projectRoot }) });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
