/**
 * A model that says what it is told to, for trying everything around the model: Telegram, the Gateway, Codex, the helpers
 * and their state. It speaks the part of OpenAI's Responses API that Codex uses. No conversation is judged with it.
 *
 * A step is `{ run: "command" }`, which Codex carries out, `{ tool: "cron", with: {…} }`, which uses one of OpenClaw's own
 * tools, `{ direct: "sleep", in: "clock", with: {…} }`, which uses one that Codex gives newer models beside its `exec`, or
 * `{ say: "text" }`, which sends a message and ends the turn. As with the real model, only a tool reaches the chat, mostly
 * OpenClaw's `message`, and what a turn ends with (`{ end: "text" }`) stays unseen there. With `{ fail: "busy" }` it fails instead, the way the real service does (`FAILURES`). `{ model: "gpt-x", fail: "gone" }` holds
 * for everything that model is asked from now on, until `{ model: "gpt-x" }`.
 */
import { createServer } from "node:http";
import { readRequest } from "./requests.mjs";

/** In the service's own words, because Codex and OpenClaw go by them. */
const FAILURES = {
  /** Overloaded. */
  busy: (response) => failed(response, { code: "server_is_overloaded", message: "Our servers are currently overloaded. Please try again later." }),
  /** Withdrawn, as gpt-5.6-sol was on 29 December 2026. */
  gone: (response, { model }) => json(response, { error: { type: "invalid_request_error", message: `The '${model}' model is not supported when using Codex with a ChatGPT account.`, code: "model_not_found", subreason: "model_not_in_accessible_catalog" } }, 400),
  /** An error of the service itself. */
  broken: (response) => json(response, { error: { type: "server_error", message: "The server had an error while processing your request." } }, 500),
  /** Takes the question and says nothing more. */
  silent: (response) => response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders(),
};

export function createScriptedModel() {
  const steps = [];
  const failing = new Map();
  const requests = [];
  let count = 0;
  let said;

  const server = createServer(async (request, response) => {
    const path = request.url.split("?")[0];
    // Signed in with ChatGPT, Codex asks for a socket first. This answer makes it go on without one.
    if (request.headers.upgrade) return response.writeHead(426).end();
    if (request.method === "GET" && path.endsWith("/models")) return json(response, { object: "list", data: [], models: [] });
    if (request.method !== "POST" || !path.endsWith("/responses")) return json(response, { error: { message: `No such address: ${path}` } }, 404);
    const body = await readRequest(request);
    requests.push(body);
    const always = failing.get(body.model);
    // After what it had to say, OpenClaw 2026.7.1 asks it once more in the same turn, and a later one mostly doesn't.
    const isSaid = said && body.input.findLast(({ role, call_id: call }) => role === "user" || call === said)?.call_id === said;
    const step = always ? { fail: always } : ((!isSaid && steps.shift()) || { end: "NO_REPLY" });
    if (step.fail) return FAILURES[step.fail](response, body);
    const id = `resp_${++count}`;
    if (step.say) said = `call_${count}`;
    const item = step.direct
      ? { type: "function_call", id: `fc_${count}`, call_id: `call_${count}`, name: step.direct, ...(step.in ? { namespace: step.in } : {}), arguments: JSON.stringify(step.with ?? {}), status: "completed" }
      : step.end
      ? { type: "message", id: `msg_${count}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.end, annotations: [] }] }
      : { type: "custom_tool_call", id: `ctc_${count}`, call_id: `call_${count}`, name: "exec", input: codeOf(step), status: "completed" };
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("response.created", { response: { id, object: "response", status: "in_progress", output: [] } });
    if (step.waitMs) await new Promise((resolve) => setTimeout(resolve, step.waitMs));
    send("response.output_item.added", { output_index: 0, item: { ...item, ...(item.type === "message" ? { content: [] } : {}) } });
    if (step.end) send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: step.end });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: { id, object: "response", status: "completed", output: [item], usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } });
    response.end();
  });

  /** What comes next. */
  const script = (...more) => {
    for (const step of more) {
      if (step.model) failing.set(step.model, step.fail);
      else steps.push(step);
    }
  };
  return { server, requests, script };
}

/** How Codex has the model use a tool: a line of code. */
function codeOf({ run, tool, with: input, say }) {
  const [name, value] = run ? ["exec_command", { cmd: run, yield_time_ms: 30_000 }] : tool ? [tool, input] : ["message", { action: "send", message: say }];
  return `text(JSON.stringify(await tools.${name}(${JSON.stringify(value)})));`;
}

function failed(response, error) {
  const type = "response.failed";
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`event: ${type}\ndata: ${JSON.stringify({ type, response: { id: "resp_failed", object: "response", status: "failed", error } })}\n\n`);
}

function json(response, value, status = 200) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}
