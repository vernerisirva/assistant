// Several questions can wait for a yes at once. A yes then carries out the one it is for and never another: not one asked
// before, not two at a time, and not one the user hasn't seen. Every flow is asked and answered for real, on simulated stores.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContractStore, runContractAction } from "../scripts/lib/contracts.mjs";
import { listMemoryEntries, saveMemory, unprotectMemory } from "../scripts/lib/memory.mjs";
import { createQuestionLog, currentTurn } from "../scripts/lib/open-questions.mjs";
import { listPlaybooks, savePlaybook } from "../scripts/lib/playbooks.mjs";
import { createWatchlistStore, runStockAction } from "../scripts/lib/stock-watchlist.mjs";
import { changeTodoistTask } from "../scripts/lib/todoist-change.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const START = Date.parse("2026-10-26T09:00:00.000Z");

/**
 * One chat with one log of what was asked. Each message of the user's starts a turn, ten seconds after the last.
 * A scheduled job runs in none, and a minute passes.
 */
async function withChat(run) {
  const dir = mkdtempSync(join(tmpdir(), "assistant-open-questions-"));
  const cleanups = [() => rmSync(dir, { recursive: true, force: true })];
  let turn = 1;
  let isJob = false;
  let at = START;
  const file = join(dir, "approvals/questions.json");
  const chat = {
    dir,
    file,
    cleanups,
    questions: createQuestionLog({ file: () => file, turn: () => (isJob ? null : `turn-${turn}`) }),
    now: () => new Date(at),
    message(minutes = 1 / 6) {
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

const SHARE = { companyName: "Example AB", ticker: "EXAM", exchange: "XSTO", shareClass: null, isin: "US5949181045", currency: "SEK", country: "SE", verification: { source: "esma-firds", checkedAt: "2026-10-26T08:00:00.000Z" } };
const contract = (provider) => ({ category: "car_insurance", provider, currentPrice: { amount: 5400, currency: "SEK", period: "year" }, renewalDate: "2027-03-01", source: { type: "user_message" }, monitor: true });
/** What the skills say to show a new preview for. */
const isPreviewNeeded = ({ status }) => ["changed_since_preview", "ask_again"].includes(status);
const task = (id, content) => ({ id, content, project_id: "home", user_id: "me", due: null, labels: [] });

/**
 * What can be asked. Each has `ask`, `answer(reply)` as the assistant passes it on, with the id it was last given, and
 * `isDone`. A no goes the same way, but for a plan (`refuse`).
 */
const FLOWS = {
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
const start = async (chat, name, options) => {
  const flow = FLOWS[name](chat, options);
  await chat.job(() => flow.prepare?.());
  return flow;
};
const NAMES = Object.keys(FLOWS);
// Each kind once as the older question and once as the newer one, with its neighbours in the list.
const PAIRS = NAMES.flatMap((name, index) => [NAMES[(index + 1) % NAMES.length], NAMES.at(index - 1)].map((older) => [older, name]));

describe("two questions wait, asked in different messages", () => {
  it("a yes is for the last one, whichever the assistant passes it on for, and never for both", async () => {
    const wrong = [];
    for (const [first, second] of PAIRS) {
      for (const order of ["older first", "newer first"]) {
        await withChat(async (chat) => {
          const [older, newer] = [await start(chat, first), await start(chat, second)];
          await older.ask();
          chat.message();
          await newer.ask();
          chat.message();
          // One "Yes", passed on for both.
          for (const flow of order === "older first" ? [older, newer] : [newer, older]) await flow.answer("Yes");
          if (older.isDone()) wrong.push(`${order}: "Yes" to ${second} carried out ${first}`);
          if (!newer.isDone()) wrong.push(`${order}: "Yes" to ${second} didn't count, with ${first} waiting`);
          // The older one was asked again, so now it is the last.
          chat.message();
          await older.answer("Yes");
          if (!older.isDone()) wrong.push(`${order}: "Yes" to ${first}, asked again, didn't count`);
        });
      }
    }
    assert.deepEqual(wrong, []);
  });

  it("a yes to both or to all carries out those, and only with more than one waiting", async () => {
    for (const reply of ["Yes, both", "Ja, båda", "Joo, molemmat", "Yes to both", "Yes, all of them", "Joo, kaikki"]) {
      await withChat(async (chat) => {
        const flows = [await start(chat, "a sensitive memory"), await start(chat, "deleting a Todoist task")];
        for (const flow of flows) {
          await flow.ask();
          chat.message();
        }
        for (const flow of flows) await flow.answer(reply);
        // "All" says less than "both": whether it goes back to the message before is asked.
        const isAll = /all|kaikki/.test(reply);
        assert.deepEqual(flows.map((flow) => flow.isDone()), [!isAll, true], reply);
        chat.message();
        await flows[0].answer("Yes");
        assert.equal(flows[0].isDone(), true, reply);
      });
      await withChat(async (chat) => {
        const only = await start(chat, "a contract");
        await only.ask();
        chat.message();
        await only.answer(reply);
        assert.equal(only.isDone(), false, `"${reply}" to one question`);
      });
    }
    // The last two of three, and not the one before them.
    await withChat(async (chat) => {
      const flows = [await start(chat, "a routine"), await start(chat, "a sensitive memory"), await start(chat, "deleting a Todoist task")];
      for (const flow of flows) {
        await flow.ask();
        chat.message();
      }
      for (const flow of flows) await flow.answer("Yes, both");
      assert.deepEqual(flows.map((flow) => flow.isDone()), [false, true, true]);
    });
    // One message, and then one that asked two things: "all of them" are those two.
    await withChat(async (chat) => {
      const flows = [await start(chat, "a routine"), await start(chat, "a sensitive memory"), await start(chat, "deleting a Todoist task")];
      await flows[0].ask();
      chat.message();
      await flows[1].ask();
      await flows[2].ask();
      chat.message();
      for (const flow of flows) await flow.answer("Yes, all of them");
      assert.deepEqual(flows.map((flow) => flow.isDone()), [false, true, true]);
    });
  });

  it("words that say what to do answer the question about that, and no other of its kind", async () => {
    await withChat(async (chat) => {
      const [memory, deletion] = [await start(chat, "a sensitive memory"), await start(chat, "deleting a Todoist task")];
      await memory.ask();
      chat.message();
      await deletion.ask();
      chat.message();
      await memory.answer("Yes, save it");
      assert.deepEqual([memory.isDone(), deletion.isDone()], [true, false]);
    });
    await withChat(async (chat) => {
      const [removal, deletion] = [await start(chat, "deleting a contract"), await start(chat, "deleting a Todoist task")];
      await removal.ask();
      chat.message();
      await deletion.ask();
      chat.message();
      await removal.answer("Yes, delete it");
      await deletion.answer("Yes, delete it");
      assert.deepEqual([removal.isDone(), deletion.isDone()], [false, true]);
    });
    await withChat(async (chat) => {
      const [plan, memory] = [await start(chat, "a weekly plan"), await start(chat, "a sensitive memory")];
      await plan.ask();
      chat.message();
      await memory.ask();
      chat.message();
      assert.match((await plan.answer("Yes")).message, /asked something else after this.*Nothing was created\. Ask/);
      chat.message();
      await plan.answer("Create them");
      assert.deepEqual([plan.isDone(), memory.isDone()], [true, false]);
    });
  });

  it("a question that was answered is out of the way in the next message, whichever it was", async () => {
    for (const name of NAMES) {
      for (const isYes of [true, false]) {
        await withChat(async (chat) => {
          const [older, newer] = [await start(chat, name === "a sensitive memory" ? "a routine" : "a sensitive memory"), await start(chat, name)];
          await older.ask();
          chat.message();
          await newer.ask();
          chat.message();
          await (isYes || !newer.refuse ? newer.answer(isYes ? "Yes" : "No") : newer.refuse());
          chat.message();
          await older.answer("Yes");
          assert.deepEqual([older.isDone(), newer.isDone()], [true, isYes], name);
        });
      }
    }
  });

  it("the one asked again is the last one asked, whichever it is", async () => {
    for (const name of NAMES) {
      await withChat(async (chat) => {
        const [older, newer] = [await start(chat, name), await start(chat, name === "a sensitive memory" ? "a routine" : "a sensitive memory")];
        await older.ask();
        chat.message();
        await newer.ask();
        chat.message();
        // Passed on for the wrong one, which asks it again.
        await older.answer("Yes");
        chat.message();
        await newer.answer("Yes");
        await older.answer("Yes");
        assert.deepEqual([older.isDone(), newer.isDone()], [true, false], name);
      });
    }
  });
});

describe("a question and its answer", () => {
  it("questions of one message are answered together", async () => {
    await withChat(async (chat) => {
      const flows = [
        await start(chat, "deleting a Todoist task", { content: "Buy milk" }),
        await start(chat, "deleting a Todoist task", { content: "Buy bread" }),
        await start(chat, "a sensitive memory"),
      ];
      for (const flow of flows) await flow.ask();
      chat.message();
      for (const flow of flows) await flow.answer("Yes");
      assert.deepEqual(flows.map((flow) => flow.isDone()), [true, true, true]);
    });
  });

  it("nothing is agreed to before the user has seen it, whatever they wrote when they asked for it", async () => {
    for (const name of NAMES.filter((entry) => entry !== "a weekly plan")) {
      await withChat(async (chat) => {
        const flow = await start(chat, name);
        await flow.ask();
        // The user's own words can ask for a routine to be saved, with no question at all.
        for (const reply of name === "a routine" ? ["Yes"] : ["Yes", "Delete it", "Save it", "Change it"]) await flow.answer(reply);
        assert.equal(flow.isDone(), false, name);
        chat.message();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), true, name);
      });
    }
  });

  it("a plan just changed is a new question, though the version before it was seen", async () => {
    await withChat(async (chat) => {
      const week = createWeek({ questions: chat.questions, now: chat.now });
      chat.cleanups.push(week.cleanup);
      await chat.job(() => week.run(["propose", "--send"]));
      chat.message();
      await week.run(["revise", "--expect-version", "1", "--changes-json", JSON.stringify({ targets: { gym: 3 } })]);
      const early = await week.accept("OK", 2);
      assert.equal(early.status, "not_accepted");
      assert.match(early.message, /hasn't seen this question yet.*Send them the plan as it is now/);
      assert.equal(week.todoist.tasks.length, 0);
      chat.message();
      await week.accept("OK", 2);
      assert.ok(week.todoist.tasks.length > 0);
    });
  });

  it("a plan that couldn't be created asks again when it says so", async () => {
    await withChat(async (chat) => {
      const week = createWeek({ questions: chat.questions, now: chat.now });
      chat.cleanups.push(week.cleanup);
      const memory = await start(chat, "a sensitive memory");
      await chat.job(() => week.run(["propose", "--send"]));
      const { addTask } = week.todoist;
      week.todoist.addTask = async () => {
        throw new Error("Todoist API request failed: 401 Unauthorized");
      };
      chat.message();
      await memory.ask();
      chat.message(13 * 60);
      assert.match((await chat.job(() => week.run(["apply-due"]))).text, /could not be applied[^]*Reply OK/);
      week.todoist.addTask = addTask;
      chat.message();
      // The failure was the last thing they heard about, not the memory.
      await memory.answer("OK");
      assert.equal(memory.isDone(), false);
      await week.accept("OK", 1);
      assert.ok(week.todoist.tasks.length > 0);
    });
  });

  it("a plan that couldn't be sent asks when it arrives", async () => {
    await withChat(async (chat) => {
      const week = createWeek({ questions: chat.questions, now: chat.now });
      chat.cleanups.push(week.cleanup);
      const memory = await start(chat, "a sensitive memory");
      await assert.rejects(chat.job(() => week.telegram(false).run(["propose", "--send"])), /timed out/);
      await memory.ask();
      chat.message(60);
      await chat.job(() => week.telegram(true).run(["apply-due"]));
      assert.equal(week.sent.length, 1);
      chat.message();
      await memory.answer("OK");
      await week.accept("OK", 1);
      assert.deepEqual([memory.isDone(), week.todoist.tasks.length > 0], [false, true]);
    });
  });

  it("a yes doesn't undo a no", async () => {
    for (const name of ["a sensitive memory", "making a memory ordinary", "deleting a Todoist task", "a contract", "a stock to follow"]) {
      await withChat(async (chat) => {
        const flow = await start(chat, name);
        await flow.ask();
        chat.message();
        await flow.answer("No");
        await flow.answer("Yes");
        chat.message();
        await flow.answer("No thanks");
        chat.message();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), false, name);
        // It was asked again, so now it can be.
        chat.message();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), true, name);
      });
    }
  });

  it("showing the same question once more, before the reply to it is passed on, takes nothing from the reply", async () => {
    for (const name of NAMES) {
      await withChat(async (chat) => {
        const [flow, other] = [await start(chat, name), await start(chat, name === "a sensitive memory" ? "a routine" : "a sensitive memory")];
        await other.ask();
        chat.message();
        await flow.ask();
        chat.message();
        await flow.ask();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), true, name);
        await other.answer("Yes");
        assert.equal(other.isDone(), false, name);
      });
    }
  });

  it("a yes that couldn't be carried out can be tried again without a new question", async () => {
    await withChat(async (chat) => {
      let isDown = true;
      const deleted = [];
      const client = {
        getProject: async (id) => ({ id, name: "Hemma", is_shared: false }),
        getTasks: async () => [task("t1", "Buy milk")],
        deleteTask: async (id) => {
          if (isDown) throw new Error("Todoist API request failed: 503 Service unavailable");
          deleted.push(id);
        },
      };
      const run = (reply) => changeTodoistTask(client, { command: "delete", task: task("t1", "Buy milk") }, { reply, now: chat.now(), questions: chat.questions });
      const { proposal } = await run();
      chat.message();
      await assert.rejects(run({ replyText: "Yes", proposal }), /503/);
      isDown = false;
      chat.message();
      assert.equal((await run({ replyText: "Yes", proposal })).status, "done");
      assert.deepEqual(deleted, ["t1"]);
    });
  });

  it("a yes to a preview of a contract or a stock counts for a day, like any other", async () => {
    for (const name of ["a contract", "deleting a contract", "a stock to follow"]) {
      await withChat(async (chat) => {
        const flow = await start(chat, name);
        await flow.ask();
        chat.message(25 * 60);
        await flow.answer("Yes");
        assert.equal(flow.isDone(), false, name);
        chat.message();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), true, name);
      });
    }
  });
});

