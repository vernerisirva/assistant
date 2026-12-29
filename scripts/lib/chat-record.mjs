/**
 * What OpenClaw and Codex write down about the chat, whichever version wrote it. Only read here, and nothing of it is kept.
 *
 * Until July 2026 OpenClaw had a file for each conversation. Since then it has a database for all of an agent's.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { hasTable, openDatabase } from "./sqlite.mjs";

// What OpenClaw puts before a message of the chat for the model: until July 2026, and since.
const HEADS = [/^Conversation info \(untrusted metadata\):\s*```json\s*(\{.*?\n\})\s*```/s, /^(?:\[OpenClaw conversation info: .*\]\n)?Conversation info: ⟦openclaw:ctx⟧\n```json\n(\{.*\})\n```/];

/**
 * The message of the chat that a text for the model brings, as `{ chat, number }`, or null. OpenClaw puts this before what the
 * user wrote, so nothing they write or quote can be taken for it. What a scheduled turn is told has none.
 */
export function messageOf(text) {
  try {
    const { chat_id: chat, message_id: number } = JSON.parse(HEADS.map((head) => head.exec(text)?.[1]).find(Boolean));
    return chat ? { chat: String(chat), number: number ?? null } : null;
  } catch {
    return null;
  }
}

/** The text of a message in either record. */
export const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n"));

/** The database with an agent's conversations, or null while each of them has a file of its own. */
export function conversationsOf(stateDir, agent) {
  const path = join(stateDir, "agents", agent, "agent/openclaw-agent.sqlite");
  // There was one by this name before, with other things in it.
  return existsSync(path) && read(path, (database) => hasTable(database, "transcript_events")) ? path : null;
}

/** The keys of the sessions in it. */
export const sessionKeys = (path) => read(path, (database) => database.prepare("SELECT session_key AS key FROM session_nodes").all().map(({ key }) => key));

/**
 * What the user has written in the chat since a time, the newest first, each as `{ at, text }`. They write in one chat only, so
 * whatever has the owner's mark is from there. What a scheduled turn is told has none.
 * @param path from `conversationsOf`
 */
export function* written(path, since = 0) {
  for (const { message } of told(path, since)) {
    if (message.__openclaw?.senderIsOwner === true && message.timestamp > since) yield { at: message.timestamp, text: textOf(message.content) };
  }
}

/**
 * The message of the chat that a turn goes on with after a restart, as `messageOf` has it, or null for any other turn. OpenClaw
 * starts such a turn by itself, and what it tells the model then names no message.
 * @param turn Codex's id of it
 */
export function goesOnWith(path, turn, since = 0) {
  let own = null;
  for (const { session, message } of told(path, since)) {
    const { mirrorIdentity, upstreamUserText } = message.__openclaw ?? {};
    if (own === null) {
      if (mirrorIdentity !== `${turn}:prompt`) continue;
      if (message.provenance?.sourceTool !== "restart") return null;
      own = session;
    } else if (session === own) {
      // One that came while a turn was running, or an earlier restart, started none that brings a message.
      const answered = messageOf(upstreamUserText);
      if (answered) return answered;
    }
  }
  return null;
}

/** Whatever an agent was told since a time, by the user or by OpenClaw, the newest first. */
function* told(path, since) {
  const database = open(path);
  try {
    const event = database.prepare("SELECT event_json AS text, event_zstd AS packed FROM transcript_events WHERE rowid = ?");
    for (const { id, session } of database.prepare("SELECT rowid AS id, session_id AS session FROM transcript_events WHERE message_role = 'user' AND created_at >= ? ORDER BY created_at DESC, rowid DESC").all(since)) {
      const { text, packed } = event.get(id) ?? {};
      // OpenClaw has put this one into its archive, long after anybody asks for it.
      if (text || packed) yield { session, message: JSON.parse(text ?? zstdDecompressSync(packed)).message };
    }
  } finally {
    database.close();
  }
}

/** OpenClaw writes to it meanwhile, which a reader seldom has to wait for. */
const open = (path) => openDatabase(path, { readOnly: true, timeout: 5000 });

function read(path, ask) {
  const database = open(path);
  try {
    return ask(database);
  } finally {
    database.close();
  }
}
