// What keeps the spare model from stepping in for the main one is corrected in memory when the Gateway starts. OpenClaw 2026.7.1
// puts the sign-in that both share on hold when the main one is overloaded or withdrawn. And after one that takes a message and
// then says nothing, it asks no other and tells nobody. Later versions do ask another then, but only after an hour.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildGatewayWrapperScript, wrapperCorrectsOpenClaw } from "../scripts/lib/launchd.mjs";
import { isPastJuly2026 } from "../scripts/lib/commands.mjs";
import { REPAIRS, describeRepairs, repairOption, repaired } from "../scripts/lib/openclaw-repairs.mjs";

const [WITHDRAWN, OVERLOADED, SILENT, SAID, REACHES, SILENT_LATER, NOT_AGAIN] = REPAIRS;
/** What is corrected, as OpenClaw 2026.7.1-2 has it. */
const USAGE = `export function isModelScopedCooldownReason(reason) {\n\t${WITHDRAWN.line}\n}\n`;
const EMBEDDED = `
export function resolveAuthProfileFailureReason(params) {
	if (params.policy === "local" || ${OVERLOADED.line}params.failoverReason === "rate_limit" && params.transientRateLimit === true)) return null;
	return params.failoverReason;
}
export const endOf = ({ attempt, aborted, timeoutText, shouldSurfaceCodexCompletionTimeout }) => ({
	payloads: [{
		${SAID.line}
		isError: true
	}],
	meta: {
		aborted,
		${SILENT.line}
			kind: "incomplete_turn",
			message: timeoutText,
			fallbackSafe: false
		} } : {},
	}
});
`;
const DISPATCH = `
const getReplyPayloadMetadata = (reply) => reply.metadata;
export const isDelivered = (reply) => ${REACHES.line};
`;
/** And as 2026.11.35 has it, in its Codex plugin and in its own programs. */
const FOLLOW = `
const readCodexNotificationItem = (params) => typeof params?.item?.id === "string" ? params.item : void 0;
export const follow = ({ turnId, turnRuntime, projector, state }) => async (notification) => {
	const isCurrentTurn = notification.turnId === turnId;
	${SILENT_LATER.line}
	await projector.handleNotification(notification, completedTurn);
};
`;
const AGAIN = `export function isAskedAgain(t){${NOT_AGAIN.line}return false}return true}`;
/** What Codex reports of a turn. It says this of its own accord after five minutes, and asks again. */
const reported = (additionalDetails, more) => ({ method: "error", turnId: "now", params: { willRetry: true, error: { message: "Reconnecting... 1/5", additionalDetails } }, ...more });
const item = (type) => ({ method: "item/started", turnId: "now", params: { item: { id: "1", type } } });
const SILENCE = reported("stream disconnected before completion: idle timeout waiting for websocket");
const REPORTS = {
  thinking: [item("userMessage"), item("reasoning"), SILENCE],
  worked: [item("userMessage"), item("commandExecution"), SILENCE],
  begun: [item("agentMessage"), SILENCE],
  cutOff: [item("userMessage"), reported("stream disconnected before completion: Connection reset by peer")],
  another: [reported(SILENCE.params.error.additionalDetails, { turnId: "before" })],
};
/** How a turn can stand when the model has said nothing for a minute, as OpenClaw notes it. */
const TURNS = {
  nothing: { codexAppServerFailure: { replayBlockedReason: "active_item" }, itemLifecycle: { activeCount: 0 } },
  notEvenTaken: { codexAppServerFailure: {}, itemLifecycle: { activeCount: 0 } },
  underWay: { codexAppServerFailure: { replayBlockedReason: "active_item" }, itemLifecycle: { activeCount: 1 } },
  looked: { codexAppServerFailure: { replayBlockedReason: "tool_activity" }, itemLifecycle: { activeCount: 0 } },
  changed: { codexAppServerFailure: { replayBlockedReason: "potential_side_effect" }, itemLifecycle: { activeCount: 0 } },
  begun: { codexAppServerFailure: { replayBlockedReason: "assistant_output" }, itemLifecycle: { activeCount: 0 } },
  answered: { codexAppServerFailure: { replayBlockedReason: "potential_side_effect" }, itemLifecycle: { activeCount: 0 }, didSendViaMessagingTool: true },
  uncounted: { codexAppServerFailure: { replayBlockedReason: "active_item" } },
  unexplained: { itemLifecycle: { activeCount: 0 } },
};

