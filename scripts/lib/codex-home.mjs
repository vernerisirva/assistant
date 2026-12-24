import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { MINUTES_TO_ANSWER } from "./command-check.mjs";
import { noteOfFailure } from "./command-log.mjs";
import { loadCommandPolicy } from "./command-policy.mjs";
import { projectPath } from "./config.mjs";
import { shellQuote } from "./launchd.mjs";

/**
 * What Codex reads from an agent's codex-home so that commands follow
 * config/command-policy.json. Codex asks about every command, and the hook
 * below answers. If Codex doesn't run the hook, its own question goes to the
 * chat.
 */

// What happens to a command when the check itself fails, by stage. Without an
// answer Codex would ask the user in its own words, at any hour.
const WHEN_IT_FAILS = {
  watch: `echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'`,
  // Exit code 2 is a no, with the reason on stderr.
  enforce: `echo "Not run. Hilla's check of commands didn't work. Tell the user to run npm run doctor." >&2; exit 2`,
};

// With approvalPolicy "untrusted" Codex still runs these by itself. It goes by the name, so ./x/cat
// counts as cat, and some of them can write a file or start another program (uniq IN OUT, rg -0z).
const OWN_LIST = ["base64", "cat", "cd", "cut", "echo", "expr", "false", "find", "git", "grep", "head", "id", "ls", "nl", "paste", "pwd", "rev", "rg", "sed", "seq", "stat", "tail", "tr", "true", "uname", "uniq", "wc", "which", "whoami"];
const RULES = `# Written by npm run render:config.
prefix_rule(pattern=[${JSON.stringify(OWN_LIST)}], decision="prompt")
`;

const TITLE = "# Hilla's check of commands, written by npm run render:config.";
const BLOCK = new RegExp(`${TITLE}\\n[^]*?\\ntrusted_hash = "[^"\\n]*"\\n`);

/** The files of one agent, each as its path and the text it should have, or null for one that shouldn't be there. */
export function codexHomeFiles({ root, stateDir, agent }) {
  const stage = loadCommandPolicy(root).stage.now;
  const home = projectPath(root, `${agent.agentDir}/codex-home`);
  const config = `${home}/config.toml`;
  const text = existsSync(config) ? readFileSync(config, "utf8") : "";
  if (stage === "off") return [{ path: `${home}/rules/hilla.rules`, text: null }, { path: config, text: withoutHook(text) || null }];
  return [
    { path: `${home}/rules/hilla.rules`, text: RULES },
    { path: config, text: withHook(text, hookBlock({ root, stateDir, agentId: agent.id, config, stage })) },
  ];
}

/** Codex keeps settings of its own in the same file, before and after ours. */
function withHook(text, block) {
  const own = withoutHook(text);
  if (/^\s*\[+\s*["']?hooks\b/m.test(own)) throw new Error("Codex's config.toml has hooks that npm run render:config didn't write. Remove them first.");
  if (own !== text) return text.replace(BLOCK, () => block);
  return `${text.trim() ? `${text.trimEnd()}\n\n` : ""}${block}`;
}

/** The file as it was, with the empty line before the block gone too. */
const withoutHook = (text) => text.replace(new RegExp(`\n?${BLOCK.source}`), "");

function hookBlock({ root, stateDir, agentId, config, stage }) {
  const hook = {
    type: "command",
    command: `node ${shellQuote(projectPath(root, "scripts/command-check.mjs"))} ${shellQuote(agentId)} || { ${noteOfFailure(stateDir, agentId)}; ${WHEN_IT_FAILS[stage]}; }`,
    timeout: (MINUTES_TO_ANSWER + 1) * 60,
    async: false,
    statusMessage: "Checking the command",
  };
  return [
    TITLE,
    "[[hooks.PermissionRequest]]",
    "[[hooks.PermissionRequest.hooks]]",
    ...Object.entries(hook).map(([key, value]) => `${key} = ${JSON.stringify(value)}`),
    "",
    `[hooks.state.${JSON.stringify(`${config}:permission_request:0:0`)}]`,
    "enabled = true",
    `trusted_hash = "sha256:${createHash("sha256").update(JSON.stringify(sorted({ event_name: "permission_request", hooks: [hook] }))).digest("hex")}"`,
    "",
  ].join("\n");
}

/** Codex only runs a hook whose hash it knows, made from the hook as JSON with its keys in order. */
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
}
