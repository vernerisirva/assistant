// Changing the one task the user names by its title: `exact-update --match-content`.
//
// The fake answers the way the real API did: its filter language is not a text
// search, so an ordinary title sent as a filter is refused with a 400, and
// characters such as & | , ! # @ / ( ) are operators in it.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { createTodoistClient } from "../scripts/lib/todoist.mjs";
import { comparableTaskTitle } from "../scripts/lib/todoist-format.mjs";
import { parseTodoistArgs, runTodoistCli } from "../scripts/todoist.mjs";

function fakeTodoist(tasks) {
  const writes = [];
  return {
    writes,
    async getTasks({ filter } = {}) {
      if (filter !== undefined) throw new Error('Todoist API request failed: 400 {"error":"The search query is incorrect","error_tag":"INVALID_SEARCH_QUERY"}');
      return structuredClone(tasks);
    },
    async getTask(id) {
      const task = tasks.find((entry) => entry?.id === id);
      if (!task) throw new Error("Todoist API request failed: 404 Task not found");
      return structuredClone(task);
    },
    async getProject(id) {
      return { id, name: "Own", is_shared: false };
    },
    async closeTask(id) {
      writes.push(["close", id]);
      return true;
    },
    async updateTask(id, payload) {
      writes.push(["update", id, payload]);
      return { id, ...payload };
    },
    async addComment({ taskId, content }) {
      writes.push(["comment", taskId, content]);
      return { id: "c1" };
    },
  };
}

const task = (id, content, due = null) => ({ id, content, description: "", checked: false, due });
const complete = (client, title, extra = []) => runTodoistCli(["exact-update", "--match-content", title, "--action", "complete", ...extra], { env: {}, client });

