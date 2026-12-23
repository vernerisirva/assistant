/**
 * Text and JSON over stdin: the shell-safe way in. What the user wrote, or text
 * from a task or a web page, is never part of a shell argument, so apostrophes,
 * quotes, `$HOME`, `$(...)` and backticks cannot break a command or be expanded.
 */

export async function readJsonFromStdin(stream, flag) {
  const raw = await readAll(stream, flag, "a JSON object");
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${flag} must be valid JSON: ${error.message}`);
  }
}

/** The text exactly as it was written, nothing quoted, escaped or parsed. The line break that ends a heredoc isn't part of it. */
export async function readTextFromStdin(stream, flag, what) {
  return (await readAll(stream, flag, "text", what)).replace(/\r?\n$/, "");
}

async function readAll(stream, flag, needed, what = needed) {
  if (!stream || stream.isTTY) {
    throw new Error(`${flag} needs ${needed} on stdin. Pipe it in, for example with a quoted heredoc.`);
  }
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) throw new Error(`${flag} received empty stdin. Provide ${what}.`);
  return raw;
}
