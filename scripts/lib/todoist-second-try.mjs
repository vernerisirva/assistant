/**
 * A second try at one message of the user's.
 *
 * When a model fails halfway through its answer, or the Gateway restarts, the message is tried again from the start, and the
 * new try is told nothing of what the first one did (open-questions.mjs). So before it changes anything in Todoist it hears
 * that here, and how to do what is still missing. A change that was made isn't made again, not even when it says so.
 */
const DID = { add: "added", update: "changed", comment: "commented on", close: "completed", reopen: "reopened", delete: "deleted" };
const BEGAN = { add: "begun to add", update: "begun to change", comment: "begun to comment on", close: "begun to complete", reopen: "begun to reopen", delete: "begun to delete" };

/** @param done what the first try did, as the log of questions has it (`doneBefore`) */
export async function answerToSecondTry(client, done) {
  const changes = await Promise.all(done.map(async ({ does, id, isSure }) => `${(isSure ? DID : BEGAN)[does]} ${await nameOf(client, id)}`));
  const isAllSure = done.every(({ isSure }) => isSure);
  return {
    dryRun: false,
    mode: "earlier_try",
    command: null,
    taskId: null,
    payload: null,
    confirmation: null,
    reason:
      `Nothing was changed now. This same message of the user's was being answered before, and that try broke off after it had ${changes.join("; ")}. ` +
      (isAllSure ? "That is done: don't do it again in any form, and tell the user it's done. " : "It isn't known whether what was only begun got through: look in Todoist first, don't do again what is done, and tell the user what is there. ") +
      "If something else they asked for is still missing, run the command for that with --still-missing.",
  };
}

async function nameOf(client, id) {
  if (id === null) return "a task";
  try {
    const { content, due, is_deleted: isDeleted, checked } = await client.getTask(id);
    const state = isDeleted ? "deleted" : checked ? "completed" : due ? `now due ${due.date}` : "";
    return `“${content}”${state ? ` (${state})` : ""}`;
  } catch {
    return `the task ${id}`;
  }
}
