import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { runPendingCli } from "../scripts/pending.mjs";
import { TODOIST_TIMEOUT_MS, createTodoistClient } from "../scripts/lib/todoist.mjs";
import { isTransient } from "../scripts/lib/weekly-plan-apply.mjs";
import { createWeeklyPlanStore } from "../scripts/lib/weekly-plan-store.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";
import { MINUTE, createWorld } from "./fixtures/world.mjs";

const lockOf = ({ stateDir }, planId) => join(stateDir, "weekly-plan/locks", `${planId}.lock`);
/** A number no program has: that of one that has just ended. */
const GONE = spawnSync(process.execPath, ["-e", ""]).pid;

/** The lock another run holds or has left: by which process, how many minutes ago it was taken, and how many ago that run last showed a sign of life. */
function leaveLock(path, { pid, taken, seen }) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ pid, token: "another-run", at: new Date(Date.now() - taken * MINUTE).toISOString() }));
  const last = new Date(Date.now() - seen * MINUTE);
  utimesSync(path, last, last);
}

/** Makes the lock a run holds as old as if it had hung for so many minutes, though it still shows signs of life. */
function ageLock(path, minutes) {
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), at: new Date(Date.now() - minutes * MINUTE).toISOString() }));
}

const until = async (condition) => {
  for (let tries = 0; tries < 400 && !condition(); tries += 1) await wait(5);
  assert.ok(condition(), "waited too long");
};
const timedOut = () => Object.assign(new Error("Todoist didn't answer"), { name: "TimeoutError" });

