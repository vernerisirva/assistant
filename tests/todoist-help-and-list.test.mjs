import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseTodoistArgs, printResult, runTodoistCli } from "../scripts/todoist.mjs";

const NOTHING = new Proxy({}, { get: (_, name) => () => assert.fail(`help must not ask Todoist for ${String(name)}`) });
const run = (argv, client, more = {}) => runTodoistCli(argv, { env: {}, client, now: new Date("2026-12-21T09:00:00Z"), ...more });

/** As the API gives a task: some thirty fields, most of them of no use to anyone reading a list. */
const task = (id, content, more = {}) => ({
  user_id: "u1", id, project_id: "p1", section_id: null, parent_id: null, added_by_uid: "u1", assigned_by_uid: null, responsible_uid: null,
  labels: [], deadline: null, duration: null, is_collapsed: false, checked: false, is_deleted: false, added_at: "2026-12-01T08:00:00Z", completed_at: null,
  updated_at: "2026-12-01T08:00:00Z", due: null, priority: 1, child_order: 1, content, description: "", note_count: 0, day_order: -1, ...more,
});
const due = (date, string = date, more = {}) => ({ date, string, lang: "en", timezone: null, is_recurring: false, ...more });
const PROJECTS = [
  { id: "p1", name: "Inbox", is_shared: false, inbox_project: true, color: "grey", view_style: "list", child_order: 0 },
  { id: "p2", name: "Work", is_shared: false, color: "red", view_style: "list", child_order: 1 },
  { id: "p3", name: "Home", is_shared: true, color: "blue", view_style: "board", child_order: 2 },
];
const SECTIONS = [{ id: "s1", name: "Interviews", project_id: "p2" }];
/** What each command can't do without. */
const NEEDS = {
  completed: ["--since", "2026-12-01"], update: ["--task-id", "1"], "exact-update": ["--task-id", "1", "--action", "complete"],
  close: ["--task-id", "1"], reopen: ["--task-id", "1"], delete: ["--task-id", "1"],
};
const optionsIn = (text) => text.match(/--[a-z][a-z-]*/g) ?? [];

/** Todoist with these tasks. A filter gives them all: what it means is Todoist's own business. */
function todoist(tasks, asked = []) {
  return {
    asked,
    async getTasks(options) {
      asked.push(options);
      const { filter, projectId, sectionId, label } = options;
      return structuredClone(tasks.filter((entry) => filter || ((!projectId || entry.project_id === projectId) && (!sectionId || entry.section_id === sectionId) && (!label || entry.labels.includes(label)))));
    },
    getTask: async (id) => structuredClone(tasks.find((entry) => entry.id === id)),
    getProjects: async () => structuredClone(PROJECTS),
    getSections: async ({ projectId } = {}) => SECTIONS.filter((section) => !projectId || section.project_id === projectId),
    getUser: async () => ({ id: "u1" }),
  };
}

