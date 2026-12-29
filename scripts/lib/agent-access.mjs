/**
 * What the agents can reach besides Hilla's own helpers, from
 * config/agent-access.json: the services connected to the ChatGPT account that
 * the Codex program signs in with, and the tools of OpenClaw that Hilla has no
 * use for. Both are Hilla's settings alone; the account and other programs on
 * this Mac keep theirs. docs/operations/daily-operation.md says how to give
 * something back.
 *
 * With the services off, `except` keeps single functions of one, by name. A
 * service says itself which of its functions change something, and "send" or
 * "archive" can be missing there, so that isn't relied on. One that a service
 * adds later stays off.
 *
 * An OpenClaw past July 2026 gets the tools the other way round, as a list of
 * those the agents have (`toolsGiven`). It takes Codex's own commands away from
 * an agent for whom one of most other tools is left out, and with them the check
 * of commands. What a later version adds stays out this way.
 */
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { MIN_OPENCLAW_VERSION, isPastJuly2026 } from "./commands.mjs";
import { readJson } from "./config.mjs";

const FILE = "config/agent-access.json";
const isName = (name) => typeof name === "string" && /^[a-z][a-z0-9_]*$/.test(name);
const isList = (list) => Array.isArray(list) && list.length > 0 && list.every(isName);
const isAction = (name) => typeof name === "string" && /^[a-z][a-zA-Z0-9_-]*$/.test(name);

export function loadAgentAccess(root) {
  const { connectedServices, except = [], toolsLeftOut, toolsGiven } = readJson(resolve(root, FILE));
  if (!["on", "off"].includes(connectedServices)) throw new Error(`${FILE}: "connectedServices" has to be "on" or "off".`);
  if (!Array.isArray(except) || !except.every((one) => isName(one?.service) && isName(one.id) && isList(one.functions))) {
    throw new Error(`${FILE}: "except" has to be a list of { "service": "name", "id": "connector_…", "functions": ["name of a function", …] }.`);
  }
  if (!Array.isArray(toolsLeftOut) || !toolsLeftOut.every((some) => Array.isArray(some?.tools) && some.tools.every(isName))) {
    throw new Error(`${FILE}: "toolsLeftOut" has to be a list of { "tools": ["name of a tool", …] }.`);
  }
  if (!Array.isArray(toolsGiven) || !toolsGiven.every((some) => isList(some?.tools) && (some.actions === undefined || (Array.isArray(some.actions) && some.actions.every(isAction))))) {
    throw new Error(`${FILE}: "toolsGiven" has to be a list of { "tools": ["name of a tool", …], "actions": ["what it may do", …] }.`);
  }
  return { hasServices: connectedServices === "on", except, toolsLeftOut: toolsLeftOut.flatMap(({ tools }) => tools), toolsGiven };
}

/** What the settings of OpenClaw say about its own tools. @param version of the one that reads them */
export function toolSettings({ toolsLeftOut, toolsGiven }, version = MIN_OPENCLAW_VERSION) {
  if (!isPastJuly2026(version)) return { deny: toolsLeftOut };
  return {
    gatewayPolicy: {
      allow: toolsGiven.flatMap(({ tools }) => tools),
      actions: Object.fromEntries(toolsGiven.flatMap(({ tools, actions }) => (actions ? tools.map((tool) => [tool, actions]) : []))),
    },
  };
}

/** What Codex is started with, so that its agents get these services and no others ("apps" are what it calls them). */
export function serviceArgs({ hasServices, except }) {
  if (hasServices) return [];
  if (except.length === 0) return ["-c", "features.apps=false"];
  const kept = except.map(({ service, id, functions }) => `${id}={enabled=true,default_tools_enabled=false,tools={${functions.map((name) => `"${service}.${name}"={enabled=true}`).join(",")}}}`);
  return ["-c", `apps={_default={enabled=false},${kept.join(",")}}`];
}

/** Whether a rendered config gives the agents what the file says. */
export function isInUse(config, access, version) {
  const args = config.plugins?.entries?.codex?.config?.appServer?.args ?? [];
  const about = (all) => all.filter((arg) => /^(?:features\.)?apps=/.test(arg)).join();
  return about(args) === about(serviceArgs(access)) && Object.entries(toolSettings(access, version)).every(([name, value]) => isDeepStrictEqual(config.tools?.[name], value));
}

/** In one line, for `npm run doctor`. */
export function describeAgentAccess(access, version = MIN_OPENCLAW_VERSION) {
  const { hasServices, except, toolsLeftOut, toolsGiven } = access;
  const kept = hasServices ? "" : except.map(({ service, functions }) => `, except ${functions.length} functions of ${service}`).join("");
  const tools = isPastJuly2026(version) ? `${toolsGiven.flatMap((some) => some.tools).length} of OpenClaw's tools are given` : `${toolsLeftOut.length} tools are left out`;
  return `services connected to the ChatGPT account are ${hasServices ? "on" : "off"}${kept}, ${tools}`;
}
