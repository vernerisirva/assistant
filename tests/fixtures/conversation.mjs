/**
 * A chat in which Hilla asks for a yes, and every kind of question it can ask, on simulated stores. The logs of what was
 * asked (open-questions.mjs) and of what was decided (approval-log.mjs) are kept as in the real commands.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApprovalLog, withDecisions } from "../../scripts/lib/approval-log.mjs";
import { createContractStore, runContractAction } from "../../scripts/lib/contracts.mjs";
import { createDecisionStore, runDecisionAction } from "../../scripts/lib/decision-register.mjs";
import { listMemoryEntries, saveMemory, unprotectMemory } from "../../scripts/lib/memory.mjs";
import { createQuestionLog } from "../../scripts/lib/open-questions.mjs";
import { listPlaybooks, savePlaybook } from "../../scripts/lib/playbooks.mjs";
import { createWatchlistStore, runStockAction } from "../../scripts/lib/stock-watchlist.mjs";
import { changeTodoistTask } from "../../scripts/lib/todoist-change.mjs";
import { createWeek } from "./applied-week.mjs";

export const START = Date.parse("2026-10-26T09:00:00.000Z");

/**
 * One chat with one log of what was asked. Each message of the user's starts a turn, ten seconds after the last. A second
 * try at the same message starts one too. A scheduled job runs in none, and a minute passes.
 */
