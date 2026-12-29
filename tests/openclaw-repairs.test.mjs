// The spare model has the same sign-in as the main one. OpenClaw 2026.7.1 puts that on hold when the main one is overloaded or
// withdrawn, so the spare can't step in. Two of its lines are corrected in memory when the Gateway starts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildGatewayWrapperScript, wrapperCorrectsOpenClaw } from "../scripts/lib/launchd.mjs";
import { REPAIRS, describeRepairs, repairOption, repaired } from "../scripts/lib/openclaw-repairs.mjs";

const [WITHDRAWN, OVERLOADED] = REPAIRS;
/** The two functions as OpenClaw 2026.7.1-2 has them. */
const USAGE = `export function isModelScopedCooldownReason(reason) {\n\t${WITHDRAWN.line}\n}\n`;
const POLICY = `export function resolveAuthProfileFailureReason(params) {\n\tif (params.policy === "local" || ${OVERLOADED.line}params.failoverReason === "rate_limit" && params.transientRateLimit === true)) return null;\n\treturn params.failoverReason;\n}\n`;

/** An OpenClaw of these two files, in a folder with a space in its name. */
function withOpenClaw({ usage = USAGE, policy = POLICY }, run) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "openclaw repairs-")));
  const dist = join(root, "node_modules/openclaw/dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "usage-state-Ab-1.js"), usage);
  writeFileSync(join(dist, "embedded-agent-Cd_2.js"), policy);
  writeFileSync(join(dist, "package.json"), '{"type":"module"}');
  // What a program sees of it, and what the programs that it starts would get.
  writeFileSync(join(dist, "entry.js"), `
    import { isModelScopedCooldownReason as isForOneModel } from "./usage-state-Ab-1.js";
    import { resolveAuthProfileFailureReason as heldAgainst } from "./embedded-agent-Cd_2.js";
    const of = (values, ask) => Object.fromEntries(values.map((value) => [value, ask(value)]));
    console.log(JSON.stringify({
      forOneModel: of(["rate_limit", "timeout", "model_not_found", "auth", "billing"], isForOneModel),
      held: of(["overloaded", "rate_limit", "model_not_found", "auth"], (failoverReason) => heldAgainst({ failoverReason })),
      scheduled: heldAgainst({ failoverReason: "rate_limit", transientRateLimit: true, policy: "local_transient" }),
      options: process.env.NODE_OPTIONS ?? null,
    }));`);
  const command = join(root, "openclaw");
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${dist}/entry.js" "$@"\n`);
  chmodSync(command, 0o755);
  try {
    return run({ root, dist, command });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** What it says when it is started like this. */
function started(program, args, env) {
  const lines = execFileSync(program, args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: "/nowhere", ...env } }).trim().split("\n");
  return { ...JSON.parse(lines.at(-1)), said: lines.slice(0, -1) };
}
const inside = (dist, options) => started(process.execPath, [join(dist, "entry.js")], { NODE_OPTIONS: options });

