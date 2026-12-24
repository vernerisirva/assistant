/**
 * What a yes is a yes to.
 *
 * A reply such as "ok" says nothing about what it approves, so the helper that
 * showed a proposal gives it an id made from exactly what it would do (and,
 * where there is one, the state it found) and the minute it was shown. The
 * yes comes back with that id, and it counts only when the id still fits:
 * not for another action, another target or changed content, not after the
 * thing itself has changed, and not a day later. It doesn't count either for
 * a question the user hasn't seen or has said no to, or when they were asked
 * something else after it (open-questions.mjs). What is waiting for a yes, such as a sensitive memory,
 * is written nowhere.
 *
 * The id shows what was proposed, not who said yes. It is no protection
 * against a program that wants to forge one.
 */
import { createHash } from "node:crypto";
import { YES_TO, isPlainNo, readYes } from "./approval-language.mjs";
import { NO_LOG } from "./open-questions.mjs";

/**
 * Whether the user agreed to this, and to nothing else.
 * @param payload all that is shown to the user and would be done, with the state it was found in
 * @param asked the user's own words ask for exactly this, so there is nothing to confirm; a proposal id that comes along
 *   still has to be this one's
 * @param does what it asks to do, in one word: a key of `YES_TO`, or a word of its own
 * @param own what is a yes to this question besides "yes"
 * @param questions what else the user was asked (open-questions.mjs), and where the decision is noted (approval-log.mjs)
 * @returns `approved`; `refused` when a reply is neither, `isNo` when it is a plain no; or `ask` with the id of the
 *   proposal to show, and with what was wrong with the yes that came, see `YES_PROBLEMS`
 */
export function checkConsent({ scope, payload, replyText, proposal, asked = false, does, own = YES_TO[does], now, questions = NO_LOG }) {
  const at = now ?? new Date();
  // What came as an id may be anything, and only an id is ever noted.
  const question = { key: hashOf({ scope, payload }), does, now: at, action: scope, proposal: ID.exec(String(proposal ?? "").trim())?.[0] ?? null };
  const ask = (problem) => {
    questions.asked(question);
    return { status: "ask", proposal: proposalId(scope, payload, at), ...(problem ? { problem } : {}) };
  };
  if (String(replyText ?? "").trim() === "") return ask();
  const yes = readYes(replyText, own);
  if (!asked && !yes) {
    const isNo = isPlainNo(replyText);
    if (isNo) questions.refused(question);
    return { status: "refused", isNo };
  }
  if (asked && !proposal) {
    questions.requested?.(question);
    return { status: "approved" };
  }
  const problem = proposalProblem(proposal, scope, payload, at) ?? (asked ? null : questions.problemWith({ ...question, askedAt: shownAt(proposal), yes }));
  if (problem) {
    questions.uncounted?.(question, problem);
    return ask(problem);
  }
  questions.agreed(question);
  return { status: "approved" };
}

/**
 * `checkConsent` for a command that takes the answer in its JSON, as `approval: { digest, replyText }`, where the digest
 * is the id of the proposal.
 * @returns `{ digest }` when there is a preview to show, `{ refusal }` when the answer doesn't count, else nothing in it
 */
export function checkApproval({ approval, ...change }) {
  const { status, proposal, problem, isNo } = checkConsent({ ...change, replyText: approval?.replyText, proposal: approval?.digest });
  if (status === "approved") return {};
  if (!approval) return { digest: proposal };
  if (!problem) {
    return {
      refusal: {
        ok: false,
        status: "not_approved",
        message: isNo
          ? "The user said no, so nothing was saved. Leave it at that."
          : "The reply is not a plain yes, so nothing was saved. Ask the user to confirm the shown details, or make the change they asked for and show a new preview.",
      },
    };
  }
  return {
    refusal: {
      ok: false,
      status: ["missing", "changed"].includes(problem) ? "changed_since_preview" : "ask_again",
      message: `${YES_PROBLEMS[problem]}Nothing was saved. Run the command again without approval and show the new preview.`,
    },
  };
}

/** Why a plain yes did nothing, for the assistant that passed it on; by `problem`. */
export const YES_PROBLEMS = Object.freeze({
  missing: "A plain yes counts only for a proposal the user was shown, and this came with no proposal id. ",
  changed: "The user said yes to something else: these details, or what they would change, differ from what they were shown. ",
  expired: "The user was shown this too long ago. ",
  unseen: "The user hasn't seen this question yet, so nothing they wrote can be the answer to it. ",
  refused: "The user has said no to this. ",
  other: "The user was asked something else after this, so their yes is for that. ",
  which: "The reply is for more than one question, and it isn't clear that this is one of them. ",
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
  const minute = parseInt(parts[1], 36);
  if (idAt(scope, payload, minute) !== parts[0]) return "changed";
  const age = Math.floor(new Date(now).getTime() / 60_000) - minute;
  return age >= 0 && age <= PROPOSAL_VALID_HOURS * 60 ? null : "expired";
}

/** The minute a valid id was made in, as milliseconds. */
const shownAt = (id) => parseInt(ID.exec(String(id).trim())[1], 36) * 60_000;
const idAt = (scope, payload, minute) => `ok-${minute.toString(36)}-${hashOf({ scope, payload, minute })}`;
const hashOf = (value) => createHash("sha256").update(canonicalJson(value)).digest("hex").slice(0, 16);

/** The same JSON for the same content, whatever the order of its keys. */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value ?? null);
  const fields = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${fields.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}