describe("changing a Todoist task by its title", () => {
  const LIST = [
    task("en", "Call dad", { date: "2026-12-22", string: "tomorrow" }),
    task("en-longer", "Call dad about the car"),
    task("sv", "Ring tandläkaren på Östra sjukhuset"),
    task("fi", "Vie äidille syntymäpäiväkukat"),
    task("quote", "Köp 2 st \"eko\" ägg & mjölk, bröd"),
    task("filter", "Betala el | hyra (december) #hem @laptop !!1"),
    task("words", "No date"),
    task("search", "search: konferensresa"),
    task("slash", "Ring Anna/Bo: \\ möte?"),
    task("emoji", "Boka tee time ⛳️"),
    task("phone", "Fråga om mammas’ nycklar – och katten…"),
  ];

  for (const [name, title, id] of [
    ["an English title", "Call dad", "en"],
    ["a Swedish title", "Ring tandläkaren på Östra sjukhuset", "sv"],
    ["a Finnish title", "Vie äidille syntymäpäiväkukat", "fi"],
    ["another letter case and spacing", "  ring TANDLÄKAREN på  östra sjukhuset ", "sv"],
    ["accented letters encoded in two parts", "Ring tandläkaren på Östra sjukhuset".normalize("NFD"), "sv"],
    ["quotes, a comma and an ampersand", "Köp 2 st \"eko\" ägg & mjölk, bröd", "quote"],
    ["every filter operator", "Betala el | hyra (december) #hem @laptop !!1", "filter"],
    ["a title that is a valid filter", "No date", "words"],
    ["a title that looks like a search", "search: konferensresa", "search"],
    ["slashes, a backslash and a question mark", "Ring Anna/Bo: \\ möte?", "slash"],
    ["an emoji typed without its variation mark", "Boka tee time ⛳", "emoji"],
    ["straight quotes and dashes for curly ones", "Fråga om mammas' nycklar - och katten...", "phone"],
  ]) {
    it(`completes the one task with ${name}`, async () => {
      const client = fakeTodoist(LIST);
      const result = await complete(client, title);
      assert.equal(result.mode, "execute_then_confirm", result.reason);
      assert.deepEqual(client.writes, [["close", id]]);
    });
  }

  it("previews without writing, and comments or adds a detail by title too", async () => {
    const client = fakeTodoist(LIST);
    const preview = await complete(client, "Call dad", ["--dry-run"]);
    assert.deepEqual([preview.dryRun, preview.taskId, client.writes], [true, "en", []]);
    for (const [action, write] of [["comment", ["comment", "sv", "Ta med remissen"]], ["append-detail", ["update", "sv", { description: "Ta med remissen" }]]]) {
      client.writes.length = 0;
      await runTodoistCli(["exact-update", "--match-content", "Ring tandläkaren på Östra sjukhuset", "--action", action, "--detail", "Ta med remissen"], { env: {}, client });
      assert.deepEqual(client.writes, [write]);
    }
  });

  it("changes a due date, a title or labels by title too, and never closes, reopens or deletes that way", async () => {
    const client = fakeTodoist([...LIST, task("twin-1", "Gym workout"), task("twin-2", "Gym workout")]);
    const update = (argv) => runTodoistCli(["update", ...argv], { env: {}, client });
    const preview = await update(["--match-content", "vie äidille syntymäpäiväkukat", "--due", "friday", "--dry-run"]);
    assert.deepEqual([preview.dryRun, preview.taskId, preview.payload, client.writes], [true, "fi", { due_string: "friday" }, []]);
    await update(["--match-content", "Vie äidille syntymäpäiväkukat", "--due", "friday"]);
    await update(["--match-content", "Call dad", "--content", "Call mum"]);
    assert.deepEqual(client.writes, [["update", "fi", { due_string: "friday" }], ["update", "en", { content: "Call mum" }]]);

    client.writes.length = 0;
    for (const dryRun of [[], ["--dry-run"]]) {
      const asked = await update(["--match-content", "Gym workout", "--due", "friday", ...dryRun]);
      assert.deepEqual([asked.status, asked.matches.map((match) => match.id)], ["clarification_needed", ["twin-1", "twin-2"]]);
    }
    assert.throws(() => parseTodoistArgs(["update", "--due", "friday"]), /--task-id or --match-content is required/);
    for (const command of ["close", "reopen", "delete"]) assert.throws(() => parseTodoistArgs([command, "--match-content", "Call dad"]), /--task-id is required/);
    assert.deepEqual(client.writes, []);
  });

  it("changes nothing on a title that only comes close, and names the close ones to ask about", async () => {
    const client = fakeTodoist(LIST);
    for (const [title, close] of [
      ["Call", ["en", "en-longer"]],
      ["dad call", ["en", "en-longer"]],
      ["Boka tee time", ["emoji"]],
      ["Ring tandläkaren", ["sv"]],
      ["Fråga om mammas\u00b4 nycklar - och katten...", ["phone"]],
      ["Ring tandlakaren pa Ostra sjukhuset", []],
      ["Städa garaget", []],
    ]) {
      const result = await complete(client, title);
      assert.equal(result.status, "clarification_needed", title);
      assert.deepEqual(result.matches.map((match) => match.id), close, title);
      assert.match(result.reason, close.length > 0 ? /^No open Todoist task has exactly that title\. .*[Aa]sk/ : /^No open Todoist task has exactly that title\.$/);
    }
    assert.deepEqual(client.writes, []);
  });

  it("asks which one when several tasks have the title, and then changes only that one", async () => {
    const client = fakeTodoist([
      task("mon", "Gym workout", { date: "2026-12-21", string: "every mon", is_recurring: true }),
      task("fri", "gym  workout", { date: "2026-12-25", string: "25 dec" }),
      task("none", "Gym workout"),
      task("other", "Gym workout plan"),
    ]);
    const asked = await complete(client, "Gym workout");
    assert.equal(asked.status, "clarification_needed");
    assert.deepEqual(asked.matches, [
      { id: "mon", content: "Gym workout", due: "2026-12-21", recurring: true },
      { id: "fri", content: "gym  workout", due: "2026-12-25" },
      { id: "none", content: "Gym workout" },
    ]);
    assert.match(asked.reason, /^More than one open Todoist task has that title\. Ask which one/);
    assert.deepEqual(client.writes, []);

    const answered = await runTodoistCli(["exact-update", "--task-id", asked.matches[1].id, "--action", "complete"], { env: {}, client });
    assert.equal(answered.mode, "execute_then_confirm");
    assert.deepEqual(client.writes, [["close", "fri"]]);
  });

  it("counts only open tasks", async () => {
    const client = fakeTodoist([{ ...task("done", "Call dad"), checked: true }, { ...task("done-too", "Call dad"), completed_at: "2026-12-20T10:00:00Z" }, task("open", "Call dad")]);
    await complete(client, "Call dad");
    assert.deepEqual(client.writes, [["close", "open"]]);
  });

  it("changes nothing when the whole list can't be read", async () => {
    const partly = fakeTodoist([task("a", "Call dad"), null]);
    const result = await complete(partly, "Call dad");
    assert.equal(result.status, "clarification_needed");
    assert.match(result.reason, /^Part of the Todoist list couldn't be read, so it isn't certain that exactly one task has that title\. Nothing was changed\.$/);
    const failing = fakeTodoist([task("a", "Call dad")]);
    failing.getTasks = async () => {
      throw new Error("Todoist API request failed: 503");
    };
    await assert.rejects(complete(failing, "Call dad"), /503/);
    const odd = fakeTodoist([]);
    odd.getTasks = async () => ({ error: "maintenance" });
    await assert.rejects(complete(odd, "Call dad"), /unreadable task list/);
    assert.deepEqual([...partly.writes, ...failing.writes, ...odd.writes], []);
  });

  it("finds a second task with the title on a later page of the list", async () => {
    const pages = { "": { results: [{ id: "a", content: "Call dad" }], next_cursor: "p2" }, p2: { results: [{ id: "b", content: "Call dad" }], next_cursor: null } };
    const requests = [];
    const client = createTodoistClient({
      token: "test-token",
      fetchImpl: async (url, { method }) => {
        const { pathname, searchParams } = new URL(url);
        requests.push([method, pathname.split("/").at(-1), searchParams.get("query")]);
        return { ok: true, status: 200, json: async () => pages[searchParams.get("cursor") ?? ""] };
      },
    });
    const result = await complete(client, "Call dad");
    assert.deepEqual(result.matches.map((match) => match.id), ["a", "b"]);
    assert.deepEqual(requests, [["GET", "tasks", null], ["GET", "tasks", null]], "the open tasks are read, never searched with the title");
  });

  it("reads a title from stdin, so nothing in it reaches a shell", async () => {
    const title = "Köp \"5'11\" jeans\" för $(whoami) `id` $HOME \\n!";
    const client = fakeTodoist([task("shell", title), ...LIST]);
    const result = await runTodoistCli(["exact-update", "--match-content-stdin", "--action", "complete"], { env: {}, client, stdin: Readable.from([`${title}\n`]) });
    assert.equal(result.mode, "execute_then_confirm", result.reason);
    assert.deepEqual(client.writes, [["close", "shell"]]);
    await assert.rejects(runTodoistCli(["exact-update", "--match-content-stdin", "--action", "complete"], { env: {}, client, stdin: Readable.from([" \n"]) }), /--match-content-stdin received empty stdin/);
    assert.throws(() => parseTodoistArgs(["exact-update", "--match-content-stdin", "--match-content", "x", "--action", "complete"]), /Use either --match-content or --match-content-stdin/);
    assert.throws(() => parseTodoistArgs(["exact-update", "--match-content-stdin", "--detail-stdin", "--action", "comment"]), /Only one of --match-content-stdin, --detail-stdin and --task-json-stdin can read stdin/);
  });
});