describe("the spare model and OpenClaw", () => {
  it("nothing else is held back for a model that is overloaded or gone, and all else stays as it was", () => {
    withOpenClaw({}, ({ dist }) => {
      const before = inside(dist, "");
      assert.deepEqual(before.forOneModel, { rate_limit: true, timeout: true, model_not_found: false, auth: false, billing: false });
      assert.deepEqual(before.held, { overloaded: "overloaded", rate_limit: "rate_limit", model_not_found: "model_not_found", auth: "auth" });
      const after = inside(dist, repairOption("."));
      assert.deepEqual(after.forOneModel, { ...before.forOneModel, model_not_found: true });
      assert.deepEqual(after.held, { ...before.held, overloaded: null });
      assert.equal(after.scheduled, before.scheduled);
      assert.deepEqual(after.said.map((line) => line.replace(/^\S+ /, "")), REPAIRS.map(({ name }) => `[assistant] corrected in OpenClaw: ${name}`));
      assert.equal(readFileSync(join(dist, "usage-state-Ab-1.js"), "utf8"), USAGE, "the installed file is as it was");
    });
  });

  it("what the Gateway starts doesn't load it as well, and gets the other options as they were", () => {
    withOpenClaw({}, ({ root, dist }) => {
      assert.equal(inside(dist, repairOption(".")).options, null);
      assert.equal(inside(dist, `--no-warnings ${repairOption(".")} --stack-trace-limit=5`).options, "--no-warnings --stack-trace-limit=5");
      const quoted = `--require "${join(root, "two  spaces.cjs")}"`;
      writeFileSync(join(root, "two  spaces.cjs"), "");
      assert.equal(inside(dist, `${quoted} ${repairOption(".")}`).options, quoted);
    });
  });

  it("the Mac's start script brings it into the Gateway and into no other command", () => {
    withOpenClaw({}, ({ root, command }) => {
      const project = join(root, "the project");
      const file = join(project, "scripts/lib/openclaw-repairs.mjs");
      cpSync("scripts/lib/openclaw-repairs.mjs", file);
      const script = buildGatewayWrapperScript({ projectRoot: project, openclawCommand: command });
      writeFileSync(join(root, "start"), script);
      const gateway = started("/bin/sh", [join(root, "start"), "gateway", "--port", "18789"]);
      assert.deepEqual([gateway.forOneModel.model_not_found, gateway.held.overloaded, gateway.options, gateway.said.length], [true, null, null, 2]);
      assert.deepEqual(started("/bin/sh", [join(root, "start"), "models"]).said, []);

      // Told by the lines that do it, not by a word in the script.
      assert.equal(wrapperCorrectsOpenClaw(script), true);
      assert.equal(wrapperCorrectsOpenClaw(script.replace(/^ {2}export NODE_OPTIONS.*$/m, "  : openclaw-repairs.mjs")), false);
      assert.equal(wrapperCorrectsOpenClaw(script.replaceAll("the%20project", "another%20project")), false);
      rmSync(file);
      assert.equal(wrapperCorrectsOpenClaw(script), false);
      assert.deepEqual(started("/bin/sh", [join(root, "start"), "gateway"]).said, [], "and the Gateway starts without it");
    });
  });

  it("a version that has the repair already, or that looks different, is left alone", () => {
    const [usage, policy] = [repaired("/openclaw/dist/usage-state-Ab-1.js", USAGE), repaired("/openclaw/dist/embedded-agent-Cd_2.js", POLICY)];
    assert.notEqual(usage, USAGE);
    assert.notEqual(policy, POLICY);
    withOpenClaw({ usage, policy }, ({ dist }) => assert.deepEqual(inside(dist, repairOption(".")).said, []));
    assert.equal(repaired("/openclaw/dist/usage-state-Ab-1.js", `${USAGE}${USAGE}`), `${USAGE}${USAGE}`, "twice: which one is meant isn't clear");
    assert.equal(repaired("/openclaw/dist/other-Ab-1.js", USAGE), USAGE);
    assert.equal(repaired("/elsewhere/usage-state-Ab-1.js", USAGE), USAGE);
  });

  it("the health check says when it is missing and when it can go", () => {
    withOpenClaw({}, ({ command }) => {
      assert.deepEqual(describeRepairs({ command, isLoaded: false }), { ok: false, detail: "it can't step in: the Gateway starts without scripts/lib/openclaw-repairs.mjs. Run npm run install:launchd" });
      assert.deepEqual(describeRepairs({ command, isLoaded: true }), { ok: true, detail: "it steps in, with 2 corrections to this OpenClaw when the Gateway starts" });
    });
    withOpenClaw({ usage: "", policy: "" }, ({ command }) => assert.match(describeRepairs({ command, isLoaded: true }).detail, /can go$/));
  });

  const managed = join(homedir(), ".openclaw/tools/node/lib/node_modules/openclaw");
  it("both corrections fit the OpenClaw that is installed here, or it needs neither", { skip: existsSync(managed) ? false : "OpenClaw is not installed here" }, () => {
    const { version } = JSON.parse(readFileSync(join(managed, "package.json"), "utf8"));
    const fitting = REPAIRS.map(({ file, line }) => readdirSync(join(managed, "dist")).filter((name) => file.test(`/openclaw/dist/${name}`) && readFileSync(join(managed, "dist", name), "utf8").split(line).length === 2).length);
    // Fixed in 2026.8.1, by OpenClaw's changes #116768 (withdrawn) and #121278 (overloaded).
    const [year, month] = version.split(".").map(Number);
    assert.deepEqual(fitting, year > 2026 || month >= 8 ? [0, 0] : [1, 1], `OpenClaw ${version}`);
  });
});
