/**
 * Tasks in Todoist projects that others share. They count for the user's weekly plan only when they are assigned to them:
 * not what others have to do there, and not what nobody has taken. In the projects only the user has, everything counts.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getTasksWithOwner } from "../scripts/lib/todoist-own.mjs";
import { evaluateExisting } from "../scripts/lib/weekly-plan-apply.mjs";
import { runTodoistCli } from "../scripts/todoist.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const SATURDAY = "2026-10-24T07:01:00.000Z";
const TUESDAY = "2026-10-27";
const HOME = { project_id: "home" };
const NOT_THE_USERS = [
  ["that someone else has", { ...HOME, responsible_uid: "sam" }],
  ["that nobody has taken", { ...HOME, responsible_uid: null }],
  ["that someone else still has, after the project stopped being shared", { project_id: "old", responsible_uid: "sam" }],
];
const THE_USERS = [
  ["that is assigned to them", { ...HOME, responsible_uid: "me" }],
  ["in a project only they have", { project_id: "private" }],
  ["in their Inbox", {}],
];

describe("a weekly plan and projects others share", () => {
  let week;
  beforeEach(() => {
    week = createWeek();
    week.todoist.projects.push({ id: "home", name: "Home", is_shared: true }, { id: "private", name: "Own things", is_shared: false }, { id: "old", name: "Old flat", is_shared: false });
  });
  afterEach(() => week.cleanup());
  const counted = () => week.plan().versions.at(-1).inputs.existing.map(({ title }) => title);
  const gym = () => week.plan().versions.at(-1).plan.operations.filter(({ activity }) => activity === "gym");

  for (const [whose, more] of NOT_THE_USERS) {
    it(`a task ${whose} isn't counted`, async () => {
      week.todoist.addOwn("Groceries for the party", TUESDAY, more);
      week.todoist.addOwn("Gym", TUESDAY, more);
      const { telegramText } = await week.ask({});
      assert.deepEqual(counted(), []);
      assert.match(week.planned().join(" "), /shopping:/, "the plan has its own grocery list");
      assert.equal(gym().length, 2);
      assert.doesNotMatch(telegramText, /party|already in Todoist/);
    });
  }

  for (const [whose, more] of THE_USERS) {
    it(`a task ${whose} is counted`, async () => {
      week.todoist.addOwn("Groceries for the party", TUESDAY, more);
      week.todoist.addOwn("Gym", TUESDAY, more);
      const { telegramText } = await week.ask({});
      assert.deepEqual(counted(), ["Groceries for the party", "Gym"]);
      assert.doesNotMatch(week.planned().join(" "), /shopping:/);
      assert.equal(gym().length, 1);
      assert.match(telegramText, /A grocery task is already in Todoist \(Groceries for the party\)/);
    });
  }

  it("creates its own task next to someone else's with the same name and day", async () => {
    await week.ask({});
    const [first, second] = gym();
    week.todoist.addOwn(first.payload.content, first.date, { ...HOME, responsible_uid: "sam" });
    week.todoist.addOwn(second.payload.content, second.date, { ...HOME, responsible_uid: "me" });
    await week.accept("OK", 1);
    const { outcomes } = week.plan().apply;
    assert.deepEqual([outcomes[first.opId].status, outcomes[second.opId].status], ["created", "already_exists"]);
  });

  it("made without Todoist waits for an OK only because of the user's own tasks", async () => {
    for (const [more, status] of [[{ ...HOME, responsible_uid: "sam" }, "applied"], [{ ...HOME, responsible_uid: "me" }, "pending"]]) {
      const other = createWeek();
      other.todoist.projects.push({ id: "home", name: "Home", is_shared: true });
      try {
        other.down();
        await other.ask({});
        other.up();
        other.todoist.addOwn("Gym", TUESDAY, more);
        other.at("2026-10-24T19:15:30.000Z");
        await other.applyDue();
        assert.equal(other.plan().status, status);
      } finally {
        other.cleanup();
      }
    }
  });

  it("can't tell whose the tasks are when Todoist doesn't say which projects are shared, or who the user is, and says so", async () => {
    const refuse = async () => {
      throw new Error("Todoist API request failed: 503 Service unavailable");
    };
    for (const method of ["getProjects", "getUser"]) {
      const other = createWeek();
      try {
        other.todoist.projects.push({ id: "home", name: "Home", is_shared: true });
        other.todoist.addOwn("Gym", TUESDAY, { ...HOME, responsible_uid: "me" });
        Object.assign(other.todoist, { [method]: refuse });
        const { telegramText } = await other.ask({});
        assert.match(telegramText, /I couldn't retrieve your Todoist tasks, so I can't safely rule out duplicates/, method);
      } finally {
        other.cleanup();
      }
    }
  });

  it("never assumes a project is only theirs when Todoist doesn't say so", async () => {
    const readBy = (task, project) => getTasksWithOwner({ getTasks: async () => [task], getProjects: async () => (project ? [project] : []), getUser: async () => ({ id: "me" }) });
    const nobodys = { id: "1", content: "Gym", project_id: "home", responsible_uid: null };
    for (const project of [null, { id: "home" }, { id: "home", is_shared: null }, { id: "home", is_shared: "false" }]) {
      await assert.rejects(readBy(nobodys, project), /doesn't say whether others share the project/, JSON.stringify(project));
      // Who has a task settles it, whatever its project is.
      assert.equal((await readBy({ ...nobodys, responsible_uid: "me" }, project))[0].notTheirs, undefined);
      assert.equal((await readBy({ ...nobodys, responsible_uid: "sam" }, project))[0].notTheirs, "It is assigned to someone else.");
    }
    week.todoist.projects.find(({ id }) => id === "home").is_shared = undefined;
    week.todoist.addOwn("Gym", TUESDAY, HOME);
    assert.match((await week.ask({})).telegramText, /I couldn't retrieve your Todoist tasks, so I can't safely rule out duplicates/);
  });

  it("asks who the user is only when a task is assigned to somebody", async () => {
    let asked = 0;
    const { getUser } = week.todoist;
    week.todoist.getUser = async () => {
      asked += 1;
      return getUser();
    };
    week.todoist.addOwn("Gym", TUESDAY, { ...HOME });
    await week.ask({});
    assert.equal(asked, 0);
  });

  describe("once its tasks are made", () => {
    const SAMS = { ...HOME, responsible_uid: "sam" };
    const weekday = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long" }).toLowerCase();
    const changes = () => week.plan().reconciliations.at(-1).changes;
    /** The day before the week begins, with every task of the plan made. */
    async function made() {
      await week.apply();
      week.at("2026-10-25T09:00:00.000Z");
    }
    /** Asks for gym on a day that has none, with a task there. */
    async function moveGymOnto(more) {
      await made();
      const taken = new Set(gym().map(({ date }) => date));
      const free = week.dates().find((date) => !taken.has(date));
      week.todoist.addOwn("Gym with the neighbours", free, more);
      return week.reconcile({ add: [{ activity: "gym", day: weekday(free) }] });
    }

    it("someone else's session doesn't stand in the way of a new one", async () => {
      assert.doesNotMatch((await moveGymOnto(SAMS)).telegramText, /neighbours/);
      const [{ action, date, payload }] = changes();
      assert.equal(action, "create");
      // Nor does one with the very same name, or one that turns up before the yes.
      week.todoist.addOwn(payload.content, date, SAMS);
      const proposal = await week.reconcile({ add: [{ activity: "gym", day: weekday(date) }] });
      assert.deepEqual(changes().map((change) => change.action), ["create"]);
      week.todoist.addOwn(payload.content, date, HOME);
      assert.equal((await week.approve(proposal)).status, "applied");
      assert.equal(week.todoist.tasks.filter((task) => task.content === payload.content && task.project_id === "inbox").length, 1);
    });

    it("someone else's task isn't taken for one whose create was cut off", async () => {
      const proposal = await moveGymOnto(SAMS);
      const document = week.plan();
      const record = document.reconciliations.at(-1);
      const [create] = record.changes;
      week.store.writePlan({ ...document, reconciliations: [{ ...record, status: "applying", approvedAt: record.createdAt, outcomes: { [create.id]: { status: "in_progress" } } }] });
      week.todoist.addOwn(create.payload.content, create.date, SAMS);
      await week.approve(proposal);
      const outcome = week.plan().reconciliations.at(-1).outcomes[create.id];
      assert.deepEqual([outcome.status, outcome.recovered], ["done", undefined]);
    });

    it("the rest of the week is planned again without looking at others' sessions", async () => {
      await made();
      const [{ date }] = gym();
      for (const day of week.dates()) week.todoist.addOwn("Gym class", day, SAMS);
      await week.reconcile({ skipDays: [weekday(date)], replan: `Skip ${weekday(date)} and plan the rest of the week again` });
      const moved = changes().filter(({ activity, fromOpId }) => activity === "gym" && fromOpId === `gym:${date}`);
      assert.equal(moved.length, 1, "the session finds another day");
    });

    it("the user's own session does", async () => {
      const proposal = await moveGymOnto({ ...HOME, responsible_uid: "me" });
      assert.equal(proposal.status, "unchanged");
      assert.match(proposal.telegramText, /neighbours/);
    });

    it("a session of the plan's own that the user moves to another day still counts there, also in a shared project", async () => {
      await made();
      const taken = new Set(gym().map(({ date }) => date));
      const free = week.dates().find((date) => !taken.has(date));
      const { taskId } = week.plan().apply.outcomes[gym()[0].opId];
      week.todoist.edit(taskId, { ...HOME, due: { date: free, string: free } });
      const proposal = await week.reconcile({ add: [{ activity: "gym", day: weekday(free) }] });
      assert.equal(proposal.status, "unchanged", "no second session that day");
      // Given to someone else, it is theirs, and the day is free.
      week.todoist.edit(taskId, SAMS);
      await week.reconcile({ add: [{ activity: "gym", day: weekday(free) }] });
      assert.deepEqual(changes().map(({ action, date }) => [action, date]), [["create", free]]);
    });

    it("and stops a yes when the user moves it to the new session's day first", async () => {
      await made();
      const taken = new Set(gym().map(({ date }) => date));
      const free = week.dates().find((date) => !taken.has(date));
      const { taskId } = week.plan().apply.outcomes[gym()[0].opId];
      week.todoist.edit(taskId, HOME);
      const proposal = await week.reconcile({ add: [{ activity: "gym", day: weekday(free) }] });
      assert.deepEqual(changes().map(({ action, date }) => [action, date]), [["create", free]]);
      week.todoist.edit(taskId, { due: { date: free, string: free } });
      const { status, telegramText } = await week.approve(proposal);
      assert.equal(status, "stale");
      assert.match(telegramText, /is in Todoist now\./);
    });

    it("a task the user puts into a shared project stays the plan's", async () => {
      await made();
      const [{ opId, date }] = gym();
      const { taskId } = week.plan().apply.outcomes[opId];
      week.todoist.edit(taskId, HOME);
      await week.reconcile({ skip: [{ activity: "gym", day: weekday(date) }] });
      assert.deepEqual(changes().map((change) => [change.action, change.taskId]), [["delete", taskId]]);
    });

    it("a task of the plan that the user gives to someone else is theirs to keep, and one the user takes stays the plan's", async () => {
      await made();
      const [{ opId, date }] = gym();
      const { taskId } = week.plan().apply.outcomes[opId];
      const skipIt = () => week.reconcile({ skip: [{ activity: "gym", day: weekday(date) }] });
      week.todoist.edit(taskId, { ...HOME, responsible_uid: "me" });
      const proposal = await skipIt();
      assert.deepEqual(changes().map((change) => [change.action, change.taskId]), [["delete", taskId]]);
      // Sam takes it before the yes.
      week.todoist.edit(taskId, SAMS);
      const stale = await week.approve(proposal);
      assert.match(stale.telegramText, /nothing was changed:\n• .+ was changed\./);
      const again = await skipIt();
      assert.equal(again.status, "unchanged");
      assert.match(again.telegramText, /changed in Todoist since the plan made it/);
      assert.ok(week.todoist.tasks.some(({ id }) => id === taskId), "it is still there");
    });
  });
});

