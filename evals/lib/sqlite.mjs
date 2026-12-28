/** Opens a database only for reading. Node.js says of its SQLite that it may change, which has no place in what is printed. */
export async function openDatabase(path) {
  const { emitWarning } = process;
  process.emitWarning = (warning, ...more) => (String(warning).startsWith("SQLite is an experimental") ? undefined : emitWarning.call(process, warning, ...more));
  try {
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(path, { readOnly: true });
  } finally {
    process.emitWarning = emitWarning;
  }
}
