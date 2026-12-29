/**
 * What the user agreed to or declined is noted: when, what kind of action, the id of the proposal, the decision and how it
 * turned out. Never what the action was about, and never what they wrote. Every kind of question is asked and answered for
 * real, on simulated stores.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { runPendingCli } from "../scripts/pending.mjs";
import { runPlaybookCli } from "../scripts/playbook.mjs";
import { runTodoistCli } from "../scripts/todoist.mjs";
import { ACTION_WORDS, KEPT_DAYS, MOST_KEPT, createApprovalLog, formatDecisions, withDecisions, withOutcome } from "../scripts/lib/approval-log.mjs";
import { CONTRACT_ACTIONS } from "../scripts/lib/contracts.mjs";
import { createQuestionLog } from "../scripts/lib/open-questions.mjs";
import { YES_PROBLEMS } from "../scripts/lib/shown-proposal.mjs";
import { STOCK_ACTIONS } from "../scripts/lib/stock-watchlist.mjs";
import { beginApply } from "../scripts/lib/weekly-plan-store.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";
import { FLOWS, SHARE, START, contract, start, withChat } from "./fixtures/conversation.mjs";

const ACTIONS = {
  "a sensitive memory": "memory.remember",
  "making a memory ordinary": "memory.unprotect",
  "a routine": "playbook.save",
  "a contract": "contract.add",
  "deleting a contract": "contract.remove",
  "a private decision": "decision.add",
  "a stock to follow": "stock.add",
  "deleting a Todoist task": "todoist.delete",
  "a weekly plan": "weekly-plan.create",
  "a change to an applied weekly plan": "weekly-plan.change",
};
/** All that may be in an entry. Anything else, such as a title, a name or a reply, fails here. */
const MAY_HOLD = {
  at: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
  action: new RegExp(`^(${Object.keys(ACTION_WORDS).map((action) => action.replace(".", "\\.")).join("|")})$`),
  proposal: /^(null|ok-[0-9a-z]{4,8}-[0-9a-f]{16}|wp-\d{4}-W\d\d-[0-9a-z]{6}:[vr]\d+)$/,
  decision: /^(yes|no|own_words|no_objection|not_counted)$/,
  reason: new RegExp(`^(${Object.keys(YES_PROBLEMS).join("|")})$`),
  outcome: /^(done|partly|failed|not_done|unknown)$/,
};
const assertHoldsNothingElse = (entries) => {
  for (const [field, value] of entries.flatMap((entry) => Object.entries(entry))) assert.match(String(value), MAY_HOLD[field] ?? /^nothing$/, field);
};
const brief = (entries) => entries.map(({ action, decision, reason, outcome }) => [action, decision, reason, outcome].filter(Boolean).join(" "));

/** A log in a folder of its own, and a clock. */
function withLog(run) {
  const dir = mkdtempSync(join(tmpdir(), "assistant-approval-log-"));
  const file = join(dir, "approvals/decisions.jsonl");
  const log = createApprovalLog({ file: () => file });
  const questions = () => withDecisions(createQuestionLog({ file: () => join(dir, "approvals/questions.json") }), log);
  const done = () => rmSync(dir, { recursive: true, force: true });
  return Promise.resolve()
    .then(() => run({ dir, file, log, questions }))
    .finally(done);
}

