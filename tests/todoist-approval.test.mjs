// The Todoist changes that wait for the user's yes, enforced by the command itself.
//
// Everything runs through the real command and the real client against a fake of
// Todoist's web API, so what counts is what would have reached Todoist.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { createTodoistClient } from "../scripts/lib/todoist.mjs";
import { runTodoistCli } from "../scripts/todoist.mjs";

const NOW = new Date("2026-12-23T10:00:00Z");
const later = (minutes) => new Date(NOW.getTime() + minutes * 60_000);

const PROJECTS = [
  { id: "inbox", name: "Inbox", inbox_project: true, is_shared: false },
  { id: "home", name: "Hemma", is_shared: false },
  { id: "family", name: "Familjen", is_shared: true },
];
const SECTIONS = [
  { id: "errands", name: "Ärenden", project_id: "home" },
  { id: "food", name: "Mat", project_id: "family" },
];
const task = (id, content, fields = {}) => ({
  id, content, description: "", project_id: "home", section_id: null, parent_id: null, labels: [], priority: 1,
  due: null, deadline: null, responsible_uid: null, user_id: "me", checked: false, is_deleted: false, note_count: 0, ...fields,
});
const weekly = { date: "2026-12-28", string: "every monday", lang: "en", is_recurring: true };

/** Todoist's web API over an in-memory list. `writes` are the requests that would have changed something. */
function todoist(tasks = [], { fail = () => null, projects = PROJECTS } = {}) {
  const state = structuredClone(tasks);
  const writes = [];
  const reads = [];
  const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const fetchImpl = async (address, { method = "GET", body } = {}) => {
    const url = new URL(address);
    const path = url.pathname.replace("/api/v1", "");
    const sent = body ? JSON.parse(body) : null;
    const failure = fail(method, path);
    if (failure) return answer({ error: "unavailable" }, failure);
    (method === "GET" ? reads : writes).push(sent ? [method, path, sent] : [method, path]);
    const [, kind, id, action] = path.split("/");
    if (method === "GET" && !id) {
      const list = { tasks: state.filter((entry) => !entry.checked && !entry.is_deleted), projects, sections: SECTIONS }[kind];
      const project = url.searchParams.get("project_id");
      return answer({ results: list.filter((entry) => !project || entry.project_id === project), next_cursor: null });
    }
    const found = ({ projects, sections: SECTIONS }[kind] ?? state).find((entry) => entry.id === id);
    if (id && !found) return answer({ error: "Not found" }, 404);
    if (method === "GET") return answer(found);
    if (kind === "comments") {
      state.find((entry) => entry.id === sent.task_id).note_count += 1;
      return answer({ id: "c1" });
    }
    if (!id) return answer(state[state.push(task("new", sent.content, sent)) - 1]);
    if (method === "DELETE") found.is_deleted = true;
    else if (action === "close" && found.due?.is_recurring) found.due.date = "2027-01-04";
    else if (action) found.checked = action === "close";
    else Object.assign(found, sent);
    return method === "DELETE" || action ? { ok: true, status: 204 } : answer(found);
  };
  const client = createTodoistClient({ token: "synthetic-token", fetchImpl });
  return {
    writes,
    reads,
    state,
    find: (id) => state.find((entry) => entry.id === id),
    run: (args, { reply, now = NOW, input } = {}) =>
      runTodoistCli([...args, ...(reply ? ["--approval-json-stdin"] : [])], {
        client, now, env: {}, stdin: Readable.from([reply ? JSON.stringify(reply) : (input ?? "")]),
      }),
  };
}

/** Runs what the guidance says to run after the user's reply, exactly as printed. */
async function answer(list, asked, replyText, options = {}) {
  const command = /npm run --silent todoist -- (.+) --approval-json-stdin <<'JSON'\n(.+)\nJSON/.exec(asked.guidance);
  assert.ok(command, `no command in: ${asked.guidance}`);
  return list.run(command[1].split(" "), { ...options, reply: { ...JSON.parse(command[2]), replyText } });
}

function assertAsked(result, list, question) {
  assert.equal(result.mode, "approval_required", JSON.stringify(result));
  assert.match(result.text, question);
  assert.match(result.proposal, /^ok-/);
  assert.match(result.guidance, /Nothing was changed\. Show the user the text/);
  assert.deepEqual(list.writes, []);
}