describe("the log of questions", () => {
  it("holds nothing of what was asked, is the user's alone, and forgets after a day", async () => {
    await withChat(async (chat) => {
      const flows = [];
      for (const name of NAMES) flows.push(await start(chat, name));
      for (const flow of flows) await flow.ask();
      const text = readFileSync(chat.file, "utf8");
      assert.doesNotMatch(text, /knee|sleep|shot|Example|vacuum|gym|health/i);
      assert.equal(statSync(chat.file).mode & 0o777, 0o600);
      assert.equal(JSON.parse(text).log.length, NAMES.length);
      chat.message(25 * 60);
      await flows[0].ask();
      assert.equal(JSON.parse(readFileSync(chat.file, "utf8")).log.length, 1);
    });
  });

  it("stops nothing when it can't be read or written, and a dry run leaves it alone", async () => {
    await withChat(async (chat) => {
      const flow = await start(chat, "a sensitive memory");
      const { status } = saveMemory(join(chat.dir, "dry.json"), { category: "health", key: "knee", value: "knee pain", sensitivity: "sensitive" }, { dryRun: true, questions: chat.questions });
      assert.equal(status, "approval_required");
      assert.deepEqual(readdirSync(chat.dir), []);

      await flow.ask();
      writeFileSync(chat.file, "{ not json");
      chat.message();
      await flow.answer("Yes");
      assert.equal(flow.isDone(), true);

      // Should a turn never seem to end, a question can still be answered.
      const stuck = createQuestionLog({ file: () => join(chat.dir, "stuck.json"), turn: () => "always-this" });
      const question = { key: "a", does: "save", askedAt: START, yes: { named: false, count: 1 } };
      stuck.asked({ ...question, now: START });
      assert.deepEqual([1, 11].map((minutes) => stuck.problemWith({ ...question, now: START + minutes * 60_000 })), ["unseen", null]);

      const blocked = createQuestionLog({ file: () => join(chat.file, "not-a-folder/questions.json") });
      blocked.asked({ key: "a", does: "save" });
      assert.equal(blocked.problemWith({ key: "a", does: "save", askedAt: START, yes: { named: false, count: 1 } }), null);
    });
  });
});

