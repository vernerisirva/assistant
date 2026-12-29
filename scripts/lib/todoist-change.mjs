/**
 * Changes to Todoist tasks, and which of them wait for the user's yes.
 *
 * One change to one task of the user's own goes straight through when they ask
 * for it. The approval policy (`lowRiskTodoistTaskChanges` in
 * config/approval-policy.json) keeps a yes for the rest, and this is where that
 * holds, whatever a prompt says: deleting or reopening a task, and anything in
 * a project others share. The user is shown what would happen, and only a plain
 * yes to exactly that, while the task is still as it was shown, carries it out.
 */
import { randomUUID } from "node:crypto";
import { NO_LOG } from "./open-questions.mjs";
import { checkConsent, hashOf } from "./shown-proposal.mjs";

export const ALWAYS_ASK = new Set(["delete", "reopen"]);

const QUESTIONS = {
  delete: "Delete this Todoist task for good?",
  reopen: "Reopen this completed Todoist task?",
  close: "Mark this Todoist task that others share as done?",
  update: "Change this Todoist task that others share?",
  comment: "Add this comment to a Todoist task that others share?",
  add: "Add this Todoist task to a project others share?",
};

/** What each question is about, for a yes that says so (`YES_TO`). */
const DOES = { delete: "remove", reopen: "reopen", close: "complete", update: "change", comment: "create", add: "create" };

/** What a yes to each question may say besides "yes". "…" is "it", or the name of what the question is about. */
const OWN_WORDS = {
  delete: "delete|remove|ta bort|radera|poista|poista pois|pois vaan|sen voi poistaa|im sure|jag är säker|olen varma|oon varma|delete …|delete … for good|remove …|get rid of …|bin …|ta bort …|ta bort … för gott|radera …|släng …|bort med …|poista …|poista … pois|poista … kokonaan|poista … vaan",
  reopen: "reopen|återöppna|öppna igen|avaa|avaa uudelleen|avaa uudestaan|reopen …|open … again|bring … back|återöppna …|öppna …|öppna … igen|avaa …|avaa … uudelleen|avaa … uudestaan|palauta …",
  close: "mark as done|bocka av|klarmarkera|markera som klar|kuittaa|kuittaa pois|merkitse tehdyksi|merkitse valmiiksi|merkkaa tehdyksi|complete …|tick … off|check … off|mark … done|mark … as done|mark … complete|bocka av …|klarmarkera …|markera … klar|markera … som klar|markera … som gjord|kuittaa …|kuittaa … tehdyksi|merkitse … tehdyksi|merkitse … valmiiksi|merkkaa … tehdyksi|ruksaa …",
  update: "change it|change the task|ändra den|ändra det|ändra uppgiften|muuta se|update …|uppdatera …|päivitä …",
  comment: "add|post|lägg till|lisää|add …|post …|lägg till …|skriv …|lisää …|kirjoita …",
  add: "add|lägg till|lisää|add …|create …|lägg till …|skapa …|lisää …|luo …",
};
const IT = ["it", "that", "that one", "this", "this one", "den", "det", "den där", "se"];

function ownWords({ command, task, payload }) {
  const names = command === "comment" ? ["the comment", "kommentaren", "kommentti", "se kommentti", payload.content] : ["the task", "uppgiften", "tehtävä", task?.content ?? payload.content];
  return OWN_WORDS[command].split("|").flatMap((phrase) => (phrase.includes("…") ? [...IT, ...names].map((name) => phrase.replace("…", () => name)) : [phrase]));
}

const UNNEEDED = {
  delete: (task) => (task.is_deleted === true ? "That task was already deleted." : null),
  reopen: (task) => (task.checked === false ? "That task is already open." : null),
  close: (task) => (task.checked === true ? "That task was already complete." : null),
};

/** Todoist refused it. After anything else, a lost answer or an error of its own, what was sent may have got through. */
const REFUSED = /^Todoist API request failed: 4(?!08)\d\d\b/;
const MAY_BE_THERE = " The task may have been created all the same. Run the same command once more: a task that got through is found, never made twice.";

const WRITES = {
  async add(client, { payload }) {
    try {
      return await client.addTask(payload, { requestId: randomUUID() });
    } catch (error) {
      if (!REFUSED.test(error.message)) error.message += MAY_BE_THERE;
      throw error;
    }
  },
  update: (client, { task, payload }) => client.updateTask(task.id, payload, { requestId: randomUUID() }),
  comment: (client, { task, payload }) => client.addComment({ taskId: task.id, content: payload.content }, { requestId: randomUUID() }),
  close: (client, { task }) => client.closeTask(task.id),
  reopen: (client, { task }) => client.reopenTask(task.id),
  delete: (client, { task }) => client.deleteTask(task.id),
};

/**
 * Carries out one change, or says what the user has to be asked first.
 * @param change `command` (add, update, comment, close, reopen or delete), the wire `payload`, and except for add the
 *   `task` as Todoist has it now
 * @param reply `replyText` and `proposal`, when the user has answered
 * @param questions what else the user was asked, and what an earlier try at their message has done (open-questions.mjs)
 * @returns by `status`: `done` with Todoist's `response`; `allowed` instead, on a dry run; `unneeded` with the `reason`;
 *   `ask` with the `text` to show, its `proposal` id and what was wrong with a yes that came (`problem`); `refused`; or
 *   `done_before` when an earlier try at the same message has made this very change
 */
