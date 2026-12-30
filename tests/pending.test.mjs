import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveFocusSessionPath, startFocusSession } from "../scripts/lib/focus.mjs";
import {
  PENDING_GUIDANCE,
  PENDING_PROVIDERS,
  collectPendingActions as collectFrom,
  comparePendingItems,
  formatPendingActions,
  owedApprovals,
  redactPendingText,
} from "../scripts/lib/pending.mjs";
import { createDecisionStore, runDecisionAction } from "../scripts/lib/decision-register.mjs";
import { createAwaitingDocument, createWeeklyPlanStore, recordApplyHold, recordGolfQuestion } from "../scripts/lib/weekly-plan-store.mjs";
import { buildInitialPlanInputs } from "../scripts/lib/weekly-plan.mjs";
import { emptyGolfInputs } from "../scripts/lib/golf-week.mjs";
import { PENDING_COVERAGE, parsePendingArgs, runPendingCli } from "../scripts/pending.mjs";
import { CHAMPIONSHIP, ERIK, INSURANCE, REGISTRATION, approved, calendarEvent, contract, offer, proposePlan as proposeWeek, review, withDecisions } from "./fixtures/decision-chat.mjs";
import { GOLF_ANSWER } from "./fixtures/golf-answers.mjs";
import { runWeeklyPlanCli } from "../scripts/weekly-plan.mjs";

const schedules = JSON.parse(readFileSync("config/schedules.json", "utf8"));
const policy = JSON.parse(readFileSync("config/approval-policy.json", "utf8"));
// Saturday 26 Sep 2026, 09:00 in Stockholm.
const SATURDAY_0900 = new Date("2026-09-26T07:00:00.000Z");
const minutesAfter = (date, minutes) => new Date(date.getTime() + minutes * 60_000);
const NOTHING = "Nothing is waiting on you right now.";
/** With no open decision; the command reads those beforehand. */
const collectPendingActions = (options) => collectFrom({ decisions: { open: [], unread: [] }, ...options });
const EMPTY_CALENDAR = { events: async () => [] };

const fakeTodoist = () => ({
  getTasks: async () => [],
  getProjects: async () => [],
  getSections: async () => [],
  addTask: async () => {
    throw new Error("the pending view must never create tasks");
  },
});

function withState() {
  const stateDir = mkdtempSync(join(tmpdir(), "hilla-pending-"));
  return { stateDir, cleanup: () => rmSync(stateDir, { recursive: true, force: true }) };
}

/** A shown plan: an on-demand proposal whose message already answers the golf questions. */
async function proposePlan(stateDir, { now = SATURDAY_0900, random = "abc123", input = {} } = {}) {
  const argv = ["propose", "--reply", "--input-json", JSON.stringify({ golf: GOLF_ANSWER, ...input })];
  return runWeeklyPlanCli(argv, {
    stateDir,
    env: {},
    schedules,
    todoistClient: fakeTodoist(),
    now: () => now,
    random: () => random,
  });
}

function editPlan(stateDir, planId, edit) {
  const store = createWeeklyPlanStore({ stateDir });
  store.writePlan(edit(store.readPlan(planId)));
}

const focusBlock = { plannedMinutes: 45, context: "thesis", outcome: "Verify the final benchmark packet", firstAction: "Run the validation script", definitionOfDone: "Validation passes" };