const DINNER = task("dinner", "Handla mat", { due: { date: "2026-12-24", string: "24 dec", is_recurring: false } });
const DONE = task("done", "Ring tandläkaren", { checked: true, completed_at: "2026-12-22T09:00:00Z" });

describe("deleting and reopening a Todoist task", () => {
  const CASES = [
    ["delete", ["delete", "--task-id", "dinner"], /^Delete this Todoist task for good\?\n"Handla mat"\nProject: Hemma\. Due: 24 dec\.$/, ["DELETE", "/tasks/dinner"]],
    ["delete by its title", ["exact-update", "--match-content", "handla mat", "--action", "delete"], /^Delete this Todoist task/, ["DELETE", "/tasks/dinner"]],
    ["reopen", ["reopen", "--task-id", "done"], /^Reopen this completed Todoist task\?\n"Ring tandläkaren"\nProject: Hemma\.$/, ["POST", "/tasks/done/reopen"]],
  ];

  for (const [name, args, question, write] of CASES) {
    it(`${name}: changes nothing on its own, and shows what it is about`, async () => {
      const list = todoist([DINNER, DONE]);
      assertAsked(await list.run(args), list, question);
    });

    it(`${name}: is carried out once, by a plain yes to exactly what was shown`, async () => {
      const list = todoist([DINNER, DONE]);
      const asked = await list.run(args);
      const result = await answer(list, asked, "yes", { now: later(5) });
      assert.equal(result.mode, "execute_then_confirm", JSON.stringify(result));
      assert.deepEqual(list.writes, [write]);
      assert.equal((await answer(list, asked, "yes", { now: later(6) })).mode, "no_change_needed");
      assert.equal(list.writes.length, 1);
    });
  }

  it("takes a yes in the user's own words, in English, Swedish and Finnish", async () => {
    const replies = {
      delete: [
        "ok", "Yes, delete it", "go ahead", "delete it please", "delete it, thanks", "yes, delete handla mat", "Ja", "ja, ta bort den", "ta bort den", "ta bort den, tack", "Ta bort Handla mat!",
        "kör", "kor pa", "ok, ta bort uppgiften", "Joo", "joo poista se", "poista", "poista handla mat, kiitos", "jep", "yes, ta bort den", "yes, I'm sure", "ja jag är säker",
        "sure, delete it for good", "yep, bin it", "ja, ta bort den för gott", "joo, poista se kokonaan",
      ],
      reopen: ["yes, bring it back", "yes please", "yes, reopen it", "ja, öppna den igen", "joo, avaa se uudelleen", "reopen ring tandläkaren", "öppna ring tandläkaren igen"],
    };
    for (const [command, texts] of Object.entries(replies)) {
      for (const text of texts) {
        const list = todoist([DINNER, DONE]);
        await answer(list, await list.run([command, "--task-id", command === "delete" ? "dinner" : "done"]), text);
        assert.equal(list.writes.length, 1, `${command}: ${text}`);
      }
    }
    for (const text of ["japp, markera som klar", "ja tack, markera den som gjord", "kyllä, merkitse valmiiksi", "yes, mark it as done"]) {
      const list = todoist([task("milk", "Köp mjölk", { project_id: "family" })]);
      await answer(list, await list.run(["close", "--task-id", "milk"]), text);
      assert.deepEqual(list.writes, [["POST", "/tasks/milk/close"]], text);
    }
    const long = todoist([task("long", "Boka tid hos tandläkaren för hela familjen (innan jul!)")]);
    await answer(long, await long.run(["delete", "--task-id", "long"]), "Ja, ta bort boka tid hos tandlakaren for hela familjen innan jul");
    assert.deepEqual(long.writes, [["DELETE", "/tasks/long"]]);
  });

  it("does nothing on a no, a condition, a question, a delay or anything unclear", async () => {
    for (const text of [
      "no", "nej", "ei", "don't delete it", "ta inte bort den", "älä poista", "keep it", "yes but not the subtasks", "delete it tomorrow", "ta bort den sen",
      "poista se huomenna", "delete it?", "ska vi ta bort den?", "maybe", "kanske", "ehkä", "ok if it's done", "sure, whatever, great idea...", "👎",
      "don't delete handla mat", "ta bort handla mat sen", "delete handla present", "yes, reopen it", "thanks", "I'm not sure", "delete the comment", "handla mat",
      "THEIR EXACT REPLY",
    ]) {
      const list = todoist([DINNER]);
      const result = await answer(list, await list.run(["delete", "--task-id", "dinner"]), text);
      assert.equal(result.mode, "not_approved", text);
      assert.match(result.reason, /nothing was changed/);
      assert.deepEqual(list.writes, [], text);
    }
    // One question was asked, and the reply is about more: which ones isn't clear.
    for (const text of ["yes, delete both", "delete everything"]) {
      const list = todoist([DINNER]);
      const result = await answer(list, await list.run(["delete", "--task-id", "dinner"]), text);
      assert.equal(result.mode, "approval_required", text);
      assert.match(result.guidance, /^The reply is for more than one question/);
      assert.deepEqual(list.writes, [], text);
    }
  });

  it("does nothing on a yes to something else, and shows what it is about now", async () => {
    const other = task("other", "Handla present");
    const asked = await todoist([DINNER, other, DONE]).run(["delete", "--task-id", "dinner"]);
    const yes = { replyText: "yes", proposal: asked.proposal };
    const edited = { ...DINNER, description: "Glöm inte grädden" };
    const moved = { ...DINNER, due: { date: "2026-12-27", string: "27 dec", is_recurring: false } };
    const commented = { ...DINNER, note_count: 1 };
    const repeating = { ...DINNER, due: { ...DINNER.due, is_recurring: true } };
    for (const [why, tasks, args, reply, now, problem] of [
      ["no proposal", [DINNER], ["delete", "--task-id", "dinner"], { replyText: "yes" }, later(1), /came with no proposal id/],
      ["another task", [other], ["delete", "--task-id", "other"], yes, NOW, /said yes to something else/],
      ["another action", [{ ...DINNER, checked: true }], ["reopen", "--task-id", "dinner"], yes, NOW, /said yes to something else/],
      ["changed since", [edited], ["delete", "--task-id", "dinner"], yes, NOW, /said yes to something else/],
      ["given another day since", [moved], ["delete", "--task-id", "dinner"], yes, NOW, /said yes to something else/],
      ["made to repeat since", [repeating], ["delete", "--task-id", "dinner"], yes, NOW, /said yes to something else/],
      ["given a comment since", [commented], ["delete", "--task-id", "dinner"], yes, NOW, /said yes to something else/],
      ["a day later", [DINNER], ["delete", "--task-id", "dinner"], yes, later(24 * 60 + 1), /shown this too long ago/],
    ]) {
      const list = todoist(tasks);
      const result = await list.run(args, { reply, now });
      assertAsked(result, list, /Todoist task/);
      assert.match(result.guidance, problem, why);
      assert.notEqual(result.proposal, asked.proposal, why);
    }
  });

  it("says that the subtasks at every level go too, and asks again when there is a new one", async () => {
    const tasks = [DINNER, task("milk", "Mjölk", { parent_id: "dinner" }), task("oat", "Havremjölk", { parent_id: "milk" }), task("aside", "Annat")];
    const list = todoist(tasks);
    const asked = await list.run(["delete", "--task-id", "dinner"]);
    assert.match(asked.text, /\nIts 2 open subtasks are deleted with it: "Mjölk", "Havremjölk"\.$/);
    const grown = todoist([...tasks, task("bread", "Bröd", { parent_id: "dinner" })]);
    const again = await answer(grown, asked, "yes");
    assert.equal(again.mode, "approval_required");
    assert.match(again.text, /Its 3 open subtasks/);
    assert.deepEqual(grown.writes, []);
    const many = todoist([DINNER, ...Array.from({ length: 8 }, (_, index) => task(`s${index}`, `Sak ${index}`, { parent_id: "dinner" }))]);
    assert.match((await many.run(["delete", "--task-id", "dinner"])).text, /Its 8 open subtasks are deleted with it: "Sak 0", "Sak 1", "Sak 2", "Sak 3", "Sak 4" and 3 more\.$/);
  });

  it("says when a deleted task repeats", async () => {
    const list = todoist([task("bins", "Ta ut soporna", { due: weekly })]);
    assert.match((await list.run(["delete", "--task-id", "bins"])).text, /Due: every monday\.\nIt repeats, and none of its later days are kept\.$/);
  });

  it("names the completed tasks that a reopened one brings back, and asks again when that has changed", async () => {
    const tasks = [task("party", "Fest", { checked: true }), { ...DINNER, parent_id: "party" }, { ...DONE, parent_id: "dinner" }];
    const list = todoist(tasks);
    const asked = await list.run(["reopen", "--task-id", "done"]);
    assert.match(asked.text, new RegExp(`\n1 completed task above it is reopened with it: "Fest"\\.$`));
    const since = todoist(tasks.map((entry) => ({ ...entry, checked: true })));
    const again = await answer(since, asked, "yes");
    assert.equal(again.mode, "approval_required");
    assert.match(again.text, new RegExp(`\n2 completed tasks above it are reopened with it: "${DINNER.content}", "Fest"\\.$`));
    assert.deepEqual(since.writes, []);
    const under = todoist([DINNER, { ...DONE, parent_id: "dinner" }]);
    assert.doesNotMatch((await under.run(["reopen", "--task-id", "done"])).text, /above it/, "an open task above it stays as it is");
  });

  it("says so, without asking, when there is nothing to do", async () => {
    const list = todoist([DINNER, DONE, task("gone", "Borta", { is_deleted: true })]);
    for (const [args, said] of [
      [["reopen", "--task-id", "dinner"], "That task is already open."],
      [["delete", "--task-id", "gone"], "That task was already deleted."],
      [["close", "--task-id", "done"], "That task was already complete."],
    ]) {
      const result = await list.run(args);
      assert.equal(result.mode, "no_change_needed", args.join(" "));
      assert.equal(result.confirmation, said);
    }
    assert.deepEqual(list.writes, []);
  });
});

