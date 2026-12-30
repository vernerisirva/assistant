/**
 * A credential stays in the files meant to hold it. It never reaches an error,
 * a status view, a dry run, a stored plan or a command line, because all of
 * those end up in a transcript, a Telegram message or a log.
 *
 * Every credential here is invented. The commands run in a copy of this repo
 * whose .env and config are fakes, against a Gateway and a network that repeat
 * every credential they are given whenever a call fails.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildAssistantStatus } from "../scripts/lib/assistant-status.mjs";
import { createTodoistClient } from "../scripts/lib/todoist.mjs";
import { createWeeklyPlanStore } from "../scripts/lib/weekly-plan-store.mjs";
import { runWeeklyPlanCli } from "../scripts/weekly-plan.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GATEWAY_TOKEN = "synthetic-gateway-token-7f3a9c1e5b2d";
const ENV = Object.freeze({
  HILLA_TELEGRAM_BOT_TOKEN: "8000000001:SYNTHETIC_telegram_bot_token_0000000000",
  TODOIST_API_TOKEN: "synthetic-todoist-token-1f2e3d4c5b6a",
  OPENROUTER_API_KEY: "sk-or-v1-synthetic-openrouter-key-9a8b7c",
  TELEGRAM_USER_ID: "1000000001",
});
const CONFIG = Object.freeze({ gateway: { mode: "local", auth: { mode: "token", token: GATEWAY_TOKEN } } });
const PRIVATE = Object.freeze({ ...ENV, "the Gateway token": GATEWAY_TOKEN });

/** The names of the invented credentials found in `text`. */
const leaked = (text) => Object.entries(PRIVATE).filter(([, value]) => String(text).includes(value)).map(([name]) => name);

const redaction = () => import("../scripts/lib/redact.mjs");

/** An `openclaw` that lists no jobs (when `lists`) and otherwise fails, repeating every credential it was given. It notes its command lines in a file. */
function writeLeakingGateway(root, { lists = true } = {}) {
  const path = join(root, lists ? "openclaw-stub" : "openclaw-stub-down");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> "${join(root, "gateway-calls.txt")}"`,
      'case "$*" in',
      '  --version) echo "OpenClaw 2026.7.1-2 (0790d9f)"; exit 0;;',
      ...(lists ? [`  *"cron list"*) echo '{"jobs":[],"total":0}'; exit 0;;`] : []),
      "esac",
      `echo "unauthorized: token $HILLA_TELEGRAM_BOT_TOKEN $TODOIST_API_TOKEN $OPENROUTER_API_KEY ${GATEWAY_TOKEN} was rejected for telegram:$TELEGRAM_USER_ID" >&2`,
      "exit 1",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** A folder for the front of PATH: its `gog` never reads this computer's calendar, and repeats every credential it was given. */
function writeLeakingCalendar(root) {
  const folder = join(root, "programs");
  mkdirSync(folder);
  writeFileSync(join(folder, "gog"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(root, "calendar-calls.txt")}"\necho "invalid_grant: $(env)" >&2\nexit 1\n`);
  chmodSync(join(folder, "gog"), 0o755);
  return folder;
}

function temporaryRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "credential-exposure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "config"), { recursive: true });
  mkdirSync(join(root, ".openclaw/state"), { recursive: true });
  for (const file of ["schedules.json", "weekly-plan.json", "food-planning.json"]) cpSync(join(repoRoot, "config", file), join(root, "config", file));
  writeFileSync(join(root, ".openclaw/openclaw.json"), JSON.stringify(CONFIG));
  return root;
}

