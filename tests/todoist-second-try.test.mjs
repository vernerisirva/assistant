// When a model fails halfway, another one answers the same message from the start, and is told nothing of what the first one
// did. Nothing is done twice in Todoist all the same: not under another title, not on another day, and not after a yes.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { runTodoistCli } from "../scripts/todoist.mjs";
import { withChat } from "./fixtures/conversation.mjs";

/** A Todoist with one list of the user's own. A task that repeats moves on by a week when it is completed. */
function createTodoist(tasks = []) {
  const calls = [];
  const find = (id) => tasks.find((task) => task.id === id) ?? assert.fail(`Todoist API request failed: 404 ${id}`);
  const dueOf = (text) => (text ? { date: text === "tomorrow" ? "2026-10-27" : text, string: text, is_recurring: false } : null);
  const did = (what, work) => async (...args) => {
    calls.push(what);
    return work(...args);
  };
  return {
    calls,
    tasks,
    client: {
      getProjects: async () => [{ id: "home", name: "Inbox", is_shared: false }],
      getProject: async (id) => ({ id, name: "Inbox", is_shared: false }),
      getTasks: async () => tasks.filter(({ checked }) => !checked),
      getTask: async (id) => ({ ...find(id) }),
      addTask: did("add", ({ content, due_string: due }) => (tasks.push({ id: `t${tasks.length + 1}`, content, due: dueOf(due), project_id: "home", labels: [], priority: 1, checked: false }), tasks.at(-1))),
      updateTask: did("update", (id, { due_string: due, ...rest }) => Object.assign(find(id), rest, due ? { due: dueOf(due) } : {})),
      addComment: did("comment", ({ taskId }) => ((find(taskId).note_count = (find(taskId).note_count ?? 0) + 1), { id: "c1" })),
      closeTask: did("close", (id) => (find(id).due?.is_recurring ? (find(id).due.date = "2026-11-02") : (find(id).checked = true))),
      deleteTask: did("delete", (id) => void tasks.splice(tasks.indexOf(find(id)), 1)),
    },
  };
}
const existing = (id, content, due = null) => ({ id, content, due, project_id: "home", user_id: "me", labels: [], priority: 1, checked: false });
const PLANTS = existing("p1", "Water the plants", { date: "2026-10-26", string: "every monday", is_recurring: true });

/** One chat with one Todoist. `run` is a command as the assistant gives it; an answer to a question goes along as JSON. */
const withTodoist = (tasks, work) =>
  withChat((chat) => {
    const todoist = createTodoist(structuredClone(tasks));
    const run = (argv, approval) =>
      runTodoistCli([...argv, ...(approval ? ["--approval-json-stdin"] : [])], { env: {}, client: todoist.client, stdin: Readable.from([JSON.stringify(approval ?? {})]), now: chat.now(), questions: chat.questions });
    return work({ chat, todoist, run });
  });

