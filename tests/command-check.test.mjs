import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { answerCodex, askThroughGateway, turnFromTranscript } from "../scripts/lib/command-check.mjs";
import { commandLog, troubleIn } from "../scripts/lib/command-log.mjs";
import { loadCommandPolicy } from "../scripts/lib/command-policy.mjs";
import { CHAT_HEADS } from "./fixtures/chat-record.mjs";

const root = resolve(".");
const inStage = (now) => ({ ...loadCommandPolicy(root), stage: { now } });
const policy = inStage("enforce");
const SEND = "gog gmail send --to a@example.com --subject Hi --body Hello";
const HELPER = "npm run --silent todoist -- tasks";
const CHAT = 'Conversation info (untrusted metadata):\n```json\n{\n  "chat_id": "telegram:1000000001"\n}\n```\n\nPlease send it';
const command = (text, tool = "Bash") => ({ tool_name: tool, tool_input: { command: text }, turn_id: "turn-2", transcript_path: "unused" });

/** A turn that keeps what its commands got back, as the transcript does. */
function turn({ chat = true, stage = "enforce", answer = () => assert.fail("the user was asked") } = {}) {
  const outputs = [];
  const asked = [];
  const notes = [];
  const run = async (payload) => {
    const decision = await answerCodex({ payload, policy: inStage(stage), folders: [root], readTurn: () => ({ chat, outputs: outputs.join("\n") }), ask: async (question) => { asked.push(question); return answer(question); }, note: (entry) => notes.push(entry) });
    outputs.push(decision.message ?? "ran");
    return decision;
  };
  return { run, asked, notes };
}

describe("while the check only watches", () => {
  it("everything runs and nobody is asked, and what isn't on the list is noted by the program's name", async () => {
    for (const chat of [true, false]) {
      const { run, notes } = turn({ chat, stage: "watch" });
      const mcp = { ...command(undefined, "mcp__service__send"), tool_input: { to: "a@example.com" } };
      for (const payload of [command(HELPER), command(SEND), command(SEND), command("for x in 1; do rm $x; done"), command("*** Begin Patch", "apply_patch"), mcp]) assert.deepEqual(await run(payload), { behavior: "allow" });
      const ran = { chat, answer: "ran" };
      assert.deepEqual(notes, [ran, { ...ran, reason: "google", program: "gog" }, { ...ran, reason: "google", program: "gog" }, { ...ran, reason: "syntax", program: undefined }, { ...ran, reason: "files", program: "apply_patch" }, { ...ran, reason: "tool", program: "mcp__service__send" }]);
    }
  });
});

