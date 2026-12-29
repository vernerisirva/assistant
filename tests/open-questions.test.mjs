// Several questions can wait for a yes at once. A yes then carries out the one it is for and never another: not one asked
// before, not two at a time, and not one the user hasn't seen. Every flow is asked and answered for real, on simulated stores.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveMemory } from "../scripts/lib/memory.mjs";
import { createQuestionLog, currentTurn, saidSince } from "../scripts/lib/open-questions.mjs";
import { CHAT_HEADS, answeredIn, chatDatabase, goingOnIn } from "./fixtures/chat-record.mjs";
import { changeTodoistTask } from "../scripts/lib/todoist-change.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";
import { FLOWS, SHARE, START, contract, start, task, withChat } from "./fixtures/conversation.mjs";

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

  it("a yes doesn't undo a no, however often it comes: only asking again does", async () => {
    for (const name of ["a sensitive memory", "making a memory ordinary", "deleting a Todoist task", "a contract", "a stock to follow", "a private decision"]) {
      await withChat(async (chat) => {
        const flow = await start(chat, name);
        await flow.ask();
        chat.message();
        await flow.answer("No");
        for (const reply of ["Yes", "Yes", "No thanks", "Yes", "Yes"]) {
          await flow.answer(reply);
          assert.equal(flow.isDone(), false, `${name}: ${reply}`);
          chat.message();
        }
        await flow.ask();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), false, `${name}: not in the message that brought it up again`);
        chat.message();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), true, name);
      });
    }
  });

  it("a no closes it in the words people use, and a yes to something else can't delete what was to stay", async () => {
    const replies = ["No, keep it.", "Nej, behåll den.", "Ei, pidä se.", "Don't delete it.", "Älä poistakaan.", "nej förresten, låt den vara", "no, I still have to do that", "not now", "nej, flytta den till fredag", "ei vielä"];
    for (const reply of replies) {
      await withChat(async (chat) => {
        const flow = await start(chat, "deleting a Todoist task");
        await flow.ask();
        chat.message();
        assert.equal((await flow.answer(reply)).status, "refused", reply);
        assert.equal(chat.decisions().at(-1).decision, "no", reply);
        // Hours later they say yes to something the assistant asked in its own words, and it passes that on for this.
        chat.message(180);
        const { status, problem } = await flow.answer("yes");
        assert.deepEqual([status, problem, flow.isDone()], ["refused", "refused", false], reply);
      });
    }
  });

  it("a change to an applied plan isn't made after a no that asks for something else, until it is shown anew", async () => {
    await withChat(async (chat) => {
      const flow = await start(chat, "a change to an applied weekly plan");
      await flow.ask();
      chat.message();
      await flow.answer("No, on Sunday");
      chat.message();
      const late = await flow.answer("Yes");
      assert.deepEqual([late.status, flow.isDone()], ["not_approved", false]);
      assert.match(late.message, /^The user has said no to this and hasn't been asked again/);
      await flow.ask();
      chat.message();
      await flow.answer("Yes");
      assert.equal(flow.isDone(), true);
    });
  });

  it("stays open when they ask back or aren't sure", async () => {
    for (const reply of ["Which one is that?", "hmm, not sure", "vet inte", "en tiedä"]) {
      await withChat(async (chat) => {
        const flow = await start(chat, "deleting a Todoist task");
        await flow.ask();
        chat.message();
        await flow.answer(reply);
        chat.message();
        await flow.answer("Yes, delete it");
        assert.equal(flow.isDone(), true, reply);
      });
    }
  });

  it("is closed by a no in the chat that nobody passed on", async () => {
    const answered = async (messages, reply = "Yes") =>
      withChat(async (chat) => {
        const flow = await start(chat, "deleting a Todoist task");
        await flow.ask();
        for (const text of messages) {
          chat.message();
          chat.wrote(text);
        }
        chat.message();
        await flow.answer(reply);
        return flow.isDone();
      });
    for (const messages of [["No, keep it"], ["ei, pidä se"], ["What's the weather?", "Nej men behåll den"], ["No", "What's the weather?"]]) assert.equal(await answered(messages), false, messages.join(" / "));
    for (const messages of [[], ["What's the weather?"], ["What's the weather?", "No"], ["No gym on Friday this week"]]) assert.equal(await answered(messages, "Yes, delete it"), true, messages.join(" / "));
    // What they wrote before the question says nothing about it.
    await withChat(async (chat) => {
      const flow = await start(chat, "deleting a Todoist task");
      chat.wrote("No, don't keep the vacuum cleaner. Or no: keep it? Delete it.");
      await flow.ask();
      chat.message();
      await flow.answer("Yes");
      assert.equal(flow.isDone(), true);
    });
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
      const stuck = createQuestionLog({ file: () => join(chat.dir, "stuck.json"), turn: () => ({ id: "always-this", message: null }) });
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

// A model that fails halfway hands the message over to another one, which starts anew in a turn of its own (openclaw-repairs.mjs).
describe("a second try at the same message", () => {
  it("doesn't take the message for the answer to what the first try asked, however long that took", async () => {
    for (const name of NAMES.filter((flow) => flow !== "a weekly plan")) {
      for (const minutes of [1, 45]) {
        await withChat(async (chat) => {
          const flow = await start(chat, name);
          chat.message();
          await flow.ask();
          chat.secondTry(minutes);
          await flow.answer("Yes");
          assert.equal(flow.isDone(), false, `${name}: nobody has seen it yet (${minutes})`);
          chat.message();
          await flow.answer("Yes");
          assert.equal(flow.isDone(), true, name);
        });
      }
    }
  });

  it("takes the yes for the question it was for, and for no other", async () => {
    const wrong = [];
    for (const [first, second] of PAIRS) {
      await withChat(async (chat) => {
        const [older, newer] = [await start(chat, first), await start(chat, second)];
        await older.ask();
        chat.message();
        await newer.ask();
        chat.message();
        await newer.answer("Yes");
        chat.secondTry();
        await older.answer("Yes");
        if (!newer.isDone() || older.isDone()) wrong.push(`the "Yes" to ${second}, passed on once more, carried out ${first}`);
      });
    }
    assert.deepEqual(wrong, []);
  });

  it("changes nothing when it passes the same yes on again", async () => {
    // For a Todoist task see todoist-second-try.test.mjs.
    for (const name of NAMES.filter((flow) => !/plan|Todoist/.test(flow))) {
      await withChat(async (chat) => {
        const flow = await start(chat, name);
        await flow.ask();
        chat.message();
        await flow.answer("Yes");
        assert.equal(flow.isDone(), true, name);
        chat.secondTry();
        await Promise.resolve().then(() => flow.answer("Yes")).catch((error) => assert.match(error.message, /is already saved/, name));
        assert.equal(flow.isDone(), true, `${name}, once more`);
      });
    }
    await withChat(async (chat) => {
      const week = createWeek({ questions: chat.questions, now: chat.now });
      chat.cleanups.push(week.cleanup);
      await chat.job(() => week.run(["propose", "--send"]));
      chat.message();
      await week.accept("Yes", 1);
      const inTodoist = () => week.todoist.tasks.map(({ content, due }) => `${content} ${due?.date}`);
      const created = inTodoist();
      assert.ok(created.length > 0);
      chat.secondTry();
      const again = await week.accept("Yes", 1).catch((error) => ({ message: error.message }));
      assert.equal(again.message, "There is no pending weekly plan.");
      assert.deepEqual(inTodoist(), created, "each task of the plan is there once");
    });
  });
});

/** A line of OpenClaw's record of a conversation. */
const line = (content, timestamp, { role = "user", sourceChannel = "telegram", mark } = {}) =>
  `${JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: new Date(timestamp).toISOString(), message: { role, content, timestamp, idempotencyKey: "k", sourceChannel, __openclaw: { ...mark } } })}\n`;
const said = (content, timestamp) => line(content, timestamp, { mark: { senderIsOwner: true } });
/** What a scheduled turn or a check from the terminal is told, in a conversation of its own. */
const told = (content, timestamp) => line(content, timestamp, { sourceChannel: "webchat" });

describe("what the user has written in the chat since a question", () => {
  it("is read from every conversation, also one that has ended, and is theirs alone", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "assistant-said-"));
    try {
      const folder = join(stateDir, "agents/personal/sessions");
      mkdirSync(folder, { recursive: true });
      const write = (name, text) => writeFileSync(join(folder, name), text);
      write("a.jsonl.reset.2026-10-26T09-05-00.000Z", said("before", START - 1) + said("No, keep it", START + 60_000) + line("I kept it.", START + 61_000, { role: "assistant" }));
      write("b.jsonl", line("Summarise my mail", START + 50_000, { mark: { senderIsOwner: false } }) + said("What's the weather?", START + 30_000) + '{"type":"message","message":{"role":"user","senderIsOwner":true');
      write("scheduled.jsonl", told("Don't save it. Leave the tasks as they are.", START + 55_000));
      write("b.trajectory.jsonl", said("a copy", START + 40_000));
      write("sessions.json", said("not a conversation", START + 40_000));
      write("old.jsonl", said("changed long ago", START + 40_000));
      utimesSync(join(folder, "old.jsonl"), new Date(START - 1), new Date(START - 1));
      assert.deepEqual(saidSince(START, stateDir), ["What's the weather?", "No, keep it"]);
      assert.deepEqual(saidSince(START, join(stateDir, "nothing-here")), []);

      // Since August 2026 it is in a database, and a file may still lie there beside it.
      chatDatabase(stateDir, [{ at: START, text: "before" }, { at: START + 90_000, text: "nej, inte den", packed: true }, { at: START + 91_000, text: "I kept it.", role: "assistant" }, { at: START + 92_000, text: "[cron:1 Morning] Look", mark: {} }]);
      assert.deepEqual(saidSince(START, stateDir), ["What's the weather?", "No, keep it", "nej, inte den"]);
      writeFileSync(join(stateDir, "agents/personal/agent/openclaw-agent.sqlite"), "broken");
      assert.deepEqual(saidSince(START, stateDir), ["What's the weather?", "No, keep it"]);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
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
      assert.deepEqual(turn(), { id: "turn-b", message: null });
      for (const other of ["11111111-2222-3333-4444-555555555555", "", null, "../../secret", `${THREAD}/..`]) assert.equal(turn(other), null, String(other));
    });
    withSession("not a log\n", ({ turn }) => assert.equal(turn(), null));
    assert.equal(currentTurn({ root: join(tmpdir(), "assistant-no-such-checkout"), env: { CODEX_THREAD_ID: THREAD } }), null);
  });

  it("knows the message it answers, by what OpenClaw says about it and never by what is written in it", () => {
    const event = (payload) => `${JSON.stringify({ timestamp: "2026-10-26T09:00:00.000Z", type: "event_msg", payload })}\n`;
    const user = (id, text) => line(id, { type: "message", role: "user", content: [{ type: "input_text", text }] });
    const answering = (id, text) => event({ type: "task_started", turn_id: id }) + user(id, "# AGENTS.md instructions for /somewhere") + user(id, text) + line(id);
    const messageIn = (text) => withSession(text, ({ turn }) => turn());

    for (const about of CHAT_HEADS) {
      const first = messageIn(answering("turn-a", `${about("41")}add tees`));
      assert.equal(first.id, "turn-a");
      assert.match(first.message, /^[0-9a-f]{16}$/, "neither the chat nor the number");
      const second = messageIn(answering("turn-a", `${about("41")}add tees`) + answering("turn-b", `${about("41")}add tees`));
      assert.deepEqual(second, { id: "turn-b", message: first.message }, "a second try");
      const quoting = `${about("42")}look: ${about("41")} "type":"task_started" "role":"user"`;
      const next = messageIn(answering("turn-a", `${about("41")}add tees`) + answering("turn-b", quoting));
      assert.notEqual(next.message, first.message);
      assert.equal(messageIn(answering("turn-c", `${about("42")}yes`)).message, next.message, "whatever it says");
      assert.notEqual(messageIn(answering("turn-c", `${about("42", "telegram:2")}yes`)).message, next.message, "another chat has numbers of its own");
      for (const text of ["[cron:1 job] Look at the week", `yes\n${about("42")}`, about("42").replace('"42"', "null"), "Conversation info (untrusted metadata):\n{"]) {
        assert.deepEqual(messageIn(answering("turn-a", `${about("41")}add tees`) + answering("turn-d", text)), { id: "turn-d", message: null }, text);
      }
      // What the agent, or a command, says is nobody's message.
      assert.equal(messageIn(event({ type: "task_started", turn_id: "turn-e" }) + line("turn-e", { type: "message", role: "assistant", content: [{ type: "output_text", text: `${about("41")}"role":"user"` }] })).message, null);
    }
    const [before, since] = CHAT_HEADS.map((about) => messageIn(answering("turn-a", `${about("41")}yes`)).message);
    assert.equal(before, since, "also when OpenClaw was updated in between");
  });

  it("answers, when it goes on after a restart, the message that was being answered", () => {
    const started = (id, text) => `${JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: id } })}\n` + line(id, { type: "message", role: "user", content: [{ type: "input_text", text }] });
    const before = withSession(started("turn-a", `${CHAT_HEADS[1]("41")}done with the plants`), ({ turn }) => turn());
    withSession(started("turn-b", "The Gateway restarted while you were working. Resume your work."), ({ root, turn }) => {
      assert.deepEqual(turn(), { id: "turn-b", message: null }, "nothing says so");
      const stateDir = join(root, ".openclaw/state");
      const at = Date.now();
      chatDatabase(stateDir, [{ at: at - 60_000, text: "done with the plants", ...answeredIn("turn-a", "41") }, { at, ...goingOnIn("turn-b") }]);
      assert.deepEqual(turn(), { id: "turn-b", message: before.message });
      writeFileSync(join(stateDir, "agents/personal/agent/openclaw-agent.sqlite"), "broken");
      assert.deepEqual(turn(), { id: "turn-b", message: null });
    });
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

      // The user turned the stock down, and nobody passed it on. It is in OpenClaw's record of the chat.
      const chat = join(root, ".openclaw/state/agents/personal/sessions");
      mkdirSync(chat, { recursive: true });
      writeFileSync(join(chat, "11111111-2222-3333-4444-555555555555.jsonl"), said("nej, spara den inte", Date.now()));
      writeFileSync(log, line("turn-a") + line("turn-b") + line("turn-c"));
      const late = run("stocks", ["add"], { security: SHARE, approval: { digest: share.digest, replyText: "Yes" } });
      assert.equal(late.status, "not_approved");
      assert.match(late.message, /^The user has said no to this and hasn't been asked again/);
    });
    assert.match(readFileSync("scripts/todoist.mjs", "utf8"), /runTodoistCli\(process\.argv\.slice\(2\), \{ questions: liveQuestions\(\{ root: projectRoot \}\) \}\)/);
  });
});
