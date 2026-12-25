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
 */
import { resolve } from "node:path";
import { readJson } from "./config.mjs";

const FILE = "config/agent-access.json";
const isName = (name) => typeof name === "string" && /^[a-z][a-z0-9_]*$/.test(name);
const isList = (list) => Array.isArray(list) && list.length > 0 && list.every(isName);

export function loadAgentAccess(root) {
  const { connectedServices, except = [], toolsLeftOut } = readJson(resolve(root, FILE));
  if (!["on", "off"].includes(connectedServices)) throw new Error(`${FILE}: "connectedServices" has to be "on" or "off".`);
  if (!Array.isArray(except) || !except.every((one) => isName(one?.service) && isName(one.id) && isList(one.functions))) {
    throw new Error(`${FILE}: "except" has to be a list of { "service": "name", "id": "connector_…", "functions": ["name of a function", …] }.`);
  }
  if (!Array.isArray(toolsLeftOut) || !toolsLeftOut.every((some) => Array.isArray(some?.tools) && some.tools.every(isName))) {
    throw new Error(`${FILE}: "toolsLeftOut" has to be a list of { "tools": ["name of a tool", …] }.`);
  }
  return { hasServices: connectedServices === "on", except, toolsLeftOut: toolsLeftOut.flatMap(({ tools }) => tools) };
}

/** What Codex is started with, so that its agents get these services and no others ("apps" are what it calls them). */
export function serviceArgs({ hasServices, except }) {
  if (hasServices) return [];
  if (except.length === 0) return ["-c", "features.apps=false"];
  const kept = except.map(({ service, id, functions }) => `${id}={enabled=true,default_tools_enabled=false,tools={${functions.map((name) => `"${service}.${name}"={enabled=true}`).join(",")}}}`);
  return ["-c", `apps={_default={enabled=false},${kept.join(",")}}`];
}

/** Whether a rendered config gives the agents what the file says. */
export function isInUse(config, access) {
  const args = config.plugins?.entries?.codex?.config?.appServer?.args ?? [];
  const about = (all) => all.filter((arg) => /^(?:features\.)?apps=/.test(arg)).join();
  return about(args) === about(serviceArgs(access)) && (config.tools?.deny ?? []).join() === access.toolsLeftOut.join();
}

/** In one line, for `npm run doctor`. */
export function describeAgentAccess({ hasServices, except, toolsLeftOut }) {
  const kept = hasServices ? "" : except.map(({ service, functions }) => `, except ${functions.length} functions of ${service}`).join("");
  return `services connected to the ChatGPT account are ${hasServices ? "on" : "off"}${kept}, ${toolsLeftOut.length} tools are left out`;
}