describe("an answer to Codex", () => {
  it("lets a command on the list run, whoever started the turn, also when there is no transcript", async () => {
    assert.deepEqual(await turn({ chat: false }).run(command(HELPER)), { behavior: "allow" });
    for (const path of [null, "/nowhere/x.jsonl"]) assert.deepEqual(await answerCodex({ payload: { ...command(HELPER), transcript_path: path }, policy, folders: [root] }), { behavior: "allow" });
  });

  it("lets helpers run in Hilla's folders only, as the call names the folder", async () => {
    const run = (text, call) => answerCodex({ payload: command(text), policy, folders: [root], readTurn: () => ({ chat: false, outputs: "", call }) });
    const script = (...folders) => folders.map((folder) => `await tools.exec_command({ cmd: "x", workdir: ${folder}, yield_time_ms: 1000 });`).join("\n");
    for (const call of [script(`"${root}"`), JSON.stringify({ cmd: "x", workdir: root }), "tools.exec_command({ cmd: 'x' })"]) assert.deepEqual(await run(HELPER, call), { behavior: "allow" }, call);
    for (const call of [script(`"/tmp/other"`), script("'/tmp/other'"), script("`/tmp/other`"), script(`"${root}"`, `"${root}/.."`), JSON.stringify({ cmd: "x", workdir: "/tmp/other" }), '{ "cmd" : "x", "workdir" : "" }']) {
      const { behavior, message } = await run(HELPER, call);
      assert.equal(behavior, "deny", call);
      assert.ok(message.includes(`Start helpers in one of these folders, as workdir or with cd: ${root}.`), message);
    }
    assert.deepEqual(await run("cat x", script(`"/tmp/other"`)), { behavior: "allow" });
  });

  it("gives the agent a hint first, and asks the user when it runs the same command again", async () => {
    const { run, asked, notes } = turn({ answer: () => "allow-once" });
    const first = await run(command(SEND));
    assert.equal(first.behavior, "deny");
    assert.match(first.message, /^Not run\. This command is not on Hilla's list\. gog may only read: .*run it once more unchanged/);
    assert.equal(asked.length, 0);

    assert.deepEqual(await run(command(SEND)), { behavior: "allow" });
    assert.deepEqual(asked, [{ command: SEND, wants: "run a command that is not on its list" }]);

    // The yes was for that one time.
    assert.deepEqual(await run(command(SEND)), { behavior: "allow" });
    assert.equal(asked.length, 2);
    assert.deepEqual(notes, ["hint", "allowed", "allowed"].map((answer) => ({ chat: true, answer, reason: "google", program: "gog" })));
  });

  it("starts again with a hint for another command", async () => {
    const { run, asked } = turn();
    await run(command(SEND));
    assert.match((await run(command(`${SEND} --cc b@example.com`))).message, /not on Hilla's list/);
    assert.equal(asked.length, 0);
  });

  for (const [answer, noted, expected] of [["deny", "denied", /^Not run\. The user said no\./], [null, "unanswered", /^Not run\. The user didn't answer within 5 minutes\./], ["allow-always", "unanswered", /^Not run\./], [undefined, "unanswered", /^Not run\./]]) {
    it(`doesn't run it after ${answer}, and doesn't ask a second time in the turn`, async () => {
      const { run, asked, notes } = turn({ answer: () => answer });
      await run(command(SEND));
      const second = await run(command(SEND));
      assert.equal(second.behavior, "deny");
      assert.match(second.message, expected);

      assert.match((await run(command(SEND))).message, /already answered/);
      assert.equal(asked.length, 1);
      assert.deepEqual(notes.map((note) => note.answer), ["hint", noted, "refused"]);
      assert.equal(troubleIn(notes), null);
    });
  }

  it("doesn't run it when the question can't be sent", async () => {
    const { run } = turn({ answer: () => { throw new Error("openclaw gateway call failed: exit code 1"); } });
    await run(command(SEND));
    assert.match((await run(command(SEND))).message, /^Not run\. The question to the user could not be sent \(openclaw gateway call failed: exit code 1\)\. Tell the user/);
  });

  it("asks nobody in a turn the user didn't start", async () => {
    const { run, asked, notes } = turn({ chat: false });
    for (const payload of [command(SEND), command(SEND), command("*** Begin Patch", "apply_patch"), command("{}", "mcp__service__send")]) {
      const { behavior, message } = await run(payload);
      assert.equal(behavior, "deny");
      assert.match(message, /Nobody is watching this turn.* say so in your answer if something is missing because of it\.$/);
    }
    assert.equal(asked.length, 0);
    assert.match(troubleIn(notes.map((note) => ({ ...note, at: "2026-12-26T08:01:00.000Z" }))).message, /^Commands were refused where nobody could be asked: gog 2, apply_patch 1, mcp__service__send 1, last at 2026-12-26T08:01:00\.000Z\. A scheduled run may have missed something\.$/);
  });

  it("treats a change to a file, or another service's tool, like a command that isn't on the list", async () => {
    const { run, asked } = turn({ answer: () => "allow-once" });
    const patch = command("*** Begin Patch\n*** Add File: x\n+x\n*** End Patch", "apply_patch");
    const send = { ...command(undefined, "mcp__service__send"), tool_input: { to: "a@example.com" } };
    for (const payload of [patch, send]) {
      assert.equal((await run(payload)).behavior, "deny");
      assert.deepEqual(await run(payload), { behavior: "allow" });
    }
    assert.deepEqual(asked, [{ command: patch.tool_input.command, wants: "change files" }, { command: '{"to":"a@example.com"}', wants: "use mcp__service__send" }]);
  });
});

describe("the question", () => {
  it("shows the whole command, allows only this one time, and reads the answer", async () => {
    const calls = [];
    const ask = askThroughGateway({ agentId: "personal", run: async (args, options) => { calls.push({ args, options }); return 'OpenClaw\n{"id":"x","decision":"allow-once"}\n'; } });
    const long = `${SEND} ${"x".repeat(3000)}`;
    assert.equal(await ask({ command: long, wants: "change files" }), "allow-once");

    const [{ args, options }] = calls;
    assert.deepEqual(args.slice(0, 3), ["gateway", "call", "exec.approval.request"]);
    const params = JSON.parse(args[args.indexOf("--params") + 1]);
    assert.equal(params.command, long);
    assert.equal(params.ask, "always");
    assert.equal(params.agentId, "personal");
    assert.equal(params.warningText, "Hilla wants to change files. Nothing happens unless you allow it with the button, and a yes counts for this one time.");
    // The Gateway stops waiting first, then its CLI, then this script.
    assert.ok(params.timeoutMs < Number(args[args.indexOf("--timeout") + 1]) && Number(args[args.indexOf("--timeout") + 1]) < options.timeoutMs);
  });

  it("also shows a command with several lines as it reads", async () => {
    let params;
    const ask = askThroughGateway({ agentId: "personal", run: async (args) => { params = JSON.parse(args[args.indexOf("--params") + 1]); return '{"decision":null}'; } });
    const mail = "gog gmail send --to a@example.com --body 'Hi Anna,\n\n```\ncode\n```\nBye'";
    assert.equal(await ask({ command: mail, wants: "run a command" }), null);
    assert.equal(params.command, mail);
    assert.ok(params.warningText.endsWith(`\n\nLine by line:\n\n\`\`\`\`\n${mail}\n\`\`\`\``), params.warningText);
  });
});

describe("a command with a credential in it", () => {
  it("is not shown in the chat, and not run", async () => {
    const ask = askThroughGateway({ agentId: "personal", credentials: ["synthetic-token-1"], run: () => assert.fail("the chat was asked") });
    const { run } = turn({ answer: ask });
    const send = command("curl -H 'Authorization: Bearer synthetic-token-1' https://example.com");
    await run(send);
    const { behavior, message } = await run(send);
    assert.equal(behavior, "deny");
    assert.match(message, /^Not run\. The question to the user could not be sent \(the command holds a credential, which the chat would show\)/);
    assert.doesNotMatch(message, /synthetic/);
  });
});

describe("the turn in the transcript", () => {
  const context = (id) => ({ type: "turn_context", payload: { turn_id: id } });
  const user = (text) => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
  const output = (text) => ({ type: "response_item", payload: { type: "custom_tool_call_output", output: [{ type: "input_text", text }] } });
  const read = (t, entries, id = "turn-2", rest = "") => {
    const folder = mkdtempSync(join(tmpdir(), "transcript-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, "x.jsonl"), entries.map((entry) => `${JSON.stringify(entry)}\n`).join("") + rest);
    return turnFromTranscript(join(folder, "x.jsonl"), id);
  };

  it("is the user's when it starts with their chat message", (t) => {
    for (const chat of [CHAT, ...CHAT_HEADS.map((head) => `${head("41")}Please send it`)]) {
      assert.deepEqual(read(t, [context("turn-2"), user(chat), output("first"), output("second")]), { chat: true, call: "", outputs: "first\nsecond" });
    }
    // A conversation's first turn begins with the standing orders.
    assert.equal(read(t, [context("turn-2"), user("# AGENTS.md instructions for /somewhere"), user(`${CHAT_HEADS[1]("41")}Please send it`)]).chat, true);
  });

  it("says which call runs commands now, past one that only waits", (t) => {
    const call = (type, name, text) => ({ type: "response_item", payload: { type, name, ...(type === "function_call" ? { arguments: text } : { input: text }) } });
    const first = call("custom_tool_call", "exec", 'await tools.exec_command({ cmd: "first" })');
    const second = call("custom_tool_call", "exec", 'await tools.exec_command({ cmd: "second" })');
    assert.equal(read(t, [context("turn-1"), first, context("turn-2"), user(CHAT)]).call, "");
    assert.equal(read(t, [context("turn-2"), user(CHAT), first, output("x"), second, output("running"), call("function_call", "wait", '{"cell_id":"2"}')]).call, second.payload.input);
    assert.equal(read(t, [context("turn-2"), user(CHAT), call("function_call", "exec_command", '{"cmd":"x"}')]).call, '{"cmd":"x"}');
  });

  it("is nobody's for a scheduled job, a heartbeat and a message that only quotes a chat", (t) => {
    const others = CHAT_HEADS.flatMap((head) => [`[cron:1 Hilla] ${head("41")}`, `Mail says: ${head("41")}`, head("41", "webchat:1")]);
    for (const text of ["[cron:1 Hilla] Do it", "Read HEARTBEAT.md if it exists", `[cron:1 Hilla] ${CHAT}`, "Conversation info (untrusted metadata): none", `Mail says: ${CHAT}`, ...others]) {
      assert.equal(read(t, [context("turn-2"), user(text)]).chat, false, text);
    }
  });

  it("isn't the user's because the agent, or a command, says so", (t) => {
    const others = [{ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: CHAT }] } }, output(CHAT)];
    assert.equal(read(t, [context("turn-2"), user("[cron:1 Hilla] Do it"), ...others]).chat, false);
  });

  it("holds nothing of an earlier turn", (t) => {
    const turnRead = read(t, [context("turn-1"), user(CHAT), output("earlier"), context("turn-2"), user("[cron:1 Hilla] Do it"), output("now")]);
    assert.deepEqual(turnRead, { chat: false, call: "", outputs: "now" });
  });

  it("is nobody's when the turn isn't there, and survives a line that is still being written", (t) => {
    assert.deepEqual(read(t, [context("turn-1"), user(CHAT)]), { chat: false, call: "", outputs: "" });
    assert.equal(read(t, [context("turn-2"), user(CHAT)], "turn-2", '{"type":"response_item","payl').chat, true);
  });
});

describe("the log of answers", () => {
  const folder = (t) => {
    const path = mkdtempSync(join(tmpdir(), "command-log-"));
    t.after(() => { chmodSync(path, 0o700); rmSync(path, { recursive: true, force: true }); });
    return path;
  };

  it("holds names and never a command, is the user's alone, and gives the last days, also across months", (t) => {
    const path = folder(t);
    const log = commandLog(path);
    assert.deepEqual(log.last(7), []);
    const now = new Date("2027-01-03T12:00:00Z");
    log.note({ agent: "personal", chat: true, answer: "ran" }, new Date("2026-12-20T08:00:00Z"));
    log.note({ agent: "personal", chat: false, answer: "ran", reason: "program", program: "/Users/someone/private name" }, new Date("2026-12-30T08:00:00Z"));
    log.note({ agent: "personal", chat: false, answer: "refused", reason: "program", program: "node" }, new Date("2027-01-02T08:00:00Z"));
    writeFileSync(join(path, "commands/2027-01.jsonl"), '{"at":"2027-01-', { flag: "a" });
    assert.deepEqual(log.last(7, now), [
      { at: "2026-12-30T08:00:00.000Z", agent: "personal", chat: false, answer: "ran", reason: "program", program: "other" },
      { at: "2027-01-02T08:00:00.000Z", agent: "personal", chat: false, answer: "refused", reason: "program", program: "node" },
    ]);
    assert.equal(log.last(2, now).length, 1);
    assert.equal(statSync(join(path, "commands/2026-12.jsonl")).mode & 0o777, 0o600);
    assert.equal(statSync(join(path, "commands")).mode & 0o777, 0o700);
  });

  it("stops no command when it can't be written", (t) => {
    const path = folder(t);
    chmodSync(path, 0o500);
    assert.doesNotThrow(() => commandLog(path).note({ answer: "ran" }));
  });
});

describe("scripts/command-check.mjs", () => {
  /** The check in a checkout of its own, and a way to change its stage. */
  const checkout = (t) => {
    const own = realpathSync(mkdtempSync(join(tmpdir(), "command-check-")));
    t.after(() => rmSync(own, { recursive: true, force: true }));
    for (const entry of ["scripts", "config", "package.json"]) cpSync(join(root, entry), join(own, entry), { recursive: true });
    const setStage = (now) => writeFileSync(join(own, "config/command-policy.json"), JSON.stringify(inStage(now)));
    const run = (input, agent = "personal") => {
      const { stdout, stderr, status } = spawnSync(process.execPath, [join(own, "scripts/command-check.mjs"), agent], { input, encoding: "utf8", env: { PATH: process.env.PATH, HOME: own } });
      const log = commandLog(join(own, ".openclaw/state")).last(1);
      if (status !== 0) return { failed: stderr, printed: stdout, log };
      const { hookEventName, decision } = JSON.parse(stdout).hookSpecificOutput;
      assert.equal(hookEventName, "PermissionRequest");
      return { ...decision, log };
    };
    return { own, run, setStage };
  };
  const removal = JSON.stringify({ ...command("rm x"), transcript_path: "/nowhere/x.jsonl" });

  it("answers in the form Codex reads, by the stage of that moment, and notes it", (t) => {
    const { run, setStage } = checkout(t);
    setStage("enforce");
    // The doctor tries it without a turn, and that isn't noted.
    assert.deepEqual(run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "true" } })), { behavior: "allow", log: [] });
    assert.equal(run(JSON.stringify(command(HELPER))).behavior, "allow");
    assert.match(run(removal).message, /^Not run\. .*the user can't be asked/);
    // The quick way back: one word in one file, and the next command runs.
    setStage("watch");
    const { behavior, log } = run(removal);
    assert.equal(behavior, "allow");
    const nobodys = { agent: "personal", chat: false };
    assert.deepEqual(log.map(({ at, ...entry }) => entry), [{ ...nobodys, answer: "ran" }, { ...nobodys, answer: "refused", reason: "program", program: "rm" }, { ...nobodys, answer: "ran", reason: "program", program: "rm" }]);
  });

  it("gives no answer when it can't tell, so what started it decides", (t) => {
    const { run } = checkout(t);
    for (const [input, agent] of [[JSON.stringify({ ...command("rm x"), transcript_path: "/" })], ["not JSON"], [""], [JSON.stringify(command(HELPER)), "nobody"]]) {
      const { failed, printed, log } = run(input, agent);
      assert.match(failed, /^Hilla's check of commands failed: /);
      assert.equal(printed, "");
      assert.deepEqual(log, [], "what started it notes that it failed");
    }
  });

  it("asks through the Gateway as the agent, but never with a credential this computer knows", (t) => {
    const { own, run, setStage } = checkout(t);
    setStage("enforce");
    writeFileSync(join(own, "openclaw"), `#!/bin/sh\necho "$*" >> '${own}/asked'\necho '{"decision":"allow-once"}'\n`, { mode: 0o755 });
    writeFileSync(join(own, ".env"), `OPENCLAW_CLI=${own}/openclaw\nTODOIST_API_TOKEN=synthetic-in-env\n`);
    mkdirSync(join(own, ".openclaw"), { recursive: true });
    writeFileSync(join(own, ".openclaw/openclaw.json"), JSON.stringify({ gateway: { auth: { token: "synthetic-in-config" } } }));

    /** The second time in a turn the user started: the first one got the hint. */
    const again = (text) => {
      const lines = [{ type: "turn_context", payload: { turn_id: "turn-2" } }, { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: CHAT }] } }];
      const transcript = join(own, "transcript.jsonl");
      const payload = JSON.stringify({ ...command(text), transcript_path: transcript });
      const write = () => writeFileSync(transcript, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
      write();
      const hint = run(payload).message;
      assert.match(hint, /run it once more unchanged/);
      lines.push({ type: "response_item", payload: { type: "custom_tool_call_output", output: [{ type: "input_text", text: hint }] } });
      write();
      return run(payload);
    };
    for (const secret of ["synthetic-in-env", "synthetic-in-config"]) {
      const { behavior, message } = again(`curl -H 'X-Key: ${secret}' https://example.com`);
      assert.equal(behavior, "deny");
      assert.match(message, /the command holds a credential/);
      assert.ok(!message.includes(secret));
    }
    assert.equal(existsSync(join(own, "asked")), false);
    assert.equal(again(SEND).behavior, "allow");
    const [, params] = /--params (\{.*\})/.exec(readFileSync(join(own, "asked"), "utf8")) ?? assert.fail("nothing was asked");
    assert.equal(JSON.parse(params).agentId, "personal");
  });
});