describe("installing the weekly plan's jobs", () => {
  const install = async (t, argv) => {
    const root = temporaryRoot(t);
    const env = { ...ENV, OPENCLAW_CLI: writeLeakingGateway(root), HOME: root, PATH: process.env.PATH };
    const run = runWeeklyPlanCli(argv, { root, env, stateDir: join(root, ".openclaw/state") });
    return { root, run };
  };

  it("fails without repeating the Gateway token, the chat id or the job's text", async (t) => {
    const { run } = await install(t, ["install"]);
    await assert.rejects(run, (error) => {
      assert.deepEqual(leaked(error.message), []);
      assert.match(error.message, /^openclaw cron add failed: /);
      assert.doesNotMatch(error.message, /Scheduled assistant routine|Hard limits/);
      return true;
    });
  });

  it("puts no token on the command line, where any program on the computer can read it", async (t) => {
    const { root, run } = await install(t, ["install"]);
    await assert.rejects(run);
    const calls = readFileSync(join(root, "gateway-calls.txt"), "utf8");
    assert.match(calls, /cron add/);
    assert.doesNotMatch(calls, /--token/);
    assert.equal(calls.includes(GATEWAY_TOKEN), false);
  });

  it("previews the jobs without the chat id", async (t) => {
    const { run } = await install(t, ["install", "--dry-run"]);
    const result = await run;
    assert.deepEqual(leaked(JSON.stringify(result)), []);
    assert.deepEqual(result.jobs.map((job) => job.delivery), Array(2).fill({ channel: "telegram", to: "<the allowlisted Telegram user>" }));
  });
});

describe("a weekly plan that can't be sent", () => {
  it("is reported and stored without the chat id, a credential or the plan's text", async (t) => {
    const root = temporaryRoot(t);
    const stateDir = join(root, ".openclaw/state");
    const options = {
      root,
      stateDir,
      env: { ...ENV, OPENCLAW_CLI: writeLeakingGateway(root), HOME: root, PATH: process.env.PATH },
      todoistClient: { getTasks: async () => [], getProjects: async () => [], getSections: async () => [] },
      now: () => new Date("2026-10-24T07:01:00.000Z"),
    };
    let planId;
    await assert.rejects(runWeeklyPlanCli(["propose", "--send", "--input-json", "{}"], options), (error) => {
      planId = error.planId;
      assert.match(error.message, /^Could not send the weekly plan to Telegram: openclaw message send failed: /);
      assert.deepEqual(leaked(error.message), []);
      assert.doesNotMatch(error.message, /command failed|--message|--target/i);
      return true;
    });
    const stored = createWeeklyPlanStore({ stateDir }).readPlan(planId);
    assert.match(stored.delivery.lastError, /^openclaw message send failed: /);
    assert.deepEqual(leaked(JSON.stringify(stored.delivery)), []);
    const status = await runWeeklyPlanCli(["status"], options);
    assert.deepEqual(leaked(JSON.stringify(status)), []);
    assert.match(status.telegramText, /last error: openclaw message send failed/);
  });
});

describe("the Todoist token", () => {
  const messageOf = async (promise) => promise.then(() => assert.fail("expected a failure"), (error) => error.message);

  it("is refused, unquoted and before any request, when it holds a line break", async () => {
    const token = `${ENV.TODOIST_API_TOKEN}\nTODOIST_API_TOKEN=another`;
    let requests = 0;
    // The real fetch builds the header first, and its error quotes the whole value.
    const fetchImpl = async (url, options) => {
      requests += 1;
      return new Request(url, options);
    };
    let message;
    try {
      message = await messageOf(createTodoistClient({ token, fetchImpl }).getTasks());
    } catch (error) {
      message = error.message;
    }
    assert.deepEqual(leaked(message), []);
    assert.match(message, /TODOIST_API_TOKEN/);
    assert.equal(requests, 0);
  });

  it("is used without the spaces or line break a paste can add at its ends", async () => {
    const seen = [];
    const client = createTodoistClient({
      token: ` ${ENV.TODOIST_API_TOKEN}\n`,
      fetchImpl: async (url, options) => {
        seen.push(options.headers.Authorization);
        return { ok: true, status: 200, json: async () => ({ results: [], next_cursor: null }) };
      },
    });
    await client.getTasks();
    assert.deepEqual(seen, [`Bearer ${ENV.TODOIST_API_TOKEN}`]);
  });

  it("is masked in whatever a failed request or an error answer carries back", async () => {
    const token = ENV.TODOIST_API_TOKEN;
    const refused = createTodoistClient({
      token,
      fetchImpl: async (url, options) => {
        throw new TypeError(`fetch failed: ${url} ${JSON.stringify(options.headers)}`);
      },
    });
    const answered = createTodoistClient({
      token,
      fetchImpl: async () => ({ ok: false, status: 401, text: async () => `{"error":"token ${token} is not valid"}` }),
    });
    const [transport, server] = await Promise.all([messageOf(refused.getTasks()), messageOf(answered.getTasks())]);
    assert.deepEqual([leaked(transport), leaked(server)], [[], []]);
    assert.match(transport, /fetch failed/);
    assert.match(server, /^Todoist API request failed: 401 /);
  });

  it("still lets a failed connection be recognised by its code, so it is tried again", async () => {
    const cause = Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
    const client = createTodoistClient({
      token: ENV.TODOIST_API_TOKEN,
      fetchImpl: async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause });
      },
    });
    await assert.rejects(client.getTasks(), (error) => {
      assert.equal(error.message, "fetch failed");
      assert.equal(error.cause?.code, "ETIMEDOUT");
      return true;
    });
  });
});

