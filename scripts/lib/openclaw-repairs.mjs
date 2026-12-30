/**
 * What in OpenClaw keeps the spare model from stepping in, corrected while the Gateway starts.
 *
 * The main model and the spare use the same ChatGPT sign-in. When the main one is overloaded or withdrawn, OpenClaw 2026.7.1
 * puts the whole sign-in on hold for a while, and then finds none left for the spare. From 2026.8.1 on it holds back only the
 * model that is gone, and nothing for one that is overloaded. The same two lines are changed here.
 *
 * When the main model takes a message and then says nothing, OpenClaw 2026.7.1 gives up after a minute, asks no other model, and
 * keeps its own word about it to itself, so the user hears nothing at all. Here the spare steps in as long as nothing was done
 * or said yet. Otherwise the user is told, since a second model could do it all again.
 *
 * Later versions leave that to Codex. It waits for five minutes, asks the same model again, and does so six times. Then OpenClaw
 * starts over with the same model, so the spare steps in after an hour. Here it does after the first five minutes, again as long
 * as nothing was done or said. Otherwise Codex goes on asking: the turn continues where it was, and nothing is done twice.
 *
 * All this happens in memory: no installed file is touched. A version that no longer has a line gets no change for it, so after
 * an update run `npm test` here, and try a silent model in a copy (docs/operations/openclaw-update.md).
 *
 * Node loads this before OpenClaw (`--import`), so it must never stop the Gateway: whatever goes wrong leaves OpenClaw as it is.
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const STUCK = "⚠️ The model stopped answering";
/** What Codex says of a model that sends nothing for five minutes. */
const SILENCE = "idle timeout waiting for";
/** The model went silent, and it is certain that nothing was done, said or under way. The item it always counts is the user's own message. */
const UNTOUCHED = 'attempt.codexAppServerFailure && (attempt.codexAppServerFailure.replayBlockedReason ?? "active_item") === "active_item" && attempt.itemLifecycle?.activeCount === 0';

export const REPAIRS = Object.freeze([
  {
    name: "a withdrawn model holds back no other",
    file: /\/openclaw\/dist\/usage-state-[\w-]+\.js$/,
    line: 'return reason === "rate_limit" || reason === "timeout";',
    becomes: 'return reason === "rate_limit" || reason === "timeout" || reason === "model_not_found";',
  },
  {
    name: "an overloaded model holds back no other",
    file: /\/openclaw\/dist\/embedded-agent-[\w-]+\.js$/,
    line: '!params.failoverReason || params.policy === "local_transient" && (params.failoverReason === "overloaded" || ',
    becomes: '!params.failoverReason || params.failoverReason === "overloaded" || params.policy === "local_transient" && (',
  },
  {
    name: "a silent model makes way for the spare while nothing is done yet",
    file: /\/openclaw\/dist\/embedded-agent-[\w-]+\.js$/,
    line: "...shouldSurfaceCodexCompletionTimeout ? { error: {",
    becomes: `...shouldSurfaceCodexCompletionTimeout && ${UNTOUCHED} ? { aborted: false, error: { kind: "incomplete_turn", message: timeoutText, fallbackSafe: true } } : shouldSurfaceCodexCompletionTimeout ? { error: {`,
  },
  {
    name: "what a silent model leaves behind is said in plain words",
    file: /\/openclaw\/dist\/embedded-agent-[\w-]+\.js$/,
    line: "text: timeoutText,",
    becomes: `text: !shouldSurfaceCodexCompletionTimeout || attempt.didSendViaMessagingTool ? timeoutText : ${UNTOUCHED} ? "${STUCK} before I had done anything. Please send your message again." : "${STUCK}, so I got stuck halfway. Something may be done already: ask me what, before you ask for it again.",`,
  },
  {
    name: "and it reaches the user",
    file: /\/openclaw\/dist\/dispatch-[\w-]+\.js$/,
    line: "getReplyPayloadMetadata(reply)?.deliverDespiteSourceReplySuppression === true",
    becomes: `[getReplyPayloadMetadata(reply)?.deliverDespiteSourceReplySuppression, reply.isError === true && reply.text?.startsWith("${STUCK}")].includes(true)`,
  },
  // From here on: later versions, as of 2026.11.35. Codex has reported five minutes of silence, and would ask the same model again.
  {
    name: "a model that is silent for five minutes makes way while nothing is done yet",
    file: /\/@openclaw\/codex\/dist\/\.setup\/run-attempt-[\w-]+\.mjs$/,
    line: "const completedTurn = isCurrentTurn ? notification.completedTurn : void 0;",
    becomes: `const completedTurn = isCurrentTurn ? notification.completedTurn : undefined;
		state.hasWorked ||= isCurrentTurn && ![undefined, "userMessage", "reasoning"].includes(readCodexNotificationItem(notification.params)?.type);
		if (isCurrentTurn && !state.hasWorked && notification.method === "error" && notification.params.willRetry === true && notification.params.error?.additionalDetails?.includes("${SILENCE}")) {
			notification = { ...notification, params: { ...notification.params, willRetry: false, error: { ...notification.params.error, message: notification.params.error.additionalDetails } } };
			turnRuntime.interruptTurn(turnId, { locallyCompleted: true }).catch(() => {});
		}`,
  },
  {
    name: "and the spare is asked, not the silent one again",
    file: /\/openclaw\/dist\/embedded-agent-[\w-]+\.mjs$/,
    line: "if(t.sameModelRetry===false){",
    becomes: `if(t.sameModelRetry===false||t.message?.includes("${SILENCE}")){`,
  },
]);

