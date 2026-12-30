/** Opens a database. Node.js says with each use that its SQLite is experimental, which reads like a problem of this project's. */
export function openDatabase(path, options = {}) {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    return new DatabaseSync(path, options);
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** Whether a database has a table, which tells OpenClaw's versions apart. */
export const hasTable = (database, name) => database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
