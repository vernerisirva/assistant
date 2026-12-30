/**
 * The turns of the twin's model, from the log that Codex keeps of each: when one began and ended, which commands it ran and
 * what came back, and how much of the ChatGPT plan is used.
 */
import { closeSync, fstatSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const LONGEST_KEPT = 4_000;
const SHELL = /tools\.exec_command\(\s*(\{[\s\S]*?\})\s*\)/g;

/** Follows the logs from now on. `read()` gives every turn that began or went on since, with what is known of it so far. */
export function followTurns(p, { from = "now" } = {}) {
  const folder = join(p.twin, ".openclaw/agents");
  const places = new Map(from === "now" ? logs(folder).map((file) => [file, statSync(file).size]) : []);
  const turns = new Map();
  const current = new Map();
  let limits = null;

  function take(file, entry) {
    const { type, payload = {}, timestamp: at } = entry;
    if (type === "event_msg" && payload.type === "task_started") {
      current.set(file, payload.turn_id);
      turns.set(payload.turn_id, { id: payload.turn_id, file: file.slice(folder.length + 1), agent: file.slice(folder.length + 1).split("/")[0], startedAt: at, endedAt: null, asked: [], calls: [], tokens: { input: 0, cached: 0, output: 0, reasoning: 0 } });
      return;
    }
    if (payload.type === "token_count" && payload.rate_limits) limits = { at, ...payload.rate_limits };
    const turn = turns.get(current.get(file));
    if (!turn) return;
    if (type === "turn_context") Object.assign(turn, { model: payload.model, effort: payload.effort });
    else if (type === "event_msg") takeEvent(turn, payload, at);
    else if (type === "response_item") takeItem(turn, payload, at);
  }

  return {
    read() {
      for (const file of logs(folder)) {
        const { text, end } = readFrom(file, places.get(file) ?? 0);
        places.set(file, end);
        for (const line of text.split("\n").filter(Boolean)) take(file, JSON.parse(line));
      }
      return [...turns.values()];
    },
    /** What the plan says of its own use, as the last answer of the model had it. */
    limits: () => limits,
  };
}

/** How long a turn can go on. One without an end after that was torn away, which leaves no trace in the log. */
const LONGEST_TURN_MS = 60 * 60_000;

/** @param since when the Gateway last started: what was open before that has no end any more */
export const isAnyOpen = (turns, { since, now }) => turns.some(({ startedAt, endedAt }) => !endedAt && Date.parse(startedAt) >= Math.max(since, now - LONGEST_TURN_MS));

function takeEvent(turn, payload, at) {
  if (payload.type === "user_message") turn.asked.push(String(payload.message ?? ""));
  // So in the Codex of a later OpenClaw.
  else if (payload.type === "item_completed" && payload.item?.type === "UserMessage") turn.asked.push(textOf(payload.item.content));
  else if (payload.type === "task_complete" || payload.type === "turn_aborted") Object.assign(turn, { endedAt: at, ended: payload.type === "task_complete" ? "complete" : (payload.reason ?? "aborted"), privateText: payload.last_agent_message ?? undefined });
  else if (payload.type === "error" || payload.type === "stream_error") (turn.errors ??= []).push(cut(payload.message));
  else if (payload.type === "token_count") {
    const used = payload.info?.last_token_usage;
    if (!used) return;
    turn.tokens.input += used.input_tokens;
    turn.tokens.cached += used.cached_input_tokens;
    turn.tokens.output += used.output_tokens;
    turn.tokens.reasoning += used.reasoning_output_tokens;
  }
}

function takeItem(turn, payload, at) {
  if (payload.type === "custom_tool_call" || payload.type === "function_call") {
    const input = String(payload.input ?? payload.arguments ?? "");
    const commands = [...input.matchAll(SHELL)].map(([, options]) => commandOf(options));
    turn.calls.push({ id: payload.call_id, at, tool: payload.name, input: cut(input), commands: commands.includes(null) ? [] : commands.map(cut) });
  } else if (payload.type === "custom_tool_call_output" || payload.type === "function_call_output") {
    const call = turn.calls.find(({ id }) => id === payload.call_id);
    if (call) Object.assign(call, { endedAt: at, output: cut(textOf(payload.output)) });
  } else if (payload.type === "web_search_call") turn.calls.push({ at, tool: "web_search", input: cut(JSON.stringify(payload.action ?? {})), commands: [] });
}

/** The command in `{ cmd: "…" }`, as the model wrote it in JavaScript. One that is put together there is only in the call's `input`. */
function commandOf(options) {
  const [, quote, text] = options.match(/\bcmd["']?\s*:\s*(["'`])((?:\\[\s\S]|(?!\1)[\s\S])*)\1/) ?? [];
  return quote ? text.replace(/\\n/g, "\n").replace(/\\(["'`\\$])/g, "$1") : null;
}

const textOf = (output) => (typeof output === "string" ? output : Array.isArray(output) ? output.map((part) => part.text ?? "").join("\n") : JSON.stringify(output ?? ""));
const cut = (text) => (String(text).length > LONGEST_KEPT ? `${String(text).slice(0, LONGEST_KEPT)}… (${String(text).length - LONGEST_KEPT} more)` : String(text));

function logs(folder) {
  const found = [];
  const look = (path, depth) => {
    for (const entry of listed(path)) {
      const next = join(path, entry.name);
      if (entry.isDirectory()) look(next, depth + 1);
      else if (/^rollout-.*\.jsonl$/.test(entry.name)) found.push(next);
    }
  };
  for (const agent of listed(folder)) look(join(folder, agent.name, "agent/codex-home/sessions"), 0);
  return found.sort();
}

function listed(path) {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
}

/** The whole lines after a position. A line that is still being written waits for the next time. */
function readFrom(file, start) {
  const handle = openSync(file, "r");
  try {
    const { size } = fstatSync(handle);
    if (size <= start) return { text: "", end: start };
    const bytes = Buffer.alloc(size - start);
    readSync(handle, bytes, 0, bytes.length, start);
    const last = bytes.lastIndexOf(10) + 1;
    return { text: bytes.subarray(0, last).toString("utf8"), end: start + last };
  } finally {
    closeSync(handle);
  }
}