describe("a Todoist task in a project others share", () => {
  const SHARED = task("milk", "Köp mjölk", { project_id: "family", description: "Laktosfri", labels: ["butik"], responsible_uid: "someone-else" });
  const CHANGES = [
    ["complete", ["exact-update", "--task-id", "milk", "--action", "complete"], /^Mark this Todoist task that others share as done\?\n"Köp mjölk"\nProject: Familjen\.$/],
    ["complete by id", ["close", "--task-id", "milk"], /^Mark this/],
    ["complete by title", ["exact-update", "--match-content", "köp mjölk", "--action", "complete"], /^Mark this/],
    ["reschedule", ["update", "--task-id", "milk", "--due", "friday"], /^Change this Todoist task that others share\?\n"Köp mjölk"\nProject: Familjen\.\nNew due date: friday$/],
    ["rename and label", ["update", "--task-id", "milk", "--content", "Köp havremjölk", "--label", "mat"], /\nNew title: Köp havremjölk\nNew labels: mat$/],
    ["comment", ["exact-update", "--task-id", "milk", "--action", "comment", "--detail", "två liter"], /^Add this comment to a Todoist task that others share\?\n"Köp mjölk"\nProject: Familjen\.\nComment: två liter$/],
    ["add detail", ["exact-update", "--task-id", "milk", "--action", "append-detail", "--detail", "två liter"], /\nNew description: Laktosfri\n\ntvå liter$/],
    ["delete", ["delete", "--task-id", "milk"], /^Delete this[^]*\nOthers share this project, so it is deleted for them too\.$/],
  ];

  for (const [name, args, question] of CHANGES) {
    it(`${name}: waits for the yes, whoever it is assigned to`, async () => {
      const list = todoist([SHARED]);
      const asked = await list.run(args);
      assertAsked(asked, list, question);
      for (const no of ["nej", "change it to thursday", "ändra den till torsdag", "mark it done when I've bought it", "add it to the other one"]) assert.equal((await answer(list, asked, no)).mode, "not_approved", no);
      assert.deepEqual(list.writes, []);
      assert.equal((await answer(list, asked, "ja", { now: later(3) })).mode, "execute_then_confirm");
      assert.equal(list.writes.length, 1);
    });
  }

  it("carries out exactly the text that was shown, also when it has several lines", async () => {
    const list = todoist([SHARED]);
    const detail = "två liter\n\"eko\" & Dad's $5 card\nJSON";
    const asked = await list.run(["exact-update", "--task-id", "milk", "--action", "comment", "--detail-stdin"], { input: detail });
    await answer(list, asked, "ok");
    assert.equal((await answer(list, asked, "ok")).mode, "approval_required", "one yes adds one comment");
    assert.deepEqual(list.writes, [["POST", "/comments", { task_id: "milk", content: detail }]]);
    const changed = todoist([SHARED]);
    const result = await changed.run(["exact-update", "--task-id", "milk", "--action", "comment"], { reply: { replyText: "ok", proposal: asked.proposal, detail: "tre liter" } });
    assertAsked(result, changed, /Comment: tre liter/);
  });

  it("says which subtasks are completed with it, unless it repeats and only moves on", async () => {
    const child = { ...SHARED, id: "oat", content: "Köp havremjölk", parent_id: "milk" };
    assert.match((await todoist([SHARED, child]).run(["close", "--task-id", "milk"])).text, /\nIts 1 open subtask is completed with it: "Köp havremjölk"\.$/);
    assert.doesNotMatch((await todoist([{ ...SHARED, due: weekly }, child]).run(["close", "--task-id", "milk"])).text, /subtask/);
  });

  it("asks about a task that is someone else's to do, also when nobody shares the project any more", async () => {
    for (const [person, mode] of [["someone-else", "approval_required"], ["me", "execute_then_confirm"]]) {
      for (const args of [["close", "--task-id", "dinner"], ["update", "--task-id", "dinner", "--due", "friday"]]) {
        const list = todoist([{ ...DINNER, responsible_uid: person }]);
        const result = await list.run(args);
        assert.equal(result.mode, mode, `${args[0]}, for ${person}`);
        assert.equal(list.writes.length, person === "me" ? 1 : 0);
      }
    }
  });

  it("takes no yes to one change for another change to the same task", async () => {
    const asked = await todoist([SHARED]).run(["close", "--task-id", "milk"]);
    for (const [args, question] of [[["delete", "--task-id", "milk"], /^Delete this/], [["update", "--task-id", "milk", "--due", "friday"], /^Change this/]]) {
      const list = todoist([SHARED]);
      const result = await list.run(args, { reply: { replyText: "yes", proposal: asked.proposal } });
      assertAsked(result, list, question);
      assert.match(result.guidance, /said yes to something else/);
    }
  });

  it("asks before a new task goes there too, and never for the user's own projects or the Inbox", async () => {
    for (const where of [["--project", "familjen"], ["--project-id", "family"], ["--project", "Familjen", "--section", "Mat"], ["--section-id", "food"]]) {
      const list = todoist([]);
      const asked = await list.run(["add", "--content", "Köp glögg", "--due", "tomorrow", ...where]);
      assertAsked(asked, list, /^Add this Todoist task to a project others share\?\n"Köp glögg"\nProject: Familjen\.\nDue date: tomorrow$/);
      assert.equal((await answer(list, asked, "yes")).mode, "execute_then_confirm");
      assert.deepEqual(list.state.map(({ content }) => content), ["Köp glögg"]);
    }
    for (const where of ['{"parentId":"milk"}', '{"parentId":"milk","projectId":"home"}', '{"sectionId":"food","projectId":"home"}']) {
      const list = todoist([SHARED]);
      assertAsked(await list.run(["add", "--content", "Två liter", "--task-json", where]), list, /project others share/);
    }
    for (const where of [[], ["--project", "Hemma"], ["--project-id", "home"], ["--section-id", "errands"]]) {
      const list = todoist([]);
      const result = await list.run(["add", "--content", "Köp glögg", ...where]);
      assert.equal(result.mode, "execute_then_confirm", where.join(" "));
      assert.equal(list.writes.length, 1);
    }
  });

  it("changes nothing when it can't tell whose task it is", async () => {
    const own = [DINNER, { ...DINNER, id: "lost", project_id: undefined }];
    const unreadable = todoist(own, { fail: (method, path) => (path.startsWith("/projects/") ? 503 : null) });
    await assert.rejects(unreadable.run(["close", "--task-id", "dinner"]), /Todoist API request failed: 503/);
    await assert.rejects(todoist(own).run(["close", "--task-id", "lost"]), /which project/);
    const unread = todoist(own, { fail: (method, path) => (method === "GET" && path.startsWith("/tasks/") ? 503 : null) });
    await assert.rejects(unread.run(["update", "--task-id", "dinner", "--due", "friday"]), /Todoist API request failed: 503/);
    assert.deepEqual([...unreadable.writes, ...unread.writes], []);
    // A team's project, or one that doesn't say whether it is shared, is asked about and not assumed to be the user's own.
    for (const projects of [[{ id: "home", name: "Hemma" }], [{ id: "home", name: "Hemma", is_shared: false, workspace_id: "w1" }]]) {
      const list = todoist(own, { projects });
      assertAsked(await list.run(["close", "--task-id", "dinner"]), list, /^Mark this Todoist task that others may share as done\?/);
      assert.match((await list.run(["delete", "--task-id", "dinner"])).text, /\nOthers may share this project, so it is deleted for them too\.$/);
    }
  });
});