export async function withChat(run) {
  const dir = mkdtempSync(join(tmpdir(), "assistant-open-questions-"));
  const cleanups = [() => rmSync(dir, { recursive: true, force: true })];
  let turn = 1;
  let message = 1;
  let isJob = false;
  let at = START;
  const file = join(dir, "approvals/questions.json");
  const written = [];
  const decisions = createApprovalLog({ file: () => join(dir, "approvals/decisions.jsonl") });
  const chat = {
    dir,
    file,
    cleanups,
    questions: withDecisions(createQuestionLog({ file: () => file, turn: () => (isJob ? null : { id: `turn-${turn}`, message: `message-${message}` }), said: (since) => written.filter((one) => one.at > since).map(({ text }) => text) }), decisions),
    decisions: () => decisions.list({ now: at }),
    now: () => new Date(at),
    message(minutes = 1 / 6) {
      turn += 1;
      message += 1;
      at += minutes * 60_000;
    },
    /** What the user wrote in this message, as OpenClaw's record of the chat has it. */
    wrote: (text) => void written.push({ at, text }),
    /** The model failed halfway, and another one answers the same message from the start. */
    secondTry(minutes = 1 / 6) {
      turn += 1;
      at += minutes * 60_000;
    },
    async job(work) {
      isJob = true;
      try {
        return await work();
      } finally {
        isJob = false;
        at += 60_000;
      }
    },
  };
  try {
    return await run(chat);
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
}

export const SHARE = { companyName: "Example AB", ticker: "EXAM", exchange: "XSTO", shareClass: null, isin: "US5949181045", currency: "SEK", country: "SE", verification: { source: "esma-firds", checkedAt: "2026-10-26T08:00:00.000Z" } };
export const contract = (provider) => ({ category: "car_insurance", provider, currentPrice: { amount: 5400, currency: "SEK", period: "year" }, renewalDate: "2027-03-01", source: { type: "user_message" }, monitor: true });
/** What the skills say to show a new preview for. */
const isPreviewNeeded = ({ status }) => ["changed_since_preview", "ask_again"].includes(status);
export const task = (id, content) => ({ id, content, project_id: "home", user_id: "me", due: null, labels: [] });

/**
 * What can be asked. Each has `ask`, `answer(reply)` as the assistant passes it on, with the id it was last given, and
 * `isDone`. A no goes the same way, but for a plan (`refuse`).
 */
export const FLOWS = {
  "a sensitive memory": (chat, { value = "knee pain after running" } = {}) => {
    const path = join(chat.dir, "preferences.json");
    let proposal;
    const run = (replyText) => {
      const result = saveMemory(path, { category: "health", key: value.split(" ")[0], value, sensitivity: "sensitive" }, { replyText, proposal, questions: chat.questions, now: chat.now().toISOString() });
      proposal = result.proposal ?? proposal;
      return result;
    };
    return { ask: () => run(), answer: run, isDone: () => listMemoryEntries(path).some((entry) => entry.value === value) };
  },
  "making a memory ordinary": (chat) => {
    const path = join(chat.dir, "other", "preferences.json");
    const entry = { category: "health", key: "sleep", value: "sleeps badly before trips", sensitivity: "sensitive" };
    const now = "2026-10-20T09:00:00.000Z";
    const { entry: saved } = saveMemory(path, entry, { replyText: "Yes", proposal: saveMemory(path, entry, { now }).proposal, now });
    let proposal;
    const run = (replyText) => {
      const result = unprotectMemory(path, saved.id, { replyText, proposal, questions: chat.questions, now: chat.now().toISOString() });
      proposal = result.proposal ?? proposal;
      return result;
    };
    return { ask: () => run(), answer: run, isDone: () => listMemoryEntries(path)[0].sensitivity === "low" };
  },
  "a routine": (chat) => {
    const path = join(chat.dir, "routines", "preferences.json");
    let proposal;
    const run = (replyText) => {
      const result = savePlaybook(path, { name: "Bad-shot reset", domain: "golf", trigger: "After a bad shot", steps: ["One slow breath", "Name the next target"] }, { replyText, proposal, questions: chat.questions, now: chat.now().toISOString() });
      proposal = result.proposal ?? proposal;
      return result;
    };
    return { ask: () => run(), answer: run, isDone: () => listPlaybooks(path).length === 1 };
  },
  "a contract": (chat, { provider = "Example Försäkring" } = {}) => {
    const store = createContractStore({ stateDir: join(chat.dir, "saved") });
    let digest;
    const run = (approval) => runContractAction("add", { ...contract(provider), ...(approval ? { approval } : {}) }, { store, now: chat.now(), today: "2026-10-26", questions: chat.questions });
    const ask = () => (digest = run().digest);
    return { ask, answer: (replyText) => isPreviewNeeded(run({ digest, replyText })) && ask(), isDone: () => store.listWithIssues().records.some((record) => record.provider === provider) };
  },
  "deleting a contract": (chat) => {
    const store = createContractStore({ stateDir: join(chat.dir, "deleted") });
    const context = () => ({ store, now: chat.now(), today: "2026-10-26" });
    const { digest: first } = runContractAction("add", contract("Old Example"), context());
    const { contract: saved } = runContractAction("add", { ...contract("Old Example"), approval: { digest: first, replyText: "Yes" } }, context());
    let digest;
    const run = (approval) => runContractAction("remove", { id: saved.id, ...(approval ? { approval } : {}) }, { ...context(), questions: chat.questions });
    const ask = () => (digest = run().digest);
    return { ask, answer: (replyText) => isPreviewNeeded(run({ digest, replyText })) && ask(), isDone: () => store.listWithIssues().records.length === 0 };
  },
  "a private decision": (chat) => {
    const store = createDecisionStore({ stateDir: join(chat.dir, "open") });
    let digest;
    const run = (approval) =>
      runDecisionAction("add", { kind: "decision", subject: "Dentist appointment", question: "Move it?", deadline: "2026-11-20", ...(approval ? { approval } : {}) }, { store, now: chat.now(), today: "2026-10-26", language: "en", questions: chat.questions });
    const ask = () => (digest = run().digest);
    return { ask, answer: (replyText) => isPreviewNeeded(run({ digest, replyText })) && ask(), isDone: () => store.read({ today: "2026-10-26" }).length === 1 };
  },
  "a stock to follow": (chat) => {
    const store = createWatchlistStore({ stateDir: join(chat.dir, "stocks") });
    let digest;
    const run = (approval) => runStockAction("add", { security: SHARE, ...(approval ? { approval } : {}) }, { store, now: chat.now(), coverage: () => [], questions: chat.questions });
    const ask = () => (digest = run().digest);
    return { ask, answer: (replyText) => isPreviewNeeded(run({ digest, replyText })) && ask(), isDone: () => store.listWithIssues().records.length === 1 };
  },
  "deleting a Todoist task": (chat, { content = "Buy a vacuum cleaner" } = {}) => {
    const deleted = [];
    const client = { getProject: async (id) => ({ id, name: "Hemma", is_shared: false }), getTasks: async () => [task("t1", content)], deleteTask: async (id) => void deleted.push(id) };
    let proposal;
    const run = async (replyText) => {
      const result = await changeTodoistTask(client, { command: "delete", task: task("t1", content) }, { reply: { replyText, proposal }, now: chat.now(), questions: chat.questions });
      proposal = result.proposal ?? proposal;
      return result;
    };
    return { ask: () => run(), answer: run, isDone: () => deleted.length === 1 };
  },
  "a weekly plan": (chat) => {
    const week = createWeek({ questions: chat.questions, now: chat.now });
    chat.cleanups.push(week.cleanup);
    // Sent by the scheduled job, with the user in no conversation.
    return { ask: () => chat.job(() => week.run(["propose", "--send"])), answer: (reply) => week.accept(reply, 1), refuse: () => week.run(["cancel"]), isDone: () => week.todoist.tasks.length > 0 };
  },
  "a change to an applied weekly plan": (chat) => {
    const week = createWeek({ questions: chat.questions });
    chat.cleanups.push(week.cleanup);
    let before;
    let proposal;
    return {
      prepare: () => week.apply(),
      ask: async () => {
        before = week.inTodoist().join();
        proposal = await week.run(["reconcile", "--changes-json", JSON.stringify({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] })], { now: chat.now });
      },
      answer: (reply) => week.run(["reconcile-apply", "--proposal-id", proposal.proposalId, "--reply-text", reply], { now: chat.now }),
      isDone: () => week.inTodoist().join() !== before,
    };
  },
};
export const start = async (chat, name, options) => {
  const flow = FLOWS[name](chat, options);
  await chat.job(() => flow.prepare?.());
  return flow;
};
