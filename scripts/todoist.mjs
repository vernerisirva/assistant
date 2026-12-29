#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTodoistClient } from "./lib/todoist.mjs";
import {
  buildTodoistCreatePlan,
  buildTodoistUpdatePlan,
  formatTodoistTaskPlan,
  normalizeTaskFieldKeys,
} from "./lib/todoist-create.mjs";
import { detectTodoistNoop } from "./lib/todoist-noop.mjs";
import {
  resolveTodoistProject,
  resolveTodoistSection,
  targetStatuses,
} from "./lib/todoist-targets.mjs";
import {
  describeDuplicateOutcome,
  duplicateStatuses,
  findTodoistDuplicates,
} from "./lib/todoist-duplicates.mjs";
import {
  buildExactTodoistUpdatePlan,
  resolveExactTodoistTask,
} from "./lib/todoist-exact-update.mjs";
import { ALWAYS_ASK, changeTodoistTask } from "./lib/todoist-change.mjs";
import { assertOption, commandNamed, FILTER_HELP, helpAskedFor, todoistHelp } from "./lib/todoist-help.mjs";
import { listProjects, listTasks, printList } from "./lib/todoist-list.mjs";
import { withOutcome } from "./lib/approval-log.mjs";
import { liveQuestions } from "./lib/open-questions.mjs";
import { answerToSecondTry, changeKey } from "./lib/todoist-second-try.mjs";
import { YES_PROBLEMS } from "./lib/shown-proposal.mjs";
import { hasTransportEscapes, normalizeLineEndings } from "./lib/todoist-format.mjs";
import { getTasksWithOwner } from "./lib/todoist-own.mjs";
import { mergedEnv } from "./lib/env.mjs";
import { projectPath } from "./lib/config.mjs";
import { reportCliError } from "./lib/redact.mjs";
import { readJsonFromStdin, readTextFromStdin } from "./lib/stdin.mjs";
import { DEFAULT_ROUTINE_SKIP_TIMEZONE, localDateInTimeZone } from "./lib/routine-skips.mjs";
import { addDays } from "./lib/weekly-plan-dates.mjs";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");

const CHANGES = new Set(["add", "update", "exact-update", "close", "reopen", "delete"]);
/** Todoist answers for at most 3 months at a time. */
const COMPLETED_MAX_WEEKS = 12;
/** The commands that are one exact action. */
const ACTIONS = Object.freeze({ close: "complete", reopen: "reopen", delete: "delete" });
const PLACE_FIELDS = Object.freeze({ projectId: "project_id", sectionId: "section_id", parentId: "parent_id" });

