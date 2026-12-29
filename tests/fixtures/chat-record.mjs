import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";

const idOf = (index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/**
 * The record OpenClaw kept of the chat until July 2026, as far as Hilla reads it.
 *
 * @param sessions what was said in each of the chat's sessions, the current one last: a text is the user's, `{ hilla }` an
 *   answer, `{ raw }` a line as it is
 */
export function chatRecord(stateDir, sessions, { key = "agent:personal:main" } = {}) {
  const dir = join(stateDir, "agents/personal/sessions");
  mkdirSync(dir, { recursive: true });
  const current = sessions.length - 1;
  sessions.forEach((said, index) => {
    const line = (entry) => {
      if (entry.raw !== undefined) return entry.raw;
      const message = entry.hilla === undefined ? { role: "user", content: entry } : { role: "assistant", content: [{ type: "text", text: entry.hilla }] };
      return JSON.stringify({ type: "message", id: "a1b2c3d4", message });
    };
    // One that was started afresh lies there under another name.
    const file = join(dir, `${idOf(index)}.jsonl${index === current ? "" : `.reset.2026-12-0${index + 1}T08-00-00.000Z`}`);
    writeFileSync(file, `${JSON.stringify({ type: "session" })}\n${said.map(line).join("\n")}`);
    utimesSync(file, new Date(), new Date(Date.UTC(2026, 11, index + 1)));
  });
  writeFileSync(join(dir, "sessions.json"), JSON.stringify({ [key]: { sessionId: idOf(current), usageFamilySessionIds: sessions.map((_, index) => idOf(index)) } }));
}

/**
 * The record since August 2026: one database for all of an agent's conversations.
 *
 * @param said what was said, as `{ at, text }` of the user in the chat; `role`, `key`, `session`, `mark` and `provenance` say
 *   otherwise, `packed` is how a long one is kept, and `archived` one that is there no more
 */
export function chatDatabase(stateDir, said, { agent = "personal" } = {}) {
  const dir = join(stateDir, "agents", agent, "agent");
  mkdirSync(dir, { recursive: true });
  const database = new DatabaseSync(join(dir, "openclaw-agent.sqlite"));
  database.exec("CREATE TABLE transcript_events (session_id TEXT, seq INTEGER, event_json TEXT, created_at INTEGER, event_zstd BLOB, message_role TEXT, PRIMARY KEY (session_id, seq)); CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, current_session_id TEXT)");
  const add = database.prepare("INSERT INTO transcript_events VALUES (?, ?, ?, ?, ?, ?)");
  said.forEach(({ at, text, role = "user", key = `agent:${agent}:main`, session = idOf(0), mark = role === "user" ? { senderIsOwner: true } : {}, provenance, packed, archived }, seq) => {
    const event = JSON.stringify({ type: "message", id: `m-${seq}`, timestamp: new Date(at).toISOString(), message: { role, content: text, timestamp: at, provenance, __openclaw: mark } });
    add.run(session, seq, packed || archived ? null : event, at, packed ? zstdCompressSync(event) : null, role);
    database.prepare("INSERT OR REPLACE INTO session_nodes VALUES (?, ?)").run(key, session);
  });
  database.close();
}

/** What that record says of a message of the chat that a turn answers, and of the turn that goes on with one after a restart. */
export const answeredIn = (turn, number) => ({ mark: { senderIsOwner: true, mirrorIdentity: `${turn}:prompt`, upstreamUserText: `${CHAT_HEADS[1](number)}…` } });
export const goingOnIn = (turn) => ({
  text: "The Gateway restarted while you were working. Resume your work.",
  provenance: { kind: "internal_system", sourceTool: "restart" },
  mark: { senderIsOwner: false, mirrorIdentity: `${turn}:prompt`, upstreamUserText: `OpenClaw assembled context for this turn:\n${CHAT_HEADS[1]("7")}…` },
});

/** What OpenClaw puts before a message of the chat for the model: until July 2026, and since. */
export const CHAT_HEADS = [
  (message, chat = "telegram:1000000001") => `Conversation info (untrusted metadata):\n\`\`\`json\n${JSON.stringify(aboutMessage(message, chat), null, 2)}\n\`\`\`\n\n`,
  (message, chat = "telegram:1000000001") => `[OpenClaw conversation info: sender={"id":"1000000001","name":"Robin"}]\nConversation info: ⟦openclaw:ctx⟧\n\`\`\`json\n${JSON.stringify(aboutMessage(message, chat))}\n\`\`\`\n\n`,
];
const aboutMessage = (message, chat) => ({ chat_id: chat, message_id: message, sender: { id: "1000000001", name: "Robin", is_bot: false }, inbound_event_kind: "user_request" });
