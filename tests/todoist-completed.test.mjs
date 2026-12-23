/** What the user completed: a read-only list by the days they lived, not UTC's. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createTodoistClient } from "../scripts/lib/todoist.mjs";
import { parseTodoistArgs, runTodoistCli } from "../scripts/todoist.mjs";

const done = (id, content, completedAt, extra = {}) => ({ id, content, completed_at: completedAt, checked: true, project_id: "home", description: "Not needed here", user_id: "me", completed_by_uid: "me", ...extra });

/** Todoist answering with these pages, one per request. */
function todoist(...pages) {
  const calls = [];
  const client = createTodoistClient({
    token: "synthetic",
    fetchImpl: async (url, { method }) => {
      const { pathname, searchParams } = new URL(url);
      calls.push({ method, path: pathname, ...Object.fromEntries(searchParams) });
      return new Response(JSON.stringify(pages[calls.length - 1]), { status: 200 });
    },
  });
  return { calls, run: (args, options = {}) => runTodoistCli(["completed", ...args], { env: {}, client, now: new Date("2026-12-23T12:00:00Z"), ...options }) };
}

describe("todoist completed", () => {
  it("lists what was completed on the user's own days, oldest first, with only what an answer needs", async () => {
    const list = todoist({
      items: [
        done("late", "Skicka fakturan", "2026-12-22T23:15:00.000000Z"),
        done("noon", "Ring pappa", "2026-12-22T11:05:00Z"),
        done("first", "Köp mjölk", "2026-12-20T23:30:00Z"),
        done("before", "Betala hyran", "2026-12-20T22:59:59Z"),
      ],
    });
    const result = await list.run(["--since", "2026-12-21", "--until", "2026-12-22"]);
    assert.deepEqual(result.tasks, [
      { id: "first", content: "Köp mjölk", completed: "2026-12-21 00:30", projectId: "home" },
      { id: "noon", content: "Ring pappa", completed: "2026-12-22 12:05", projectId: "home" },
    ]);
    assert.deepEqual([result.since, result.until], ["2026-12-21", "2026-12-22"]);
    assert.match(result.note, /repeating task is in this list only when it was completed for good/);
    assert.match(result.note, /shared project, someone else may have completed it/);
    assert.deepEqual(list.calls, [
      { method: "GET", path: "/api/v1/tasks/completed/by_completion_date", since: "2026-12-20T00:00:00Z", until: "2026-12-24T00:00:00Z", limit: "200" },
    ]);
  });

  it("runs to today when no end is given, and in the user's own time zone", async () => {
    const list = todoist({ items: [done("a", "Klar", "2026-12-23T11:00:00Z")] });
    assert.equal((await list.run(["--since", "2026-12-23"])).until, "2026-12-23");
    const helsinki = todoist({ items: [done("a", "Valmis", "2026-12-22T22:30:00Z")] });
    assert.equal((await helsinki.run(["--since", "2026-12-23"], { env: { ASSISTANT_TIMEZONE: "Europe/Helsinki" } })).tasks[0].completed, "2026-12-23 00:30");
  });

  it("reads every page, and says so when it can't instead of showing a part", async () => {
    const list = todoist({ items: [done("a", "En", "2026-12-21T10:00:00Z")], next_cursor: "next" }, { items: [done("b", "Två", "2026-12-21T11:00:00Z")], next_cursor: null });
    assert.deepEqual((await list.run(["--since", "2026-12-21"])).tasks.map((task) => task.content), ["En", "Två"]);
    assert.equal(list.calls[1].cursor, "next");
    await assert.rejects(todoist({ items: [], next_cursor: "next" }, { error: "?" }).run(["--since", "2026-12-21"]), /could not be read completely/);
    await assert.rejects(todoist(...Array.from({ length: 30 }, () => ({ items: [], next_cursor: "more" }))).run(["--since", "2026-12-21"]), /could not be read completely/);
  });

  it("asks for days it can use", async () => {
    const list = todoist({ items: [] });
    for (const [args, problem] of [
      [[], /completed requires --since/],
      [["--since", "monday"], /Invalid date: monday/],
      [["--since", "2026-02-30"], /Invalid date: 2026-02-30/],
      [["--since", "2026-12-23", "--until", "2026-12-21"], /--since comes after --until/],
      [["--since", "2026-09-01"], /at most 12 weeks at a time/],
    ]) await assert.rejects(async () => list.run(args), problem);
    assert.deepEqual(list.calls, []);
    assert.throws(() => parseTodoistArgs(["tasks", "--since", "2026-12-21"]), /tasks takes no --since/);
  });

  it("is what the prompts, the help and the setup guide name", async () => {
    assert.ok((await runTodoistCli(["help"], { env: {} })).commands.includes("completed"));
    for (const path of ["agents/personal/AGENTS.md", "agents/admin/AGENTS.md", "docs/setup/todoist.md"]) {
      assert.match(readFileSync(path, "utf8"), /npm run todoist -- completed --since YYYY-MM-DD/, path);
    }
  });
});