export async function changeTodoistTask(client, change, { reply = {}, dryRun = false, now, questions = NO_LOG } = {}) {
  const { command, task, payload } = change;
  const reason = UNNEEDED[command]?.(task);
  if (reason) return { status: "unneeded", reason };

  const projects = await projectsOf(client, change);
  const project = projects.find((entry) => !isOwn(entry)) ?? projects[0];
  if (ALWAYS_ASK.has(command) || (project && !isOwn(project)) || isForSomeoneElse(task)) {
    const along = await changedAlong(client, change);
    const consent = checkConsent({
      scope: `todoist.${command}`,
      payload: { payload, task: stateOf(task), project: [project.id, project.name, project.is_shared], along: along.map(({ id, content }) => [id, content]) },
      replyText: reply.replyText,
      proposal: reply.proposal,
      does: DOES[command],
      own: ownWords(change),
      now,
      questions: dryRun ? undefined : questions,
    });
    if (consent.status !== "approved") return { ...consent, text: describe(change, project, along) };
  }
  if (dryRun) return { status: "allowed" };

  // Noted before it is sent: should the answer never come, a second try knows that it may be there.
  const act = { key: hashOf({ command, task: task?.id ?? null, payload }), does: command, id: task?.id ?? null, now };
  if (!questions.begins(act)) return { status: "done_before" };
  try {
    const response = await WRITES[command](client, change);
    questions.did({ ...act, id: act.id ?? response?.id ?? null });
    return { status: "done", response };
  } catch (error) {
    if (REFUSED.test(error.message)) questions.didnt(act);
    throw error;
  }
}

/** Only a clear "not shared" makes it the user's own; in a team's project everyone in the team can be affected. */
const isOwn = (project) => project.is_shared === false && !project.workspace_id;

/** Someone else can still have it to do after a project stops being shared. */
const isForSomeoneElse = (task) => Boolean(task?.responsible_uid) && task.responsible_uid !== task.user_id;

/** Where the task is, or every place given for a new one. No place is the Inbox, which can't be shared. */
async function projectsOf(client, { command, task, payload }) {
  const places = command !== "add" ? [task] : [
    payload.project_id && payload,
    payload.section_id && (await client.getSection(payload.section_id)),
    payload.parent_id && (await client.getTask(payload.parent_id)),
  ].filter(Boolean);
  return Promise.all([...new Set(places.map((place) => place.project_id))].map((id) => client.getProject(id)));
}

/**
 * The tasks Todoist changes along with this one: every open one below a task that is deleted or completed (one that
 * repeats only moves to its next day), and every completed one above a task that is reopened.
 */
async function changedAlong(client, { command, task }) {
  if (command === "reopen") {
    const above = [];
    for (let id = task.parent_id; id && !above.some((entry) => entry.id === id); id = above.at(-1).parent_id) above.push(await client.getTask(id));
    return above.filter(({ checked }) => checked);
  }
  if (command !== "delete" && (command !== "close" || task.due?.is_recurring)) return [];
  const tasks = await client.getTasks({ projectId: task.project_id });
  if (!Array.isArray(tasks)) throw new Error("Todoist returned an unreadable task list, so nothing was changed.");
  const family = [task];
  for (const parent of family) family.push(...tasks.filter((entry) => entry.parent_id === parent.id && !family.some(({ id }) => id === entry.id)));
  return family.slice(1);
}

/** What makes it the task the user was shown. The number of comments is part of it, so one yes adds one comment. */
function stateOf(task) {
  if (!task) return null;
  const { id, content, description, project_id, section_id, parent_id, labels, priority, due, deadline, responsible_uid, checked, note_count } = task;
  return { id, content, description, project_id, section_id, parent_id, labels, priority, due, deadline, responsible_uid, checked, note_count };
}

const MAX_NAMED = 5;
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const ALONG = {
  delete: (count) => `Its ${plural(count, "open subtask is", "open subtasks are")} deleted with it`,
  close: (count) => `Its ${plural(count, "open subtask is", "open subtasks are")} completed with it`,
  reopen: (count) => `${plural(count, "completed task above it is", "completed tasks above it are")} reopened with it`,
};
const FIELDS = [["content", "title"], ["description", "description"], ["due_string", "due date"], ["deadline_date", "deadline"], ["priority", "priority (4 is the most urgent)"], ["labels", "labels"]];

function describe({ command, task, payload }, project, along) {
  const share = project.is_shared === true ? "share" : "may share";
  const lines = [
    QUESTIONS[command].replace("others share", `others ${share}`),
    `"${task?.content ?? payload.content}"`,
    `Project: ${project.name}.${task?.due ? ` Due: ${task.due.string ?? task.due.date}.` : ""}`,
  ];
  if (command === "comment") lines.push(`Comment: ${payload.content}`);
  if (command === "update" || command === "add") {
    for (const [field, name] of FIELDS) {
      if (payload[field] === undefined || (command === "add" && field === "content")) continue;
      const value = String(payload[field]) === "" ? "(none)" : Array.isArray(payload[field]) ? payload[field].join(", ") : payload[field];
      lines.push(command === "add" ? `${name[0].toUpperCase()}${name.slice(1)}: ${value}` : `New ${name}: ${value}`);
    }
  }
  if (along.length > 0) {
    const named = along.slice(0, MAX_NAMED).map(({ content }) => `"${content}"`).join(", ");
    const more = along.length - MAX_NAMED;
    lines.push(`${ALONG[command](along.length)}: ${named}${more > 0 ? ` and ${more} more` : ""}.`);
  }
  if (command === "delete" && task.due?.is_recurring) lines.push("It repeats, and none of its later days are kept.");
  if (ALWAYS_ASK.has(command) && !isOwn(project)) lines.push(`Others ${share} this project, so it is ${command === "delete" ? "deleted" : "reopened"} for them too.`);
  return lines.join("\n");
}