describe("every kind of question", () => {
  it("is in the list above, and has words for the user", () => {
    assert.deepEqual(Object.keys(ACTIONS), Object.keys(FLOWS));
    const all = [
      ...["add", "update", "comment", "close", "reopen", "delete"].map((change) => `todoist.${change}`),
      ...CONTRACT_ACTIONS.filter((change) => change !== "monitor").map((change) => `contract.${change}`),
      ...STOCK_ACTIONS.filter((change) => change !== "settings").map((change) => `stock.${change}`),
      ...["decision.add", "decision.update", "memory.remember", "memory.unprotect", "playbook.save", "playbook.update", "weekly-plan.create", "weekly-plan.change"],
    ];
    assert.deepEqual(Object.keys(ACTION_WORDS).toSorted(), all.toSorted());
  });

  for (const [name, action] of Object.entries(ACTIONS)) {
    it(`${name}: a yes and a no are noted, with nothing of what it is about`, async () => {
      for (const [reply, decision] of [["Yes", "yes"], ["No", "no"]]) {
        await withChat(async (chat) => {
          const flow = await start(chat, name);
          const earlier = chat.decisions().length;
          await flow.ask();
          assert.equal(chat.decisions().length, earlier, "a question is not a decision");
          chat.message();
          const at = chat.now().toISOString();
          await (decision === "no" && flow.refuse ? flow.refuse() : flow.answer(reply));
          assert.equal(flow.isDone(), decision === "yes");
          const entries = chat.decisions();
          assert.deepEqual(entries.slice(earlier).map((entry) => [entry.at, entry.action, entry.decision]), [[at, action, decision]]);
          assert.notEqual(entries.at(-1).proposal, null);
          assertHoldsNothingElse(entries);
        });
      }
    });
  }

  it("a reply that is neither a yes nor a no decides nothing", async () => {
    for (const name of Object.keys(ACTIONS)) {
      await withChat(async (chat) => {
        const flow = await start(chat, name);
        const earlier = chat.decisions().length;
        await flow.ask();
        chat.message();
        await flow.answer("Hmm, what would that change?");
        assert.equal(chat.decisions().length, earlier, name);
      });
    }
  });
});

describe("a yes that doesn't count", () => {
  it("is noted with the reason", async () => {
    await withChat(async (chat) => {
      const flow = await start(chat, "deleting a Todoist task");
      await flow.answer("Yes");
      await flow.answer("Yes");
      chat.message();
      await flow.answer("No");
      chat.message();
      await flow.answer("Yes");
      chat.message();
      await flow.ask();
      chat.message();
      const other = await start(chat, "a sensitive memory");
      await other.ask();
      chat.message();
      await flow.answer("Yes");
      chat.message(25 * 60);
      await flow.answer("Yes");
      assert.deepEqual(brief(chat.decisions()), [
        "todoist.delete not_counted missing",
        "todoist.delete not_counted unseen",
        "todoist.delete no",
        "todoist.delete not_counted refused",
        "todoist.delete not_counted other",
        "todoist.delete not_counted expired",
      ]);
      assertHoldsNothingElse(chat.decisions());
      assert.equal(flow.isDone(), false);
    });
  });

  it("is noted for every kind of question", async () => {
    for (const [name, action] of Object.entries(ACTIONS)) {
      await withChat(async (chat) => {
        const flow = await start(chat, name);
        await flow.ask();
        chat.message();
        await (await start(chat, name === "a routine" ? "a contract" : "a routine")).ask();
        chat.message();
        await flow.answer("Yes");
        assert.equal(brief(chat.decisions()).at(-1), `${action} not_counted other`);
        assertHoldsNothingElse(chat.decisions());
      });
    }
  });

  it("never brings what came instead of an id into the log", async () => {
    await withLog(async ({ log, file, questions }) => {
      const client = { getTask: async () => ({ id: "t1", content: "Call the clinic", project_id: "p", labels: [] }), getProject: async () => ({ id: "p", name: "Own", is_shared: false }), getTasks: async () => [] };
      for (const proposal of ["the user said yes to deleting “Call the clinic”", "ok-abc", "ok-lz3k9-0123456789abcdef", { a: 1 }]) {
        const stdin = Readable.from([JSON.stringify({ replyText: "Yes", proposal })]);
        await runTodoistCli(["delete", "--task-id", "t1", "--approval-json-stdin"], { client, env: {}, stdin, now: new Date(START), questions: questions() });
      }
      assert.deepEqual(brief(log.list({ now: START })), ["missing", "missing", "changed", "missing"].map((reason) => `todoist.delete not_counted ${reason}`));
      assertHoldsNothingElse(log.list({ now: START }));
      assert.doesNotMatch(readFileSync(file, "utf8"), /clinic|user said/);
    });
  });
});

