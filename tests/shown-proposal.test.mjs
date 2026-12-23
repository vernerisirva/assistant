import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PROPOSAL_VALID_HOURS, checkConsent, proposalId, proposalProblem } from "../scripts/lib/shown-proposal.mjs";

const NOW = new Date("2026-12-23T10:00:00.000Z");
const later = (hours) => new Date(NOW.getTime() + hours * 3_600_000);
const task = { id: "synthetic-1", content: "Synthetic task", due: "2026-12-24" };

describe("a shown proposal", () => {
  it("is the same for the same content, whatever the order of its keys", () => {
    const id = proposalId("todo.delete", task, NOW);
    assert.match(id, /^ok-[0-9a-z]+-[0-9a-f]{16}$/);
    assert.equal(proposalId("todo.delete", { due: "2026-12-24", content: "Synthetic task", id: "synthetic-1" }, NOW), id);
    assert.equal(proposalProblem(id, "todo.delete", task, later(1)), null);
  });

  it("answers nothing else: not another action, target, content, or state, and not another day", () => {
    const id = proposalId("todo.delete", task, NOW);
    assert.equal(proposalProblem(id, "todo.reopen", task, NOW), "changed");
    assert.equal(proposalProblem(id, "todo.delete", { ...task, id: "synthetic-2" }, NOW), "changed");
    assert.equal(proposalProblem(id, "todo.delete", { ...task, due: "2026-12-25" }, NOW), "changed");
    assert.equal(proposalProblem(id, "todo.delete", task, later(PROPOSAL_VALID_HOURS)), null);
    assert.equal(proposalProblem(id, "todo.delete", task, later(PROPOSAL_VALID_HOURS + 1)), "expired");
    assert.equal(proposalProblem(id, "todo.delete", task, later(-1)), "expired");
    for (const nothing of [undefined, null, "", "yes", "r1", `${id}0`]) assert.equal(proposalProblem(nothing, "todo.delete", task, NOW), "missing", String(nothing));
    // Moving the time inside the id does not make an old proposal new.
    assert.equal(proposalProblem(id.replace(/^ok-[^-]+/, `ok-${Math.floor(later(48).getTime() / 60_000).toString(36)}`), "todo.delete", task, later(48)), "changed");
  });

  it("needs a plain yes with the id of what was shown", () => {
    const check = (given) => checkConsent({ scope: "todo.delete", payload: task, now: NOW, ...given });
    const shown = check({});
    assert.equal(shown.status, "ask");
    assert.equal(shown.problem, undefined);
    for (const replyText of ["Yes", "ok", "ja", "Joo"]) assert.equal(check({ replyText, proposal: shown.proposal }).status, "approved", replyText);

    assert.deepEqual([check({ replyText: "Yes" }).status, check({ replyText: "Yes" }).problem], ["ask", "missing"]);
    assert.equal(check({ replyText: "Yes", proposal: proposalId("todo.delete", { ...task, id: "synthetic-2" }, NOW) }).problem, "changed");
    for (const replyText of ["No", "Nej", "Älä poista", "ok if you must", "Delete the other one", "yes?"]) {
      assert.equal(check({ replyText, proposal: shown.proposal }).status, "refused", replyText);
    }
    assert.equal(check({ replyText: "Delete that one", asked: true }).status, "approved");
    // Words that ask for it themselves need no proposal, but one that comes along has to be this one.
    assert.equal(check({ replyText: "Yes, delete it", asked: true, proposal: shown.proposal }).status, "approved");
    assert.equal(check({ replyText: "Yes, delete it", asked: true, proposal: proposalId("todo.delete", { ...task, id: "synthetic-2" }, NOW) }).problem, "changed");
    assert.equal(check({ asked: true }).status, "ask", "nothing was said, so nothing was asked for");
  });
});
