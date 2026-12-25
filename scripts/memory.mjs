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
 * when a memory holds, and is asked when one sounds temporary or later, which
 * foods one about food rules out, for the meal plans, and which older memories
 * about the same thing it takes the place of, which it is shown. The user's words
 * arrive as JSON through a quoted heredoc, so the shell never reads them.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildMemoryApprovalPrompt,
  forgetMemoryEntry,
  isOrdinary,
  isRecipeLanguage,
  listMemoryEntries,
  memoryCategories,
  saveMemory,
  unprotectMemory,
} from "./lib/memory.mjs";
import { projectPath } from "./lib/config.mjs";
import { AVOID_HELP, describeAvoid, foodLimits, hasOther } from "./lib/food-limits.mjs";
import { longDay, memoryDay, savedOn, WHICH_COUNTS } from "./lib/memory-time.mjs";
import { withOutcome } from "./lib/approval-log.mjs";
import { liveQuestions } from "./lib/open-questions.mjs";
import { isAboutRecipeLanguage } from "./lib/recipes.mjs";
import { YES_PROBLEMS } from "./lib/shown-proposal.mjs";
import { reportCliError } from "./lib/redact.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");
const defaultMemoryPath = projectPath(projectRoot, ".openclaw/state/memory/preferences.json");
const JSON_FIELDS = Object.freeze({
  remember: ["category", "key", "value", "sensitivity", "from", "until", "avoid", "replaces", "source", "replyText", "proposal"],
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
      case "--from":
        options.from = value;
        break;
      case "--until":
        options.until = value;
        break;
      // The ids of what it takes the place of, or "none".
      case "--replaces":
        options.replaces = value === "none" ? value : value.split(",");
        break;
      // Kinds of food only; a single food needs its names, which come as JSON.
      case "--avoid":
        options.avoid = value === "none" ? value : value.split(",");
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

export const runMemoryCli = (argv, options = {}) => withOutcome(options.questions, () => runCommand(argv, options));

async function runCommand(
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
        "npm run memory -- remember --json-stdin <<'JSON'\n{\"category\":\"food\",\"key\":\"breakfast\",\"value\":\"likes Greek yogurt\",\"avoid\":\"none\",\"sensitivity\":\"low\"}\nJSON",
        "npm run memory -- remember --json-stdin <<'JSON'\n{\"category\":\"schedule\",\"key\":\"away\",\"value\":\"away for work\",\"until\":\"YYYY-MM-DD\",\"sensitivity\":\"low\"}\nJSON",
        "npm run memory -- remember --json-stdin <<'JSON'\n{\"category\":\"food\",\"key\":\"dislikes\",\"value\":\"no pork\",\"avoid\":[\"pork\"],\"sensitivity\":\"low\"}\nJSON",
        "npm run memory -- list",
        "npm run memory -- list --all",
        "npm run memory -- forget --id MEMORY_ID",
        "npm run memory -- unprotect --id MEMORY_ID",
      ],
      categories: [...memoryCategories],
      safety:
        "Ordinary preferences (\"sensitivity\": \"low\") are saved when the user explicitly asks. Health, money, account numbers, feelings and whatever is already sensitive need the user's yes to exactly what they were shown, and stay sensitive. Passwords, codes and judgements of the user are never stored. What holds only for a while has its last day in \"until\", and what starts later its first day in \"from\"; nothing uses a memory outside those days. The newest word counts: the same key changes what is saved under it, and \"replaces\" names what another key says that no longer holds. list --all still shows what is over, or was replaced, until it is forgotten. What no dish in a meal plan may contain is in \"avoid\": the planner leaves those dishes out, and never says what a sensitive memory names.",
    };
  }

  if (parsed.command === "list" || parsed.command === "review") {
    return listForReader(listMemoryEntries(memoryPath, { ...parsed.options, now, includeOver: parsed.all }), parsed);
  }

  if (parsed.command === "remember") {
    const { replyText, proposal, ...input } = parsed.jsonStdin ? { source: "telegram", ...(await readJson(stdin, "remember")) } : parsed.options;
    const result = saveMemory(memoryPath, input, { replyText, proposal, questions, mustClassify: true, dryRun: parsed.dryRun, now, idGenerator });
    if (["unclassified", "undated", "unstarted", "food_unsaid", "related"].includes(result.status)) {
      return { remembered: false, status: result.status, ...(result.related ? { related: result.related.map(brief) } : {}), guidance: askTheWriter(result, memoryDay(now)) };
    }
    const given = JSON_FIELDS.remember.filter((field) => field !== "source" && input[field] !== undefined);
    const asked = result.status === "saved" ? null : askFor(result, buildMemoryApprovalPrompt(input, { replaces: result.replaces, ended: result.ended, now }), "remember", given);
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
          ...(result.entry?.from ? { from: result.entry.from } : {}),
          ...(result.entry?.until ? { until: result.entry.until } : {}),
        },
      };
    }
    if (asked) return { remembered: false, ...asked };
    const { unchanged, entry, ended, previous, others } = result;
    const note = [noteOnTime(result), ...(ended ?? []).map((other) => noteOnEnded(other, entry)), unchanged ? null : noteOnMeals(result), noteOnRecipes(entry), previous && NOTE_ON_PREVIOUS, others && NOTE_ON_OTHERS].filter(Boolean).join(" ");
    return {
      remembered: true,
      ...(unchanged ? { unchanged: true } : {}),
      entry,
      ...(previous ? { previous } : {}),
      ...(others ? { others: others.map(brief) } : {}),
      ...(note ? { note } : {}),
    };
  }

  if (parsed.command === "forget") {
    if (parsed.dryRun) {
      return { dryRun: true, action: "forget", target: parsed.options.id };
    }
    const { forgotten, entry, countsAgain } = forgetMemoryEntry(memoryPath, parsed.options.id, { now });
    return {
      forgotten,
      entry: withoutSecrets(entry),
      ...(countsAgain ? { countsAgain: countsAgain.map(withoutSecrets), note: "What this had taken the place of counts again. Say so in the reply, and forget it too if they meant that." } : {}),
    };
  }

  if (parsed.command === "unprotect") {
    const { id, replyText, proposal } = parsed.jsonStdin ? await readJson(stdin, "unprotect") : parsed.options;
    const result = unprotectMemory(memoryPath, id, { replyText, proposal, questions, now });
    if (result.status !== "saved") return { unprotected: false, ...askFor(result, result.entry && buildMemoryApprovalPrompt(result.entry, { unprotect: true }), "unprotect", ["id"]) };
    return result.unchanged ? { unprotected: false, unchanged: true, entry: result.entry } : { unprotected: true, entry: result.entry };
  }

  throw new Error(`Unknown memory command: ${parsed.command}`);
}