describe("commands that run at the same time", () => {
  it("each note their question", async () => {
    await withChat(async (chat) => {
      const script = `import { createQuestionLog } from ${JSON.stringify(new URL("../scripts/lib/open-questions.mjs", import.meta.url).href)};
        const log = createQuestionLog({ file: () => ${JSON.stringify(chat.file)} });
        for (let n = 0; n < 15; n += 1) log.asked({ key: process.argv[1] + n, does: "save" });`;
      await Promise.all(["a", "b", "c"].map((name) => new Promise((done) => spawn(process.execPath, ["--input-type=module", "-e", script, name], { stdio: "ignore" }).on("exit", done))));
      assert.equal(JSON.parse(readFileSync(chat.file, "utf8")).log.length, 45);
    });
  });
});

describe("the turn a command runs in", () => {
  const THREAD = "01a2b3c4-d5e6-7f80-9a0b-1c2d3e4f5a6b";
  const line = (turn, payload = {}) => `${JSON.stringify({ timestamp: "2026-10-26T09:00:00.000Z", type: "response_item", payload: { ...payload, internal_chat_message_metadata_passthrough: { turn_id: turn } } })}\n`;
  /** A checkout with one conversation of the personal agent. */
  const withSession = (text, run) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "assistant-turn-")));
    const day = join(root, ".openclaw/agents/personal/agent/codex-home/sessions/2026/10/26");
    mkdirSync(day, { recursive: true });
    mkdirSync(join(root, ".openclaw/agents/admin/agent"), { recursive: true });
    const log = join(day, `rollout-2026-10-26T09-00-00-${THREAD}.jsonl`);
    writeFileSync(log, text);
    try {
      return run({ root, log, turn: (thread = THREAD) => currentTurn({ root, env: { CODEX_THREAD_ID: thread } }) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it("is the newest one in the log of the conversation, whatever the messages say", () => {
    withSession(line("turn-a") + line("turn-b", { text: 'My "turn_id":"turn-z" is \\"turn_id\\":\\"turn-y\\"' }), ({ turn }) => {
      assert.equal(turn(), "turn-b");
      for (const other of ["11111111-2222-3333-4444-555555555555", "", null, "../../secret", `${THREAD}/..`]) assert.equal(turn(other), null, String(other));
    });
    withSession("not a log\n", ({ turn }) => assert.equal(turn(), null));
    assert.equal(currentTurn({ root: join(tmpdir(), "assistant-no-such-checkout"), env: { CODEX_THREAD_ID: THREAD } }), null);
  });

  it("is what the commands themselves go by", () => {
    withSession(line("turn-a"), ({ root, log }) => {
      for (const entry of ["scripts", "config", "package.json", "agents"]) cpSync(entry, join(root, entry), { recursive: true });
      const run = (script, argv, input) => {
        const { ASSISTANT_MEMORY_PATH, ...env } = process.env;
        const result = spawnSync(process.execPath, [join(root, `scripts/${script}.mjs`), ...argv, "--json-stdin"], { input: JSON.stringify(input), encoding: "utf8", env: { ...env, CODEX_THREAD_ID: THREAD, OPENCLAW_STATE_DIR: ".openclaw/state" } });
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
      };
      const memory = { category: "health", key: "knee", value: "knee pain after running", avoid: "none", sensitivity: "sensitive" };
      const routine = { name: "Bad-shot reset", domain: "golf", trigger: "After a bad shot", steps: ["One slow breath"] };
      const asked = run("memory", ["remember"], memory);
      const offered = run("playbook", ["save"], routine);
      const preview = run("contracts", ["add"], contract("Example"));
      const share = run("stocks", ["add"], { security: SHARE });

      // Still the same turn: the user can't have answered.
      const early = run("memory", ["remember"], { ...memory, replyText: "Yes", proposal: asked.proposal });
      assert.equal(early.remembered, false);
      assert.match(early.guidance, /^The user hasn't seen this question yet/);
      assert.equal(run("playbook", ["save"], { ...routine, replyText: "Yes", proposal: offered.proposal }).status, "proposed");
      const refused = run("contracts", ["add"], { ...contract("Example"), approval: { digest: preview.digest, replyText: "Yes" } });
      assert.equal(refused.status, "ask_again");
      assert.match(refused.message, /hasn't seen this question yet.*Run the command again without approval/);
      assert.equal(run("stocks", ["add"], { security: SHARE, approval: { digest: share.digest, replyText: "Yes" } }).status, "ask_again");

      writeFileSync(log, line("turn-a") + line("turn-b"));
      assert.equal(run("memory", ["remember"], { ...memory, replyText: "Yes", proposal: early.proposal }).remembered, true);
      assert.equal(run("contracts", ["add"], { ...contract("Example"), approval: { digest: preview.digest, replyText: "Yes" } }).status, "saved");
      const { log: events } = JSON.parse(readFileSync(join(root, ".openclaw/state/approvals/questions.json"), "utf8"));
      assert.deepEqual([...new Set(events.map(({ event, turn }) => `${event} in ${turn}`))], ["asked in turn-a", "yes in turn-b"]);
    });
    assert.match(readFileSync("scripts/todoist.mjs", "utf8"), /runTodoistCli\(process\.argv\.slice\(2\), \{ questions: liveQuestions\(\{ root: projectRoot \}\) \}\)/);
  });
});
