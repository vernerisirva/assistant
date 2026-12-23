import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { checkCommand } from "./command-policy.mjs";

export const MINUTES_TO_ANSWER = 5;

/**
 * What Codex hears back about a command or file change it doesn't run by
 * itself. On the list: it runs. Otherwise the agent first gets a hint, because
 * a command it made up can nearly always be a plain one. Only when it runs the
 * very same command again, in a turn the user started in the chat, does the
 * user get the question. A refusal is a sentence the agent reads, and the turn
 * goes on.
 *
 * Unless the policy says "enforce" everything runs, and this only notes what
 * isn't on the list.
 * @param note takes each answer, for the log (command-log.mjs)
 */
export async function answerCodex({ payload, policy, folders, ask, note = () => {}, readTurn = turnFromTranscript }) {
  const command = payload.tool_input?.command;
  const kind = { Bash: "command", apply_patch: "files" }[payload.tool_name] ?? "tool";
  const turn = readTurn(payload.transcript_path, payload.turn_id);
  const { ok, reason, program } = kind === "command" ? checkCommand(String(command), { policy, folders, inPlace: startsIn(folders, turn.call) }) : { reason: kind, program: payload.tool_name };
  const answer = (result, message) => {
    note({ chat: turn.chat, answer: result, ...(ok ? {} : { reason, program }) });
    return message === undefined ? { behavior: "allow" } : { behavior: "deny", message };
  };
  if (ok || policy.stage.now !== "enforce") return answer("ran");

  const refused = `Not run. ${{ command: "This command", files: "Writing files", tool: "This tool" }[kind]} is not on Hilla's list. ${hint(reason, { policy, program, folders })}`.trimEnd();
  if (!turn.chat) return answer("refused", `${refused} Nobody is watching this turn, so the user can't be asked: if nothing on the list does the job, leave it out, and say so in your answer if something is missing because of it.`);

  const id = createHash("sha256").update(JSON.stringify([payload.tool_name, payload.tool_input])).digest("hex").slice(0, 12);
  if (turn.outputs.includes(`[answered ${id}]`)) return answer("refused", "Not run. The user has already answered this question in this turn.");
  if (!turn.outputs.includes(`[hint ${id}]`)) {
    return answer("hint", `${refused} If only exactly this does what the user asked for, tell them in one sentence what it does and what it changes, and run it once more unchanged: they then see it in the chat and decide with a button. [hint ${id}]`);
  }
  let decision;
  try {
    decision = await ask({
      command: command ?? JSON.stringify(payload.tool_input),
      wants: { command: "run a command that is not on its list", files: "change files", tool: `use ${payload.tool_name}` }[kind],
    });
  } catch (error) {
    return answer("not sent", `Not run. The question to the user could not be sent (${error.message}). Tell the user that nothing was done.`);
  }
  if (decision === "allow-once") return answer("allowed");
  return answer(decision === "deny" ? "denied" : "unanswered", `${decision === "deny" ? "Not run. The user said no. Don't run it again and don't look for another way to do the same." : `Not run. The user didn't answer within ${MINUTES_TO_ANSWER} minutes. Say that nothing was done; they can ask for it again.`} [answered ${id}]`);
}

/** Codex doesn't tell which folder a command starts in, so this looks at how the call names it. */
function startsIn(folders, call = "") {
  return [...call.matchAll(/\bworkdir["']?\s*:\s*(["'`])(.*?)\1/g)].every(([, , folder]) => folders.includes(folder));
}

function hint(reason, { policy, program, folders }) {
  const hints = {
    syntax: "Write it plainly: helpers and reading programs, alone or joined with |, && or ;, without variables, loops, $(…), * outside quotes, comments or output to a file. A helper takes JSON or text from a quoted block (<<'JSON').",
    npm: "Start a helper with npm run --silent NAME -- OPTIONS; npm's own options are not on the list.",
    helper: `The helpers are ${policy.helpers.names.join(", ")}.`,
    folder: `Start helpers in one of these folders, as workdir or with cd: ${folders.join(", ")}.`,
    google: `gog may only read: ${policy.google.commands.join(", ")}.`,
    web: "Read web pages with the web tools.",
    option: `With ${program}, only the options that read are.`,
    program: "Use a helper (npm run shows them) or a reading program such as jq, rg, sed -n, head or cat, without a loop.",
    files: "Give a helper its JSON or text in a quoted block (<<'JSON') instead of a file.",
  };
  return hints[reason] ?? "";
}

/** Asks in the user's chat through the Gateway, which shows the whole command or refuses to ask. A credential is never shown. */
export function askThroughGateway({ run, agentId, credentials = [] }) {
  return async ({ command, wants }) => {
    if (credentials.some((value) => command.includes(value))) throw new Error("the command holds a credential, which the chat would show");
    const params = {
      command,
      agentId,
      host: "gateway",
      ask: "always", // the buttons are then Allow Once and Deny
      warningText: `Hilla wants to ${wants}. Nothing happens unless you allow it with the button, and a yes counts for this one time.${lineByLine(command)}`,
      timeoutMs: MINUTES_TO_ANSWER * 60_000,
    };
    const timeoutMs = params.timeoutMs + 20_000;
    const answer = await run(["gateway", "call", "exec.approval.request", "--params", JSON.stringify(params), "--timeout", String(timeoutMs), "--json"], { timeoutMs: timeoutMs + 20_000 });
    return JSON.parse(answer.slice(answer.indexOf("{"))).decision;
  };
}

/** The question shows a command on one line, with \u{A} for each line break. A mail text, say, is easier to read as it is. */
function lineByLine(command) {
  if (!command.trim().includes("\n")) return "";
  const fence = "`".repeat(Math.max(2, ...(command.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return `\n\nLine by line:\n\n${fence}\n${command}\n${fence}`;
}

/**
 * Whether the user started this turn in the chat, the call that runs commands
 * now, and what earlier ones have returned, from the transcript Codex keeps.
 */
export function turnFromTranscript(path, turnId) {
  const lines = path && existsSync(path) ? readFileSync(path, "utf8").split("\n") : [];
  const start = lines.findIndex((line) => line.includes(turnId) && parse(line)?.type === "turn_context");
  const items = start < 0 ? [] : lines.slice(start).map(parse).filter((entry) => entry?.type === "response_item").map((entry) => entry.payload);
  return {
    chat: items.some((item) => item.role === "user" && /^Conversation info \(untrusted metadata\)[^]*?"chat_id": ?"telegram:/.test(textOf(item.content))),
    call: items.map((item) => (/_call$/.test(item.type) ? item.input ?? item.arguments : "")).findLast((text) => /\bcmd\b/.test(text)) ?? "",
    outputs: items.filter((item) => /_output$/.test(item.type)).map((item) => textOf(item.output)).join("\n"),
  };
}

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null; // the last line may still be on its way
  }
}

function textOf(content) {
  return typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n");
}
