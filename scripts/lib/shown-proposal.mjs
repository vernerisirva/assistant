/**
 * What a yes is a yes to.
 *
 * A reply such as "ok" says nothing about what it approves, so the helper that
 * showed a proposal gives it an id made from exactly what it would do (and,
 * where there is one, the state it found) and the minute it was shown. The
 * yes comes back with that id, and it counts only when the id still fits:
 * not for another action, another target or changed content, not after the
 * thing itself has changed, and not a day later. Nothing is stored, so what
 * is waiting for a yes, such as a sensitive memory, is written nowhere.
 *
 * The id shows what was proposed, not who said yes. It is no protection
 * against a program that wants to forge one.
 */
import { createHash } from "node:crypto";
import { isApprovalMessage } from "./approval-language.mjs";

const isApproval = (reply) => isApprovalMessage(reply, { hasPendingApproval: true });

/**
 * Whether the user agreed to this, and to nothing else.
 * @param payload all that is shown to the user and would be done, with the state it was found in
 * @param asked the user's own words ask for exactly this, so there is nothing to confirm; a proposal id that comes along
 *   still has to be this one's
 * @param isYes which replies are a yes, once they come back with the proposal's id
 * @returns `approved`; `refused` when a reply is neither; or `ask` with the id of the proposal to show, and with what
 *   was wrong with the yes that came: `missing`, `changed` or `expired`
 */
export function checkConsent({ scope, payload, replyText, proposal, asked = false, isYes = isApproval, now }) {
  const at = now ?? new Date();
  const ask = (problem) => ({ status: "ask", proposal: proposalId(scope, payload, at), ...(problem ? { problem } : {}) });
  if (String(replyText ?? "").trim() === "") return ask();
  if (!asked && !isYes(replyText)) return { status: "refused" };
  if (asked && !proposal) return { status: "approved" };
  const problem = proposalProblem(proposal, scope, payload, at);
  return problem ? ask(problem) : { status: "approved" };
}

/** Why a plain yes did nothing, for the assistant that passed it on; by `problem`. */
export const YES_PROBLEMS = Object.freeze({
  missing: "A plain yes counts only for a proposal the user was shown, and this came with no proposal id. ",
  changed: "The user said yes to something else: these details, or what they would change, differ from what they were shown. ",
  expired: "The user was shown this too long ago. ",
});

/** How long a shown proposal can be answered. */
export const PROPOSAL_VALID_HOURS = 24;
const ID = /^ok-([0-9a-z]{4,8})-([0-9a-f]{16})$/;

/** @param scope the action, such as "todoist.delete"; @param payload all that the user is shown and that would be done */
export function proposalId(scope, payload, now = new Date()) {
  return idAt(scope, payload, Math.floor(new Date(now).getTime() / 60_000));
}

/**
 * Why a yes with this id can't be used for this action now, or null when it can.
 * @returns `null`, `"missing"`, `"expired"` or `"changed"`
 */
export function proposalProblem(id, scope, payload, now = new Date()) {
  const parts = ID.exec(String(id ?? "").trim());
  if (!parts) return "missing";
  const shownAt = parseInt(parts[1], 36);
  if (idAt(scope, payload, shownAt) !== parts[0]) return "changed";
  const age = Math.floor(new Date(now).getTime() / 60_000) - shownAt;
  return age >= 0 && age <= PROPOSAL_VALID_HOURS * 60 ? null : "expired";
}

function idAt(scope, payload, minute) {
  const hash = createHash("sha256").update(canonicalJson({ scope, payload, minute })).digest("hex");
  return `ok-${minute.toString(36)}-${hash.slice(0, 16)}`;
}

/** The same JSON for the same content, whatever the order of its keys. */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value ?? null);
  const fields = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${fields.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}
