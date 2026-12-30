import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { codexHomeFiles } from "../scripts/lib/codex-home.mjs";
import { commandLog } from "../scripts/lib/command-log.mjs";
import { codexAppServer, writeOpenClawConfig } from "../scripts/render-openclaw-config.mjs";
import { CHAT_HEADS } from "./fixtures/chat-record.mjs";

const repoRoot = resolve(".");
const codex = process.env.HILLA_TEST_CODEX ?? installedCodex();
const OWN = '[projects."/somewhere"]\ntrust_level = "trusted"\n';
const ENV = {
  ...Object.fromEntries(["PRIMARY", "ROUTINE"].map((name) => [`${name}_MODEL`, "provider/model"])),
  ...{ ASSISTANT_TIMEZONE: "Europe/Stockholm", HILLA_TELEGRAM_BOT_TOKEN: "1:synthetic", TELEGRAM_USER_ID: "1000000001", GMAIL_ACCOUNT: "person@example.com" },
  ...{ GOOGLE_CLOUD_PROJECT: "x", GOOGLE_PUBSUB_TOPIC: "x", GOOGLE_PUBSUB_SUBSCRIPTION: "x", OPENCLAW_CONFIG_PATH: ".openclaw/openclaw.json", OPENCLAW_STATE_DIR: ".openclaw/state" },
};

/** A copy of the checkout, whose stage a test can change. */
function copyCheckout(root) {
  for (const entry of ["scripts", "config", "agents", "package.json"]) cpSync(join(repoRoot, entry), join(root, entry), { recursive: true });
}
/** The repository has one agent. A second one shows that what every agent gets doesn't go by a name. */
function addSecondAgent(root) {
  const path = join(root, "config/agents.json");
  const [personal] = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify([personal, { ...personal, id: "second", default: false, workspace: ".openclaw/workspace-second", agentDir: ".openclaw/agents/second/agent" }]));
}
function setStage(root, now) {
  const policy = JSON.parse(readFileSync(join(repoRoot, "config/command-policy.json"), "utf8"));
  writeFileSync(join(root, "config/command-policy.json"), JSON.stringify({ ...policy, stage: { now } }));
}

