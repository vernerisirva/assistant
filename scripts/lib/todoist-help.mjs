/**
 * What the Todoist helper can do: its commands, what each takes, and the help that says so.
 *
 * An option a command doesn't take is refused. Left out silently, `tasks --project Work` gave every task there is.
 */
/** What a filter can be, for the help and for a filter Todoist refused. */
const FILTERS = "'today | overdue', '7 days', '23 Dec', 'due before: 1 Jan', '#Project', '@label', 'search: words'";
export const FILTER_HELP = `A filter is written in Todoist's own language, for example ${FILTERS}.`;

const FIELDS = ["--content", "--description", "--due", "--due-lang", "--priority", "--label", "--project", "--project-id", "--section", "--section-id", "--task-json", "--task-json-stdin"];
const ANSWER = "--approval-json-stdin";
/** Only the answer to a second try names it (todoist-second-try.mjs), so the help doesn't. */
const STILL_MISSING = "--still-missing";
/** Harmless with every command. The output is JSON with or without `--json`. */
const ANYWHERE = ["--dry-run", "--text", "--json"];

const COMMANDS = {
  projects: { options: [], usage: "Every project with its name and id, and `shared` when it isn't only the user's." },
  tasks: {
    options: ["--filter", "--project", "--project-id", "--section", "--section-id", "--label", "--task-id"],
    usage:
      `The open tasks, the ones due first. --filter takes Todoist's own language: ${FILTERS}. ` +
      "--project, --section (names), --project-id, --section-id and --label narrow it down, with a filter too. --task-id gives one task whole. " +
      "Prints { count, note, tasks: [{ id, content, due: { date, string, is_recurring }, deadline, duration, priority, labels, project, project_id, section_id, parent_id, notTheirs, description }] }. " +
      "What a task doesn't have is left out, `note` says what the list leaves out, and `notTheirs` why a task isn't the user's to do. `list` is the same command.",
  },
  completed: { options: ["--since", "--until"], usage: "What was completed from --since to --until, or to today without it. Both are YYYY-MM-DD, at most 12 weeks apart." },
  add: {
    options: [...FIELDS, ANSWER, STILL_MISSING],
    usage:
      "One new task: --content (the title), --description, --due ('tomorrow', 'friday 15:00', 'every monday'), --due-lang, --priority (4 is the most urgent, 1 is none), --label (once for each), --project or --section (names), --project-id or --section-id. " +
      "Text with quotes or line breaks goes as JSON through --task-json-stdin (or --task-json): content, description, dueString, dueLang, priority, labels, projectId, sectionId, parentId, deadlineDate. " +
      "A task that is on the list already isn't created again.",
  },
  update: {
    options: ["--task-id", "--match-content", "--match-content-stdin", ...FIELDS, ANSWER, STILL_MISSING],
    usage:
      "Changes what is given of one task, found by --task-id or by its exact title with --match-content or --match-content-stdin: --content, --description, --due, --due-lang, --priority, --label, or the same JSON as for add with --task-json-stdin (or --task-json). " +
      "A task can't be moved here: a place (--project, --project-id, --section, --section-id) is answered with that.",
  },
  "exact-update": {
    options: ["--task-id", "--match-content", "--match-content-stdin", "--action", "--detail", "--detail-stdin", "--replacement-description", ANSWER, STILL_MISSING],
    usage:
      "One exact change to one task, found by --task-id or by its exact title with --match-content or --match-content-stdin. --action is complete, reopen, delete, format-description, " +
      "append-detail or comment (the text in --detail or --detail-stdin), or wording-description (the new text in --replacement-description).",
  },
  close: { options: ["--task-id", ANSWER, STILL_MISSING], usage: "Completes one task. --task-id is required; by its title, exact-update does it." },
  reopen: { options: ["--task-id", ANSWER, STILL_MISSING], usage: "Opens a completed task again. --task-id is required." },
  delete: { options: ["--task-id", ANSWER, STILL_MISSING], usage: "Deletes one task for good. --task-id is required; by its title, exact-update does it." },
};
const ALIASES = { list: "tasks" };

const EXAMPLES = [
  "projects",
  "tasks --filter 'today | overdue'",
  "tasks --project 'Work'",
  "completed --since 2026-12-21 --until 2026-12-23",
  "add --content 'Buy oats' --due tomorrow",
  "add --content 'Ask about pricing' --project 'Work' --section 'Interviews' --dry-run",
  "add --task-json-stdin <<'JSON'\n{\"content\":\"Review AI research updates\",\"description\":\"Goal:\\nFind 1-3 updates.\",\"dueString\":\"friday\"}\nJSON",
  "update --task-id TASK_ID --due friday",
  "exact-update --match-content-stdin --action complete --dry-run <<'TITLE'\nExact task title\nTITLE",
  "exact-update --match-content-stdin --action delete <<'TITLE'\nExact task title\nTITLE",
  "exact-update --task-id TASK_ID --action append-detail --detail-stdin <<'TEXT'\nBring the blue folder.\nTEXT",
  "close --task-id TASK_ID",
  "reopen --task-id TASK_ID",
  "delete --task-id TASK_ID",
].map((example) => `npm run --silent todoist -- ${example}`);

/** The command that is meant, or an error that says which there are. */
export function commandNamed(name) {
  const command = ALIASES[name] ?? name;
  if (command === "help" || Object.hasOwn(COMMANDS, command)) return command;
  throw new Error(`Unknown Todoist command: ${name}. Commands: ${Object.keys(COMMANDS).join(", ")}. \`npm run --silent todoist -- help\` says what each takes.`);
}

/** Refuses an option the command doesn't take, and says what it does take. */
export function assertOption(command, option) {
  const { options, usage } = COMMANDS[command];
  if (options.includes(option) || ANYWHERE.includes(option)) return;
  const isKnown = Object.values(COMMANDS).some((other) => other.options.includes(option));
  throw new Error(`${isKnown ? `${command} takes no ${option}` : `Unknown Todoist option: ${option}`}. ${command}: ${usage}`);
}

/** The help, about one command when `argv` names one: `help add`, `add --help`. `null` when it isn't asked for. */
export function helpAskedFor(argv) {
  const [first = "help", second] = argv;
  if (first !== "help" && !argv.some((arg) => arg === "--help" || arg === "-h")) return null;
  const about = [first, second].map((name) => ALIASES[name] ?? name).find((name) => Object.hasOwn(COMMANDS, name)) ?? null;
  return { command: "help", options: {}, dryRun: false, ...(about ? { about } : {}) };
}

export function todoistHelp(about) {
  const names = about ? [about] : Object.keys(COMMANDS);
  return {
    commands: Object.keys(COMMANDS),
    usage: Object.fromEntries(names.map((name) => [name, COMMANDS[name].usage])),
    everywhere: "--dry-run shows what a change would do and changes nothing. --text prints a task that is created or changed as text.",
    examples: about ? EXAMPLES.filter((example) => example.includes(` -- ${about}`)) : EXAMPLES,
    results:
      "`clarify` and `clarification_needed` changed nothing: ask which of its `matches` is meant, never pick one, and don't use the Inbox in place of a project it can't find. " +
      "`no_change_needed` is no update either: say that the task already read that way. A comment or an added detail is exactly what the user said. " +
      "From a picture take only which task is meant, and read the task itself for its text.",
    approval:
      "Deleting or reopening a task, and any change in a project others share, returns approval_required and changes nothing: show its text and wait. Its guidance has the command that takes the user's answer.",
  };
}
