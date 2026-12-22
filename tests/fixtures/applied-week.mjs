import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWeeklyPlanCli } from "../../scripts/weekly-plan.mjs";
import { createWeeklyPlanStore } from "../../scripts/lib/weekly-plan-store.mjs";
import { fakeTodoist } from "./fake-todoist.mjs";

const schedules = JSON.parse(readFileSync("config/schedules.json", "utf8"));
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** An applied plan in a temporary state directory, with a clock the test sets and the user's own Todoist. */
export function createWeek() {
  const stateDir = mkdtempSync(join(tmpdir(), "weekly-plan-exact-"));
  const todoist = fakeTodoist();
  let clock;
  let planId;
  const run = (argv) =>
    runWeeklyPlanCli(argv, {
      stateDir,
      memoryPath: join(stateDir, "memory.json"),
      env: { TELEGRAM_USER_ID: "1000000001" },
      schedules,
      todoistClient: todoist,
      sendMessage: async () => ({ messageId: 1 }),
      now: () => clock,
      random: () => "abc123",
      sleep: async () => {},
      retryDelaysMs: [0, 0],
      lockWaitMs: 1_000,
    });
  const store = createWeeklyPlanStore({ stateDir });
  const plan = () => store.readPlan(planId);
  const dates = () => DAYS.map((_, index) => new Date(Date.parse(`${plan().weekStart}T00:00:00Z`) + index * 86_400_000).toISOString().slice(0, 10));
  const week = {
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
    applyDue: () => run(["apply-due"]),
    show: () => run(["show"]),
    reconcile: (changes) => run(["reconcile", "--changes-json", JSON.stringify(changes)]),
    approve: (proposal, reply = "Approve") => run(["reconcile-apply", "--proposal-id", proposal.proposalId, "--reply-text", reply]),
    /** The open task a plan operation became: `task("gym:thu")`. */
    task(opId) {
      const [activity, day] = opId.split(":");
      const known = plan().reconciliations?.filter((record) => record.expected).at(-1)?.expected ?? plan().apply.outcomes;
      return todoist.tasks.find((entry) => entry.id === known[`${activity}:${dates()[DAYS.indexOf(day)]}`]?.taskId);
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
