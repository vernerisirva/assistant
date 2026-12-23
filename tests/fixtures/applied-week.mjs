import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWeeklyPlanCli } from "../../scripts/weekly-plan.mjs";
import { createWeeklyPlanStore } from "../../scripts/lib/weekly-plan-store.mjs";
import { classifyExistingTask } from "../../scripts/lib/weekly-plan.mjs";
import { fakeTodoist } from "./fake-todoist.mjs";

const schedules = JSON.parse(readFileSync("config/schedules.json", "utf8"));
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** An applied plan in a temporary state directory, with a clock the test sets and the user's own Todoist. `context` goes to every command. */
export function createWeek(context = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "weekly-plan-exact-"));
  const todoist = fakeTodoist();
  const sent = [];
  let clock;
  let planId;
  let telegramDown = false;
  let restore = () => {};
  const run = (argv, extra) =>
    runWeeklyPlanCli(argv, {
      stateDir,
      memoryPath: join(stateDir, "memory.json"),
      env: { TELEGRAM_USER_ID: "1000000001" },
      schedules,
      todoistClient: todoist,
      sendMessage: async (text) => {
        if (telegramDown) throw new Error("telegram: timed out");
        sent.push(text);
        return { messageId: sent.length };
      },
      now: () => clock,
      random: () => "abc123",
      sleep: async () => {},
      retryDelaysMs: [0, 0],
      lockWaitMs: 1_000,
      ...context,
      ...extra,
    });
  const store = createWeeklyPlanStore({ stateDir });
  const plan = () => store.readPlan(planId);
  const dates = () => DAYS.map((_, index) => new Date(Date.parse(`${plan().weekStart}T00:00:00Z`) + index * 86_400_000).toISOString().slice(0, 10));
  const week = {
    stateDir,
    run,
    sent,
    todoist,
    store,
    plan,
    dates,
    /** 10:00 in Stockholm on a day of the plan's week. */
    on(day) {
      clock = new Date(`${dates()[DAYS.indexOf(day)]}T09:00:00.000Z`);
      return week;
    },
    at(iso) {
      clock = new Date(iso);
      return week;
    },
    /** `input` is what the scheduled job gathered. Tasks whose title matches `failing` can't be created when the plan is applied. */
    async apply({ saturday = "2026-10-24", input = {}, revise, failing } = {}) {
      week.at(`${saturday}T07:01:00.000Z`);
      planId = (await run(["propose", "--send", "--input-json", JSON.stringify(input)])).planId;
      if (revise) assert.equal((await run(["revise", "--expect-version", "1", "--changes-json", JSON.stringify(revise)])).version, 2);
      week.at(`${saturday}T19:15:30.000Z`);
      if (failing) for (const { payload } of plan().versions.at(-1).plan.operations) if (failing.test(payload.content)) todoist.failing.add(payload.content);
      await run(["apply-due"]);
      todoist.failing.clear();
      return todoist.tasks.length;
    },
    /** Todoist can't be reached (or answers every call with `error`) until `up()`. */
    down(error = "fetch failed") {
      const { getTasks, getTask, addTask } = todoist;
      const refuse = async () => {
        throw new Error(error);
      };
      restore = () => Object.assign(todoist, { getTasks, getTask, addTask });
      Object.assign(todoist, { getTasks: refuse, getTask: refuse, addTask: refuse });
      return week;
    },
    up() {
      restore();
      restore = () => {};
      return week;
    },
    telegram(works) {
      telegramDown = !works;
      return week;
    },
    /** A plan whose tasks couldn't be created: Todoist is down from its deadline until the checks give up. Returns what the user is told. */
    async fail({ saturday = "2026-10-24", input = {}, revise, error } = {}) {
      week.at(`${saturday}T07:01:00.000Z`);
      planId = (await run(["propose", "--send", "--input-json", JSON.stringify(input)])).planId;
      if (revise) assert.equal((await run(["revise", "--expect-version", "1", "--changes-json", JSON.stringify(revise)])).version, 2);
      week.down(error);
      const told = [];
      for (let check = 0; check < 9; check += 1) {
        clock = new Date(Date.parse(`${saturday}T19:15:30.000Z`) + check * 15 * 60_000);
        told.push((await run(["apply-due"])).text);
      }
      week.up();
      assert.equal(plan().status, "failed");
      assert.equal(todoist.tasks.length, 0);
      assert.deepEqual(told.filter((text) => text !== "NO_REPLY").length, 1);
      return told.find((text) => text !== "NO_REPLY");
    },
    /** A shown plan that isn't applied yet, and a change to it. */
    async propose(changes, { saturday = "2026-10-24", input = {} } = {}) {
      week.at(`${saturday}T07:01:00.000Z`);
      planId = (await run(["propose", "--send", "--input-json", JSON.stringify(input)])).planId;
      return run(["revise", "--expect-version", "1", "--changes-json", JSON.stringify(changes)]);
    },
    /** A plan the user asks for in chat. */
    async ask(input, { saturday = "2026-10-24" } = {}) {
      week.at(`${saturday}T07:01:00.000Z`);
      const shown = await run(["propose", "--reply", "--input-json", JSON.stringify(input)]);
      planId = shown.planId;
      return shown;
    },
    revise: (version, changes) => run(["revise", "--expect-version", String(version), "--changes-json", JSON.stringify(changes)]),
    accept: (reply, version) => run(["accept", "--version", String(version), "--reply-text", reply]),
    keep: (version) => run(["keep", "--version", String(version)]),
    cancel: (reason = "Skip this week") => run(["cancel", "--reason", reason]),
    applyDue: () => run(["apply-due"]),
    show: () => run(["show"]),
    status: () => run(["status"]),
    reconcile: (changes) => run(["reconcile", "--changes-json", JSON.stringify(changes)]),
    approve: (proposal, reply = "Approve") => run(["reconcile-apply", "--proposal-id", proposal.proposalId, "--reply-text", reply]),
    /** Every open task as "activity:day", as Todoist has them. */
    inTodoist: () => todoist.tasks.map((task) => `${classifyExistingTask(task.content) ?? task.content}:${DAYS[dates().indexOf(task.due.date.slice(0, 10))] ?? task.due.date}`).sort(),
    /** What the shown version plans, the same way. */
    planned: (version = plan().currentVersion) => plan().versions.find((entry) => entry.version === version).plan.operations.map((operation) => `${operation.activity}:${DAYS[dates().indexOf(operation.date)]}`).sort(),
    /** The open task a plan operation became: `task("gym:thu")`. */
    task(opId) {
      const [activity, day] = opId.split(":");
      const known = plan().reconciliations?.filter((record) => record.expected).at(-1)?.expected ?? plan().apply.outcomes;
      return todoist.tasks.find((entry) => entry.id === known[`${activity}:${dates()[DAYS.indexOf(day)]}`]?.taskId);
    },
    /** The user moves one of the plan's tasks to another day in Todoist. */
    move(opId, day) {
      const date = dates()[DAYS.indexOf(day)];
      todoist.edit(week.task(opId).id, { due: { date, string: date } });
      return week;
    },
    /** The latest proposal's changes, readable: "gym:thu → gym:sat", "+ stretch:sat", "- golf:fri", "golf:sat". */
    changes() {
      const short = (opId) => opId.replace(/\d{4}-\d\d-\d\d/, (date) => DAYS[dates().indexOf(date)]);
      const record = plan().reconciliations?.at(-1);
      return (record?.changes ?? []).map((change) => ({ create: "+ ", delete: "- ", update: change.fromOpId ? `${short(change.fromOpId)} → ` : "" })[change.action] + short(change.opId)).sort();
    },
    left: () => (plan().reconciliations?.at(-1)?.leftAlone ?? []).map((entry) => `${entry.title}: ${entry.reason}`),
    cleanup: () => rmSync(stateDir, { recursive: true, force: true }),
  };
  return week;
}