describe("a weekly plan that another run holds", () => {
  let week;
  let planId;
  const DEADLINE = "2026-10-24T19:15:30.000Z";

  beforeEach(async () => {
    week = createWeek({ lockWaitMs: 0 });
    week.at("2026-10-24T07:01:00.000Z");
    ({ planId } = await week.run(["propose", "--send"]));
    week.at(DEADLINE);
  });
  afterEach(() => week.cleanup());

  const plan = () => week.store.readPlan(planId);
  const lock = () => lockOf(week, planId);
  const planned = () => plan().versions[0].plan.operations.length;
  const createdOnce = () => {
    const keys = week.todoist.tasks.map((task) => `${task.content} ${task.due.date}`);
    assert.equal(new Set(keys).size, keys.length, "no task exists twice");
    assert.equal(keys.length, planned(), "every task exists");
  };

  describe("is created, though that run never finished", () => {
    for (const [name, left] of [
      ["the run was killed, and another program has its number by now", { pid: process.pid, taken: 6 * 60, seen: 6 * 60 }],
      ["the run was killed a few minutes ago", { pid: GONE, taken: 8, seen: 3 }],
      ["the run is still there, but has hung", { pid: process.pid, taken: 25, seen: 0 }],
      ["the computer slept in the middle of the run", { pid: process.pid, taken: 18, seen: 16 }],
      ["the lock is from the future, because the clock was wrong", { pid: process.pid, taken: -3 * 60, seen: -3 * 60 }],
    ]) {
      it(name, async () => {
        leaveLock(lock(), left);
        assert.match((await week.applyDue()).text, /^Applied weekly plan · /);
        assert.equal(plan().status, "applied");
        createdOnce();
        assert.equal(existsSync(lock()), false);
      });
    }

    it("also when you say OK in the chat", async () => {
      leaveLock(lock(), { pid: process.pid, taken: 25, seen: 0 });
      assert.equal((await week.accept("OK", 1)).status, "applied");
      createdOnce();
    });
  });

  describe("is left to that run while it may be at work", () => {
    for (const [name, held] of [
      ["it started five minutes ago", { pid: process.pid, taken: 5, seen: 0 }],
      ["it was killed seconds ago, and its last request may still arrive", { pid: GONE, taken: 1, seen: 0.5 }],
    ]) {
      it(name, async () => {
        leaveLock(lock(), held);
        const result = await week.applyDue();
        assert.deepEqual(result, { text: "NO_REPLY", failures: 0 });
        assert.equal(week.todoist.calls.addTask.length, 0);
        assert.equal(JSON.parse(readFileSync(lock(), "utf8")).token, "another-run");
        await assert.rejects(week.accept("OK", 1), { code: "PLAN_LOCKED" });
      });
    }
  });

  describe("when the run that hung comes back", () => {
    /** A run at the deadline that hangs in its `nth` call of `method`, and is let go once another run has taken over. */
    async function hangs(method, nth, letGo) {
      const real = week.todoist[method];
      let calls = 0;
      let go;
      const gate = new Promise((resolve) => (go = resolve));
      const todoistClient = {
        ...week.todoist,
        [method]: async (...args) => {
          calls += 1;
          if (calls !== nth) return real(...args);
          const early = method === "getTasks" ? await real() : null;
          await gate;
          return letGo(early);
        },
      };
      const run = week.run(["apply-due"], { todoistClient });
      await until(() => calls === nth);
      ageLock(lock(), 25);
      return { run, go };
    }

    for (const [name, method, nth, letGo] of [
      ["it had read Todoist before anything was created", "getTasks", 1, (early) => early],
      ["it was creating its first task", "addTask", 1, () => Promise.reject(timedOut())],
      ["it was creating its fourth task", "addTask", 4, () => Promise.reject(timedOut())],
    ]) {
      it(`${name}: it creates nothing more, and the plan stays as the other run left it`, { timeout: 10_000 }, async () => {
        const hung = await hangs(method, nth, letGo);
        week.at("2026-10-24T19:30:30.000Z");
        assert.match((await week.applyDue()).text, /^Applied weekly plan · /);
        createdOnce();
        const asLeft = plan();
        const { length } = week.todoist.calls.addTask;

        hung.go();
        assert.deepEqual(await hung.run, { text: "NO_REPLY", failures: 0 }, "the other run has told the user");
        assert.equal(week.todoist.calls.addTask.length, length);
        assert.deepEqual(plan(), asLeft);
        createdOnce();
      });
    }

    it("an approved change that hung makes no more changes either", { timeout: 10_000 }, async () => {
      await week.applyDue();
      week.at("2026-10-28T09:00:00.000Z");
      const proposal = await week.run(["reconcile", "--changes-json", JSON.stringify({ skipDays: ["friday"] })]);
      const { deleteTask } = week.todoist;
      let go;
      const gate = new Promise((resolve) => (go = resolve));
      let calls = 0;
      const approve = (extra) => week.run(["reconcile-apply", "--proposal-id", proposal.proposalId, "--reply-text", "Approve"], extra);
      const hung = approve({
        todoistClient: {
          ...week.todoist,
          deleteTask: async (id) => {
            calls += 1;
            if (calls === 2) await gate;
            return deleteTask(id);
          },
        },
      });
      await until(() => calls === 2);
      ageLock(lock(), 25);
      const second = await approve();
      assert.equal(second.status, "applied");
      const asLeft = plan();
      go();
      await assert.rejects(hung, { code: "PLAN_LOCKED" });
      assert.equal(calls, 2, "it stopped where it was");
      assert.deepEqual(plan(), asLeft);
    });

    it("its signs of life don't keep the other run's lock fresh, and it writes nothing", async () => {
      const first = createWeeklyPlanStore({ stateDir: week.stateDir, lockHeartbeatMs: 5 });
      const second = createWeeklyPlanStore({ stateDir: week.stateDir });
      let tookOver = false;
      const hung = first.withPlanLock(planId, async () => {
        ageLock(lock(), 25);
        await second.withPlanLock(planId, async () => {
          const old = new Date(Date.now() - 10 * MINUTE);
          utimesSync(lock(), old, old);
          await wait(40);
          assert.ok(Date.now() - statSync(lock()).mtimeMs > 9 * MINUTE);
          tookOver = true;
        });
        first.writePlan({ ...first.readPlan(planId), status: "cancelled" });
      });
      await assert.rejects(hung, { code: "PLAN_LOCKED" });
      assert.ok(tookOver);
      assert.equal(plan().status, "pending");
    });
  });

  it("tells a change that is being made from one that was cut off, whatever program has the run's number now", () => {
    leaveLock(lock(), { pid: process.pid, taken: 1, seen: 0 });
    assert.equal(week.store.isBusy(planId), true);
    leaveLock(lock(), { pid: process.pid, taken: 6 * 60, seen: 6 * 60 });
    assert.equal(week.store.isBusy(planId), false);
    leaveLock(lock(), { pid: GONE, taken: 1, seen: 0 });
    assert.equal(week.store.isBusy(planId), false);
  });
});