/** An OpenClaw of these files, in a folder with a space in its name. */
function withOpenClaw({ usage = USAGE, embedded = EMBEDDED, dispatch = DISPATCH, follow = FOLLOW, again = AGAIN }, run) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "openclaw repairs-")));
  const dist = join(root, "node_modules/openclaw/dist");
  const plugin = join(root, "node_modules/@openclaw/codex/dist/.setup");
  for (const folder of [dist, plugin]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(plugin, "run-attempt-Gh-4.mjs"), follow);
  writeFileSync(join(dist, "embedded-agent-Ij_5.mjs"), again);
  writeFileSync(join(dist, "usage-state-Ab-1.js"), usage);
  writeFileSync(join(dist, "embedded-agent-Cd_2.js"), embedded);
  writeFileSync(join(dist, "dispatch-Ef-3.js"), dispatch);
  writeFileSync(join(dist, "package.json"), '{"type":"module"}');
  // What a program sees of it, and what the programs that it starts would get.
  writeFileSync(join(dist, "entry.js"), `
    import { isModelScopedCooldownReason as isForOneModel } from "./usage-state-Ab-1.js";
    import { endOf, resolveAuthProfileFailureReason as heldAgainst } from "./embedded-agent-Cd_2.js";
    import { isDelivered } from "./dispatch-Ef-3.js";
    import { follow } from "../../@openclaw/codex/dist/.setup/run-attempt-Gh-4.mjs";
    import { isAskedAgain } from "./embedded-agent-Ij_5.mjs";
    const of = (values, ask) => Object.fromEntries(values.map((value) => [value, ask(value)]));
    const turns = ${JSON.stringify(TURNS)};
    const end = (attempt, isSilence) => {
      const { payloads: [reply], meta } = endOf({ attempt, aborted: true, timeoutText: "It timed out.", shouldSurfaceCodexCompletionTimeout: isSilence });
      return { asksTheSpare: !meta.aborted && meta.error?.fallbackSafe === true, said: reply.text, isDelivered: isDelivered(reply) };
    };
    const later = {};
    for (const [name, reports] of Object.entries(${JSON.stringify(REPORTS)})) {
      const [heard, stopped] = [[], []];
      const hear = follow({ turnId: "now", state: {}, projector: { handleNotification: async ({ params }) => heard.push(params) }, turnRuntime: { interruptTurn: async (...how) => { stopped.push(how); throw new Error("too late"); } } });
      for (const report of reports) await hear(report);
      later[name] = { last: heard.at(-1), stopped };
    }
    console.log(JSON.stringify({
      later,
      again: Object.fromEntries(["idle timeout waiting for SSE", "overloaded", undefined].map((message) => [message, isAskedAgain({ message })])),
      forOneModel: of(["rate_limit", "timeout", "model_not_found", "auth", "billing"], isForOneModel),
      held: of(["overloaded", "rate_limit", "model_not_found", "auth"], (failoverReason) => heldAgainst({ failoverReason })),
      scheduled: heldAgainst({ failoverReason: "rate_limit", transientRateLimit: true, policy: "local_transient" }),
      silent: of(Object.keys(turns), (name) => end(turns[name], true)),
      otherTimeout: end({ itemLifecycle: { activeCount: 0 } }, false),
      delivered: [isDelivered({ text: "⚠️ An error", isError: true }), isDelivered({ text: "A notice", metadata: { deliverDespiteSourceReplySuppression: true } }), isDelivered({ isError: true })],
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

  it("the spare answers for a model that goes silent, unless something may have been done: then the user hears it, and nothing is tried twice", () => {
    withOpenClaw({}, ({ dist }) => {
      const before = inside(dist, "");
      for (const [name, end] of Object.entries(before.silent)) assert.deepEqual(end, { asksTheSpare: false, said: "It timed out.", isDelivered: false }, name);

      const { silent, otherTimeout, delivered } = inside(dist, repairOption("."));
      for (const name of ["nothing", "notEvenTaken"]) {
        assert.equal(silent[name].asksTheSpare, true, name);
        // Read only when the spare fails as well.
        assert.match(silent[name].said, /^⚠️ The model stopped answering before I had done anything\. Please send your message again\.$/);
      }
      for (const name of ["underWay", "looked", "changed", "begun", "uncounted", "unexplained"]) {
        assert.equal(silent[name].asksTheSpare, false, name);
        assert.match(silent[name].said, /^⚠️ The model stopped answering, so I got stuck halfway\. Something may be done already: /);
      }
      for (const name of Object.keys(TURNS)) assert.equal(silent[name].isDelivered, name !== "answered", name);
      assert.deepEqual(silent.answered, before.silent.answered, "the user has their answer");
      assert.deepEqual([otherTimeout, delivered], [before.otherTimeout, before.delivered], "nothing else is told or tried");
    });
  });

  it("in a later version the spare answers after five silent minutes, and Codex goes on by itself when something was done", () => {
    withOpenClaw({}, ({ dist }) => {
      const before = inside(dist, "");
      for (const [name, { last, stopped }] of Object.entries(before.later)) assert.deepEqual([last, stopped], [REPORTS[name].at(-1).params, []], name);
      assert.deepEqual(before.again, { "idle timeout waiting for SSE": true, overloaded: true, undefined: true });

      const { later, again } = inside(dist, repairOption("."));
      const { thinking, ...others } = later;
      assert.deepEqual(thinking.stopped, [["now", { locallyCompleted: true }]]);
      assert.equal(thinking.last.willRetry, false);
      assert.match(thinking.last.error.message, /idle timeout waiting for websocket$/, "OpenClaw goes by the message");
      assert.deepEqual(others, Object.fromEntries(Object.keys(others).map((name) => [name, before.later[name]])));
      assert.deepEqual(again, { ...before.again, "idle timeout waiting for SSE": false });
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
      assert.deepEqual([gateway.forOneModel.model_not_found, gateway.held.overloaded, gateway.options, gateway.said.length], [true, null, null, REPAIRS.length]);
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
    const [usage, embedded, dispatch] = [repaired("/openclaw/dist/usage-state-Ab-1.js", USAGE), repaired("/openclaw/dist/embedded-agent-Cd_2.js", EMBEDDED), repaired("/openclaw/dist/dispatch-Ef-3.js", DISPATCH)];
    const [follow, again] = [repaired("/@openclaw/codex/dist/.setup/run-attempt-Gh-4.mjs", FOLLOW), repaired("/openclaw/dist/embedded-agent-Ij_5.mjs", AGAIN)];
    assert.deepEqual([usage === USAGE, embedded === EMBEDDED, dispatch === DISPATCH, follow === FOLLOW, again === AGAIN], [false, false, false, false, false]);
    withOpenClaw({ usage, embedded, dispatch, follow, again }, ({ dist }) => assert.deepEqual(inside(dist, repairOption(".")).said, []));
    assert.equal(repaired("/openclaw/dist/usage-state-Ab-1.js", `${USAGE}${USAGE}`), `${USAGE}${USAGE}`, "twice: which one is meant isn't clear");
    assert.equal(repaired("/openclaw/dist/other-Ab-1.js", USAGE), USAGE);
    assert.equal(repaired("/elsewhere/usage-state-Ab-1.js", USAGE), USAGE);
  });

  it("the health check says when it is missing, and when there is nothing to correct", () => {
    withOpenClaw({}, ({ command }) => {
      assert.deepEqual(describeRepairs({ command, isLoaded: false }), { ok: false, detail: "it can't step in: the Gateway starts without scripts/lib/openclaw-repairs.mjs. Run npm run install:launchd" });
      assert.deepEqual(describeRepairs({ command, isLoaded: true }), { ok: true, detail: "it steps in, with this OpenClaw corrected when the Gateway starts" });
    });
    withOpenClaw({ usage: "", embedded: "", dispatch: "", again: "" }, ({ command }) => assert.match(describeRepairs({ command, isLoaded: true }).detail, /nothing to correct in this OpenClaw\. Try one that goes silent as well/));
  });

  // Another one than the managed: HILLA_TEST_OPENCLAW=FOLDER, with its Node.js in node/ and its plugins in state/.
  const { HILLA_TEST_OPENCLAW: another } = process.env;
  const managed = join(another ?? join(homedir(), ".openclaw/tools"), "node/lib/node_modules/openclaw");
  it("the corrections fit the OpenClaw that is installed here", { skip: existsSync(managed) ? false : "OpenClaw is not installed here" }, () => {
    const { version } = JSON.parse(readFileSync(join(managed, "package.json"), "utf8"));
    const projects = another ? join(another, "state/npm/projects") : ".openclaw/state/npm/projects";
    const plugins = existsSync(projects) ? readdirSync(projects).map((name) => join(projects, name, "node_modules/@openclaw/codex/dist/.setup")).filter((folder) => existsSync(folder)) : [];
    const places = [["/openclaw/dist", join(managed, "dist")], ...plugins.map((folder) => ["/@openclaw/codex/dist/.setup", folder])];
    const fitting = REPAIRS.map(({ file, line }) => places.some(([as, folder]) => readdirSync(folder).filter((name) => file.test(`${as}/${name}`) && readFileSync(join(folder, name), "utf8").split(line).length === 2).length === 1));
    const isLater = isPastJuly2026(version);
    // The first two are fixed in 2026.8.1, by OpenClaw's changes #116768 (withdrawn) and #121278 (overloaded).
    assert.deepEqual(fitting, [!isLater, !isLater, !isLater, !isLater, !isLater, isLater && plugins.length > 0, isLater], `OpenClaw ${version}`);
  });
});