describe("a change to one task of the user's own", () => {
  const OWN = task("own", "Ring pappa", { description: "Om  resan\n\n\n- boka", labels: ["familj"], due: { date: "2026-12-24", string: "24 dec", is_recurring: false } });
  const policy = JSON.parse(readFileSync("config/approval-policy.json", "utf8")).lowRiskTodoistTaskChanges;
  const exact = (action, ...rest) => ["exact-update", "--task-id", "own", "--action", action, ...rest];
  const DIRECT = {
    "rename-task": ["update", "--task-id", "own", "--content", "Ring mamma"],
    "clean-up-formatting": exact("format-description"),
    "clean-up-wording": exact("wording-description", "--replacement-description", "Om resan: boka"),
    "add-detail": exact("append-detail", "--detail", "före lunch"),
    "append-description-or-comment": exact("comment", "--detail", "före lunch"),
    "replace-description": ["update", "--task-id", "own", "--description", "Ny text"],
    "change-due-date": ["update", "--match-content", "ring pappa", "--due", "friday"],
    "add-or-remove-labels": ["update", "--task-id", "own", "--label", "viktigt"],
    "mark-complete": exact("complete"),
  };

  it("covers everything the policy allows without a question", () => {
    assert.deepEqual(Object.keys(DIRECT).sort(), [...policy.allowedWhenExactAndExplicit].sort());
  });

  for (const [name, args] of Object.entries({ ...DIRECT, "mark-complete by id": ["close", "--task-id", "own"] })) {
    it(`${name}: goes straight through, with one look at whose project it is`, async () => {
      const list = todoist([OWN]);
      const result = await list.run(args);
      assert.equal(result.mode, "execute_then_confirm", JSON.stringify(result));
      assert.equal(list.writes.length, 1);
      assert.equal(result.proposal, undefined);
      assert.ok(list.reads.length <= 2, JSON.stringify(list.reads));
    });
  }
});

