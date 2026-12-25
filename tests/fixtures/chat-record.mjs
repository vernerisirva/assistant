import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const idOf = (index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/**
 * The record OpenClaw keeps of the chat, as far as Hilla reads it.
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
