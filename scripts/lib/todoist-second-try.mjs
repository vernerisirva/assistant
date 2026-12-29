/**
 * A second try at one message of the user's.
 *
 * When a model fails halfway through its answer, or the Gateway restarts, the message is tried again from the start, and the
 * new try is told nothing of what the first one did (open-questions.mjs). So before it changes anything in Todoist it hears
 * that here, and how to do what is still missing. A change that was made isn't made again, not even when it says so.
 */
import { hashOf } from "./shown-proposal.mjs";

const DID = { add: "added", update: "changed", comment: "commented on", close: "completed", reopen: "reopened", delete: "deleted" };

/** What makes two changes the same one: what is done, to which task, and with what. */
export const changeKey = ({ command, task, payload }) => hashOf({ change: command, task: task?.id ?? null, payload });

/** @param done what the first try did, as the log of questions has it (`doneBefore`) */
export async function answerToSecondTry(client, done) {
  const changes = await Promise.all(done.map(async ({ does, id }) => `${DID[does]} ${await nameOf(client, id)}`));
  return {
    dryRun: false,
    mode: "earlier_try",
    command: null,
    taskId: null,
    payload: null,
    confirmation: null,
    reason:
      `Nothing was changed now. This same message of the user's was being answered before, and that try broke off after it had ${changes.join("; ")}. ` +
      "That is done: don't do it again in any form, and tell the user it's done. If something else they asked for is still missing, run the command for that with --still-missing.",
  };
}

async function nameOf(client, id) {
  try {
    const { content, due, is_deleted: isDeleted } = await client.getTask(id);
    return `“${content}”${isDeleted ? "" : due ? ` (now due ${due.date})` : ""}`;
  } catch {
    return `the task ${id}`;
  }
}
