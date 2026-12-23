// The same reply means the same thing wherever a yes counts: "Joo, näyttää hyvältä" carries out what was shown, and
// anything else in the reply leaves it alone. Every flow is asked and answered for real, on simulated stores.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContractStore, runContractAction } from "../scripts/lib/contracts.mjs";
import { listMemoryEntries, saveMemory } from "../scripts/lib/memory.mjs";
import { listPlaybooks, savePlaybook } from "../scripts/lib/playbooks.mjs";
import { createWatchlistStore, runStockAction } from "../scripts/lib/stock-watchlist.mjs";
import { changeTodoistTask } from "../scripts/lib/todoist-change.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const NOW = new Date("2026-12-23T10:00:00.000Z");

const YES = ["Yes, looks good", "Perfect, go ahead!", "Ja, det ser bra ut", "Ja tack, kör på det", "Joo, näyttää hyvältä", "Joo hyvä, näillä mennään"];
const NOT_A_YES = [
  "Yes, looks good?", "Joo, näyttääkö tuo hyvältä", "Yes, I think so", "Ja, det ser väl bra ut", "Yes, if it's free",
  "Looks good, but no", "Nej, det ser bra ut som det är", "Ei, näyttää hyvältä näin",
  "Looks good, except the last part", "Ja, men ändra datumet", "Joo, mutta vaihda päivä", "Ok thanks",
];

/** In a folder of its own: `ask` shows something and returns how to answer it, `isDone` looks at what became of it. */
async function inFolder(run) {
  const dir = mkdtempSync(join(tmpdir(), "assistant-combined-approvals-"));
  try {
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const VACUUM = { id: "t1", content: "Buy a vacuum cleaner", project_id: "home", user_id: "me", due: null, labels: [] };
const CONTRACT = { category: "car_insurance", provider: "Example Försäkring", currentPrice: { amount: 5400, currency: "SEK", period: "year" }, renewalDate: "2027-03-01", source: { type: "user_message" }, monitor: true };
const SHARE = { companyName: "Example AB", ticker: "EXAM", exchange: "XSTO", shareClass: null, isin: "US5949181045", currency: "SEK", country: "SE", verification: { source: "esma-firds", checkedAt: NOW.toISOString() } };

/** What happens after `reply`: whether the thing that was shown got done. */
const FLOWS = {
  "a sensitive memory": (reply) =>
    inFolder((dir) => {
      const path = join(dir, "preferences.json");
      const entry = { category: "health", key: "knee", value: "knee pain after running", sensitivity: "sensitive" };
      const shown = saveMemory(path, entry, { now: NOW.toISOString() });
      saveMemory(path, entry, { replyText: reply, proposal: shown.proposal, now: NOW.toISOString() });
      return listMemoryEntries(path).length === 1;
    }),
  "a routine": (reply) =>
    inFolder((dir) => {
      const path = join(dir, "preferences.json");
      const routine = { name: "Bad-shot reset", domain: "golf", trigger: "After a bad shot", steps: ["One slow breath", "Name the next target"] };
      const { proposal } = savePlaybook(path, routine, { now: NOW.toISOString() });
      savePlaybook(path, routine, { replyText: reply, proposal, now: NOW.toISOString() });
      return listPlaybooks(path).length === 1;
    }),
  "a contract": (reply) =>
    inFolder((dir) => {
      const store = createContractStore({ stateDir: dir });
      const context = { store, now: NOW, today: "2026-12-23" };
      const { digest } = runContractAction("add", CONTRACT, context);
      runContractAction("add", { ...CONTRACT, approval: { digest, replyText: reply } }, context);
      return store.listWithIssues().records.length === 1;
    }),
  "a stock to follow": (reply) =>
    inFolder((dir) => {
      const store = createWatchlistStore({ stateDir: dir });
      const context = { store, now: NOW, coverage: () => [] };
      const { digest } = runStockAction("add", { security: SHARE }, context);
      runStockAction("add", { security: SHARE, approval: { digest, replyText: reply } }, context);
      return store.listWithIssues().records.length === 1;
    }),
  "deleting a Todoist task": async (reply) => {
    const deleted = [];
    const client = { getProject: async (id) => ({ id, name: "Hemma", is_shared: false }), getTasks: async () => [VACUUM], deleteTask: async (id) => void deleted.push(id) };
    const change = { command: "delete", task: VACUUM };
    const { proposal } = await changeTodoistTask(client, change, { now: NOW });
    await changeTodoistTask(client, change, { reply: { replyText: reply, proposal }, now: NOW });
    return deleted.length === 1;
  },
  "a weekly plan": async (reply) => {
    const week = createWeek();
    try {
      week.at("2026-10-24T07:01:00.000Z");
      await week.run(["propose", "--send"]);
      const result = await week.accept(reply, 1);
      assert.equal(result.status === "applied", week.todoist.tasks.length > 0);
      return result.status === "applied";
    } finally {
      week.cleanup();
    }
  },
  "a change to an applied weekly plan": async (reply) => {
    const week = createWeek();
    try {
      await week.apply();
      week.on("mon");
      const before = week.inTodoist().join();
      await week.approve(await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }), reply);
      return week.inTodoist().join() !== before;
    } finally {
      week.cleanup();
    }
  },
};

describe("a yes in several parts", () => {
  for (const [name, answer] of Object.entries(FLOWS)) {
    it(`carries out ${name}, and nothing less than a yes does`, async () => {
      const wrong = [];
      for (const reply of YES) if (!(await answer(reply))) wrong.push(`not taken as a yes: ${reply}`);
      for (const reply of NOT_A_YES) if (await answer(reply)) wrong.push(`taken as a yes: ${reply}`);
      assert.deepEqual(wrong, []);
    });
  }
});