export function parseTodoistArgs(argv) {
  const help = helpAskedFor(argv);
  if (help) return help;
  const [name, ...rest] = argv;
  const command = commandNamed(name);
  const options = {};
  let taskJson = null;
  let taskJsonStdin = false;
  let detailStdin = false;
  let matchContentStdin = false;
  let approvalJsonStdin = false;
  let stillMissing = false;
  let dryRun = false;
  let text = false;
  /**
   * A shell argument holding a literal `\n` is ambiguous: it is either multiline
   * text that lost its line breaks in quoting, or a backslash the user wrote,
   * as in `C:\notes`. Guessing would silently rewrite one of the two, so the
   * command stops and points at the structured interface that cannot be
   * ambiguous. Todoist therefore never receives a literal `\n` meant as a break,
   * and never loses a backslash meant literally.
   */
  const fromShellArgument = (flag, value) => {
    if (hasTransportEscapes(value)) {
      throw new Error(
        `${flag} contains a literal \\n. Pass multiline text as JSON on stdin instead: ` +
          "npm run todoist -- add --task-json-stdin <<'JSON' ... JSON",
      );
    }
    return normalizeLineEndings(value);
  };

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    assertOption(command, arg);
    if (arg === "--json") continue;
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--text") {
      text = true;
      continue;
    }
    if (arg === "--task-json-stdin") {
      taskJsonStdin = true;
      continue;
    }
    if (arg === "--detail-stdin") {
      detailStdin = true;
      continue;
    }
    if (arg === "--match-content-stdin") {
      matchContentStdin = true;
      continue;
    }
    if (arg === "--approval-json-stdin") {
      approvalJsonStdin = true;
      continue;
    }
    if (arg === "--still-missing") {
      stillMissing = true;
      continue;
    }

    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${arg} requires a value.`);
    }
    index += 1;

    switch (arg) {
      case "--task-json":
        taskJson = parseTaskJson(value);
        break;
      case "--filter":
        options.filter = value;
        break;
      case "--content":
        options.content = fromShellArgument("--content", value);
        break;
      case "--description":
        options.description = fromShellArgument("--description", value);
        break;
      case "--due":
        options.dueString = value;
        break;
      case "--due-lang":
        options.dueLang = value;
        break;
      case "--priority":
        options.priority = Number(value);
        break;
      case "--project":
        options.projectName = value;
        break;
      case "--section":
        options.sectionName = value;
        break;
      case "--project-id":
        options.projectId = value;
        break;
      case "--section-id":
        options.sectionId = value;
        break;
      case "--task-id":
        options.taskId = value;
        break;
      case "--match-content":
        options.matchContent = value;
        break;
      case "--action":
        options.action = value;
        break;
      case "--since":
      case "--until":
        options[arg.slice(2)] = value;
        break;
      case "--detail":
        options.detail = fromShellArgument("--detail", value);
        break;
      case "--replacement-description":
        options.replacementDescription = fromShellArgument("--replacement-description", value);
        break;
      case "--label":
        options.labels = [...(options.labels ?? []), value];
        break;
    }
  }

  if (taskJson && taskJsonStdin) {
    throw new Error("Use either --task-json or --task-json-stdin, not both.");
  }

  const parsed = { command, options: mergeTaskJson(taskJson, options), dryRun };

  // A name and a raw id for the same destination contradict each other. Letting
  // one quietly win would preview and create somewhere the caller never
  // unambiguously asked for. Scoping a named section with --project-id is not a
  // conflict and stays supported.
  if (parsed.options.projectName !== undefined && parsed.options.projectId !== undefined) {
    throw new Error("Use either --project or --project-id, not both.");
  }
  if (parsed.options.sectionName !== undefined && parsed.options.sectionId !== undefined) {
    throw new Error("Use either --section or --section-id, not both.");
  }
  if (text) parsed.text = true;
  if (taskJsonStdin) parsed.taskJsonStdin = true;
  if (detailStdin) parsed.detailStdin = true;
  if (matchContentStdin) parsed.matchContentStdin = true;
  if (approvalJsonStdin) parsed.approvalJsonStdin = true;
  if (stillMissing) parsed.stillMissing = true;

  if (approvalJsonStdin && (matchContentStdin || detailStdin || taskJsonStdin)) {
    throw new Error("Only one of --approval-json-stdin, --match-content-stdin, --detail-stdin and --task-json-stdin can read stdin. The text can go in the approval's JSON.");
  }
  if (detailStdin && options.detail !== undefined) {
    throw new Error("Use either --detail or --detail-stdin, not both.");
  }
  if (matchContentStdin && options.matchContent !== undefined) {
    throw new Error("Use either --match-content or --match-content-stdin, not both.");
  }
  if (matchContentStdin && (detailStdin || taskJsonStdin)) {
    throw new Error("Only one of --match-content-stdin, --detail-stdin and --task-json-stdin can read stdin. Find the task by title first, then use --task-id.");
  }

  if (["close", "reopen", "delete"].includes(command) && !parsed.options.taskId) {
    throw new Error("--task-id is required.");
  }

  if (["update", "exact-update"].includes(command) && !parsed.options.taskId && !parsed.options.matchContent && !matchContentStdin) {
    throw new Error("--task-id or --match-content is required.");
  }

  if (command === "completed" && !parsed.options.since) throw new Error("completed requires --since YYYY-MM-DD, the first day.");

  if (command === "exact-update") {
    if (!parsed.options.action) {
      throw new Error("--action is required.");
    }
  }

  return parsed;
}

export const runTodoistCli = (argv, options = {}) => withOutcome(options.questions, () => runCommand(argv, options));

async function runCommand(argv, {
  env = mergedEnv(projectPath(projectRoot, ".env")),
  client,
  stdin = process.stdin,
  now,
  questions,
} = {}) {
  const parsed = parseTodoistArgs(argv);
  if (parsed.command === "help") return todoistHelp(parsed.about);

  if (parsed.taskJsonStdin) {
    parsed.options = mergeTaskJson(normalizeTaskFieldKeys(await readJsonFromStdin(stdin, "--task-json-stdin")), parsed.options);
  }

  if (parsed.approvalJsonStdin) {
    const { reply, fields } = readReply(await readJsonFromStdin(stdin, "--approval-json-stdin"), parsed.command);
    parsed.options = { ...fields, ...parsed.options };
    parsed.reply = reply;
  }

  if (parsed.detailStdin) {
    parsed.options = { ...parsed.options, detail: await readTextFromStdin(stdin, "--detail-stdin", "the text to add") };
  }

  if (parsed.matchContentStdin) {
    parsed.options = { ...parsed.options, matchContent: await readTextFromStdin(stdin, "--match-content-stdin", "the task's title") };
  }

  if (parsed.dryRun && parsed.command === "add") return dryRunAdd(parsed, { client, env, now });

  if (parsed.dryRun && CHANGES.has(parsed.command) && parsed.command !== "exact-update" && parsed.options.taskId) {
    return previewChange(parsed, { client, env, now });
  }

  const todoist = client ?? createTodoistClient({ token: env.TODOIST_API_TOKEN });
  if (CHANGES.has(parsed.command)) {
    const done = doneBefore(questions, { parsed, now });
    if (done.length > 0 && !parsed.stillMissing) return answerToSecondTry(todoist, done);
  }
  switch (parsed.command) {
    case "projects":
      return listProjects(await todoist.getProjects());
    case "tasks":
      return openTasks(todoist, parsed.options);
    case "completed":
      return completedTasks(todoist, parsed.options, { env, now });
    case "add": {
      const resolution = await resolveNamedTarget(todoist, parsed.options);
      if (resolution.status !== targetStatuses.resolved) {
        return targetClarification(
          buildTodoistCreatePlan(taskInput(parsed.options)),
          resolution,
          false,
        );
      }

      const fields = { ...taskInput(parsed.options), ...resolution.target };
      const plan = buildTodoistCreatePlan(fields);
      const duplicateCheck = await checkForDuplicates(todoist, plan, { env, now });

      if (duplicateCheck.status !== duplicateStatuses.none) {
        return blockedByDuplicates(plan, duplicateCheck, false);
      }

      return { ...(await carryOut(todoist, parsed, plan, { fields, now, questions })), duplicateCheck };
    }
    case "update":
    case "exact-update":
    case "close":
    case "reopen":
    case "delete":
      return changeTask(todoist, parsed, { now, questions });
  }
}

const timeZoneOf = (env) => env.ASSISTANT_TIMEZONE?.trim() || DEFAULT_ROUTINE_SKIP_TIMEZONE;

/**
 * The open tasks asked for, and whose they are. Todoist takes either a filter or a place and a label, so whichever it
 * wasn't asked for is looked at here.
 */
async function openTasks(todoist, options) {
  let projects;
  const reader = {
    getTasks: async (query) => (options.taskId ? [await todoist.getTask(options.taskId)] : todoist.getTasks(query)),
    getProjects: () => (projects ??= todoist.getProjects()),
    getSections: (query) => todoist.getSections(query),
    getUser: () => todoist.getUser(),
  };
  const place = await resolveNamedTarget(reader, options);
  if (place.status !== targetStatuses.resolved) return { status: "clarification_needed", reason: place.reason, matches: place.matches };

  const { filter, labels = [], projectId, sectionId } = { ...options, ...place.target };
  const query = Object.entries({ filter, projectId, sectionId, label: labels[0] }).filter(([, value]) => value !== undefined);
  const tasks = await getTasksWithOwner(reader, Object.fromEntries(query)).catch((error) => {
    if (filter && / failed: 400\b/.test(error.message)) error.message += `\n${FILTER_HELP}`;
    throw error;
  });
  if (!Array.isArray(tasks)) throw new Error("Todoist didn't return a list of tasks, so it isn't known what is on it.");
  const isIn = (id, place) => place === undefined || String(id) === String(place);
  const asked = tasks.filter((task) => isIn(task.project_id, projectId) && isIn(task.section_id, sectionId) && labels.every((label) => task.labels?.includes(label)));
  return listTasks(asked, await (projects ?? []), { isWhole: Boolean(options.taskId) });
}

/** What was completed from the start of one day to the end of another, on the user's days rather than UTC's. Read-only. */
async function completedTasks(todoist, { since, until }, { env, now }) {
  const timeZone = timeZoneOf(env);
  const last = until ?? localDateInTimeZone(now, timeZone);
  if (addDays(since, 0) > addDays(last, 0)) throw new Error(`--since comes after --until: ${since}, ${last}.`);
  if (last >= addDays(since, COMPLETED_MAX_WEEKS * 7)) throw new Error(`Completed tasks can be listed for at most ${COMPLETED_MAX_WEEKS} weeks at a time.`);
  // A day more on each side covers every time zone; the days themselves are compared here.
  const tasks = await todoist.getCompletedTasks({ since: `${addDays(since, -1)}T00:00:00Z`, until: `${addDays(last, 2)}T00:00:00Z` });
  const localTime = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
  return {
    since,
    until: last,
    tasks: tasks
      .map((task) => ({ id: task.id, content: task.content, completed: localTime.format(new Date(task.completed_at)), projectId: task.project_id }))
      .filter(({ completed }) => completed.slice(0, 10) >= since && completed.slice(0, 10) <= last)
      .sort((a, b) => (a.completed < b.completed ? -1 : a.completed > b.completed ? 1 : 0)),
    note:
      "A repeating task is in this list only when it was completed for good, not for each time it was done, so never say that one wasn't done because it is missing here. " +
      "In a shared project, someone else may have completed it.",
  };
}

async function dryRunAdd(parsed, { client, env, now }) {
  const reader = client ?? tryCreateClient(env);
  let target = {};

  // Names are resolved before the plan is built, so the preview shows the
  // destination the real create would use.
  if (parsed.options.projectName !== undefined || parsed.options.sectionName !== undefined) {
    // A blank name needs no lookup to answer, so it is answered before the
    // access check rather than being blamed on a missing token.
    const blank = blankNamedTarget(parsed.options);
    if (blank) {
      return targetClarification(
        buildTodoistCreatePlan(taskInput(parsed.options)),
        { reason: blank, matches: [] },
        true,
      );
    }

    // Without Todoist access there is nothing to resolve the name against.
    // Dropping it and previewing the task anyway would show it going to the
    // Inbox, which is a destination the user did not ask for and the real
    // create would never pick. A named destination is asked about, never
    // quietly discarded.
    if (!reader) {
      return targetClarification(
        buildTodoistCreatePlan(taskInput(parsed.options)),
        {
          reason:
            `${namedTargetLabel(parsed.options)} cannot be resolved without Todoist access. ` +
            "Set TODOIST_API_TOKEN, or give the destination as --project-id or --section-id.",
          matches: [],
        },
        true,
      );
    }

    const resolution = await resolveNamedTarget(reader, parsed.options);
    if (resolution.status !== targetStatuses.resolved) {
      return targetClarification(
        buildTodoistCreatePlan(taskInput(parsed.options)),
        resolution,
        true,
      );
    }
    target = resolution.target;
  }

  const fields = { ...taskInput(parsed.options), ...target };
  const plan = buildTodoistCreatePlan(fields);

  if (!reader) {
    return {
      ...plan,
      dryRun: true,
      duplicateCheck: { status: duplicateStatuses.unchecked, matches: [] },
      confirmation: `Dry run only. No Todoist task was created for "${plan.payload.content}". Duplicate check not performed in dry-run mode.`,
    };
  }

  const duplicateCheck = await checkForDuplicates(reader, plan, { env, now });
  if (duplicateCheck.status !== duplicateStatuses.none) {
    return blockedByDuplicates(plan, duplicateCheck, true);
  }

  const result = await carryOut(reader, parsed, plan, { fields, now });
  if (result.mode !== "execute_then_confirm") return { ...result, duplicateCheck };

  return {
    ...plan,
    dryRun: true,
    duplicateCheck,
    confirmation: `Dry run only. No Todoist task was created for "${plan.payload.content}". No matching open task was found.`,
  };
}

/**
 * Reads open tasks before any create. A failed read is reported as a failure,
 * never as an absence of duplicates, so uncertainty can never become a silent
 * second copy of a task.
 */
async function checkForDuplicates(client, plan, { env, now = new Date() }) {
  try {
    const tasks = await client.getTasks({});
    return findTodoistDuplicates(plan.payload, tasks, { now, timeZone: timeZoneOf(env) });
  } catch (error) {
    // Covers a failed request and a response that is not a task list. Either
    // way the check produced no evidence, so it is reported as a failure and
    // never as an absence of duplicates.
    return {
      status: duplicateStatuses.readFailed,
      matches: [],
      error: error?.message ?? String(error),
    };
  }
}

/** No task is created, and nothing existing is touched. */
function blockedByDuplicates(plan, duplicateCheck, dryRun) {
  return {
    ...plan,
    dryRun,
    mode: "clarify",
    command: "add",
    task: null,
    duplicateCheck,
    matches: duplicateCheck.matches,
    reason: duplicateCheck.status === duplicateStatuses.readFailed
      ? `Could not check for existing Todoist tasks, so nothing was created: ${duplicateCheck.error}`
      : describeDuplicateOutcome(duplicateCheck),
    confirmation: null,
  };
}

function tryCreateClient(env) {
  try {
    return createTodoistClient({ token: env?.TODOIST_API_TOKEN });
  } catch {
    return null;
  }
}

function taskInput(options) {
  const {
    taskId: _taskId,
    filter: _filter,
    matchContent: _matchContent,
    action: _action,
    detail: _detail,
    replacementDescription: _replacementDescription,
    projectName: _projectName,
    sectionName: _sectionName,
    ...input
  } = options;

  return input;
}

/**
 * Turns a named project or section into ids before anything is created, so the
 * creation plan and the API layer keep dealing in ids only. A name that matches
 * nothing or several things stops here and asks; it is never resolved to the
 * Inbox or to a same-named section in another project.
 */
async function resolveNamedTarget(client, options) {
  // Supplied-but-empty is a destination the user asked for and left blank, not
  // an absent one. Treating it as absent would send the task to the Inbox.
  const wantsProject = options.projectName !== undefined;
  const wantsSection = options.sectionName !== undefined;
  if (!wantsProject && !wantsSection) return { status: targetStatuses.resolved, target: {} };

  const target = {};

  if (wantsProject) {
    const projects = await client.getProjects();
    const resolved = resolveTodoistProject(options.projectName, projects);
    if (resolved.status !== targetStatuses.resolved) return { ...resolved, target: null };
    target.projectId = resolved.projectId;
  }

  if (wantsSection) {
    const projectId = target.projectId ?? options.projectId;
    const sections = await client.getSections(projectId ? { projectId } : {});
    let resolved = resolveTodoistSection(options.sectionName, sections, { projectId });

    // "Say which project it is in" cannot be answered from raw ids, so the
    // project names are read only when that question is the one being asked.
    if (resolved.status !== targetStatuses.resolved && !projectId && resolved.matches.length > 0) {
      resolved = resolveTodoistSection(options.sectionName, sections, {
        projectId,
        projectsById: await projectNamesById(client),
      });
    }

    if (resolved.status !== targetStatuses.resolved) return { ...resolved, target: null };
    target.sectionId = resolved.sectionId;
    if (!target.projectId && !options.projectId) target.projectId = resolved.projectId;
  }

  return { status: targetStatuses.resolved, target };
}

async function projectNamesById(client) {
  const projects = await client.getProjects();
  if (!Array.isArray(projects)) return {};

  return Object.fromEntries(
    projects
      .filter((project) => project && typeof project === "object")
      .map((project) => [project.id, project.name ?? null]),
  );
}

/** Matches the wording resolveTodoistProject/Section use for the same case. */
function blankNamedTarget({ projectName, sectionName } = {}) {
  if (projectName !== undefined && !String(projectName).trim()) return "A project name is required.";
  if (sectionName !== undefined && !String(sectionName).trim()) return "A section name is required.";
  return null;
}

/** Names the destination the user asked for, so a refusal says which one. */
function namedTargetLabel({ projectName, sectionName } = {}) {
  const parts = [];
  if (projectName) parts.push(`project "${String(projectName).trim()}"`);
  if (sectionName) parts.push(`section "${String(sectionName).trim()}"`);
  return `The named ${parts.join(" and ")}`;
}

function targetClarification(plan, resolution, dryRun) {
  return {
    ...plan,
    dryRun,
    mode: "clarify",
    command: "add",
    task: null,
    matches: resolution.matches,
    reason: resolution.reason,
    confirmation: null,
  };
}

function parseTaskJson(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error(`--task-json must be valid JSON: ${error.message}`);
  }

  return normalizeTaskFieldKeys(parsed);
}

/** The user's reply to a question from `carryOut`, with the text the change is about, so that is never retyped into the shell. */
function readReply(json, command) {
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("--approval-json-stdin must be a JSON object.");
  const { replyText, proposal, ...rest } = json;
  if (typeof replyText !== "string" || !replyText.trim()) {
    throw new Error('--approval-json-stdin needs "replyText", the user\'s exact reply, and "proposal", the id of what they were shown.');
  }
  if (command === "add" || command === "update") return { reply: { replyText, proposal }, fields: normalizeTaskFieldKeys(rest) };
  const allowed = command === "exact-update" ? ["detail", "replacementDescription"] : [];
  const other = Object.keys(rest).filter((field) => !allowed.includes(field));
  if (other.length > 0) throw new Error(`${command} takes no ${other.join(", ")} in --approval-json-stdin.`);
  return { reply: { replyText, proposal }, fields: rest };
}

function mergeTaskJson(taskJson, options) {
  if (!taskJson) return options;
  return { ...taskJson, ...options };
}

/**
 * The one task a command is for, by its id or its title. A title is compared
 * here with every open task: sent to Todoist as a filter it is refused, because
 * the filter language is not a text search.
 */
async function resolveExactTarget(client, { taskId, matchContent }) {
  const tasks = taskId ? [await client.getTask(taskId)] : await client.getTasks({});
  if (!Array.isArray(tasks)) throw new Error("Todoist returned an unreadable task list, so nothing was changed.");
  return resolveExactTodoistTask(tasks, { taskId, content: matchContent });
}

/**
 * One change to one existing task. One of the user's own goes straight through;
 * for the rest see lib/todoist-change.mjs.
 */
async function changeTask(client, parsed, { now, questions }) {
  const found = await resolveExactTarget(client, parsed.options);
  if (found.status !== "exact") return found;
  const plan = planChange(parsed, found.task);
  if (!plan.command) return { dryRun: parsed.dryRun, ...plan };
  const { detail, replacementDescription } = parsed.options;
  const fields = parsed.command === "update" ? withoutPlace(taskInput(parsed.options)) : { detail, replacementDescription };
  return carryOut(client, parsed, plan, { task: found.task, fields, now, questions });
}

function planChange(parsed, task) {
  if (parsed.command === "update") return planUpdate(task, parsed.options);
  const { action, detail, replacementDescription } = parsed.options;
  return buildExactTodoistUpdatePlan(task, { action: ACTIONS[parsed.command] ?? action, detail, replacementDescription });
}

/** Todoist's update has no field for a place, so a move sent along would be confirmed without having happened. */
function planUpdate(task, options) {
  const input = taskInput(options);
  const given = Object.keys(PLACE_FIELDS).filter((field) => input[field] !== undefined);
  const elsewhere = given.some((field) => String(input[field] ?? "") !== String(task[PLACE_FIELDS[field]] ?? ""));
  if (elsewhere || options.projectName !== undefined || options.sectionName !== undefined) {
    return {
      mode: "clarify",
      command: null,
      taskId: task.id,
      payload: null,
      confirmation: null,
      reason: "A task can't be moved to another project, section or parent task here, so nothing was changed. The user can move it in Todoist. Any other change works without naming a place.",
    };
  }

  const rest = withoutPlace(input);
  const plan = given.length > 0 && Object.keys(rest).length === 0 ? { taskId: task.id, descriptionLines: [] } : buildTodoistUpdatePlan(task.id, rest);
  if (plan.payload && !detectTodoistNoop(plan.payload, task).noop) return plan;
  return { ...plan, mode: "no_change_needed", command: null, payload: null, task: null, confirmation: "No Todoist change was needed." };
}

function withoutPlace(input) {
  return Object.fromEntries(Object.entries(input).filter(([field]) => !(field in PLACE_FIELDS)));
}

/** What an earlier try at the same message has done, for a command that changes something (todoist-second-try.mjs). */
const doneBefore = (questions, { parsed, now }) => (parsed.dryRun ? [] : (questions?.doneBefore?.({ now }) ?? []));

/** Makes the planned change, or returns what to ask the user first and how to pass on their answer. */
async function carryOut(client, parsed, plan, { task, fields, now, questions }) {
  const { command, payload } = plan;
  const key = changeKey({ command, task, payload });
  const done = doneBefore(questions, { parsed, now });
  if (done.some((entry) => entry.key === key)) return answerToSecondTry(client, done);
  const result = await changeTodoistTask(client, { command, task, payload }, { reply: parsed.reply, dryRun: parsed.dryRun, now, questions });
  const nothing = { dryRun: parsed.dryRun, command: null, taskId: task?.id ?? null, payload: null, confirmation: null };
  switch (result.status) {
    case "unneeded":
      return { ...nothing, mode: "no_change_needed", confirmation: result.reason };
    case "refused":
      return { ...nothing, mode: "not_approved", reason: "The reply isn't a plain yes to what was shown, so nothing was changed. Leave it as it is, or ask once if the reply was unclear." };
    case "ask":
      return { ...nothing, mode: "approval_required", text: result.text, proposal: result.proposal, guidance: howToAnswer(parsed, result, { task, fields }) };
    case "allowed":
      return { ...plan, mode: "execute_then_confirm", dryRun: true, confirmation: `Dry run only. Todoist task ${task?.id} was not changed.` };
    default:
      questions?.did?.({ key, does: command, id: task?.id ?? result.response?.id, now });
      return { dryRun: false, ...plan, mode: "execute_then_confirm", ...(["add", "update"].includes(parsed.command) ? { task: result.response } : {}) };
  }
}

function howToAnswer(parsed, { proposal, problem }, { task, fields }) {
  const target = task ? ` --task-id ${task.id}` : "";
  const action = parsed.command === "exact-update" ? ` --action ${parsed.options.action}` : "";
  return [
    `${YES_PROBLEMS[problem] ?? ""}Nothing was changed. Show the user the text, in their language, and wait. After a plain yes or no to it, run this with their exact reply:`,
    `npm run --silent todoist -- ${parsed.command}${target}${action} --approval-json-stdin <<'JSON'`,
    JSON.stringify({ replyText: "THEIR EXACT REPLY", proposal, ...fields }),
    "JSON",
  ].join("\n");
}

/** A dry run by id. Without Todoist it still shows what would be sent, but not whose task it is, and says so. */
async function previewChange(parsed, { client, env, now }) {
  try {
    return await changeTask(client ?? createTodoistClient({ token: env.TODOIST_API_TOKEN }), parsed, { now });
  } catch (error) {
    const plan = planChange(parsed, { id: parsed.options.taskId });
    if (!plan.command) return { dryRun: true, ...plan };
    const missing = ALWAYS_ASK.has(plan.command) ? "It needs the user's yes, and Todoist couldn't be read to show them the task." : "Todoist couldn't be read, so this doesn't show whether it needs the user's yes.";
    return { ...plan, dryRun: true, unread: error.message, confirmation: `Dry run only. Todoist task ${plan.taskId} was not changed. ${missing}` };
  }
}

/** A list with one entry per line, a task as text when that was asked for, and anything else as JSON. */
export function printResult(result, { text = false } = {}) {
  if (text && result?.descriptionLines !== undefined) return formatTodoistTaskPlan(result, { dryRun: Boolean(result.dryRun) });
  return printList(result) ?? JSON.stringify(result, null, 2);
}

if (process.argv[1] && currentFile === resolve(process.argv[1])) {
  try {
    const { text } = parseTodoistArgs(process.argv.slice(2));
    console.log(printResult(await runTodoistCli(process.argv.slice(2), { questions: liveQuestions({ root: projectRoot }) }), { text }));
  } catch (error) {
    reportCliError(error);
    process.exit(1);
  }
}