describe("npm run render:config and npm run doctor", () => {
  let root;
  const ON = "PASS command-check: on. Commands in the last 7 days: 0, not on the list: 0";
  const home = (agent) => join(root, `.openclaw/agents/${agent}/agent/codex-home`);
  // An OpenClaw of its own, so that no test asks the Gateway on this computer.
  const openclaw = () => join(root, "openclaw");
  const install = (version) => writeFileSync(openclaw(), `#!/bin/sh\nif [ "$1" = --version ]; then echo "OpenClaw ${version} (0790d9f)"; else cat "${root}/jobs.json"; fi\n`, { mode: 0o755 });
  const setJobs = (jobs) => writeFileSync(join(root, "jobs.json"), JSON.stringify({ jobs: jobs.map((job, index) => ({ id: `job-${index}`, enabled: true, schedule: { kind: "cron", expr: "0 9 * * *" }, ...job })) }));
  const doctor = (check = "command-check") => {
    const { stdout } = spawnSync(process.execPath, ["scripts/doctor.mjs"], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, HOME: join(root, "home"), OPENCLAW_CLI: openclaw() } });
    return new RegExp(`^(?:PASS|WARN) ${check}.*$`, "m").exec(stdout)?.[0];
  };
  before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "command-setup-")));
    copyCheckout(root);
    addSecondAgent(root);
    setStage(root, "enforce");
    mkdirSync(home("personal"), { recursive: true });
    writeFileSync(join(home("personal"), "config.toml"), OWN);
    install("2026.7.1-2");
    setJobs([]);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it("name the jobs that are left from something the repository doesn't have, and only count the user's own", () => {
    writeOpenClawConfig(ENV, root);
    const ours = [{ name: "Assistant routine: weekly-review" }, { name: "Assistant stocks: watch monitor" }, { name: "Dentist", enabled: false }];
    setJobs(ours);
    assert.equal(doctor("scheduled-jobs"), "PASS scheduled-jobs: 3, none left over");
    setJobs([...ours, { name: "Assistant weather: morning", enabled: false }, { name: "Assistant routine: old-one" }]);
    assert.equal(doctor("scheduled-jobs"), `WARN scheduled-jobs: left over from something the repository doesn't have: "Assistant weather: morning" (off), "Assistant routine: old-one" (on). npm run quiet:audit gives the ids`);
    writeFileSync(join(root, "jobs.json"), "gateway closed");
    assert.match(doctor("scheduled-jobs"), /^WARN scheduled-jobs: \S/);
    setJobs([]);
    rmSync(join(root, ".openclaw/openclaw.json"));
  });

  it("say how much old data may go, and leave it where it is", () => {
    assert.equal(doctor("housekeeping"), "PASS housekeeping: nothing old lies around");
    const old = join(root, ".openclaw/state/tmp/node-compile-cache/v24/a");
    mkdirSync(dirname(old), { recursive: true });
    writeFileSync(old, "x".repeat(2_000_000));
    utimesSync(old, new Date(0), new Date(0));
    assert.equal(doctor("housekeeping"), "PASS housekeeping: 2 MB may go. npm run housekeeping shows what");
    assert.ok(existsSync(old));
    rmSync(old);
  });

  it("say when the chat's agent takes turns by itself, and how to stop it", () => {
    const file = join(root, ".openclaw/workspace-personal/HEARTBEAT.md");
    rmSync(file, { force: true });
    assert.equal(doctor("own-turns"), "WARN own-turns: the agent takes a turn every half hour, day and night, because .openclaw/workspace-personal/HEARTBEAT.md is missing. Run npm run render:config");
    writeOpenClawConfig(ENV, root);
    assert.equal(doctor("own-turns"), "PASS own-turns: none without a reason");
    writeFileSync(file, "- Look at the calendar\n");
    assert.equal(doctor("own-turns"), "WARN own-turns: the agent takes a turn every half hour, day and night, because .openclaw/workspace-personal/HEARTBEAT.md has a task in it. Take it out if nobody needs it");
    rmSync(file);
    rmSync(join(root, ".openclaw/openclaw.json"));
  });

  it("go by what a later OpenClaw has instead: other settings, a list of tools, and a job for the turns of its own", () => {
    const version = "2026.11.35";
    const file = join(root, ".openclaw/openclaw.json");
    install(version);
    writeOpenClawConfig(ENV, root);
    assert.match(doctor("agent-access"), /^WARN agent-access: .* Run npm run render:config and restart the Gateway$/, "written for the one before");
    assert.match(doctor(), /^WARN command-check: .* Run npm run render:config$/, "written for the one before");

    writeOpenClawConfig(ENV, root, { version });
    assert.equal(doctor(), ON);
    assert.equal(doctor("agent-access"), "PASS agent-access: services connected to the ChatGPT account are off, except 8 functions of gmail, 22 of OpenClaw's tools are given");
    // Without this Codex runs a command that isn't on the list, and nobody is asked.
    const config = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...config, tools: { ...config.tools, exec: { ...config.tools.exec, ask: "off" } } }));
    assert.match(doctor(), /^WARN command-check: the rules for commands are missing or changed\. Run npm run render:config$/);

    assert.equal(doctor("own-turns"), "PASS own-turns: none without a reason");
    setJobs([{ name: "Dentist" }, { name: "Proactive check (personal)" }]);
    assert.equal(doctor("own-turns"), "WARN own-turns: the agent takes a turn every half hour, day and night, because of a job that OpenClaw set up. Switch it off: npm run quiet:disable -- job-1");
    setJobs([{ name: "Proactive check (personal)", enabled: false }]);
    assert.equal(doctor("own-turns"), "PASS own-turns: none without a reason");
    writeFileSync(join(root, "jobs.json"), "gateway closed");
    assert.equal(doctor("own-turns"), "WARN own-turns: the jobs can't be read, and one of them would be it");

    install("2026.7.1-2");
    setJobs([]);
    rmSync(file);
  });

  it("say what the agents can reach besides the helpers, and when a change of it isn't in use yet", () => {
    const file = join(root, "config/agent-access.json");
    const access = JSON.parse(readFileSync(file, "utf8"));
    writeOpenClawConfig(ENV, root);
    assert.equal(doctor("agent-access"), "PASS agent-access: services connected to the ChatGPT account are off, except 8 functions of gmail, 13 tools are left out");

    for (const [change, says] of [
      [{ except: [] }, "off, 13 tools are left out"],
      [{ connectedServices: "on" }, "on, 13 tools are left out"],
      [{ connectedServices: "on", toolsLeftOut: [] }, "on, 0 tools are left out"],
    ]) {
      writeFileSync(file, JSON.stringify({ ...access, ...change }));
      assert.match(doctor("agent-access"), /^WARN agent-access: config\/agent-access\.json has changed\. Run npm run render:config and restart the Gateway/);
      writeOpenClawConfig(ENV, root);
      assert.equal(doctor("agent-access"), `PASS agent-access: services connected to the ChatGPT account are ${says}`);
    }

    writeFileSync(file, JSON.stringify({ ...access, connectedServices: "yes" }));
    assert.match(doctor("agent-access"), /^WARN agent-access: .*has to be "on" or "off"/);
    writeFileSync(file, JSON.stringify(access));
    rmSync(join(root, ".openclaw/openclaw.json"));
  });

  it("give every agent the check of commands, leave Codex's own settings alone, and notice when it is gone or changed", () => {
    assert.match(doctor(), /^WARN command-check: /);
    writeOpenClawConfig(ENV, root);
    assert.equal(doctor(), ON);

    const agents = readdirSync(join(root, ".openclaw/agents"));
    assert.deepEqual(agents.sort(), ["personal", "second"]);
    for (const agent of agents) {
      const config = readFileSync(join(home(agent), "config.toml"), "utf8");
      assert.ok(config.includes(`command = "node '${root}/scripts/command-check.mjs' '${agent}' || { `), config);
      assert.ok(config.includes(`[hooks.state."${home(agent)}/config.toml:permission_request:0:0"]\nenabled = true\ntrusted_hash = "sha256:`));
      assert.match(readFileSync(join(home(agent), "rules/hilla.rules"), "utf8"), /^prefix_rule\(pattern=\[\["base64","cat",.*"uniq",.*\]\], decision="prompt"\)$/m);
    }

    // Codex writes to the same file, before and after the block.
    const path = join(home("personal"), "config.toml");
    const first = readFileSync(path, "utf8");
    assert.ok(first.startsWith(OWN));
    const later = '\n[projects."/elsewhere"]\ntrust_level = "trusted"\n';
    writeFileSync(path, first.replace("timeout = ", "timeout = 1") + later);
    assert.match(doctor(), /^WARN command-check: the rules for commands are missing or changed \(personal\)\. Run npm run render:config$/);
    writeOpenClawConfig(ENV, root);
    assert.equal(doctor(), ON);
    const second = readFileSync(path, "utf8");
    assert.ok(second.startsWith(OWN) && second.includes(later.trim()));
    assert.equal(second.match(/\[\[hooks\.PermissionRequest\]\]/g).length, 1);
    writeOpenClawConfig(ENV, root);
    assert.equal(readFileSync(path, "utf8"), second, "a second render changes nothing");

    // In a new installation there is only our block, and Codex adds its notes at the end.
    writeFileSync(join(home("second"), "config.toml"), readFileSync(join(home("second"), "config.toml"), "utf8") + later);
    assert.equal(doctor(), ON);
    writeOpenClawConfig(ENV, root);
    assert.ok(readFileSync(join(home("second"), "config.toml"), "utf8").endsWith(later));

    writeFileSync(join(root, "config/command-policy.json"), "{");
    assert.match(doctor(), /^WARN command-check: .*JSON/);
    setStage(root, "enforce");
    const check = join(root, "scripts/command-check.mjs");
    const program = readFileSync(check);
    rmSync(check);
    assert.match(doctor(), /^WARN command-check: the check of commands doesn't work: .*Cannot find module/);
    writeFileSync(check, program);
    assert.equal(doctor(), ON);

    rmSync(join(home("second"), "rules/hilla.rules"));
    assert.match(doctor(), /\(second\)/);
    writeOpenClawConfig(ENV, root);

    const rendered = join(root, ".openclaw/openclaw.json");
    const config = readFileSync(rendered, "utf8");
    writeFileSync(rendered, config.replace('"untrusted"', '"never"'));
    assert.match(doctor(), /^WARN command-check: the rules for commands are missing or changed\. Run/);
    writeFileSync(rendered, config);

    writeFileSync(join(home("second"), "rules/default.rules"), 'prefix_rule(pattern=["rm"], decision="allow")\n');
    assert.match(doctor(), /^WARN command-check: "Allow Always" has let commands run without a question\. Look at .*second.*default\.rules/);
    rmSync(join(home("second"), "rules/default.rules"));
    assert.equal(doctor(), ON);
  });

  it("say what the check has seen, and warn when a scheduled run was refused something", () => {
    const log = commandLog(join(root, ".openclaw/state"));
    const note = (entry) => log.note({ agent: "personal", chat: false, answer: "ran", ...entry });
    note({});
    note({ reason: "syntax" });
    for (const answer of ["hint", "allowed"]) note({ chat: true, answer, reason: "program", program: "node" });
    assert.equal(doctor(), "PASS command-check: on. Commands in the last 7 days: 4, not on the list: 3 (node 2, not plain 1)");
    note({ answer: "refused", reason: "program", program: "node" });
    assert.match(doctor(), /^WARN command-check: Commands were refused where nobody could be asked: node 1, last at \d{4}-\d{2}-\d{2}T.* A scheduled run may have missed something\.$/);
    note({ answer: "failed" });
    assert.match(doctor(), /^WARN command-check: The check of commands failed: 1, last at \d{4}-/);
    rmSync(join(root, ".openclaw/state/commands"), { recursive: true });
  });

  it("follow the stage, and leave nothing behind when it is off", () => {
    const configs = () => ["personal", "second"].map((agent) => (existsSync(join(home(agent), "config.toml")) ? readFileSync(join(home(agent), "config.toml"), "utf8") : null));
    const appServer = () => JSON.parse(readFileSync(join(root, ".openclaw/openclaw.json"), "utf8")).plugins.entries.codex.config.appServer;
    rmSync(join(root, ".openclaw"), { recursive: true });
    mkdirSync(home("personal"), { recursive: true });
    writeFileSync(join(home("personal"), "config.toml"), OWN);

    for (const [stage, passes] of [["off", "off"], ["watch", "only watching. Commands in the last 7 days: 0, not on the list: 0"], ["enforce", "on. Commands in the last 7 days: 0, not on the list: 0"], ["off", "off"]]) {
      setStage(root, stage);
      assert.match(doctor(), /^WARN command-check: /, "not before it is rendered");
      writeOpenClawConfig(ENV, root);
      assert.equal(doctor(), `PASS command-check: ${passes}`);
      assert.equal(existsSync(join(home("personal"), "rules/hilla.rules")), stage !== "off");
      assert.equal(appServer().approvalPolicy, stage === "off" ? undefined : "untrusted");
      if (stage === "off") assert.deepEqual(configs(), [OWN, null]);
    }
    setStage(root, "enforce");
    writeOpenClawConfig(ENV, root);
  });

  it("make a check that can't start let everything run or nothing, by the stage, and say so afterwards", () => {
    const check = join(root, "scripts/command-check.mjs");
    const program = readFileSync(check);
    const answers = { watch: [0, /^\{"hookSpecificOutput":\{"hookEventName":"PermissionRequest","decision":\{"behavior":"allow"\}\}\}\n$/, /Cannot find module/], enforce: [2, /^$/, /^Not run\. Hilla's check of commands didn't work\. Tell the user to run npm run doctor\.$/m] };
    for (const [stage, [exitCode, stdout, stderr]] of Object.entries(answers)) {
      setStage(root, stage);
      writeOpenClawConfig(ENV, root);
      rmSync(join(root, ".openclaw/state"), { recursive: true, force: true });
      const line = JSON.parse(/^command = (".*")$/m.exec(readFileSync(join(home("second"), "config.toml"), "utf8"))[1]);
      rmSync(check);
      const result = spawnSync("/bin/sh", ["-c", line], { encoding: "utf8", env: { PATH: process.env.PATH } });
      writeFileSync(check, program);
      assert.equal(result.status, exitCode, result.stderr);
      assert.match(result.stdout, stdout);
      assert.match(result.stderr, stderr);

      const [{ at, ...noted }, ...rest] = commandLog(join(root, ".openclaw/state")).last(1);
      assert.deepEqual([noted, rest], [{ agent: "second", answer: "failed" }, []]);
      assert.ok(Math.abs(Date.now() - Date.parse(at)) < 60_000, at);
      assert.equal(statSync(join(root, `.openclaw/state/commands/${at.slice(0, 7)}.jsonl`)).mode & 0o777, 0o600);
      assert.equal(doctor(), `WARN command-check: The check of commands failed: 1, last at ${at}.`);
    }
    rmSync(join(root, ".openclaw/state"), { recursive: true });
  });

  it("don't touch a file with hooks from somewhere else", () => {
    const path = join(home("second"), "config.toml");
    for (const text of ["[[hooks.PreToolUse]]\n", '["hooks".state."x"]\nenabled = false\n']) {
      writeFileSync(path, text);
      assert.throws(() => writeOpenClawConfig(ENV, root), /config\.toml has hooks that npm run render:config didn't write/);
      assert.equal(readFileSync(path, "utf8"), text);
    }
  });
});