/** What of `REPAIRS` one of OpenClaw's files needs. A line that is there twice isn't the one that is meant. */
const neededIn = (url, source) => REPAIRS.filter(({ file, line }) => file.test(url) && source.split(line).length === 2);

/** The text of one of OpenClaw's files as it should run, or as it is. */
export const repaired = (url, source) => neededIn(url, source).reduce((text, { line, becomes }) => text.replace(line, () => becomes), source);

/** How Node is told to load this. Node splits `NODE_OPTIONS` at spaces, and a file URL has none. */
export const repairOption = (projectRoot) => `--import=${pathToFileURL(resolve(projectRoot, "scripts/lib/openclaw-repairs.mjs")).href}`;
const REPAIR_OPTION = / ?--import=file:\/\/\S*\/openclaw-repairs\.mjs(?= |$)/;

/**
 * How it stands, for the health check.
 * @param command the OpenClaw command that starts the Gateway
 * @param isLoaded whether the Gateway starts with this
 */
export function describeRepairs({ command, isLoaded }) {
  const dist = distOf(command);
  const needed = readdirSync(dist).flatMap((name) => {
    const path = `/openclaw/dist/${name}`;
    return REPAIRS.some(({ file }) => file.test(path)) ? neededIn(path, readFileSync(join(dist, name), "utf8")) : [];
  });
  if (needed.length === 0) return { ok: true, detail: "it steps in, with nothing to correct in this OpenClaw. Try one that goes silent as well: docs/operations/openclaw-update.md" };
  if (!isLoaded) return { ok: false, detail: "it can't step in: the Gateway starts without scripts/lib/openclaw-repairs.mjs. Run npm run install:launchd" };
  return { ok: true, detail: "it steps in, with this OpenClaw corrected when the Gateway starts" };
}

/** Where an OpenClaw command has its programs. The managed one is a script that names the place. */
function distOf(command) {
  const named = /"([^"\n]+\/openclaw\/dist)\/entry\.js"/.exec(readFileSync(command, "utf8"))?.[1];
  return named && existsSync(named) ? named : join(dirname(realpathSync(command)), "dist");
}

/** Corrects what this process loads of OpenClaw. The programs it starts are none of its business: they get the other options, as they were. */
function start() {
  const others = process.env.NODE_OPTIONS.replace(REPAIR_OPTION, "");
  if (others.trim()) process.env.NODE_OPTIONS = others;
  else delete process.env.NODE_OPTIONS;
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (!loaded.source || !REPAIRS.some(({ file }) => file.test(url))) return loaded;
      const source = Buffer.from(loaded.source).toString("utf8");
      for (const { name } of neededIn(url, source)) console.log(`${new Date().toISOString()} [assistant] corrected in OpenClaw: ${name}`);
      return { ...loaded, source: repaired(url, source) };
    },
  });
}

if (REPAIR_OPTION.test(process.env.NODE_OPTIONS ?? "")) {
  try {
    start();
  } catch {
    // See above.
  }
}