describe("a weekly plan that is late", () => {
  let week;
  let planId;

  beforeEach(async () => {
    week = createWeek();
    week.at("2026-10-24T07:01:00.000Z");
    ({ planId } = await week.run(["propose", "--send"]));
  });
  afterEach(() => week.cleanup());

  const pendingItem = async (now) => (await runPendingCli([], { env: {}, stateDir: week.stateDir, now: new Date(now) })).items.find((item) => item.type === "weekly_plan");

  it("isn't said to be created at a time that has passed", async () => {
    week.at("2026-10-24T19:20:00.000Z");
    const { telegramText } = await week.status();
    assert.match(telegramText, /^Weekly plan for 26 Oct–1 Nov \(v1\) is about to be created: your time to look at it ended at 21:15 on Saturday 24 Oct\. You can still change or cancel it\.$/m);
    assert.doesNotMatch(telegramText, /I'll create its tasks at/);
  });

  it("says why, and what you can do, when Todoist can't be reached", async () => {
    week.at("2026-10-24T19:15:30.000Z").down("Todoist API request failed: 503");
    await week.applyDue();
    week.at("2026-10-24T19:30:30.000Z");
    await week.applyDue();
    const late =
      /should have been created at 21:15 on Saturday 24 Oct, and that hasn't worked yet \(2 tries; last error: Todoist API request failed: 503\)/;
    const { telegramText } = await week.status();
    assert.match(telegramText, late);
    assert.match(telegramText, /tried again every 15 minutes[^]*Reply OK to create it now, or change or cancel it/);
    const item = await pendingItem("2026-10-24T19:31:00.000Z");
    assert.match(item.detail, /should have been created at 21:15 on Saturday 24 Oct, and that hasn't worked yet \(2 tries/);
    assert.match(item.requiredAction, /Reply OK/);
  });

  it("says so when no check has come for a long time", async () => {
    week.at("2026-10-25T08:00:00.000Z");
    assert.match((await week.status()).telegramText, /\(v1\) should have been created at 21:15 on Saturday 24 Oct, and hasn't been yet\. Reply OK to create it now, or change or cancel it\.$/m);
    assert.match((await pendingItem("2026-10-25T08:00:00.000Z")).detail, /hasn't been yet/);
  });

  it("isn't said to be underway when the run that created it has stopped", async () => {
    week.at("2026-10-24T19:15:30.000Z");
    let calls = 0;
    const { addTask } = week.todoist;
    const store = createWeeklyPlanStore({ stateDir: week.stateDir });
    const killed = {
      ...store,
      writePlan(document) {
        if (calls >= 2) throw new Error("killed");
        return store.writePlan(document);
      },
      mutatePlan: () => Promise.reject(new Error("killed")),
    };
    await week.run(["apply-due"], { store: killed, todoistClient: { ...week.todoist, addTask: async (...args) => ((calls += 1), addTask(...args)) } });
    assert.equal(week.store.readPlan(planId).status, "applying");
    const { telegramText } = await week.status();
    assert.match(telegramText, /^Weekly plan for 26 Oct–1 Nov \(v1\) was being created when that run stopped\. The next check goes on with it, and creates nothing twice\.$/m);
    assert.match((await runPendingCli([], { env: {}, stateDir: week.stateDir, now: new Date("2026-10-24T19:20:00.000Z") })).telegramText, /was being created when that run stopped/);

    leaveLock(lockOf(week, planId), { pid: process.pid, taken: 1, seen: 0 });
    assert.match((await week.status()).telegramText, /is being applied now/);
  });
});

describe("a check that can't create the plan because of an error", () => {
  let world;
  beforeEach(async () => {
    world = createWorld();
    await world.weeklyPlan(["propose", "--send"]);
    world.chat = [];
  });
  afterEach(() => world.cleanup());

  /** Plans that can't be marked as being created for as long as `isBroken()` says so. */
  function storeWithError(isBroken) {
    const store = createWeeklyPlanStore({ stateDir: world.stateDir });
    return {
      ...store,
      writePlan(document) {
        if (isBroken() && document.status === "applying") throw new Error("Something is broken");
        return store.writePlan(document);
      },
    };
  }

  it("tries again quietly, and tells you once, with what you can do, when it gives up", async () => {
    await world.checksUntil("2026-12-27T09:00:00.000Z", { store: storeWithError(() => true) });
    assert.equal(world.plan().status, "failed");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /Weekly plan could not be applied · [^]*Something is broken[^]*Reply OK and I.ll create it now/);
    assert.equal(world.todoist.calls.addTask.length, 0);
  });

  it("goes on by itself once the error is gone, and you hear only that the plan is created", async () => {
    let broken = true;
    const store = storeWithError(() => broken);
    await world.checksUntil("2026-12-26T20:15:00.000Z", { store });
    broken = false;
    await world.checksUntil("2026-12-26T20:45:00.000Z", { store });
    assert.equal(world.plan().status, "applied");
    assert.equal(world.chat.length, 1);
    assert.match(world.chat[0], /^Applied weekly plan · /);
  });

  it("looks again every quarter of an hour, however long the error lasts", async () => {
    let broken = true;
    const store = storeWithError(() => broken);
    await world.checksUntil("2026-12-26T21:30:00.000Z", { store });
    assert.equal(world.plan().applyDeferrals.count, 7);
    broken = false;
    await world.checksUntil("2026-12-26T21:45:00.000Z", { store });
    assert.equal(world.plan().status, "applied");
  });

  it("tells you once a day, not at every check, when nothing can be written", { skip: process.getuid?.() === 0 && "root can write anywhere" }, async () => {
    const plans = join(world.stateDir, "weekly-plan/plans");
    await world.checksUntil("2026-12-26T19:45:00.000Z");
    chmodSync(plans, 0o500);
    try {
      await world.checksUntil("2026-12-27T18:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.equal(world.chat[0], "Weekly plan 2026-W53 could not be applied: EACCES: permission denied");
      await world.checksUntil("2026-12-28T12:00:00.000Z");
      assert.equal(world.chat.length, 2);
    } finally {
      chmodSync(plans, 0o700);
    }
  });

  it("tells you once in the morning when that began at night", { skip: process.getuid?.() === 0 && "root can write anywhere" }, async () => {
    const plans = join(world.stateDir, "weekly-plan/plans");
    const [name] = readdirSync(plans);
    writeFileSync(join(plans, name), JSON.stringify({ ...world.plan(), reviewDeadline: "2026-12-26T22:00:00.000Z" }));
    chmodSync(plans, 0o500);
    try {
      await world.checksUntil("2026-12-27T05:45:00.000Z");
      assert.deepEqual(world.chat, []);
      assert.equal(world.outbox.read().length, 1);
      await world.checksUntil("2026-12-27T18:00:00.000Z");
      assert.equal(world.chat.length, 1);
      assert.equal(world.chat[0].match(/could not be applied/g).length, 1);
    } finally {
      chmodSync(plans, 0o700);
    }
  });
});

describe("a request to Todoist", () => {
  let server;
  let baseUrl;
  let requests;
  beforeEach(async () => {
    requests = [];
    server = createServer((request, response) => {
      requests.push(request.url);
      // Half an answer, and then nothing.
      if (request.url.startsWith("/half")) response.writeHead(200, { "Content-Type": "application/json" }).write('{"results": [');
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  for (const [name, path] of [["no answer", ""], ["half an answer", "/half"]]) {
    it(`is given up after a while with ${name}, as something to try again`, { timeout: 5_000 }, async () => {
      const client = createTodoistClient({ token: "test-token", baseUrl: `${baseUrl}${path}`, timeoutMs: 60 });
      const started = Date.now();
      const reading = await client.getTasks({}).catch((error) => error);
      assert.equal(reading.message, "Todoist didn't answer within 0.06 seconds.");
      const adding = await client.addTask({ content: "Read" }).catch((error) => error);
      assert.equal(adding.message, "Todoist didn't answer within 0.06 seconds, so it isn't known whether the change was made.");
      assert.ok(isTransient(reading) && isTransient(adding));
      assert.ok(Date.now() - started < 5_000);
      assert.equal(requests.length, 2);
    });
  }

  it("has half a minute, whichever request it is", async () => {
    assert.equal(TODOIST_TIMEOUT_MS, 30_000);
    const signals = [];
    const client = createTodoistClient({ token: "test-token", fetchImpl: async (_url, { signal }) => (signals.push(signal), new Response('{"results": []}')) });
    await client.getTasks({});
    await client.addTask({ content: "Read" });
    await client.closeTask("1");
    assert.deepEqual(signals.map((signal) => signal instanceof AbortSignal), [true, true, true]);
  });
});