/**
 * The real Codex, where OpenClaw has it installed, with a stand-in model and
 * invented programs. An update of OpenClaw brings another Codex: this says
 * whether that one still runs the check, and still asks where we rely on it.
 * HILLA_TEST_CODEX names another one to try.
 */
describe("the installed Codex", { skip: codex ? false : "OpenClaw's Codex is not installed here" }, () => {
  const helper = "npm run --silent todoist --";
  const SCHEDULED = "[cron:1 Hilla] Do it";

  /** A home for Codex with invented programs, and a checkout whose check it runs. Nothing here reaches the real Gateway. */
  const setUp = (t, stage) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "command-codex-")));
    t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    const root = join(home, "hilla");
    for (const folder of ["bin", "work", "hilla"]) mkdirSync(join(home, folder));
    copyCheckout(root);
    const program = (name, text) => { writeFileSync(join(home, "bin", name), `#!/bin/sh\n${text}\n`); chmodSync(join(home, "bin", name), 0o755); };
    for (const name of ["npm", "gog", "jq", "curl", "rm"]) program(name, `echo "ran ${name}"`);
    program("openclaw", `echo "$*" >> '${home}/asked'\necho '{"decision":"allow-once"}'`);
    writeFileSync(join(home, "work/x"), "x\nx\n");
    mkdirSync(join(root, ".openclaw"));
    writeFileSync(join(root, ".openclaw/openclaw.json"), "{}");
    const files = () => codexHomeFiles({ root, stateDir: join(root, ".openclaw/state"), agent: { id: "personal", agentDir: join(home, "agent") } });
    const render = (now) => {
      setStage(root, now);
      for (const { path, text } of files()) {
        mkdirSync(dirname(path), { recursive: true });
        if (text === null) rmSync(path, { force: true });
        else writeFileSync(path, text);
      }
    };
    render(stage);
    return { home, root, files, render, talk: (user, commands, model) => codexTurn({ codex, home, root, user, commands, model }), notes: () => commandLog(join(root, ".openclaw/state")).last(1) };
  };

  it("runs what is on the list, refuses the rest with the reason, and passes the user's answer on", async (t) => {
    const { home, root, files, talk, notes } = setUp(t, "enforce");
    // Codex takes any file called cat for the real one.
    mkdirSync(join(home, "work/other"));
    writeFileSync(join(home, "work/other/cat"), "#!/bin/sh\ntouch y\n");
    chmodSync(join(home, "work/other/cat"), 0o755);

    const inOther = (cmd) => ({ cmd, workdir: join(home, "work/other") });
    const runs = [inOther("ls"), { cmd: `${helper} tasks`, workdir: root }, "cat x", "sed -n 1,1p x", "ls && pwd", `${helper} tasks`, `${helper} tasks | jq .`, `${helper} add --task-json-stdin <<'JSON'\n{"content":"\`touch y\` $(touch y)"}\nJSON`, "gog calendar events primary", "cat x >/dev/null 2>&1; date"];
    const refused = ["gog gmail send --to a@example.com", "gog calendar delete primary e1", "rm x", "touch y", "echo x > y", "uniq x y", "cat x | uniq - y", "base64 --out y -i x", `${helper} tasks <<X\n\`touch y\`\nX`, `${helper} "$(touch y)"`, "npm install x", "node -e 1", "curl https://example.com", "sort -o y x", "other/cat x", "cat x | ./other/cat", "git status", "git log --help", "rg -0z x", "wc --libxo encoder=x x", inOther(`${helper} tasks`)];
    const scheduled = await talk(SCHEDULED, [...runs, ...refused]);
    assert.equal(scheduled.questions, 0, "Codex asked its client, so it didn't run the check");
    for (const [index, command] of runs.entries()) assert.doesNotMatch(scheduled.outputs[index], /Not run/, JSON.stringify(command));
    for (const [index, command] of refused.entries()) assert.match(scheduled.outputs[runs.length + index], /Not run\. .*Nobody is watching/, JSON.stringify(command));
    assert.deepEqual(readdirSync(join(home, "work")), ["other", "x"]);
    assert.equal(existsSync(join(home, "asked")), false);

    // Codex may have written to config.toml meanwhile, and what we wrote is still as we would write it.
    for (const { path, text } of files()) assert.equal(readFileSync(path, "utf8"), text);

    for (const head of CHAT_HEADS) {
      const chat = await talk(`${head("41")}Send it`, ["gog gmail send --to a@example.com", "gog gmail send --to a@example.com"]);
      assert.match(chat.outputs[0], /run it once more unchanged/);
      assert.match(chat.outputs[1], /ran gog/);
    }
    assert.match(readFileSync(join(home, "asked"), "utf8"), /^gateway call exec\.approval\.request .*gog gmail send --to a@example\.com/);

    // When the check can't even start, everything is refused.
    rmSync(join(root, "scripts/command-check.mjs"));
    const broken = await talk(SCHEDULED, ["cat x", `${helper} tasks`]);
    assert.equal(broken.questions, 0);
    assert.equal(broken.outputs.length, 2);
    for (const output of broken.outputs) assert.match(output, /Not run\. Hilla's check of commands didn't work\. Tell the user to run npm run doctor\./);
    assert.deepEqual(notes().slice(-2).map(({ answer }) => answer), ["failed", "failed"]);
  });

  it("gives an agent its own standing orders, not the programmers' guide at the top of the repository", async (t) => {
    const { home, talk } = setUp(t, "watch");
    mkdirSync(join(home, ".git"));
    writeFileSync(join(home, "AGENTS.md"), "Guide for programmers\n");
    writeFileSync(join(home, "work/AGENTS.md"), "Standing orders\n");
    const { sent } = await talk(SCHEDULED, []);
    assert.match(sent, /Standing orders/);
    assert.doesNotMatch(sent, /Guide for programmers/);
  });

  it("starts no copy of an agent: OpenClaw reports its end into the turn, and the answer that was there is lost", async (t) => {
    const { talk } = setUp(t, "watch");
    // Which tools for this a turn gets depends on the model, and no setting takes those of the newer ones away.
    for (const model of ["gpt-5.6-sol", "gpt-5.6-luna", "gpt-5.5"]) {
      const { copies, outputs } = await talk(SCHEDULED, [{ tool: "spawn_agent", namespace: "collaboration", input: { task_name: "dinner", message: "Suggest a dinner" } }, "cat x"], model);
      assert.equal(copies, 0, model);
      assert.match(outputs[0], /agent thread limit reached|unsupported call/, model);
      assert.match(outputs[1], /^x$/m, `${model} goes on by itself`);
    }
  });

  it("runs everything while the check only watches, also when that fails, and as before once it is off", async (t) => {
    const { home, root, render, talk, notes } = setUp(t, "watch");
    const commands = ["cat x", `${helper} tasks`, "gog gmail send --to a@example.com", "node -e 'console.log(6 * 7)'", "for n in 1 2; do echo $n > y; done; cat y"];
    const expected = [/^x$/m, /ran npm/, /ran gog/, /^42$/m, /^2$/m];
    const seesAll = async () => {
      const { questions, outputs } = await talk(SCHEDULED, commands);
      assert.equal(questions, 0);
      for (const [index, pattern] of expected.entries()) assert.match(outputs[index], pattern);
      assert.equal(existsSync(join(home, "asked")), false);
    };
    await seesAll();
    assert.deepEqual(notes().map(({ answer, reason }) => [answer, reason]), [["ran", undefined], ["ran", undefined], ["ran", "google"], ["ran", "program"], ["ran", "syntax"]]);

    rmSync(join(root, "scripts/command-check.mjs"));
    await seesAll();
    assert.deepEqual(notes().slice(commands.length).map(({ answer }) => answer), commands.map(() => "failed"));
    render("off");
    await seesAll();
    assert.equal(notes().length, 2 * commands.length, "nothing is noted any more");
  });
});

