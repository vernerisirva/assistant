/** Talks to the running supervisor over its socket, which the twin can't see. */
import { request } from "node:http";

/** @returns what the call gives back. @throws its error, or `code: "NOT_RUNNING"` when nothing runs */
export function control(p, call, ...args) {
  return new Promise((resolve, reject) => {
    // A connection of its own each time: one that is kept open is dead after a command that blocks this process for long.
    const asked = request({ socketPath: p.control, path: "/", method: "POST", agent: false, headers: { "content-type": "application/json" } }, async (response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      const { result, error } = JSON.parse(text);
      if (error) reject(new Error(error));
      else resolve(result);
    });
    asked.on("error", (error) => reject(["ENOENT", "ECONNREFUSED"].includes(error.code) ? Object.assign(new Error("The evaluation isn't running. Start it with: npm run eval -- up"), { code: "NOT_RUNNING" }) : error));
    asked.end(JSON.stringify({ call, args }));
  });
}