/** What nobody asked to see of a sensitive memory stays out of an answer. */
function withoutSecrets(entry) {
  const { value, avoid, ...rest } = entry;
  return isOrdinary(entry) ? entry : rest;
}

/** Another memory as the writer needs it to tell whether it still holds. */
const brief = ({ id, category, key, value, updatedAt, from, until, pausedUntil }) => ({
  id,
  name: `${category}/${key}`,
  value,
  ...Object.fromEntries(Object.entries({ saved: savedOn({ updatedAt }), from, until, pausedUntil }).filter(([, day]) => day)),
});

const NOTHING_YET = "Nothing is stored yet.";
const CLASSIFY =
  "Run it again with \"sensitivity\": \"sensitive\" if it says or only hints at health, treatment, pregnancy, addiction, disability, money, feelings, character or another private matter, of the user or anyone else, and \"low\" if it is a plain preference or routine. When unsure, sensitive.";

const RELATED =
  "What is in \"related\" may be about the same thing, and what the user says now comes before what they said earlier. Run it again with \"replaces\": the ids of those that no longer hold beside this one, or \"replaces\": \"none\" if they all do. If this has a last day, they count again after it. If only a part of one changes, put the rest of it into this value too. If you can't tell whether one still holds, ask the user first.";

/** What the assistant still has to say about a memory: when it holds, what no dish may contain, how private it is, and what it takes the place of. */
function askTheWriter({ status, undated, unstarted, foodUnsaid, holdsUntil, related }, today) {
  return [
    NOTHING_YET,
    ...(undated
      ? [
          holdsUntil ? `What is saved under this name holds until ${holdsUntil}.` : "This sounds like something that holds only for a while.",
          `Run it again with "until": its last day as YYYY-MM-DD (today is ${longDay(today)}, ${today}), or "until": "none" if the user means it to last. If they didn't say until when, ask them.`,
        ]
      : []),
    ...(unstarted ? [`This sounds as if it starts later: run it again with "from", its first day as YYYY-MM-DD${undated ? "" : ` (today is ${longDay(today)}, ${today})`}, or "from": "none" if it holds already. What is saved now counts until that day.`] : []),
    ...(foodUnsaid ? [`Meal plans go by what a memory says to avoid, so run it again with "avoid" too. ${AVOID_HELP} If you can't tell what they mean, ask them.`] : []),
    ...(related ? [RELATED] : []),
    ...(status === "unclassified" ? [CLASSIFY] : []),
  ].join(" ");
}