describe("a plan that puts its tasks into a project others share", () => {
  const operation = { activity: "gym", date: TUESDAY, payload: { content: "Gym", due_string: TUESDAY, project_id: "home" } };
  const there = { id: "1", content: "Gym", project_id: "home", notTheirs: "It is in a project others share, and nobody has it.", due: { date: TUESDAY, string: TUESDAY } };

  it("finds its own ones there, so a create that was cut off isn't made twice", () => {
    assert.deepEqual(evaluateExisting(operation, [there]), { kind: "exists", taskId: "1" });
    assert.equal(evaluateExisting(operation, [{ ...there, project_id: "work" }]).kind, "none");
    assert.equal(evaluateExisting({ ...operation, payload: { ...operation.payload, project_id: undefined } }, [there]).kind, "none");
    assert.equal(evaluateExisting(operation, [{ ...there, notTheirs: "It is assigned to someone else." }]).kind, "none", "someone else's there is still theirs");
  });
});

describe("the list of tasks", () => {
  it("says which ones aren't the user's to do, and leaves the others as Todoist has them", async () => {
    const own = { id: "1", content: "Gym", project_id: "inbox", responsible_uid: null };
    const tasks = [own, { id: "2", content: "Vacuum", project_id: "home", responsible_uid: "sam" }, { id: "3", content: "Buy lamps", project_id: "home", responsible_uid: null }, { id: "4", content: "Sell the sofa", project_id: "home", responsible_uid: "me" }];
    const client = {
      getTasks: async (options) => (assert.deepEqual(options, { filter: "today" }), tasks),
      getProjects: async () => [{ id: "inbox", is_shared: false }, { id: "home", is_shared: true }],
      getUser: async () => ({ id: "me" }),
    };
    const reasons = [undefined, "It is assigned to someone else.", "It is in a project others share, and nobody has it.", undefined];
    const owned = await getTasksWithOwner(client, { filter: "today" });
    assert.equal(owned[0], own);
    assert.deepEqual(owned.map(({ notTheirs }) => notTheirs), reasons);
    const listed = await runTodoistCli(["tasks", "--filter", "today"], { client });
    assert.deepEqual(listed.tasks.map(({ id, notTheirs }) => [id, notTheirs]), reasons.map((reason, index) => [String(index + 1), reason]));
  });
});