describe("moving a Todoist task, which this helper can't do", () => {
  it("says so and changes nothing, instead of confirming a move that didn't happen", async () => {
    for (const where of [["--project-id", "family"], ["--project", "Familjen"], ["--section-id", "errands"], ["--section", "Ärenden"], ["--task-json", '{"parentId":"done"}'], ["--project-id", "family", "--due", "friday"]]) {
      const list = todoist([DINNER, DONE]);
      const result = await list.run(["update", "--task-id", "dinner", ...where]);
      assert.equal(result.mode, "clarify", where.join(" "));
      assert.match(result.reason, /can't be moved to another project, section or parent task here, so nothing was changed/);
      assert.deepEqual(list.writes, []);
      const preview = await list.run(["update", "--task-id", "dinner", ...where, "--dry-run"]);
      assert.equal(preview.mode, "clarify");
    }
  });

  it("still makes the other change when the place given is where the task already is", async () => {
    const list = todoist([DINNER]);
    const result = await list.run(["update", "--task-id", "dinner", "--project-id", "home", "--due", "friday"]);
    assert.equal(result.mode, "execute_then_confirm");
    assert.deepEqual(list.writes, [["POST", "/tasks/dinner", { due_string: "friday" }]]);
    assert.equal((await list.run(["update", "--task-id", "dinner", "--project-id", "home"])).mode, "no_change_needed");
  });

  it("offers no approval for what no approval makes possible", async () => {
    for (const action of ["move", "bulk-edit", "shared-update"]) {
      const list = todoist([DINNER]);
      const result = await list.run(["exact-update", "--task-id", "dinner", "--action", action]);
      assert.equal(result.mode, "clarify", action);
      assert.match(result.reason, /one task at a time, and can't move it/);
      assert.deepEqual(list.writes, []);
    }
  });
});

describe("a dry run of a change that needs the yes", () => {
  it("shows the same question, changes nothing even after a yes, and its question can be answered", async () => {
    const list = todoist([DINNER]);
    const preview = await list.run(["delete", "--task-id", "dinner", "--dry-run"]);
    assertAsked(preview, list, /^Delete this Todoist task for good\?/);
    assert.equal(preview.dryRun, true);
    const yes = { replyText: "yes", proposal: preview.proposal };
    const rehearsed = await list.run(["delete", "--task-id", "dinner", "--dry-run"], { reply: yes });
    assert.equal(rehearsed.dryRun, true);
    assert.match(rehearsed.confirmation, /was not changed/);
    assert.deepEqual(list.writes, []);
    await answer(list, preview, "yes");
    assert.deepEqual(list.writes, [["DELETE", "/tasks/dinner"]]);
  });

  it("says when Todoist couldn't be read, so nobody takes the preview for a permission", async () => {
    const list = todoist([DINNER], { fail: () => 503 });
    for (const args of [["delete", "--task-id", "dinner"], ["close", "--task-id", "dinner"], ["update", "--task-id", "dinner", "--due", "friday"]]) {
      const preview = await list.run([...args, "--dry-run"]);
      assert.equal(preview.dryRun, true);
      assert.match(preview.confirmation, args[0] === "delete" ? /was not changed\. It needs the user's yes, and Todoist couldn't be read/ : /was not changed\. Todoist couldn't be read, so this doesn't show whether it needs/);
      assert.match(preview.unread, /503/);
      assert.equal(preview.mode, args[0] === "delete" ? "approval_required" : "execute_then_confirm");
    }
  });
});

describe("the reply to a Todoist question", () => {
  it("arrives as one JSON object with the change's own fields, and nothing else", async () => {
    const list = todoist([DINNER]);
    const run = (args, input) => list.run([...args, "--approval-json-stdin"], { input });
    await assert.rejects(run(["delete", "--task-id", "dinner"], ""), /--approval-json-stdin received empty stdin/);
    await assert.rejects(run(["delete", "--task-id", "dinner"], "yes"), /--approval-json-stdin must be valid JSON/);
    await assert.rejects(run(["delete", "--task-id", "dinner"], '["yes"]'), /must be a JSON object/);
    await assert.rejects(run(["delete", "--task-id", "dinner"], '{"proposal":"ok-1-2"}'), /"replyText"/);
    await assert.rejects(run(["delete", "--task-id", "dinner"], '{"replyText":"yes","dueString":"friday"}'), /delete takes no dueString/);
    await assert.rejects(run(["exact-update", "--task-id", "dinner", "--action", "comment"], '{"replyText":"yes","content":"x"}'), /exact-update takes no content/);
    await assert.rejects(run(["tasks"], '{"replyText":"yes"}'), /tasks takes no --approval-json-stdin/);
    await assert.rejects(run(["exact-update", "--task-id", "dinner", "--action", "comment", "--detail-stdin"], '{"replyText":"yes"}'), /Only one of/);
    assert.deepEqual(list.writes, []);
  });
});

describe("the rules on Todoist changes", () => {
  const scripts = (folder) => readdirSync(folder).flatMap((name) => (statSync(`${folder}/${name}`).isDirectory() ? scripts(`${folder}/${name}`) : name.endsWith(".mjs") ? [`${folder}/${name}`] : []));

  it("can't be passed by another script: only the guarded change and the approved weekly plan write to existing tasks", () => {
    const writers = scripts("scripts").filter((path) => /\.(?:updateTask|addComment|closeTask|reopenTask|deleteTask)\(/.test(readFileSync(path, "utf8")));
    assert.deepEqual(writers, ["scripts/lib/todoist-change.mjs", "scripts/lib/weekly-plan-reconcile.mjs"]);
  });

  it("are written down: each case that needs a yes is held by the code or named as the assistant's to judge", () => {
    const { approvalStillRequiredWhen, enforcedInCode, leftToTheAssistant } = JSON.parse(readFileSync("config/approval-policy.json", "utf8")).lowRiskTodoistTaskChanges;
    assert.deepEqual([...Object.keys(enforcedInCode), ...leftToTheAssistant].sort(), [...approvalStillRequiredWhen].sort());
    const guide = readFileSync("docs/security/approval-model.md", "utf8");
    assert.match(guide, /`scripts\/lib\/todoist-change\.mjs`/);
    assert.match(guide, /Bulk edits, sensitive content and inferred content are for the assistant to notice/);
  });
});