describe("how it turned out", () => {
  const TASK = { id: "t1", content: "Buy a vacuum cleaner", project_id: "p", labels: [], due: null };
  /** Asks to delete a Todoist task and agrees, with a Todoist that answers the deletion as given. */
  async function deletes({ questions, log }, deleteTask) {
    const client = { getTask: async () => TASK, getProject: async () => ({ id: "p", name: "Own", is_shared: false }), getTasks: async () => [TASK], deleteTask };
    const run = (reply) =>
      runTodoistCli(["delete", "--task-id", "t1", ...(reply ? ["--approval-json-stdin"] : [])], { client, env: {}, stdin: Readable.from([JSON.stringify(reply ?? {})]), now: new Date(START), questions: questions() });
    const { proposal } = await run();
    const answer = await run({ replyText: "Yes", proposal }).catch((error) => error);
    return { answer, entries: log.list({ now: START }) };
  }

  it("is noted for a change in Todoist: made, failed, or not known", async () => {
    const slow = () => Promise.reject(Object.assign(new Error("Todoist didn't answer within 30 seconds, so it isn't known whether the change was made."), { name: "TimeoutError" }));
    for (const [deleteTask, outcome] of [[async () => null, "done"], [() => Promise.reject(new Error("Todoist API request failed: 500")), "failed"], [slow, "unknown"]]) {
      await withLog(async (kept) => {
        const { entries } = await deletes(kept, deleteTask);
        assert.deepEqual(brief(entries), [`todoist.delete yes ${outcome}`]);
        assertHoldsNothingElse(entries);
      });
    }
  });

  it("is in the log as a yes before the change is made, so a command that is cut off leaves it there", async () => {
    await withLog(async (kept) => {
      let then;
      await deletes(kept, async () => {
        then = kept.log.list({ now: START });
      });
      assert.deepEqual(brief(then), ["todoist.delete yes"]);
      assert.match(formatDecisions(then, { timezone: "Europe/Stockholm" }), /you said yes\. How it ended isn't known\./);
    });
  });

  it("says when nothing was done after all, because things had changed", async () => {
    await withLog(async ({ log, questions }) => {
      const decided = questions();
      const question = { key: "a", does: "save", action: "contract.update", proposal: "ok-lz3k9-0123456789abcdef", now: START };
      const result = await withOutcome(decided, () => {
        decided.agreed(question);
        return { ok: false, status: "changed_since_preview" };
      });
      assert.equal(result.status, "changed_since_preview");
      assert.deepEqual(brief(log.list({ now: START })), ["contract.update yes not_done"]);
    });
    // Without a log, as in a preview, a command runs just the same.
    assert.equal(await withOutcome(undefined, () => 7), 7);
    await assert.rejects(withOutcome(undefined, () => Promise.reject(new Error("no"))), /^Error: no$/);
  });

  it("never changes how an earlier decision turned out", async () => {
    await withLog(({ log, questions }) => {
      const question = { action: "weekly-plan.create", proposal: "wp-2026-W44-abc123:v1", now: START };
      log.add({ ...question, decision: "yes", outcome: "failed" }, START);
      questions().settled(question, "yes", "done");
      assert.deepEqual(brief(log.list({ now: START })), ["weekly-plan.create yes failed", "weekly-plan.create yes done"]);
    });
  });

  it("is noted for what the user's own words asked for, with no question in between", async () => {
    await withLog(async ({ dir, log, questions }) => {
      const routine = { name: "Bad-shot reset", domain: "golf", trigger: "After a bad shot", steps: ["One slow breath", "Name the next target"], replyText: "Save this as my bad-shot reset" };
      const stdin = Readable.from([JSON.stringify(routine)]);
      const saved = await runPlaybookCli(["save", "--json-stdin"], { memoryPath: join(dir, "preferences.json"), stdin, now: new Date(START).toISOString(), questions: questions() });
      assert.equal(saved.status, "saved");
      assert.deepEqual(brief(log.list({ now: START })), ["playbook.save own_words done"]);
      assertHoldsNothingElse(log.list({ now: START }));
    });
  });
});

describe("the weekly plan", () => {
  const logOf = (week) => createApprovalLog({ file: () => join(week.stateDir, "approvals/decisions.jsonl") });
  const entriesOf = (week, now = "2026-10-31T00:00:00Z") => logOf(week).list({ now });
  const withWeek = async (run) => {
    const week = createWeek();
    try {
      await run(week);
      assertHoldsNothingElse(entriesOf(week));
    } finally {
      week.cleanup();
    }
  };

  it("created after an OK, by itself, in part, or not at all", async () => {
    await withWeek(async (week) => {
      await week.ask({});
      await week.accept("OK", 1);
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create yes done"]);
      assert.equal(entriesOf(week)[0].proposal, `${week.plan().planId}:v1`);
      // The checks that follow have nothing to add.
      week.at("2026-10-24T19:30:30.000Z");
      await week.applyDue();
      assert.equal(entriesOf(week).length, 1);
    });
    await withWeek(async (week) => {
      await week.apply();
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create no_objection done"]);
    });
    await withWeek(async (week) => {
      await week.ask({});
      week.todoist.failing.add(week.plan().versions.at(-1).plan.operations.find(({ activity }) => activity === "gym").payload.content);
      await week.accept("OK", 1);
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create yes partly"]);
    });
    await withWeek(async (week) => {
      await week.apply({ failing: /Gym/ });
      week.at("2026-10-25T09:00:00.000Z");
      await week.accept("Create the missing ones", 1);
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create no_objection partly", "weekly-plan.create yes done"]);
    });
    await withWeek(async (week) => {
      await week.fail();
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create no_objection failed"]);
    });
  });

  it("an OK that couldn't be carried out, a week that is skipped, and an OK to something else", async () => {
    await withWeek(async (week) => {
      await week.ask({});
      week.down();
      await assert.rejects(week.accept("OK", 1), /Could not reach Todoist/);
      week.up();
      await week.cancel();
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create yes failed", "weekly-plan.create no"]);
    });
    await withWeek(async (week) => {
      await week.ask({});
      await week.run(["revise", "--expect-version", "1", "--changes-json", JSON.stringify({ targets: { gym: 3 } })]);
      await assert.rejects(week.accept("OK", 1), /v2/);
      assert.equal(week.todoist.tasks.length, 0);
      assert.ok(brief(entriesOf(week)).every((entry) => entry === "weekly-plan.create yes failed"));
    });
  });

  it("an OK whose command was cut off gets its outcome from the check that finishes it", async () => {
    await withWeek(async (week) => {
      await week.ask({});
      const now = new Date("2026-10-24T07:05:00.000Z");
      const question = { action: "weekly-plan.create", proposal: `${week.plan().planId}:v1`, decision: "yes" };
      logOf(week).add(question, now);
      week.store.writePlan(beginApply(week.plan(), { trigger: "accepted", now }));
      week.at("2026-10-24T07:15:30.000Z");
      await week.applyDue();
      assert.equal(week.plan().status, "applied");
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create yes done"]);
    });
    // Also when the yes itself never reached the log.
    await withWeek(async (week) => {
      await week.ask({});
      week.store.writePlan(beginApply(week.plan(), { trigger: "accepted", now: new Date("2026-10-24T07:05:00.000Z") }));
      week.at("2026-10-24T07:15:30.000Z");
      await week.applyDue();
      assert.deepEqual(brief(entriesOf(week)), ["weekly-plan.create yes done"]);
    });
  });

  it("a change to a created plan: made, in part, declined, or no longer fitting", async () => {
    const change = { moves: [{ activity: "gym", from: "thursday", to: "saturday" }] };
    const last = async (answer) => {
      let entry;
      await withWeek(async (week) => {
        await week.apply();
        week.at("2026-10-25T09:00:00.000Z");
        const proposal = await week.reconcile(change);
        await answer(week, proposal);
        entry = entriesOf(week).at(-1);
        assert.equal(entry.proposal, `${week.plan().planId}:r1`);
      });
      return brief([entry])[0];
    };
    assert.equal(await last((week, proposal) => week.approve(proposal)), "weekly-plan.change yes done");
    assert.equal(await last((week, proposal) => week.approve(proposal, "No")), "weekly-plan.change no");
    assert.equal(
      await last((week, proposal) => {
        week.todoist.edit(week.task("gym:thu").id, { description: "My own notes" });
        return week.approve(proposal);
      }),
      "weekly-plan.change yes not_done",
    );
    assert.equal(
      await last(async (week, proposal) => {
        week.down();
        await week.approve(proposal);
        week.up();
      }),
      "weekly-plan.change yes not_done",
    );
    assert.equal(
      await last((week, proposal) => {
        week.todoist.failing.add(week.task("gym:thu").id);
        return week.approve(proposal);
      }),
      "weekly-plan.change yes failed",
    );
  });
});

describe("the log", () => {
  const entry = (more = {}) => ({ action: "todoist.delete", proposal: null, decision: "yes", outcome: "done", ...more });
  const day = (count) => START + count * 86_400_000;

  it(`keeps an entry for ${KEPT_DAYS} days, and then it is gone from the file as well`, async () => {
    await withLog(({ log, file }) => {
      log.add(entry({ decision: "no" }), day(0));
      log.add(entry(), day(KEPT_DAYS - 1));
      assert.deepEqual(brief(log.list({ now: day(KEPT_DAYS - 1) })), ["todoist.delete no done", "todoist.delete yes done"]);
      assert.deepEqual(brief(log.list({ now: day(KEPT_DAYS) })), ["todoist.delete yes done"], "it isn't shown any more");
      log.add(entry(), day(KEPT_DAYS));
      assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
      assert.doesNotMatch(readFileSync(file, "utf8"), /"no"/);
    });
  });

  it("never grows without end, and only its owner can read it", async () => {
    await withLog(({ dir, log, file }) => {
      mkdirSync(join(dir, "approvals"));
      writeFileSync(file, Array.from({ length: MOST_KEPT + 50 }, (_, index) => `${JSON.stringify({ at: new Date(START + index).toISOString(), ...entry() })}\n`).join(""));
      log.add(entry({ decision: "no" }), day(1));
      const kept = log.list({ now: day(1) });
      assert.deepEqual([kept.length, kept.at(-1).decision, kept[0].at], [MOST_KEPT, "no", new Date(START + 51).toISOString()]);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    });
  });

  it("survives a damaged line, and one that can't be written stops nothing", async () => {
    await withLog(async ({ dir, log, file }) => {
      log.add(entry(), START);
      writeFileSync(file, `${readFileSync(file, "utf8")}{"at": "2026-10-2\nnull\n[1]\n"text"\n{"at":"later","action":"todoist.delete"}\n`);
      log.add(entry({ decision: "no" }), START);
      assert.deepEqual(brief(log.list({ now: START })), ["todoist.delete yes done", "todoist.delete no done"]);

      const blocked = createApprovalLog({ file: () => join(file, "not-a-folder/decisions.jsonl") });
      const questions = withDecisions(createQuestionLog({ file: () => join(dir, "questions.json") }), blocked);
      const result = await withOutcome(questions, () => {
        questions.agreed({ key: "a", does: "save", action: "contract.add", proposal: null, now: START });
        return "saved";
      });
      assert.equal(result, "saved");
      assert.throws(() => blocked.list({ now: START }), { code: "ENOTDIR" });
      // Nor does a question that doesn't say what kind of action it is about.
      const decided = withDecisions(createQuestionLog({ file: () => join(dir, "questions.json") }), log);
      assert.equal(await withOutcome(decided, () => (decided.agreed({ key: "b", does: "save", now: START }), "saved")), "saved");
      assert.equal(log.list({ now: START }).length, 2);
      assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
    });
  });

  it("lets nothing in or out that has no place in an entry", async () => {
    await withLog(({ log, file }) => {
      log.add({ ...entry({ proposal: "ok-lz3k9-0123456789abcdef" }), title: "Call the clinic", key: "clinic" }, START);
      const at = new Date(START).toISOString();
      const lines = [
        { at, ...entry(), title: "Call the clinic", token: "clinic" },
        { at, ...entry({ proposal: "Call the clinic", decision: "not_counted", reason: "the clinic", outcome: "clinic" }) },
        { at, ...entry({ action: "Call the clinic" }) },
        { at, ...entry({ action: ["clinic.call"], decision: "clinic" }) },
        { at: "the clinic", ...entry() },
        { at: `Call the clinic ${at.slice(0, 10)}`, ...entry({ outcome: undefined }) },
      ];
      writeFileSync(file, `${readFileSync(file, "utf8")}${lines.map((line) => `${JSON.stringify(line)}\n`).join("")}`);
      assert.doesNotMatch(JSON.stringify(log.list({ now: START })), /clinic/i);
      assert.equal(log.finish({ action: "todoist.delete" }, "the clinic", START), true);
      assert.doesNotMatch(readFileSync(file, "utf8"), /clinic/i);
      log.add(entry({ decision: "no" }), START);
      assert.doesNotMatch(readFileSync(file, "utf8"), /clinic/i);
      assert.deepEqual(log.list({ now: START }).filter((kept) => kept.at === at), [
        { at, ...entry({ proposal: "ok-lz3k9-0123456789abcdef" }) },
        { at, ...entry() },
        { at, action: "todoist.delete", proposal: null, decision: "not_counted" },
        { at, ...entry({ decision: "no" }) },
      ]);
    });
  });

  it("keeps what several commands note at the same time", async () => {
    await withLog(async ({ log, file }) => {
      const script = `import { createApprovalLog } from ${JSON.stringify(new URL("../scripts/lib/approval-log.mjs", import.meta.url).href)};
        const log = createApprovalLog({ file: () => ${JSON.stringify(file)} });
        for (let n = 0; n < 15; n += 1) log.add({ action: "memory.remember", proposal: null, decision: "yes" }, ${START} + n);`;
      await Promise.all(["a", "b", "c"].map(() => new Promise((done) => spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" }).on("exit", done))));
      assert.equal(log.list({ now: START }).length, 45);
    });
  });
});

describe("What have I approved?", () => {
  const NOW = new Date("2026-10-28T12:00:00.000Z");
  const answered = (stateDir) => runPendingCli(["--answered"], { stateDir, env: {}, now: NOW });

  it("is answered in plain words, the newest first, and says what the log doesn't hold", async () => {
    await withLog(async ({ dir, log }) => {
      const at = (iso) => new Date(iso);
      log.add({ action: "weekly-plan.create", proposal: "wp-2026-W44-abc123:v1", decision: "no_objection", outcome: "done" }, at("2026-10-24T19:15:00Z"));
      log.add({ action: "playbook.save", proposal: null, decision: "own_words", outcome: "done" }, at("2026-10-26T09:00:00Z"));
      log.add({ action: "memory.remember", proposal: null, decision: "no" }, at("2026-10-26T10:00:00Z"));
      log.add({ action: "todoist.delete", proposal: null, decision: "not_counted", reason: "expired" }, at("2026-10-27T08:00:00Z"));
      log.add({ action: "weekly-plan.change", proposal: "wp-2026-W44-abc123:r1", decision: "yes", outcome: "partly" }, at("2026-10-28T11:30:00Z"));
      const result = await answered(dir);
      assert.equal(
        result.telegramText,
        [
          "What you agreed to or declined, the newest first:",
          "• 28 Oct 12:30, changing a weekly plan's tasks: you said yes. Only part of it was done.",
          "• 27 Oct 09:00, deleting a Todoist task: your yes didn't count, because the question was more than a day old.",
          "• 26 Oct 11:00, saving a sensitive memory: you said no.",
          "• 26 Oct 10:00, saving a routine: you asked for exactly this. Done.",
          "• 24 Oct 21:15, creating a weekly plan's tasks: the review time ended without a change from you. Done.",
          "",
          "I keep this for 90 days, and only what kind of action it was, not which task or memory.",
        ].join("\n"),
      );
      assert.equal(result.decisions.length, 5);
      assert.match(result.guidance, /telegramText/);
    });
  });

  it("shows the last twenty and counts the rest", async () => {
    await withLog(async ({ dir, log }) => {
      for (let hour = 0; hour < 23; hour += 1) log.add({ action: "contract.add", proposal: null, decision: "yes", outcome: "done" }, new Date(Date.UTC(2026, 9, 27, hour)));
      const { telegramText } = await answered(dir);
      assert.equal(telegramText.split("\n").filter((line) => line.startsWith("• ")).length, 20);
      assert.match(telegramText, /^And 3 earlier ones\.$/m);
    });
  });

  it("tells an empty log from one that can't be read", async () => {
    await withLog(async ({ dir, file }) => {
      // Nor does it claim that nothing was decided: the log may only just have begun.
      assert.equal((await answered(dir)).telegramText, "I have no note of anything you agreed to or declined. I keep such notes for 90 days.");
      mkdirSync(file, { recursive: true });
      const unread = await answered(dir);
      assert.equal(unread.telegramText, "I can't read the log of what you agreed to and declined, so I don't know what is in it.");
      assert.equal(unread.decisions, null);
    });
  });
});

describe("the real commands", () => {
  it("note a yes and its outcome where pending finds it", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "assistant-approval-commands-")));
    try {
      for (const path of ["scripts", "config", "package.json", "agents"]) cpSync(path, join(root, path), { recursive: true });
      const { ASSISTANT_MEMORY_PATH, ...env } = process.env;
      const run = (script, argv, input) => {
        const result = spawnSync(process.execPath, [join(root, `scripts/${script}.mjs`), ...argv], { input: JSON.stringify(input ?? {}), encoding: "utf8", env: { ...env, OPENCLAW_STATE_DIR: ".openclaw/state" } });
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
      };
      const memory = { category: "health", key: "knee", value: "knee pain after running", avoid: "none", sensitivity: "sensitive" };
      const { proposal } = run("memory", ["remember", "--json-stdin"], memory);
      assert.equal(run("memory", ["remember", "--json-stdin"], { ...memory, replyText: "Yes", proposal }).remembered, true);
      const { digest } = run("contracts", ["add", "--json-stdin"], contract("Example"));
      assert.equal(run("contracts", ["add", "--json-stdin"], { ...contract("Example"), approval: { digest, replyText: "Yes" } }).status, "saved");
      run("playbook", ["save", "--json-stdin"], { name: "Bad-shot reset", domain: "golf", trigger: "After a bad shot", steps: ["One slow breath"], replyText: "Save this as my bad-shot reset" });
      const share = run("stocks", ["add", "--json-stdin"], { security: SHARE });
      assert.equal(run("stocks", ["add", "--json-stdin"], { security: SHARE, approval: { digest: share.digest, replyText: "Yes" } }).status, "saved");
      const { decisions } = run("pending", ["--answered"]);
      assert.deepEqual(brief(decisions), ["stock.add yes done", "playbook.save own_words done", "contract.add yes done", "memory.remember yes done"]);
      assertHoldsNothingElse(decisions);
      assert.ok(statSync(join(root, ".openclaw/state/approvals/decisions.jsonl")).isFile());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("what is written about it", () => {
  it("agrees with what it does", () => {
    const { approvalLog } = JSON.parse(readFileSync("config/approval-policy.json", "utf8"));
    assert.deepEqual(approvalLog.fields, Object.keys(MAY_HOLD));
    assert.equal(approvalLog.keptDays, KEPT_DAYS);
    const model = readFileSync("docs/security/approval-model.md", "utf8");
    assert.match(model, new RegExp(`## The Log Of Decisions[\\s\\S]*decisions\\.jsonl[\\s\\S]*${KEPT_DAYS} days`));
    assert.doesNotMatch(model, /logged with the approval prompt context/);
    assert.match(readFileSync("agents/personal/AGENTS.md", "utf8"), /`What have I approved\?`[^\n]*`-- --answered`/);
  });
});