describe("a second try at the same message, in Todoist", () => {
  it("hears what the first one did before it changes anything, whatever it calls the task", async () => {
    await withTodoist([], async ({ chat, todoist, run }) => {
      assert.equal((await run(["add", "--content", "Buy tees", "--due", "tomorrow"])).mode, "execute_then_confirm");
      chat.secondTry();
      const told = await run(["add", "--content", "Get some tees", "--due", "tomorrow"]);
      assert.equal(told.mode, "earlier_try");
      assert.match(told.reason, /^Nothing was changed now\. .*that try broke off after it had added “Buy tees” \(now due 2026-10-27\)\. That is done: don't do it again in any form, and tell the user it's done\. .*--still-missing\.$/);
      // What it still has to do goes through, once.
      assert.equal((await run(["add", "--content", "Book the range", "--still-missing"])).mode, "execute_then_confirm");
      assert.deepEqual(todoist.tasks.map(({ content }) => content), ["Buy tees", "Book the range"]);
      // And a third try hears of both.
      chat.secondTry();
      assert.match((await run(["add", "--content", "Reserve the driving range"])).reason, /added “Buy tees” \(now due 2026-10-27\); added “Book the range”\. /);
      assert.equal(todoist.tasks.length, 2);
    });
  });

  it("never makes the same change once more, not even when it says that it is missing", async () => {
    await withTodoist([PLANTS], async ({ chat, todoist, run }) => {
      await run(["close", "--task-id", "p1"]);
      assert.equal(todoist.tasks[0].due.date, "2026-11-02");
      chat.secondTry();
      for (const extra of [[], ["--still-missing"]]) {
        const told = await run(["close", "--task-id", "p1", ...extra]);
        assert.equal(told.mode, "earlier_try", String(extra));
        assert.match(told.reason, /it had completed “Water the plants” \(now due 2026-11-02\)\. /);
      }
      assert.equal(todoist.tasks[0].due.date, "2026-11-02", "the week after next isn't ticked off as well");
    });
    await withTodoist([existing("a1", "Call the club")], async ({ chat, todoist, run }) => {
      const comment = ["exact-update", "--task-id", "a1", "--action", "comment", "--detail", "Ask about the winter tees"];
      await run(comment);
      chat.secondTry();
      await run([...comment, "--still-missing"]);
      assert.deepEqual(todoist.calls, ["comment"]);
    });
  });

  it("doesn't move a task a day further because the first one moved it", async () => {
    await withTodoist([existing("a1", "Dentist", { date: "2026-10-27", string: "2026-10-27", is_recurring: false })], async ({ chat, todoist, run }) => {
      // "One day later", worked out from what Todoist says at the time.
      const later = () => new Date(Date.parse(todoist.tasks[0].due.date) + 86_400_000).toISOString().slice(0, 10);
      await run(["update", "--task-id", "a1", "--due", later()]);
      chat.secondTry();
      assert.match((await run(["update", "--task-id", "a1", "--due", later()])).reason, /it had changed “Dentist” \(now due 2026-10-28\)\. /);
      assert.equal(todoist.tasks[0].due.date, "2026-10-28");
      chat.message();
      await run(["update", "--task-id", "a1", "--due", later()]);
      assert.equal(todoist.tasks[0].due.date, "2026-10-29", "another message is another request");
    });
  });

  it("finds a task that was deleted after a yes deleted, and takes the yes for nothing else", async () => {
    await withTodoist([existing("a1", "Old bag"), existing("a2", "Old shoes")], async ({ chat, todoist, run }) => {
      const asked = {};
      for (const id of ["a1", "a2"]) {
        asked[id] = await run(["delete", "--task-id", id]);
        chat.message();
      }
      const yes = (id) => ({ replyText: "Yes", proposal: asked[id].proposal });
      await run(["delete", "--task-id", "a2"], yes("a2"));
      assert.deepEqual(todoist.tasks.map(({ id }) => id), ["a1"]);
      chat.secondTry();
      assert.match((await run(["delete", "--task-id", "a2"], yes("a2"))).reason, /it had deleted the task a2\. /);
      // The question before it is still open, and that yes was for the last one.
      const other = await run(["delete", "--task-id", "a1", "--still-missing"], yes("a1"));
      assert.equal(other.mode, "approval_required");
      assert.deepEqual(todoist.calls, ["delete"]);
    });
  });

  it("knows when it isn't sure that the first one got through, and when nothing happened", async () => {
    await withTodoist([existing("a1", "Call the club")], async ({ chat, todoist, run }) => {
      const { addTask, closeTask } = todoist.client;
      // The network goes: the task is there, but Todoist's answer never comes.
      todoist.client.addTask = async (payload) => (await addTask(payload), assert.fail("The operation was aborted due to timeout"));
      await assert.rejects(run(["add", "--content", "Buy tees"]), /may have been created all the same/);
      todoist.client.closeTask = async () => assert.fail("Todoist API request failed: 503 unavailable");
      await assert.rejects(run(["close", "--task-id", "a1"]));
      Object.assign(todoist.client, { addTask, closeTask });
      chat.secondTry();
      const told = await run(["add", "--content", "Get some tees"]);
      assert.match(told.reason, /broke off after it had begun to add a task; begun to complete “Call the club”\. It isn't known whether what was only begun got through: look in Todoist first, /);
      assert.deepEqual(todoist.tasks.map(({ content }) => content), ["Call the club", "Buy tees"]);
    });
    await withTodoist([existing("a1", "Call the club")], async ({ chat, todoist, run }) => {
      const { closeTask } = todoist.client;
      todoist.client.closeTask = async () => assert.fail("Todoist API request failed: 403 forbidden");
      await assert.rejects(run(["close", "--task-id", "a1"]));
      todoist.client.closeTask = closeTask;
      chat.secondTry();
      assert.equal((await run(["close", "--task-id", "a1"])).mode, "execute_then_confirm", "Todoist had refused it");
    });
  });

  it("makes a change once, also when the first try is still at it", async () => {
    await withTodoist([PLANTS], async ({ chat, todoist, run }) => {
      const { closeTask } = todoist.client;
      let goOn;
      todoist.client.closeTask = (id) => new Promise((done) => (goOn = () => done(closeTask(id))));
      const first = run(["close", "--task-id", "p1"]);
      while (!goOn) await new Promise((done) => setTimeout(done, 5));
      chat.secondTry();
      assert.match((await run(["close", "--task-id", "p1", "--still-missing"])).reason, /begun to complete “Water the plants” \(now due 2026-10-26\)/);
      goOn();
      assert.equal((await first).mode, "execute_then_confirm");
      assert.deepEqual(todoist.calls, ["close"]);
    });
  });

  it("changes nothing for reading, a dry run, a scheduled job, the next message, or a try that did nothing", async () => {
    await withTodoist([PLANTS], async ({ chat, todoist, run }) => {
      await run(["add", "--content", "Buy tees"]);
      chat.secondTry();
      assert.equal((await run(["tasks"])).tasks.length, 2);
      assert.equal((await run(["add", "--content", "Get some tees", "--dry-run"])).mode, "execute_then_confirm");
      await chat.job(async () => assert.equal((await run(["add", "--content", "From a job"])).mode, "execute_then_confirm"));
      chat.message();
      assert.equal((await run(["add", "--content", "Get some tees"])).mode, "execute_then_confirm");
      chat.message();
      assert.equal((await run(["delete", "--task-id", "p1"])).mode, "approval_required");
      chat.secondTry();
      assert.equal((await run(["add", "--content", "Another"])).mode, "execute_then_confirm");
      assert.equal(todoist.tasks.length, 5);
      assert.doesNotMatch(readFileSync(chat.file, "utf8"), /tees|plants|From a job/i, "the log holds no title");
    });
  });
});