describe("help for the Todoist helper", () => {
  it("answers however it is asked for, and does nothing else", async () => {
    const help = await run(["help"], NOTHING);
    for (const argv of [["--help"], ["-h"], []]) assert.deepEqual(await run(argv, NOTHING), help, argv.join(" "));
    // With a command, about that one, whatever else is there: a half-written create must not be carried out.
    for (const argv of [["add", "--help"], ["help", "add"], ["add", "--content", "Buy milk", "-h"], ["add", "--content", "Buy milk", "--due", "today", "--help", "--nonsense"]]) {
      const about = await run(argv, NOTHING);
      assert.deepEqual(Object.keys(about.usage), ["add"], argv.join(" "));
      assert.equal(about.usage.add, help.usage.add);
      assert.ok(about.examples.length > 0 && about.examples.every((example) => / -- add /.test(example)), argv.join(" "));
    }
    assert.deepEqual(Object.keys((await run(["help", "list"], NOTHING)).usage), ["tasks"]);
    assert.deepEqual((await run(["help", "nonsense"], NOTHING)).commands, help.commands, "help about nothing it knows is all of it");
  });

  it("says what every command takes, in options that exist", async () => {
    const { commands, usage, examples, approval } = await run(["help"], NOTHING);
    assert.deepEqual(Object.keys(usage), commands);
    assert.deepEqual([...commands].sort(), ["add", "close", "completed", "delete", "exact-update", "projects", "reopen", "tasks", "update"]);
    const VALUE = { "--priority": "4", "--task-json": '{"content":"x"}', "--since": "2026-12-01", "--until": "2026-12-02" };
    for (const command of commands) {
      // Its own needs first, then each option it names on its own.
      const needs = NEEDS[command] ?? [];
      const options = [...new Set(optionsIn(usage[command]))];
      for (const option of options.filter((name) => !needs.includes(name) && !/^--(?:match-content|detail)(?:-stdin)?$/.test(name))) {
        const value = /-stdin$|^--(?:dry-run|text)$/.test(option) ? [] : [VALUE[option] ?? "x"];
        assert.doesNotThrow(() => parseTodoistArgs([command, ...needs, option, ...value]), `${command} ${option}`);
      }
    }
    for (const example of examples) assert.match(example, /^npm run --silent todoist -- /);
    assert.match(approval, /approval_required/);
  });

  it("is short enough to read, and names what is easily got wrong", async () => {
    const text = printResult(await run(["help"], NOTHING));
    assert.ok(text.length < 5_000, `${text.length} characters`);
    for (const said of [/4 is the most urgent/, /notTheirs/, /dueString/, /can't be moved/]) assert.match(text, said);
  });

  it("says what an answer means that isn't the change asked for", async () => {
    for (const argv of [["help"], ["add", "--help"]]) {
      const { results } = await run(argv, NOTHING);
      for (const said of [/`clarify` and `clarification_needed` changed nothing: ask .*, never pick one/, /don't use the Inbox in place of a project it can't find/, /`no_change_needed` is no update either: say that the task already read that way/, /A comment or an added detail is exactly what the user said/, /From a picture take only which task is meant, and read the task itself for its text/]) assert.match(results, said);
    }
  });

  it("is what an unknown command or option points to", () => {
    assert.throws(() => parseTodoistArgs(["remove", "--task-id", "1"]), /Unknown Todoist command: remove\. Commands: projects, tasks, .*npm run --silent todoist -- help/s);
    assert.throws(() => parseTodoistArgs(["add", "--when", "today"]), /Unknown Todoist option: --when\. add: .*--content.*--due/s);
  });
});

describe("options a command doesn't take", () => {
  it("are all it isn't said to take", async () => {
    const { usage } = await run(["help"], NOTHING);
    const all = [...new Set(Object.values(usage).flatMap(optionsIn))];
    assert.ok(all.length > 20, `${all.length} options`);
    for (const [command, text] of Object.entries(usage)) {
      const said = optionsIn(text);
      for (const option of all.filter((name) => !said.includes(name))) assert.throws(() => parseTodoistArgs([command, ...(NEEDS[command] ?? []), option, "x"]), new RegExp(`${command} takes no ${option}`), `${command} ${option}`);
    }
  });

  it("are refused, not left out silently", () => {
    for (const [argv, option] of [
      [["tasks", "--due", "today"], "--due"],
      [["tasks", "--content", "Gym"], "--content"],
      [["projects", "--filter", "today"], "--filter"],
      [["completed", "--since", "2026-12-01", "--filter", "today"], "--filter"],
      [["close", "--task-id", "1", "--due", "today"], "--due"],
      [["exact-update", "--task-id", "1", "--action", "complete", "--due", "today"], "--due"],
      [["add", "--content", "Gym", "--filter", "today"], "--filter"],
    ]) {
      assert.throws(() => parseTodoistArgs(argv), new RegExp(`${argv[0]} takes no ${option}`), argv.join(" "));
    }
  });

  it("may still say that the output is JSON, which it always is", () => {
    assert.equal(parseTodoistArgs(["tasks", "--filter", "today", "--json"]).options.filter, "today");
  });
});

describe("the list of open tasks", () => {
  it("is also called list", async () => {
    const tasks = [task("1", "Call dad", { due: due("2026-12-22", "22 Dec") })];
    assert.deepEqual(await run(["list", "--filter", "tomorrow"], todoist(tasks)), await run(["tasks", "--filter", "tomorrow"], todoist(tasks)));
  });

  it("says first how many there are, and of each task what names, finds or changes it", async () => {
    const tasks = [
      task("2", "Prepare the interview", { project_id: "p2", section_id: "s1", priority: 4, labels: ["work"], due: due("2026-12-23T14:00:00", "23 Dec 14:00"), duration: { amount: 60, unit: "minute" }, description: "Read the CV." }),
      task("1", "Water the plants", { due: due("2026-12-22", "every tue", { is_recurring: true }) }),
      task("3", "Someday"),
    ];
    const list = await run(["tasks"], todoist(tasks));
    assert.deepEqual(list, {
      count: 3,
      tasks: [
        { id: "1", content: "Water the plants", due: { date: "2026-12-22", string: "every tue", is_recurring: true }, project: "Inbox", project_id: "p1" },
        { id: "2", content: "Prepare the interview", due: { date: "2026-12-23T14:00:00", string: "23 Dec 14:00" }, duration: "60 minute", priority: 4, labels: ["work"], project: "Work", project_id: "p2", section_id: "s1", description: "Read the CV." },
        { id: "3", content: "Someday", project: "Inbox", project_id: "p1" },
      ],
    });
    const text = printResult(list);
    assert.deepEqual(JSON.parse(text), list);
    assert.match(text, /^\{"count":3,"tasks":\[\n/, "how many there are comes first, so that a cut-off list shows it");
    assert.equal(text.split("\n").length, 5, "one line per task");
  });

  it("keeps saying which tasks aren't the user's to do", async () => {
    const { tasks } = await run(["tasks"], todoist([task("1", "Vacuum", { project_id: "p3" }), task("2", "Dishes", { project_id: "p3", responsible_uid: "u2" }), task("3", "Laundry", { project_id: "p3", responsible_uid: "u1" })]));
    assert.deepEqual(tasks.map(({ content, notTheirs }) => [content, notTheirs]), [["Vacuum", "It is in a project others share, and nobody has it."], ["Dishes", "It is assigned to someone else."], ["Laundry", undefined]]);
  });

  it("fits what the agent can read, however many and long the tasks are, and says what it left out", async () => {
    const long = Array.from({ length: 60 }, (_, index) => task(`t${index}`, `Workout ${index}`, { due: due(`2026-12-${String(1 + (index % 28)).padStart(2, "0")}`), description: "Three sets of ten, slowly. ".repeat(60) }));
    const shortened = await run(["tasks", "--filter", "60 days"], todoist(long));
    assert.equal(shortened.count, 60);
    assert.equal(shortened.tasks.length, 60);
    assert.match(shortened.note, /Descriptions are cut short here\. tasks --task-id ID shows a task whole\./);
    assert.ok(shortened.tasks.every(({ description }) => description.length <= 101 && description.endsWith("…")));
    assert.ok(printResult(shortened).length < 30_000);

    const many = Array.from({ length: 588 }, (_, index) => task(`t${index}`, `Something with a longer title, number ${index}`, { due: index % 3 ? due(`2027-01-${String(1 + (index % 28)).padStart(2, "0")}`) : null }));
    const first = await run(["list"], todoist(many));
    assert.equal(first.count, 588);
    assert.ok(first.tasks.length >= 80 && first.tasks.length < 588, `${first.tasks.length} shown`);
    assert.match(first.note, new RegExp(`Only the first ${first.tasks.length} of 588 are shown, by due date\\. Narrow it down with --filter`));
    assert.deepEqual(first.tasks.map(({ due: { date } }) => date), first.tasks.map(({ due: { date } }) => date).sort(), "the ones due first, and none without a date before them");
    assert.ok(printResult(first).length < 30_000 && printResult(first).length > 29_000, `${printResult(first).length} characters`);
    assert.doesNotMatch(first.note, /cut short/, "there were none to cut");
    const both = await run(["list"], todoist(Array.from({ length: 300 }, (_, index) => ({ ...long[index % 60], id: `b${index}` }))));
    assert.match(both.note, /Only the first \d+ of 300 .* Descriptions are cut short/);
    assert.ok(printResult(both).length < 30_000 && printResult(both).length > 29_000, `${printResult(both).length} characters`);
    // What fits is whole, and says nothing of being cut.
    const few = await run(["tasks"], todoist(long.slice(0, 5)));
    assert.equal(few.note, undefined);
    assert.equal(few.tasks[0].description.length, long[0].description.length);
  });

  it("can be one project's, one section's or one label's, by name", async () => {
    const tasks = [task("1", "Call dad"), task("2", "Report", { project_id: "p2" }), task("3", "Interview", { project_id: "p2", section_id: "s1", labels: ["deep"] })];
    const titles = async (...argv) => (await run(["tasks", ...argv], todoist(tasks))).tasks.map(({ content }) => content);
    assert.deepEqual(await titles("--project", "work"), ["Report", "Interview"]);
    assert.deepEqual(await titles("--project-id", "p1"), ["Call dad"]);
    assert.deepEqual(await titles("--section", "Interviews"), ["Interview"]);
    assert.deepEqual(await titles("--label", "deep"), ["Interview"]);
    assert.deepEqual(await titles("--filter", "7 days", "--project", "Work"), ["Report", "Interview"], "a filter and a project hold together");
    assert.deepEqual(await titles("--filter", "7 days", "--section", "Interviews"), ["Interview"]);
    assert.deepEqual(await titles("--filter", "7 days", "--label", "deep"), ["Interview"]);
    assert.deepEqual(await titles("--label", "deep", "--label", "wide"), [], "and so do two labels");
    // A name that fits nothing gives no list, rather than everybody's.
    const unknown = await run(["tasks", "--project", "Wrok"], todoist(tasks));
    assert.deepEqual([unknown.status, unknown.tasks], ["clarification_needed", undefined]);
    assert.match(unknown.reason, /Wrok/);
  });

  it("can be one task, whole", async () => {
    const description = "Warm up first. ".repeat(400);
    const one = await run(["tasks", "--task-id", "9"], todoist([task("9", "Gym", { description, due: due("2026-12-22") })]));
    assert.deepEqual([one.count, one.note, one.tasks[0].description], [1, undefined, description]);
    assert.deepEqual([one.tasks[0].added_at, one.tasks[0].note_count, one.tasks[0].project], ["2026-12-01T08:00:00Z", 0, "Inbox"], "with what a list leaves out");
  });

  it("says what a filter can be when Todoist refuses one", async () => {
    const client = { ...todoist([]), getTasks: async () => { throw new Error('Todoist API request failed: 400 {"error":"Invalid filter"}'); } };
    await assert.rejects(run(["tasks", "--filter", "due this week??"], client), /failed: 400[\s\S]*today \| overdue[\s\S]*search: /);
  });

  it("is empty when there is nothing, and never when Todoist gave no list", async () => {
    assert.deepEqual(await run(["tasks", "--filter", "today"], todoist([])), { count: 0, tasks: [] });
    for (const odd of [undefined, null, { error: "x" }]) await assert.rejects(run(["tasks"], { ...todoist([]), getTasks: async () => odd }), /Todoist didn't return a list of tasks/);
  });
});

describe("the list of projects", () => {
  it("gives each one's name and id, and whether others share it", async () => {
    assert.deepEqual(await run(["projects"], todoist([])), {
      count: 3,
      projects: [{ id: "p1", name: "Inbox", inbox: true }, { id: "p2", name: "Work" }, { id: "p3", name: "Home", shared: true }],
    });
  });
});

describe("the names a task's fields may have", () => {
  it("include the ones that can only mean one thing", async () => {
    const sent = [];
    const client = { ...todoist([]), addTask: async (payload) => { sent.push(payload); return { id: "n1", ...payload }; } };
    await run(["add", "--task-json", '{"content":"Call dad","dueDate":"2026-12-24"}'], client);
    await run(["add", "--task-json", '{"title":"Call mum","due_date":"2026-12-24"}'], client);
    assert.deepEqual(sent, [{ content: "Call dad", due_string: "2026-12-24" }, { content: "Call mum", due_string: "2026-12-24" }]);
    await assert.rejects(run(["add", "--task-json", '{"content":"A","title":"B"}'], client), /content and title both/);
  });
});