describe("the status view", () => {
  it("masks every credential in log lines, not only the Telegram and Gateway ones", () => {
    const at = "2026-10-24T08:00:00.000+02:00";
    const status = buildAssistantStatus({
      env: { ...ENV },
      config: CONFIG,
      gatewayLogText: `${at} [exec] error: Todoist said no to ${ENV.TODOIST_API_TOKEN}`,
      gatewayErrLogText: `${at} [exec] error: review key ${ENV.OPENROUTER_API_KEY}, bot ${ENV.HILLA_TELEGRAM_BOT_TOKEN}, ${GATEWAY_TOKEN}, chat ${ENV.TELEGRAM_USER_ID}`,
      liveCron: { available: false, error: `cron list failed with ${ENV.TODOIST_API_TOKEN}` },
      now: new Date("2026-10-24T07:00:00.000Z"),
      exists: () => true,
    });
    assert.equal(status.recentIssues.filter((issue) => issue.type === "log-error").length, 2);
    assert.deepEqual(leaked(JSON.stringify(status)), []);
  });
});

describe("the shared redactor", () => {
  it("masks values from the environment and the config, in the forms a program prints them", async () => {
    const { createSecretRedactor } = await redaction();
    const redact = createSecretRedactor({
      env: { ...ENV, ODD_SECRET: "two words/and+signs=", SHORT_KEY: "abc", EMPTY_TOKEN: "", GMAIL_PASSWORD: "synthetic\nmultiline-pass" },
      config: { ...CONFIG, channels: { telegram: { botToken: "${HILLA_TELEGRAM_BOT_TOKEN}" } } },
    });
    assert.equal(redact(`a ${ENV.TODOIST_API_TOKEN} b ${GATEWAY_TOKEN} c`), "a <redacted> b <redacted> c");
    assert.equal(redact(`telegram:${ENV.TELEGRAM_USER_ID}`), "telegram:<telegram-id>");
    assert.equal(redact(encodeURIComponent(ENV.HILLA_TELEGRAM_BOT_TOKEN)), "<redacted>");
    assert.equal(redact(`q=${encodeURIComponent("two words/and+signs=")}`), "q=<redacted>");
    assert.equal(redact(JSON.stringify({ value: "synthetic\nmultiline-pass" })), '{"value":"<redacted>"}');
    assert.equal(redact('an invalid header value: "synthetic\nmultiline-pass"').includes("multiline-pass"), false);
    assert.equal(redact("abc is short, ${HILLA_TELEGRAM_BOT_TOKEN} is a placeholder"), "abc is short, ${HILLA_TELEGRAM_BOT_TOKEN} is a placeholder");
  });

  it("masks a short password too, but only as a word of its own", async () => {
    const { createSecretRedactor } = await redaction();
    const redact = createSecretRedactor({ env: { OPENCLAW_GATEWAY_PASSWORD: "short7", DEMO_TOKEN: "a1" }, config: { gateway: { auth: { password: "main" } } } });
    for (const [text, kept] of [
      ["login with short7 refused", "login with <redacted> refused"],
      ["ws://127.0.0.1:18789/?password=short7&v=a1", "ws://127.0.0.1:18789/?password=<redacted>&v=a1"],
      ["remain on domain short70, not main", "remain on domain short70, not <redacted>"],
    ]) assert.equal(redact(text), kept);
  });

  it("masks what looks like a credential, also one it doesn't know, such as a replaced token", async () => {
    const { createSecretRedactor } = await redaction();
    const redact = createSecretRedactor();
    const unknown = {
      "Telegram bot token": "7000000009:AAH_replaced-telegram-token-000000000",
      "OpenRouter key": "sk-or-v1-0123456789abcdef0123",
      "OpenAI key": "sk-proj-0123456789abcdefghij",
      "GitHub token": "ghp_0123456789abcdefghijABCDEFGHIJ012345",
      "hex token": "0123456789abcdef0123456789abcdef01234567",
      "signed token": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl",
    };
    for (const [kind, value] of Object.entries(unknown)) {
      for (const text of [value, `failed with ${value}, sorry`, `"${value}"`]) assert.equal(redact(text).includes(value), false, `${kind} in: ${text}`);
    }
    for (const [text, kept] of [
      ["Authorization: Bearer replaced-token-0001", "Authorization: Bearer <redacted>"],
      ["authorization: Basic dXNlcjpyZXBsYWNlZA==", "authorization: Basic <redacted>"],
      ["TODOIST_API_TOKEN=replaced-token-0001", "TODOIST_API_TOKEN=<redacted>"],
      ["export TODOIST_API_TOKEN='replaced-token-0001'", "export TODOIST_API_TOKEN='<redacted>'"],
      ["ws://127.0.0.1:18789/?token=replaced-token-0001&v=2 refused", "ws://127.0.0.1:18789/?token=<redacted>&v=2 refused"],
      ["client_secret='replaced-token-0001' password=replaced-0001", "client_secret='<redacted>' password=<redacted>"],
      ['{"auth":{"token":"replaced-token-0001"}}', '{"auth":{"token":"<redacted>"}}'],
      ['{"token":"abcdefghijklmnop"}', '{"token":"<redacted>"}'],
      [String.raw`"{\"password\":\"replaced\npassword-0001\"}"`, String.raw`"{\"password\":\"<redacted>\"}"`],
      ["https://api.telegram.org/bot70001:replaced/getMe", "https://api.telegram.org/bot<redacted>/getMe"],
    ]) assert.equal(redact(text), kept);
  });

  it("leaves ordinary messages as they are", async () => {
    const { createSecretRedactor } = await redaction();
    const redact = createSecretRedactor({ env: ENV, config: CONFIG });
    for (const text of [
      "TODOIST_API_TOKEN is required for Todoist access.",
      "Todoist API request failed: 401 {\"error\":\"Invalid token\"}",
      "Missing required environment keys in .env:",
      "Unknown weekly-plan option: --token",
      "Use --token=<your token>, or token=${OPENCLAW_GATEWAY_TOKEN}",
      "max_tokens=6000000000 sort_key=created_at_descending cursor=abcdefghijklmnop&limit=200",
      "openclaw cron add failed: exit code 1",
      "unauthorized: token rejected (set gateway.remote.token to match)",
      "Gateway token: keep existing (not shown).",
      "ENOENT: no such file or directory, open '/tmp/a/.openclaw/openclaw.json'",
      "Weekly plan weekly-plan-2026-10-26-abc123 is applied, not a draft.",
      "No task 6X7rM8997g3RQmvh in project 6Jf8VQXxpwv56VQ7.",
      "Security key ceremony at 09:30, ask for the token machine",
      "bearer authentication failed",
      "  export OPENROUTER_API_KEY=sk-or-...",
      'TODOIST_API_TOKEN=<your token>, "botToken":"${HILLA_TELEGRAM_BOT_TOKEN}"',
      "f47ac10b-58cc-4372-a567-0e02b2c3d479 at 2026-10-24T07:01:00.000Z",
    ]) assert.equal(redact(text), text);
  });

  it("answers odd input instead of failing", async () => {
    const { createSecretRedactor } = await redaction();
    const redact = createSecretRedactor({ env: null, config: null });
    assert.deepEqual([undefined, null, "", 0, { a: 1 }].map((value) => redact(value)), ["", "", "", "0", "[object Object]"]);
  });
});

