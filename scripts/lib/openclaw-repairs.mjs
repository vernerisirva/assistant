/**
 * Two faults of OpenClaw 2026.7.1 that keep the spare model from stepping in, corrected while the Gateway starts.
 *
 * The main model and the spare use the same ChatGPT sign-in. When the main one is overloaded or withdrawn, OpenClaw puts the
 * whole sign-in on hold for a while, and then finds none left for the spare. From 2026.8.1 on it holds back only the model
 * that is gone, and nothing for one that is overloaded. The same two lines are changed here, in memory: no installed file is
 * touched. A version that no longer has a line gets no change for it. Once `npm run doctor` says that nothing is left to
 * correct, this can go, together with `NODE_OPTIONS` in launchd.mjs and start-openclaw.mjs.
 *
 * Node loads this before OpenClaw (`--import`), so it must never stop the Gateway: whatever goes wrong leaves OpenClaw as it is.
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
]);

/** What of `REPAIRS` one of OpenClaw's files needs. A line that is there twice isn't the one that is meant. */
const neededIn = (url, source) => REPAIRS.filter(({ file, line }) => file.test(url) && source.split(line).length === 2);

/** The text of one of OpenClaw's files as it should run, or as it is. */
export const repaired = (url, source) => neededIn(url, source).reduce((text, { line, becomes }) => text.replace(line, () => becomes), source);

/** How Node is told to load this. Node splits `NODE_OPTIONS` at spaces, and a file URL has none. */
export const repairOption = (projectRoot) => `--import=${pathToFileURL(resolve(projectRoot, "scripts/lib/openclaw-repairs.mjs")).href}`;

/**
 * How it stands, for the health check.
 * @param command the OpenClaw command that starts the Gateway
 * @param wrapper the script the Mac starts it with (launchd.mjs), or null where it doesn't
 */
export function describeRepairs({ command, wrapper }) {
  const dist = distOf(command);
  const needed = readdirSync(dist).flatMap((name) => {
    const path = `/openclaw/dist/${name}`;
    return REPAIRS.some(({ file }) => file.test(path)) ? neededIn(path, readFileSync(join(dist, name), "utf8")) : [];
  });
  if (needed.length === 0) return { ok: true, detail: "it steps in with nothing to correct in this OpenClaw, so scripts/lib/openclaw-repairs.mjs can go" };
  if (wrapper !== null && !wrapper.includes("openclaw-repairs.mjs")) return { ok: false, detail: "it can't step in: the Gateway starts without scripts/lib/openclaw-repairs.mjs. Run npm run install:launchd" };
  return { ok: true, detail: `it steps in, with ${needed.length === 1 ? "one correction" : `${needed.length} corrections`} to this OpenClaw when the Gateway starts` };
}

/** Where an OpenClaw command has its programs. The managed one is a script that names the place. */
function distOf(command) {
  const named = /"([^"\n]+\/openclaw\/dist)\/entry\.js"/.exec(readFileSync(command, "utf8"))?.[1];
  return named && existsSync(named) ? named : join(dirname(realpathSync(command)), "dist");
}

/** Corrects what this process loads of OpenClaw. The programs it starts are none of its business and never see the option. */
function start() {
  const options = process.env.NODE_OPTIONS.split(" ").filter((option) => option && !option.endsWith(import.meta.url));
  if (options.length > 0) process.env.NODE_OPTIONS = options.join(" ");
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

if (process.env.NODE_OPTIONS?.includes(import.meta.url)) {
  try {
    start();
  } catch {
    // See above.
  }
}