/** What to tell the user about the time of what was just saved, and about the other entries with its name. */
function noteOnTime({ entry, beside = [] }) {
  const name = `${entry.category}/${entry.key}`;
  const lasting = beside.find((other) => !other.from && other.pausedUntil);
  const temporary = beside.find((other) => !other.from && !other.pausedUntil);
  const later = beside.find((other) => other.from);
  const nextOne = later && `${name} also has an entry that begins on ${longDay(later.from)} (id ${later.id}) and counts from then on. Forget it if this takes its place.`;
  if (entry.from) {
    return `It counts from ${longDay(entry.from)}${entry.until ? ` until ${longDay(entry.until)}` : ""}, and nothing uses it before that. Say so in the reply.${temporary ? ` What is saved as ${name} now counts until then.` : ""}`;
  }
  if (entry.until) {
    return [`It holds until ${longDay(entry.until)}, and nothing uses it after that. Say so in the reply.${lasting ? ` What was saved as ${name} before stays, and counts again afterwards.` : ""}`, nextOne].filter(Boolean).join(" ");
  }
  if (temporary) return `${name} also has an entry that holds until ${longDay(temporary.until)} (id ${temporary.id}), and until then that one counts. Forget it if this takes its place now.`;
  if (entry.pausedUntil) return `It doesn't count until ${longDay(entry.pausedUntil)} has passed: ${entry.pausedBy ?? "something else"} takes its place until then. If the user means it to count now, run this again with the id of that in "replaces".`;
  return nextOne ?? null;
}

/** What to say of a memory whose place the new one takes. */
function noteOnEnded(other, entry) {
  const name = `${other.category}/${other.key}`;
  if (entry.until) return `${entry.from ? "Then" : "Until then"} it takes the place of ${name}, which counts again afterwards.`;
  return `It takes the place of ${name}${entry.from ? " from that day on" : ""}, which nothing uses ${entry.from ? "then" : "any more"}; list --all still shows it.`;
}

const NOTE_ON_PREVIOUS = "What this name said before is in \"previous\". If that was about something else, save it again under a name of its own.";
const NOTE_ON_OTHERS = "\"others\" is what else is saved in this category. If one of them no longer holds after this, run this again with its id in \"replaces\".";

/** What to tell the user about meal plans, now that this is saved. The question before a sensitive one named its foods; nothing does after it. */
function noteOnMeals({ entry, freed }) {
  const again = freed ? `${entry.from ? `From ${longDay(entry.from)} meal plans` : entry.until ? `Until ${longDay(entry.until)} meal plans` : "Meal plans"} may have ${freed} in them again. Say so in the reply.` : null;
  return [noteOnAvoided(entry), again].filter(Boolean).join(" ") || null;
}

function noteOnAvoided(entry) {
  if (!(entry.avoid?.length > 0)) return null;
  const [effect, how] = isOrdinary(entry)
    ? [onMeals(entry.avoid).join(" "), "\"excludeIngredients\""]
    : ["Meal plans go by it from now on, and never say which food it is.", "{}, which picks its dishes again without writing the food into the plan"];
  return `${effect} Say so in the reply. A weekly plan that is already made keeps its dishes: offer to change one that is still open (revise with ${how}).`;
}

/** The language of recipes counts under one name only, so a wish for it that was saved as anything else would do nothing. */
function noteOnRecipes(entry) {
  if (isRecipeLanguage(entry) || !isAboutRecipeLanguage(`${entry.key.replaceAll("-", " ")}: ${entry.value}`)) return null;
  return "Meal plans take the language of their recipes only from food/recipe-language. If this says which language the user wants recipes in, save that there too.";
}