describe("the last line of a command", () => {
  const report = async (error, root) => {
    const { reportCliError } = await redaction();
    const lines = [];
    reportCliError(error, { root, shell: {}, write: (line) => lines.push(line) });
    return lines;
  };

  it("masks what this checkout's .env and config hold", async (t) => {
    const root = temporaryRoot(t);
    writeFileSync(join(root, ".env"), Object.entries(ENV).map(([key, value]) => `${key}=${value}`).join("\n"));
    const lines = await report(new Error(`failed: ${Object.values(PRIVATE).join(" ")}`), root);
    assert.deepEqual(lines, ["failed: <redacted> <redacted> <redacted> <telegram-id> <redacted>"]);
  });

  it("masks a value exported in the shell and the different one in .env", async (t) => {
    const { reportCliError } = await redaction();
    const root = temporaryRoot(t);
    writeFileSync(join(root, ".env"), `TODOIST_API_TOKEN=${ENV.TODOIST_API_TOKEN}`);
    const lines = [];
    reportCliError(new Error(`${ENV.TODOIST_API_TOKEN} or synthetic-exported-token-55`), { root, shell: { TODOIST_API_TOKEN: "synthetic-exported-token-55" }, write: (line) => lines.push(line) });
    assert.deepEqual(lines, ["<redacted> or <redacted>"]);
  });

  it("says how to check for a missing or refused token, so nobody searches the environment for it and prints the value", async (t) => {
    const root = temporaryRoot(t);
    for (const message of ["TODOIST_API_TOKEN is required for Todoist access.", "Todoist API request failed: 401 Unauthorized", "openclaw cron list failed: unauthorized: gateway token mismatch"]) {
      const lines = await report(new Error(message), root);
      assert.equal(lines.length, 1);
      assert.ok(lines[0].startsWith(`${message}\n`));
      assert.match(lines[0], /run npm run doctor: it says which settings are missing, without their values\. Never print \.env, the environment or \.openclaw\/openclaw\.json\.$/);
    }
    assert.deepEqual(await report(new Error("Todoist API request failed: 500"), root), ["Todoist API request failed: 500"]);
  });

  it("never fails itself: a broken .env, a damaged config and an odd error still give one line", async (t) => {
    const root = temporaryRoot(t);
    mkdirSync(join(root, ".env"));
    writeFileSync(join(root, ".openclaw/openclaw.json"), "{ broken");
    assert.deepEqual(await report(new Error("plain message"), root), ["plain message"]);
    assert.deepEqual(await report("just text", root), ["just text"]);
    assert.deepEqual(await report(undefined, root), ["Unknown error"]);
    assert.deepEqual(await report(new Error("with sk-or-v1-0123456789abcdef"), join(root, "missing")), ["with <redacted>"]);
  });

  it("does not quote a damaged config file, whose parser would repeat the text around the mistake", async (t) => {
    const { readJson } = await import("../scripts/lib/config.mjs");
    const root = temporaryRoot(t);
    const path = join(root, ".openclaw/openclaw.json");
    for (const damaged of [`{"gateway":{"auth":{"token":${GATEWAY_TOKEN}}}}`, `{"gateway":{"auth":{"token":"${GATEWAY_TOKEN}"x}}}`, `{"token":"${GATEWAY_TOKEN}`]) {
      writeFileSync(path, damaged);
      assert.throws(() => readJson(path), (error) => {
        for (let at = 0; at + 6 <= GATEWAY_TOKEN.length; at += 1) assert.equal(error.message.includes(GATEWAY_TOKEN.slice(at, at + 6)), false, error.message);
        assert.ok(error.message.startsWith(`${path} is not valid JSON`), error.message);
        return true;
      });
    }
  });
});

