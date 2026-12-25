/**
 * What the agents can reach besides Hilla's own helpers, from
 * config/agent-access.json: the services connected to the ChatGPT account that
 * the Codex program signs in with, and the tools of OpenClaw that Hilla has no
 * use for. Both are Hilla's settings alone; the account and other programs on
 * this Mac keep theirs. docs/operations/daily-operation.md says how to give
 * something back.
 */
import { resolve } from "node:path";
import { readJson } from "./config.mjs";

/** `connectedServices` is on or off for all of them: the Codex program has one switch. */
export function loadAgentAccess(root) {
  const { connectedServices, toolsLeftOut } = readJson(resolve(root, "config/agent-access.json"));
  if (!["on", "off"].includes(connectedServices)) throw new Error('config/agent-access.json: "connectedServices" has to be "on" or "off".');
  if (!Array.isArray(toolsLeftOut) || !toolsLeftOut.every(({ tools } = {}) => Array.isArray(tools) && tools.every((tool) => /^[a-z][a-z_]*$/.test(tool)))) {
    throw new Error('config/agent-access.json: "toolsLeftOut" has to be a list of { "tools": ["…"], "because": "…" }.');
  }
  return { hasServices: connectedServices === "on", toolsLeftOut: toolsLeftOut.flatMap(({ tools }) => tools) };
}

/** The same two things as a rendered config has them. */
export function agentAccessOf(config) {
  const args = config.plugins?.entries?.codex?.config?.appServer?.args ?? [];
  return { hasServices: !args.includes("features.apps=false"), toolsLeftOut: config.tools?.deny ?? [] };
}

/** In one line, for `npm run doctor`. */
export function describeAgentAccess({ hasServices, toolsLeftOut }) {
  return `services connected to the ChatGPT account are ${hasServices ? "on" : "off"}, ${toolsLeftOut.length} tools are left out`;
}