describe("comparing Todoist titles", () => {
  it("ignores only what nobody can see or keyboards swap by themselves", () => {
    const same = [
      ["Köp ägg", "Köp ägg".normalize("NFD")],
      ["Dad's car", "Dad’s car"],
      ["Gym – Helkropp A", "gym - helkropp a"],
      ["Läs “Boken”…", "läs \"boken\"..."],
      ["Golf ⛳️", "Golf ⛳"],
      ["Call\u00a0dad\u200b\u200e", "call dad"],
    ];
    for (const [a, b] of same) assert.equal(comparableTaskTitle(a), comparableTaskTitle(b), `${a} = ${b}`);
    // Different letters, words, punctuation and Markdown are different titles.
    const different = [
      ["Måla väggen", "Mala väggen"],
      ["Sätä", "Sata"],
      ["Öppna", "Oppna"],
      ["Call dad", "Call dad!"],
      ["Call dad", "**Call dad**"],
      ["Köp mjölk, ägg", "Köp mjölk ägg"],
      ["Order 5 kg", "Order 50 kg"],
      ["Run 5-10 km", "Run 5 10 km"],
      ["Measure 5' of rope", "Measure 5\u2032 of rope"],
      ["Order a 7\" screen", "Order a 7\u2033 screen"],
      ["Dad's car", "Dad\u00b4s car"],
    ];
    for (const [a, b] of different) assert.notEqual(comparableTaskTitle(a), comparableTaskTitle(b), `${a} ≠ ${b}`);
  });
});

describe("the documented way to change a task by its title", () => {
  it("is the one the agent is told, with asking when it isn't certain", () => {
    const admin = readFileSync("agents/admin/AGENTS.md", "utf8");
    assert.match(admin, /exact-update --match-content-stdin --action complete --dry-run <<'TITLE'`, the exact task title on its own line, then `TITLE`/);
    assert.match(admin, /A `clarification_needed` result changed nothing: ask which of its `matches` the user means, never pick one, then use `--task-id`\./);
  });

  it("is in the command's own help", async () => {
    const help = await runTodoistCli(["help"], { env: {} });
    assert.ok(help.examples.some((example) => example.includes("exact-update --match-content")));
  });
});