describe("every command, in a checkout where everything fails and leaks", () => {
  // These two hand over text by design: one becomes the Gateway, whose own output goes to its log, and one shows the message it was given.
  const NOT_COVERED = ["start-openclaw", "inbox-classifier-debug"];
  let root;
  let gateway;
  let gatewayDown;
  let programs;

  before(() => {
    root = mkdtempSync(join(tmpdir(), "credential-sweep-"));
    for (const folder of ["scripts", "config", "agents"]) cpSync(join(repoRoot, folder), join(root, folder), { recursive: true });
    cpSync(join(repoRoot, "package.json"), join(root, "package.json"));
    mkdirSync(join(root, ".openclaw/state/logs"), { recursive: true });
    writeFileSync(join(root, ".openclaw/openclaw.json"), JSON.stringify(CONFIG));
    const settings = {
      ASSISTANT_TIMEZONE: "Europe/Stockholm",
      OPENCLAW_CONFIG_PATH: ".openclaw/openclaw.json",
      OPENCLAW_STATE_DIR: ".openclaw/state",
      GMAIL_ACCOUNT: "someone@example.com",
      GOOGLE_CLOUD_PROJECT: "p",
      GOOGLE_PUBSUB_TOPIC: "t",
      GOOGLE_PUBSUB_SUBSCRIPTION: "s",
      PRIMARY_MODEL: "m",
      ROUTINE_MODEL: "m",
    };
    writeFileSync(join(root, ".env"), Object.entries({ ...settings, ...ENV }).map(([key, value]) => `${key}=${value}`).join("\n"));
    const line = `${new Date().toISOString()} [exec] error: ${Object.values(PRIVATE).join(" ")}\n`;
    for (const log of ["gateway.log", "gateway.err.log"]) writeFileSync(join(root, ".openclaw/state/logs", log), line);
    writeFileSync(
      join(root, "leaking-network.mjs"),
      [
        "globalThis.fetch = async (url, init = {}) => {",
        "  if (process.env.TODOIST_ANSWERS) return new Response(JSON.stringify({ results: [], next_cursor: null }));",
        "  throw new TypeError(`fetch failed: ${url} ${JSON.stringify(init.headers ?? {})}`);",
        "};",
      ].join("\n"),
    );
    gateway = writeLeakingGateway(root);
    gatewayDown = writeLeakingGateway(root, { lists: false });
    programs = writeLeakingCalendar(root);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  const run = ([script, ...args], { down = false, todoistAnswers = false } = {}) =>
    new Promise((done) => {
      const child = spawn(process.execPath, ["--import", pathToFileURL(join(root, "leaking-network.mjs")).href, `scripts/${script}.mjs`, ...args], {
        cwd: root,
        // Nothing of this computer's own environment, so no real credential or runtime can be reached.
        env: { PATH: `${programs}:${process.env.PATH}`, HOME: join(root, "home"), OPENCLAW_CLI: down ? gatewayDown : gateway, ...(todoistAnswers ? { TODOIST_ANSWERS: "1" } : {}) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("close", (code) => done({ command: [script, ...args].join(" "), code, output }));
    });

  async function runAll(jobs, atOnce = 6) {
    const results = [];
    const queue = [...jobs.entries()];
    await Promise.all(
      Array.from({ length: atOnce }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await run(...next[1]);
      }),
    );
    return results;
  }

  it("reports a mistake without a credential from its own arguments", async () => {
    const scripts = readdirSync(join(repoRoot, "scripts")).filter((name) => name.endsWith(".mjs")).map((name) => name.slice(0, -4));
    assert.ok(scripts.length >= 24, "the commands are found by listing scripts/, so a new one is covered by itself");
    const mistake = `--${Object.values(PRIVATE).join(" ")}`;
    const results = await runAll(scripts.filter((name) => !NOT_COVERED.includes(name)).map((name) => [[name, mistake]]));
    assert.deepEqual(results.filter(({ output }) => leaked(output).length > 0).map(({ command, output }) => [command.split(" ")[0], leaked(output)]), []);
    assert.ok(results.filter(({ output }) => output.includes("<redacted>")).length >= 14, "most commands name the unknown option, so the check is not empty");
  });

  it("says in the doctor when a saved shell of an agent holds a credential, and doesn't show it", async () => {
    const shells = join(root, ".openclaw/agents/personal/agent/codex-home/shell_snapshots");
    const doctor = async () => (await run(["doctor"])).output;
    assert.match(await doctor(), /^PASS saved-shells$/m);
    mkdirSync(shells, { recursive: true });
    writeFileSync(join(shells, "a.sh"), "export LANG=C.UTF-8\nexport OPENROUTER_API_KEY=\nexport TODOIST_API_TOKEN=''\n_complete() { local token=$1 }\n");
    assert.match(await doctor(), /^PASS saved-shells$/m);
    writeFileSync(join(shells, "b.sh"), `export LANG=C.UTF-8\nexport OPENROUTER_API_KEY=${ENV.OPENROUTER_API_KEY}\n`);
    // Also one this checkout doesn't know: it comes from the user's own startup file.
    writeFileSync(join(shells, "c.sh"), "declare -x SOMEWHERE_PASSWORD='short one'\n");
    const output = await doctor();
    rmSync(join(root, ".openclaw/agents"), { recursive: true });
    assert.match(output, /^WARN saved-shells: 2 files in the agents' codex-home\/shell_snapshots hold a credential\./m);
    assert.deepEqual([...leaked(output), ...output.match(/short one/g) ?? []], []);
  });

  it("prints and stores nothing private, whatever fails", async () => {
    const working = [
      ["assistant-status", "--include-logs"],
      ["assistant-status", "--json", "--include-logs"],
      ["capabilities", "--json"],
      ["contracts", "status"],
      ["contracts", "watch-install"],
      ["contracts", "watch-install", "--dry-run"],
      ["decisions", "list"],
      ["doctor"],
      ["install-launchd", "--dry-run"],
      ["pending"],
      ["quiet-ops", "status"],
      ["routines-cron", "plan"],
      ["routines-cron", "install"],
      ["routines-cron", "status"],
      ["stocks", "status"],
      ["stocks", "monitor-install"],
      ["stocks", "monitor-install", "--dry-run"],
      ["todoist", "tasks"],
      ["todoist", "add", "--content", "Buy oats"],
      ["validate-env"],
      ["weekly-plan", "install"],
      ["weekly-plan", "install", "--dry-run"],
    ];
    const unreachable = [
      ["assistant-status", "--include-logs"],
      ["contracts", "watch-status"],
      ["quiet-ops", "audit"],
      ["quiet-ops", "status"],
      ["routines-cron", "enable", "weekly-review"],
      ["routines-cron", "status"],
      ["stocks", "monitor-status"],
      ["weekly-plan", "install"],
      ["weekly-plan", "status", "--jobs"],
    ];
    const results = await runAll([...working.map((command) => [command]), ...unreachable.map((command) => [command, { down: true }])]);
    // A plan that can be made but not sent is stored with the reason, and shown again by status.
    results.push(await run(["weekly-plan", "propose", "--send", "--input-json", "{}"], { todoistAnswers: true }));
    results.push(...(await runAll([["weekly-plan", "status"], ["weekly-plan", "apply-due"], ["render-openclaw-config"]].map((command) => [command]))));

    assert.deepEqual(results.filter(({ output }) => leaked(output).length > 0).map(({ command, output }) => [command, leaked(output)]), []);
    assert.deepEqual(results.filter(({ output }) => output.trim() === "").map(({ command }) => command), [], "each command said something");
    assert.ok(results.filter(({ output }) => /unauthorized: token|fetch failed/.test(output)).length >= 8, "the failures did come from the leaking Gateway and network");

    const stored = [];
    const walk = (folder) => {
      for (const name of readdirSync(folder)) {
        const path = join(folder, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (!/\/logs\/gateway(\.err)?\.log$/.test(path)) stored.push(path);
      }
    };
    walk(join(root, ".openclaw/state"));
    assert.ok(stored.some((path) => path.includes("weekly-plan")), "the unsent plan was stored");
    assert.deepEqual(stored.filter((path) => leaked(readFileSync(path, "utf8")).length > 0), []);
    assert.equal(readFileSync(join(root, "gateway-calls.txt"), "utf8").includes(GATEWAY_TOKEN), false, "no command line held the Gateway token");
    assert.equal(readFileSync(join(root, "calendar-calls.txt"), "utf8").match(/^calendar events .*--readonly/gm).length, 2, "both that look into the calendar asked the one that leaks");
    assert.equal(existsSync(join(root, "home")), false, "nothing was written to the home folder");
  });
});