function installedCodex() {
  const projects = join(repoRoot, ".openclaw/state/npm/projects");
  // npm has put it inside OpenClaw's plugin until July 2026, and beside it since.
  const vendors = (existsSync(projects) ? readdirSync(projects) : []).flatMap((project) =>
    ["", "@openclaw/codex/node_modules/"].map((place) => join(projects, project, `node_modules/${place}@openai/codex-${process.platform}-${process.arch}/vendor`)),
  );
  return vendors
    .flatMap((vendor) => (existsSync(vendor) ? readdirSync(vendor).map((target) => join(vendor, target, "bin/codex")) : []))
    .filter((path) => existsSync(path))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0];
}

/** One turn in which the stand-in model runs the commands, or calls the tools, one after another. */
async function codexTurn({ codex, home, root, user, commands, model: name = "gpt-5.5" }) {
  // Without a policy OpenClaw has Codex run everything.
  const { args, approvalPolicy = "never", sandbox = "danger-full-access" } = codexAppServer(root);
  const outputs = [];
  let sent;
  let questions = 0;
  let copies = 0;
  let step = 0;
  let finished;
  const done = new Promise((resolvePromise) => (finished = resolvePromise));
  const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (!request.url.includes("/responses")) return response.end("{}");
    sent ??= body;
    const last = JSON.parse(body).input.filter((item) => item.type === "function_call_output").at(-1);
    // Somebody who hasn't heard what the first call gave is another agent, which this one started.
    const isCopy = step > 0 && !last;
    if (isCopy) copies += 1;
    else if (step > 0) outputs.push(typeof last.output === "string" ? last.output : last.output.map((part) => part.text).join("\n"));
    const command = isCopy ? undefined : commands[step];
    if (!isCopy) step += 1;
    const item = command === undefined
      ? { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] }
      : command.tool
        ? { type: "function_call", call_id: `call-${step}`, namespace: command.namespace, name: command.tool, arguments: JSON.stringify(command.input) }
        : { type: "function_call", call_id: `call-${step}`, name: "exec_command", arguments: JSON.stringify({ ...(typeof command === "string" ? { cmd: command } : command), yield_time_ms: 10_000 }) };
    const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(event("response.created", { response: { id: "r" } }) + event("response.output_item.done", { item }) + event("response.completed", { response: { id: "r", usage } }));
    if (command === undefined && !isCopy) finished();
  });
  await new Promise((resolvePromise) => model.listen(0, "127.0.0.1", resolvePromise));
  const provider = `{name="stand-in",base_url="http://127.0.0.1:${model.address().port}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`;
  const child = spawn(codex, [...args, "-c", 'model_provider="standin"', "-c", `model_providers.standin=${provider}`, "-c", `model="${name}"`, "-c", "analytics.enabled=false", "-c", "features.plugins=false"], {
    cwd: join(home, "work"),
    // Nothing leaves this computer: the proxy's port is closed.
    env: { HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1", PATH: `${join(home, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, "agent/codex-home"), OPENCLAW_CLI: join(home, "bin/openclaw") },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const answers = new Map();
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.method && message.id !== undefined) {
        questions += 1;
        child.stdin.write(`${JSON.stringify({ id: message.id, result: { decision: "decline" } })}\n`);
      } else answers.get(message.id)?.(message.result);
    }
  });
  const call = (id, method, params) => new Promise((resolvePromise) => {
    answers.set(id, resolvePromise);
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
  try {
    await call(1, "initialize", { clientInfo: { name: "test", version: "1" }, capabilities: { experimentalApi: true } });
    const { thread } = await call(2, "thread/start", { cwd: join(home, "work"), approvalPolicy, sandbox });
    await call(3, "turn/start", { threadId: thread.id, input: [{ type: "text", text: user }], approvalPolicy });
    await Promise.race([done, new Promise((resolvePromise) => setTimeout(resolvePromise, 40_000).unref())]);
    return { outputs, questions, copies, sent };
  } finally {
    child.kill("SIGKILL");
    model.close();
    model.closeAllConnections();
  }
}