function snapshot(dir) {
  const files = {};
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        files[`${path}/`] = "dir";
        walk(path);
      } else {
        const stat = statSync(path);
        files[path] = `${stat.size}:${stat.mtimeMs}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
      }
    }
  };
  walk(dir);
  return files;
}

describe("pending actions", () => {
  it("says nothing is waiting when every source was checked and is empty", () => {
    const state = withState();
    try {
      const result = collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900 });

      assert.deepEqual(result.items, []);
      assert.deepEqual(result.unavailable, []);
      assert.deepEqual(result.checked.map((entry) => entry.source), ["weekly-plan", "decisions", "focus"]);
      assert.equal(formatPendingActions(result), "Nothing is waiting on you right now.");
    } finally {
      state.cleanup();
    }
  });

  it("lists a weekly plan awaiting review with its deadline and the three ways to respond", async () => {
    const state = withState();
    try {
      await proposePlan(state.stateDir);

      const result = collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 60), timezone: "Europe/Stockholm" });
      assert.equal(result.items.length, 1);
      const [item] = result.items;
      assert.equal(item.type, "weekly_plan");
      assert.equal(item.source, "weekly-plan");
      assert.equal(item.since, SATURDAY_0900.toISOString());
      assert.equal(item.deadline, "2026-09-26T19:00:00.000Z");
      assert.equal(
        formatPendingActions(result),
        [
          "1 thing is waiting on you:",
          "",
          "1. Weekly plan for 28 Sep–4 Oct (v1)",
          "   Its tasks are created automatically at 21:00 on Saturday 26 Sep unless you change or cancel it.",
          "   Reply OK to create them now, ask for a change, or cancel it.",
        ].join("\n"),
      );
    } finally {
      state.cleanup();
    }
  });

  it("says when a plan's review window has already ended", async () => {
    const state = withState();
    try {
      await proposePlan(state.stateDir);

      const itemAfter = (hours) => collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, hours * 60) }).items[0];
      const minutesLate = itemAfter(12.1);
      assert.equal(minutesLate.detail, "It is about to be created: your time to look at it ended at 21:00 on Saturday 26 Sep.");
      assert.equal(minutesLate.requiredAction, "You can still change or cancel it.");
      const hourLate = itemAfter(13);
      assert.equal(hourLate.detail, "It should have been created at 21:00 on Saturday 26 Sep, and hasn't been yet.");
      assert.equal(hourLate.requiredAction, "Reply OK to create it now, or change or cancel it.");
    } finally {
      state.cleanup();
    }
  });

  it("lists a running focus session, and only notes an old one", () => {
    const state = withState();
    try {
      startFocusSession(resolveFocusSessionPath(state.stateDir), focusBlock, { now: SATURDAY_0900 });

      const active = collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 20) });
      assert.equal(
        formatPendingActions(active),
        [
          "1 thing is waiting on you:",
          "",
          "1. Focus session: 45-minute thesis block, 25 min left (until 09:45)",
          "   Keep going, or say done to end it.",
        ].join("\n"),
      );

      const overtime = collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 60) });
      assert.equal(overtime.items[0].requiredAction, "Say done to end it, or keep going.");

      const stale = collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 24 * 60) });
      assert.deepEqual(stale.items, []);
      assert.match(formatPendingActions(stale), /^Nothing is waiting on you right now\.\n\nAn old focus session \(45-minute thesis block, started Sat 26 Sept?, 09:00\) was never ended\./);
    } finally {
      state.cleanup();
    }
  });

  it("orders several sources by deadline, the same way every time", async () => {
    const state = withState();
    try {
      await proposePlan(state.stateDir);
      await proposePlan(state.stateDir, { random: "def456", input: { weekStart: "2026-10-05" }, now: minutesAfter(SATURDAY_0900, 30) });
      startFocusSession(resolveFocusSessionPath(state.stateDir), focusBlock, { now: minutesAfter(SATURDAY_0900, 40) });

      const now = minutesAfter(SATURDAY_0900, 50);
      const first = collectPendingActions({ stateDir: state.stateDir, now });
      assert.deepEqual(
        first.items.map((item) => [item.type, item.deadline]),
        [
          ["focus_session", "2026-09-26T08:25:00.000Z"],
          ["weekly_plan", "2026-09-26T19:00:00.000Z"],
          ["weekly_plan", "2026-09-26T19:30:00.000Z"],
        ],
      );
      assert.match(formatPendingActions(first), /^3 things are waiting on you:\n\n1\. Focus session: /);
      assert.equal(formatPendingActions(collectPendingActions({ stateDir: state.stateDir, now })), formatPendingActions(first));

      const shuffled = [...first.items].reverse().sort(comparePendingItems);
      assert.deepEqual(shuffled, first.items);
    } finally {
      state.cleanup();
    }
  });

  it("reports an unreadable source as unchecked instead of as nothing pending", async () => {
    const state = withState();
    try {
      await proposePlan(state.stateDir);
      const focusPath = resolveFocusSessionPath(state.stateDir);
      mkdirSync(join(state.stateDir, "focus"), { recursive: true });
      writeFileSync(focusPath, "{ not json");

      const result = collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 60) });
      assert.equal(result.items.length, 1, "the weekly plan is still shown");
      assert.deepEqual(result.unavailable.map((entry) => entry.source), ["focus"]);
      assert.match(formatPendingActions(result), /\n\nI couldn't check the focus session, so something there may be missing\.$/);

      rmSync(join(state.stateDir, "weekly-plan"), { recursive: true, force: true });
      const onlyFocusBroken = collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900 });
      assert.equal(formatPendingActions(onlyFocusBroken), "I found nothing waiting on you in the weekly plan and your open decisions, but the focus session couldn't be checked.");
      assert.doesNotMatch(formatPendingActions(onlyFocusBroken), /Nothing is waiting on you/);
    } finally {
      state.cleanup();
    }
  });

  it("says so when every source fails, and when some plan files cannot be read", () => {
    const failing = PENDING_PROVIDERS.map((provider) => ({ ...provider, read: () => { throw new Error(`${provider.id} broke`); } }));
    const state = withState();
    try {
      const none = collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900, providers: failing });
      assert.equal(formatPendingActions(none), "I couldn't check what's waiting on you: the weekly plan, your open decisions and the focus session couldn't be read.");

      mkdirSync(join(state.stateDir, "weekly-plan", "plans"), { recursive: true });
      writeFileSync(join(state.stateDir, "weekly-plan", "plans", "wp-2026-W40-bad000.json"), "garbage");
      const partial = collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900 });
      assert.equal(partial.unavailable[0].partial, true);
      assert.equal(
        formatPendingActions(partial),
        "I found nothing waiting on you in the weekly plan, your open decisions and the focus session.\n\n1 weekly plan file(s) could not be read, so a plan may be missing.",
      );
    } finally {
      state.cleanup();
    }
  });

  it("lists the open decisions that need the user, by their last day, and says when they can't be read", async () => {
    const state = withState();
    try {
      await proposePlan(state.stateDir);
      const store = createDecisionStore({ stateDir: state.stateDir });
      const track = (input, reply) => {
        const context = { store, now: SATURDAY_0900, today: "2026-09-26", language: "en" };
        const { decision } = runDecisionAction("add", input, context);
        if (reply) assert.equal(runDecisionAction("answer", { id: decision.id, replyText: reply }, context).ok, true);
      };
      track({ kind: "opportunity", subject: "Autumn tournament", question: "Sign up?", deadline: "2026-10-02", options: ["Yes", "No"], recommendation: { choice: "yes" } });
      track({ kind: "decision", subject: "Winter tyres", question: "New ones?", deadline: "2026-10-20" }, "Remind me in two weeks");
      track({ kind: "commitment", subject: "Málaga trip", waitingFor: { who: "Erik", what: "which dates suit" } });
      track({ kind: "decision", subject: "Calendar clash on Tue 29 Sep", question: "Which one gives way?", links: ["clash:0123456789ab"] });

      const read = () => runPendingCli([], { env: {}, stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 60), calendar: EMPTY_CALENDAR });
      const { items, telegramText } = await read();
      assert.deepEqual(items.map(({ source }) => source), ["weekly-plan", "decisions"]);
      assert.match(telegramText, /\n\n2\. Autumn tournament: Sign up\? Decide by Fri 2 Oct\.$/);
      assert.match(PENDING_GUIDANCE, /an open decision: npm run --silent decisions -- guide/);

      writeFileSync(store.path, "{");
      assert.match((await read()).telegramText, /I couldn't check your open decisions, so something there may be missing\.$/);
    } finally {
      state.cleanup();
    }
  });

  it("lists an older week's golf questions as waiting on the user, and nothing when they were never sent", async () => {
    const state = withState();
    try {
      // Stored before golf answers became optional.
      const store = createWeeklyPlanStore({ stateDir: state.stateDir });
      const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
      const inputs = buildInitialPlanInputs({}, { config, weekStart: "2026-09-28" });
      store.writePlan(
        createAwaitingDocument({ planId: "wp-2026-W40-abc123", weekStart: "2026-09-28", baseInputs: inputs, golf: emptyGolfInputs(config), now: SATURDAY_0900, timezone: "Europe/Stockholm" }),
      );
      const unsent = collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900 });
      assert.deepEqual(unsent.items, []);
      assert.deepEqual(unsent.notes, ["The weekly plan for 28 Sep–4 Oct couldn't ask its golf questions yet, so nothing will be created."]);

      editPlan(state.stateDir, "wp-2026-W40-abc123", (plan) => recordGolfQuestion(plan, { askedAt: SATURDAY_0900, channel: "telegram-send", messageId: 7 }));
      const asked = collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 5) });
      assert.deepEqual(asked.items.map((item) => [item.type, item.summary, item.deadline]), [
        ["weekly_plan", "Golf questions for the weekly plan for 28 Sep–4 Oct", null],
      ]);
      assert.match(formatPendingActions(asked), /Say which days you're playing and what to focus on, or ask for the plan and I'll use defaults, or “Skip this week”\./);
      assert.match(formatPendingActions(asked), /nothing is created before you've seen it/);
    } finally {
      state.cleanup();
    }
  });

  it("lists a plan that waits for an explicit OK, with no deadline", async () => {
    const state = withState();
    try {
      await proposePlan(state.stateDir);
      editPlan(state.stateDir, "wp-2026-W40-abc123", (plan) => recordApplyHold(plan, { unaccounted: [{ activity: "gym", date: "2026-09-29" }], now: minutesAfter(SATURDAY_0900, 720) }));
      const held = collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 730) });
      assert.deepEqual(held.items.map((item) => [item.summary, item.deadline, item.requiredAction]), [
        ["Weekly plan for 28 Sep–4 Oct (v1)", null, "Reply OK to create it as shown, ask for a change, or cancel it."],
      ]);
      assert.match(held.items[0].detail, /I couldn't read Todoist when I made it/);
    } finally {
      state.cleanup();
    }
  });

  it("tells the scheduled review only what waits for the user and won't happen by itself, until its week is over", async () => {
    const state = withState();
    const owed = (now) => owedApprovals({ stateDir: state.stateDir, now, timezone: "Europe/Stockholm" });
    try {
      assert.deepEqual(owed(SATURDAY_0900), []);
      await proposePlan(state.stateDir);
      assert.deepEqual(owed(minutesAfter(SATURDAY_0900, 60)), [], "a plan in its review window applies by itself");

      const { currentVersion } = createWeeklyPlanStore({ stateDir: state.stateDir }).readPlan("wp-2026-W40-abc123");
      editPlan(state.stateDir, "wp-2026-W40-abc123", (plan) => recordApplyHold(plan, { unaccounted: [{ activity: "gym", date: "2026-09-29" }], now: minutesAfter(SATURDAY_0900, 720) }));
      const expected = [
        {
          whatChanged: `Weekly plan for 28 Sep–4 Oct (v${currentVersion}) still waits for you.`,
          whyItMatters: "It waits for your OK: I couldn't read Todoist when I made it, and that week has tasks it didn't account for, so nothing is created automatically.",
          decision: "Reply OK to create it as shown, ask for a change, or cancel it.",
        },
      ];
      assert.deepEqual(owed(new Date("2026-09-27T17:00:00.000Z")), expected, "the evening before its week");
      assert.deepEqual(owed(new Date("2026-10-03T17:00:00.000Z")), expected, "the day before its last");
      assert.deepEqual(owed(new Date("2026-10-04T17:00:00.000Z")), [], "the evening its week ends there is nothing left to create");

      writeFileSync(join(state.stateDir, "weekly-plan", "plans", "wp-2026-W41-bad000.json"), "garbage");
      assert.equal(owed(SATURDAY_0900), null, "a plan that can't be read may be one that waits");
    } finally {
      state.cleanup();
    }
  });

  it("notes a draft or an apply in progress without calling them pending", async () => {
    const state = withState();
    const golfOff = () => {
      const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
      return { config: { ...config, golf: { ...config.golf, enabled: false } }, food: JSON.parse(readFileSync("config/food-planning.json", "utf8")) };
    };
    try {
      await assert.rejects(
        runWeeklyPlanCli(["propose", "--send"], {
          stateDir: state.stateDir,
          env: { TELEGRAM_USER_ID: "1" },
          schedules,
          todoistClient: fakeTodoist(),
          loadPlanningConfig: golfOff,
          sendMessage: async () => {
            throw new Error("offline");
          },
          now: () => SATURDAY_0900,
          random: () => "abc123",
        }),
        /stays a draft/,
      );
      const draft = collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900 });
      assert.deepEqual(draft.items, []);
      assert.equal(
        formatPendingActions(draft),
        "Nothing is waiting on you right now.\n\nThe weekly plan for 28 Sep–4 Oct couldn't be delivered yet, so it won't apply until you've seen it; the apply check keeps trying to send it.",
      );

      editPlan(state.stateDir, "wp-2026-W40-abc123", (plan) => ({ ...plan, status: "applying" }));
      const notes = () => collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900 }).notes;
      assert.deepEqual(notes(), ["The weekly plan for 28 Sep–4 Oct was being created when that run stopped. The next check goes on with it."]);
      await createWeeklyPlanStore({ stateDir: state.stateDir }).withPlanLock("wp-2026-W40-abc123", async () => {
        assert.deepEqual(notes(), ["The weekly plan for 28 Sep–4 Oct is being applied right now."]);
      });

      editPlan(state.stateDir, "wp-2026-W40-abc123", (plan) => ({ ...plan, status: "applied" }));
      const applied = collectPendingActions({ stateDir: state.stateDir, now: SATURDAY_0900 });
      assert.deepEqual([applied.items, applied.notes], [[], []]);
    } finally {
      state.cleanup();
    }
  });

  it("never shows stored payloads, ids, or secrets", async () => {
    const state = withState();
    try {
      const proposal = await proposePlan(state.stateDir);
      editPlan(state.stateDir, proposal.planId, (plan) => ({
        ...plan,
        versions: plan.versions.map((version) => ({
          ...version,
          plan: {
            ...version.plan,
            operations: version.plan.operations.map((operation) => ({ ...operation, payload: { ...operation.payload, description: "token=sk-live-SECRET0123456789", project_id: "6Jf8VQXxpwv56VQ7" } })),
          },
        })),
      }));
      startFocusSession(
        resolveFocusSessionPath(state.stateDir),
        { ...focusBlock, context: "tdst-9f2c1a7e4b3d8c6a", outcome: "Private outcome text" },
        { now: SATURDAY_0900 },
      );

      const result = await runPendingCli([], {
        env: { TODOIST_API_TOKEN: "tdst-9f2c1a7e4b3d8c6a", TELEGRAM_USER_ID: "1000000001" },
        stateDir: state.stateDir,
        now: minutesAfter(SATURDAY_0900, 10),
      });
      const everything = JSON.stringify(result);
      for (const secret of ["SECRET0123456789", "6Jf8VQXxpwv56VQ7", "tdst-9f2c1a7e4b3d8c6a", proposal.planId, "1000000001", "opId", "Private outcome text", "Run the validation script"]) {
        assert.ok(!everything.includes(secret), secret);
      }
      assert.match(result.telegramText, /Focus session: 45-minute <redacted> block/);
      assert.equal(redactPendingText("my password: hunter2 and sk-or-abcdefghij"), "my <redacted> and <redacted>");
    } finally {
      state.cleanup();
    }
  });

  it("reads without changing anything, creating anything, or taking a lock", async () => {
    const state = withState();
    try {
      await proposePlan(state.stateDir);
      startFocusSession(resolveFocusSessionPath(state.stateDir), focusBlock, { now: SATURDAY_0900 });
      mkdirSync(join(state.stateDir, "memory"), { recursive: true });
      writeFileSync(join(state.stateDir, "memory", "preferences.json"), JSON.stringify({ version: 1, entries: [] }));
      const before = snapshot(state.stateDir);

      collectPendingActions({ stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 10) });
      await runPendingCli([], { env: {}, stateDir: state.stateDir, now: minutesAfter(SATURDAY_0900, 11) });

      const after = snapshot(state.stateDir);
      assert.deepEqual(after, before);
      assert.ok(!Object.keys(after).some((path) => path.endsWith(".lock")), "no plan lock is taken");
    } finally {
      state.cleanup();
    }

    for (const path of ["scripts/lib/pending.mjs", "scripts/pending.mjs"]) {
      const source = readFileSync(path, "utf8");
      assert.doesNotMatch(source, /\b(writeFileSync|writePlan|mutatePlan|withPlanLock|rmSync|renameSync|mkdirSync|appendFileSync|startFocusSession|endFocusSession|updateFocusSession|rememberMemoryEntry)\b/, path);
      // The calendar only as the list of open decisions reads it, with a command that can change nothing (calendar-conflicts.mjs).
      assert.doesNotMatch(source, /from "\.\/(lib\/)?(todoist|calendar(?!-conflicts\.mjs")|openrouter|live-cron|weekly-plan-apply)[^"]*"/, path);
      assert.doesNotMatch(source, /child_process|\bfetch\(/, path);
    }
  });

  it("never invents pending work from tasks, memory, feedback, or routines", async () => {
    const state = withState();
    try {
      for (const [dir, file, content] of [
        ["memory", "preferences.json", JSON.stringify({ version: 1, entries: [{ id: "m1", category: "health", key: "call_mom", value: "call mom weekly", sensitivity: "low", source: "telegram" }] })],
        ["feedback", "feedback.jsonl", `${JSON.stringify({ timestamp: "t", type: "improvement", message: "remind me to stretch", source: "telegram" })}\n`],
        ["routines", "skips.json", JSON.stringify({ version: 1, skips: [{ routineId: "workout-window", date: "2026-09-26" }] })],
      ]) {
        mkdirSync(join(state.stateDir, dir), { recursive: true });
        writeFileSync(join(state.stateDir, dir, file), content);
      }

      const result = await runPendingCli([], { env: {}, stateDir: state.stateDir, now: SATURDAY_0900, calendar: EMPTY_CALENDAR });
      assert.deepEqual(result.items, []);
      assert.equal(result.telegramText, "Nothing is waiting on you right now.");
      assert.doesNotMatch(result.telegramText, /mom|stretch|workout/i);
    } finally {
      state.cleanup();
    }
  });

  it("tells the agent the view is read-only and that chat approvals are not stored", async () => {
    const state = withState();
    try {
      const result = await runPendingCli([], { env: {}, stateDir: state.stateDir, now: SATURDAY_0900 });
      assert.equal(result.guidance, PENDING_GUIDANCE);
      assert.match(PENDING_GUIDANCE, /This view is read-only: approving, changing, or cancelling an item follows its own rules/);
      assert.match(PENDING_GUIDANCE, /Chat is not stored: if earlier in this conversation you sent an approval prompt or a clarifying question that blocks an action the user asked for, and it is still unanswered, add one line after telegramText starting with `Also from our chat:`/);
      assert.match(PENDING_GUIDANCE, /Never add any other question, or tasks, reminders, deadlines, or recommendations/);
      assert.equal(result.coverage, PENDING_COVERAGE);
    } finally {
      state.cleanup();
    }
  });

  it("parses only its output options", () => {
    assert.deepEqual(parsePendingArgs([]), { text: false });
    assert.deepEqual(parsePendingArgs(["--text"]), { text: true });
    assert.deepEqual(parsePendingArgs(["--json"]), { text: false });
    assert.throws(() => parsePendingArgs(["--approve"]), /Unknown pending option: --approve/);
  });

  it("matches the approval policy's read-only sources", () => {
    assert.equal(policy.pendingActions.readOnly, true);
    assert.deepEqual(policy.pendingActions.sources, PENDING_PROVIDERS.map((provider) => provider.id));
    assert.equal(policy.pendingActions.unreadableSourceIs, "reported-as-unchecked");
    for (const never of ["todoist-tasks", "recommendations", "inferred-obligations", "stored-payloads-or-ids", "secrets"]) {
      assert.ok(policy.pendingActions.neverIncludes.includes(never), never);
    }
  });
});

describe("what's waiting, beside the list of open decisions", () => {
  const BALCONY = { kind: "decision", whatChanged: "The landlord wants to repair the balcony in January.", whyItMatters: "They need a key for that.", decision: "Can they come in?", source: "email from the landlord" };
  const summaries = ({ items }) => items.map(({ summary }) => summary);

  it("has what a scheduled review asked, until they have answered it", () =>
    withDecisions(async (chat) => {
      assert.match(await review(chat, BALCONY, REGISTRATION), /Can they come in\?/);
      const asked = ["2 things are waiting on you:", "", "1. Registration for the club championship closes on Wednesday. Sign up? Decide by Wed 30 Dec.", "", "2. The landlord wants to repair the balcony in January. Can they come in?"].join("\n");
      assert.equal((await chat.on("2026-12-30").pending()).telegramText, asked);

      const { decisions } = await chat.run("list");
      const idOf = (word) => decisions.find(({ subject }) => subject.includes(word)).id;
      assert.equal((await chat.say(idOf("balcony"), "Yes, I've handled it", { subject: "Balcony repair" })).ok, true);
      assert.deepEqual(summaries(await chat.pending()), ["Registration for the club championship closes on Wednesday. Sign up? Decide by Wed 30 Dec."]);
      await chat.say(idOf("championship"), "Don't bring this up again", { subject: "Club championship" });
      assert.equal((await chat.pending()).telegramText, NOTHING);
    }, { day: "2026-12-27" }));

  it("names everything there that needs them, wherever it is kept, once each and the soonest first", () =>
    withDecisions(async (chat) => {
      contract(chat);
      offer(chat);
      approved(chat, "todoist.delete", "failed", "2026-12-24T10:00:00Z");
      chat.events = [calendarEvent("Dentist", "2027-01-05", "10:00", "11:00"), calendarEvent("Golf with Erik", "2027-01-05", "09:00", "14:00")];
      await review(chat, BALCONY);
      await chat.track(INSURANCE);
      await proposeWeek(chat);
      // Nothing of these is theirs to answer now.
      await chat.track(ERIK);
      await chat.say(await chat.track(CHAMPIONSHIP), "Remind me tomorrow");

      const [mine] = (await chat.run("list")).telegramText.split("\n\n");
      const inTheList = mine.split("\n").map((line) => line.replace("• ", ""));
      assert.equal(inTheList.length, 7);
      const waiting = await chat.pending();
      const [plan, ...others] = summaries(waiting);
      assert.match(plan, /^Weekly plan for 28 Dec–3 Jan \(v1\)$/);
      assert.equal(waiting.telegramText.match(/Weekly plan for/g).length, 1);
      // In the same words, but for what Hilla would choose.
      assert.deepEqual(others.toSorted(), inTheList.filter((line) => !line.startsWith("Weekly plan")).map((line) => line.replace(" I recommend: switch to Example.", "")).toSorted());
      const days = waiting.items.map(({ deadline }) => deadline?.slice(0, 10) ?? "9999");
      assert.deepEqual(days, days.toSorted());
      assert.deepEqual(waiting.unavailable, []);
    }));

  it("says what it couldn't check, and never that nothing waits then", () =>
    withDecisions(async (chat) => {
      chat.events = null;
      assert.equal((await chat.pending()).telegramText, "I found nothing waiting on you in the weekly plan, your open decisions and the focus session, but your calendar couldn't be checked.");
      contract(chat);
      writeFileSync(join(chat.stateDir, "routines"), "not a folder");
      const { telegramText, unavailable } = await chat.pending();
      assert.match(telegramText, /^1 thing is waiting on you:\n\n1\. Electricity .+\n\nI couldn't check your calendar and what the weekly review asked, so something there may be missing\.$/s);
      assert.deepEqual(unavailable.map(({ source, label }) => [source, label]), [["decisions", "your calendar"], ["decisions", "what the weekly review asked"]]);
    }));

  it("names a weekly plan that can't be read once", () =>
    withDecisions(async (chat) => {
      mkdirSync(join(chat.stateDir, "weekly-plan/plans"), { recursive: true });
      writeFileSync(join(chat.stateDir, "weekly-plan/plans/wp-2026-W53-bad000.json"), "garbage");
      assert.equal((await chat.pending()).telegramText, "I found nothing waiting on you in the weekly plan, your open decisions and the focus session.\n\n1 weekly plan file(s) could not be read, so a plan may be missing.");
    }));

  it("hides none of the rest when the register can't be read", () =>
    withDecisions(async (chat) => {
      await proposeWeek(chat);
      mkdirSync(join(chat.stateDir, "decisions"), { recursive: true });
      writeFileSync(chat.file, "{");
      const { items, telegramText } = await chat.pending();
      assert.deepEqual(items.map(({ source }) => source), ["weekly-plan"]);
      assert.match(telegramText, /I couldn't check your open decisions, so something there may be missing\.$/);
    }));
});