/** What meal plans make of the foods a memory names, for the user to read. */
function onMeals(avoid) {
  const foods = describeAvoid(avoid);
  return [...(foods ? [`Meal plans leave out dishes with: ${foods}.`] : []), ...(hasOther(avoid) ? ["Not all of it can be checked against recipes, and plans say so."] : [])];
}

const HOW_TO_READ = `Each counts from its "from" to its "until", and one with "pausedUntil" not before that day has passed. What the user says now comes before all of them. ${WHICH_COUNTS}`;

const HIDDEN = "Not shown. When the user asks in chat what is remembered, or about one of these, run the same command with --all. Never in a scheduled run.";
const HIDDEN_FOOD = "One of these may rule out a food. When you suggest food, say once that they should look at the ingredients, and never call it safe or suitable for them.";

/**
 * Sensitive entries stay out of a list nobody asked to include them in: a scheduled run reads the same list.
 * It says when one may be about food, though not which: whoever suggests a dinner can't call it safe then.
 */
function listForReader(entries, { all = false }) {
  const shown = all ? entries : entries.filter(isOrdinary);
  const hidden = entries.filter((entry) => !shown.includes(entry));
  const byCategory = {};
  for (const { category } of hidden) byCategory[category] = (byCategory[category] ?? 0) + 1;
  return {
    entries: shown,
    ...(shown.length > 1 ? { note: HOW_TO_READ } : {}),
    ...(hidden.length > 0 ? { sensitiveHidden: { byCategory, note: HIDDEN, ...(foodLimits(hidden).note ? { food: HIDDEN_FOOD } : {}) } } : {}),
  };
}

const KINDS = { health: " (health)", money: " (private finances)", account: " (account or identity number)", feelings: " (feelings)" };
const QUESTIONS = {
  remember: ({ replaces }, kind) => (replaces === undefined ? `Remember this as a sensitive memory${kind}?` : `Change this, and keep it as a sensitive memory${kind}?`),
  unprotect: () => "Treat this as an ordinary memory from now on?",
};

/** What to show the user, and what to run after their yes: the same again, whose fields are in `given`. */
function askFor(result, prompt, command, given) {
  if (result.status === "not_approved") {
    return {
      status: "not_approved",
      text: "Nothing was changed.",
      guidance: "The reply isn't a plain yes to what was shown. Leave it as it is, or ask once if the reply was unclear. Store it nowhere else.",
    };
  }
  const { target, stores, from, until, avoid, takesPlaceOf = [], replaces, replacesUntil, replacesAvoid } = prompt;
  const foodsNow = describeAvoid(replacesAvoid);
  const dates = [...(from ? [`from ${longDay(from)}`] : []), ...(until ? [`until ${longDay(until)}`] : [])].join(" ");
  return {
    status: "approval_required",
    approvalPrompt: prompt,
    text: [
      QUESTIONS[command](prompt, KINDS[result.reason] ?? ""),
      `${target}: ${stores}${dates ? ` (${dates})` : ""}`,
      ...(replaces === undefined ? [] : [`Now: ${replaces}${replacesUntil ? ` (until ${longDay(replacesUntil)})` : ""}${foodsNow ? ` (meal plans leave out dishes with: ${foodsNow})` : ""}`]),
      ...takesPlaceOf.map((other) => `${until ? "Until it is over, it takes the place of" : "It takes the place of"} ${other.target}: ${other.value}${other.avoid ? ` (meal plans leave out dishes with: ${describeAvoid(other.avoid)})` : ""}`),
      command === "remember" ? "Lists and routines leave it out." : "Lists, routines and plans will then show and use it like any other preference.",
      ...(command === "remember" ? onMeals(avoid) : []),
      ...(replacesAvoid && !avoid ? ["Meal plans then leave nothing out because of it."] : []),
    ].join("\n"),
    proposal: result.proposal,
    guidance: `${YES_PROBLEMS[result.problem] ?? ""}${NOTHING_YET} Show the user the text, in their language, and wait. After a plain yes or no, run npm run --silent memory -- ${command} --json-stdin with the same ${[given.slice(0, -1).join(", "), given.at(-1)].filter(Boolean).join(" and ")}, their exact reply as "replyText" and "proposal": "${result.proposal}". Store it nowhere else.`,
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
