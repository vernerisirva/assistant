import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { approvalLanguagePolicy, isPlainYes } from "../scripts/lib/approval-language.mjs";
import { MINUTES_TO_ANSWER } from "../scripts/lib/command-check.mjs";
import { FOCUS_STATE_FIELDS } from "../scripts/lib/focus.mjs";
import { PLAYBOOK_DOMAINS } from "../scripts/lib/playbooks.mjs";

const policy = JSON.parse(readFileSync("config/approval-policy.json", "utf8"));

const actionsForDomain = (domain) =>
  policy.approvalRequired.find((entry) => entry.domain === domain)?.actions ?? [];

describe("approval policy", () => {
  it("keeps every side-effect domain behind Telegram approval", () => {
    const approvalDomains = policy.approvalRequired.map((entry) => entry.domain);

    assert.deepEqual(approvalDomains, [
      "email",
      "calendar",
      "shell",
      "browser",
      "todoist",
      "min-golf",
      "memory",
      "files",
      "sensitive-local-data",
      "purchases-and-finance",
      "contracts",
      "stocks",
    ]);
  });

  it("starts in confirm-before-action mode", () => {
    assert.equal(policy.initialTrustMode, "confirm-before-action");
    assert.equal(policy.approvalChannel, "telegram");
  });

  it("allows drafting Min Golf booking approvals without changing account state", () => {
    assert.ok(
      policy.allowedWithoutExtraApproval.includes("draft-min-golf-booking-approval-request"),
    );
  });

  it("documents only approval wording that the code reads that way", () => {
    for (const examples of [policy.approvalLanguage, approvalLanguagePolicy]) {
      assert.deepEqual(examples.acceptedExamples.filter((reply) => !isPlainYes(reply)), []);
      assert.deepEqual(examples.rejectedExamples.filter((reply) => isPlainYes(reply)), []);
    }
  });

  it("uses flexible but explicit approval language", () => {
    assert.equal(policy.approvalLanguage.mode, "flexible-explicit");
    assert.ok(policy.approvalLanguage.acceptedExamples.includes("approve"));
    assert.ok(policy.approvalLanguage.acceptedExamples.includes("that's ok"));
    assert.ok(policy.approvalLanguage.rejectedExamples.includes("maybe ok"));
  });

  it("allows explicit low-risk memory operations without extra approval", () => {
    assert.ok(policy.allowedWithoutExtraApproval.includes("read-local-memory"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("remember-explicit-low-risk-memory"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("forget-single-memory-by-request"));
  });

  it("allows explicit local feedback capture while keeping sensitive or external feedback blocked", () => {
    assert.ok(policy.allowedWithoutExtraApproval.includes("capture-explicit-local-feedback"));
    assert.deepEqual(policy.localFeedback.entryFields, ["timestamp", "type", "message", "source"]);
    assert.equal(policy.localFeedback.storage, "local-only");
    assert.ok(policy.localFeedback.blockedWhen.includes("sensitive-content"));
    assert.ok(policy.localFeedback.blockedWhen.includes("external-delivery"));
    assert.ok(policy.localFeedback.blockedWhen.includes("inferred-conversation-context"));
  });

  it("allows only a local, disposable focus record that the code actually writes", () => {
    assert.ok(policy.allowedWithoutExtraApproval.includes("manage-local-focus-session-state"));
    assert.equal(policy.focusSessions.storage, "local-disposable");
    assert.equal(policy.focusSessions.recommendationsAreAdvisory, true);
    // The policy and the helper describe the same record, field for field.
    assert.deepEqual(policy.focusSessions.recordFields, [...FOCUS_STATE_FIELDS]);
    for (const never of ["mood", "energy", "productivity-scores", "psychological-labels", "minute-by-minute-behavior"]) {
      assert.ok(policy.focusSessions.neverStored.includes(never), never);
    }
    for (const never of ["todoist-tasks", "calendar-events", "reminders", "messages", "scheduled-jobs", "memory"]) {
      assert.ok(policy.focusSessions.neverCreates.includes(never), never);
    }
    // A focus session is not a trusted routine and gains no standing authorization.
    assert.deepEqual(policy.trustedRoutines.map((routine) => routine.id), ["weekly-plan"]);
  });

  it("lets only listed commands run without a question once that is enforced, and asks nobody in a turn the user didn't start", () => {
    const { commands } = policy;
    const list = JSON.parse(readFileSync(commands.runWithoutAsking, "utf8"));
    assert.ok(list.helpers.names.includes("todoist"));
    assert.ok(commands.stage.startsWith(commands.runWithoutAsking) && list.stage.now);
    assert.match(commands.anythingElse, /^asks in the chat, .* once$/);
    assert.match(commands.inATurnTheUserDidNotStart, /^refused/);
    assert.equal(commands.minutesToAnswer, MINUTES_TO_ANSWER);
    assert.ok(actionsForDomain("shell").includes("run-state-changing-commands"));
    // Hilla is told the same in every turn.
    assert.match(
      readFileSync("agents/personal/SOUL.md", "utf8"),
      /\n## Which commands run\n[^]*can come back as "Not run" with a hint\.[^]*run it once more unchanged\. They see it in the chat with two buttons\. That is the question, so don't also ask in words, and keep waiting until it is answered\. After a no, or no answer, say that nothing was done and don't try another way\. In a scheduled run nobody can be asked: leave it out, and say so in your answer if something is missing/,
    );
  });

  it("keeps sensitive memories sensitive, and stores them only after a yes to what was shown", () => {
    const { memory } = policy;
    assert.equal(memory.sensitiveStaysSensitive, true);
    assert.equal(memory.sensitiveWriteRequires, "a-plain-yes-to-exactly-the-entry-shown");
    assert.equal(memory.makingOneOrdinaryRequires, "a-plain-yes-to-that-alone");
    assert.deepEqual(memory.neverStored, ["passwords-and-codes", "judgements-of-the-user"]);
    for (const action of ["remember-sensitive-preference", "unprotect-sensitive-memory"]) assert.ok(actionsForDomain("memory").includes(action), action);
  });

  it("keeps personal playbooks inside the existing memory store and its explicit rules", () => {
    const playbooks = policy.personalPlaybooks;
    assert.equal(playbooks.storage, "existing-memory-store");
    assert.equal(playbooks.writeRequires, "explicit-request-or-yes-in-the-users-own-words");
    assert.equal(playbooks.plainYesCountsFor, "exactly-the-proposal-the-user-was-shown");
    assert.deepEqual(playbooks.domains, [...PLAYBOOK_DOMAINS]);
    assert.deepEqual(playbooks.fields, ["name", "domain", "trigger", "steps", "cue"]);
    for (const never of ["personality-traits", "judgements", "feelings", "psychological-labels", "health-details", "debrief-conversations"]) {
      assert.ok(playbooks.neverStored.includes(never), never);
    }
    for (const never of ["todoist-tasks", "calendar-events", "reminders", "routines", "scheduled-jobs"]) {
      assert.ok(playbooks.neverCreates.includes(never), never);
    }
    // Saving one is an explicit low-risk memory write, not a new kind of action.
    assert.ok(policy.allowedWithoutExtraApproval.includes("remember-explicit-low-risk-memory"));
    assert.ok(!policy.allowedWithoutExtraApproval.some((action) => /playbook/i.test(action)));
    assert.ok(actionsForDomain("memory").includes("remember-sensitive-preference"));
  });

  it("allows read-only calendar snapshot planning without promoting calendar mutations", () => {
    assert.ok(policy.allowedWithoutExtraApproval.includes("analyze-read-only-calendar-snapshot"));
    assert.ok(actionsForDomain("calendar").includes("create-event"));
    assert.ok(actionsForDomain("calendar").includes("edit-event"));
    assert.ok(actionsForDomain("calendar").includes("delete-event"));
    assert.ok(actionsForDomain("calendar").includes("respond-to-invite"));
  });

  it("allows Calendar creation previews but keeps real Calendar writes approval-gated", () => {
    assert.ok(policy.allowedWithoutExtraApproval.includes("build-explicit-complete-calendar-creation-preview"));
    assert.equal(policy.calendarCreationPreview.runtimeBoundary, "preview-only-no-calendar-write-tool-configured");
    assert.equal(policy.calendarCreationPreview.defaultTimezone, "Europe/Stockholm");
    assert.equal(policy.calendarCreationPreview.defaultCalendar, "primary-personal-calendar");
    assert.ok(policy.calendarCreationPreview.allowedWhenCompleteAndExplicit.includes("one-personal-event"));
    assert.ok(policy.calendarCreationPreview.approvalStillRequiredWhen.includes("recurrence-or-multiple-events"));
    assert.ok(actionsForDomain("calendar").includes("create-event"));
  });

  it("allows explicit complete low-risk additive actions without a second approval", () => {
    assert.ok(policy.allowedWithoutExtraApproval.includes("create-explicit-complete-todoist-task"));
    assert.equal(policy.lowRiskAdditiveActions.requireExplicitUserInstruction, true);
    assert.equal(policy.lowRiskAdditiveActions.requireCompleteCriticalFields, true);
    assert.equal(policy.lowRiskAdditiveActions.requireAdditiveOnly, true);
  });

  it("allows explicit exact low-risk Todoist task updates without a second approval", () => {
    assert.ok(policy.allowedWithoutExtraApproval.includes("rename-explicit-todoist-task"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("update-explicit-todoist-task-description"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("clean-up-explicit-todoist-task-formatting"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("clean-up-explicit-todoist-task-wording"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("add-detail-to-explicit-todoist-task"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("complete-explicit-personal-todoist-task"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("append-explicit-todoist-task-comment"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("reschedule-explicit-todoist-task"));
    assert.ok(policy.allowedWithoutExtraApproval.includes("label-explicit-todoist-task"));
    assert.equal(policy.lowRiskTodoistTaskChanges.requireExactTaskTarget, true);
    assert.equal(policy.lowRiskTodoistTaskChanges.requireExplicitUserInstruction, true);
    assert.equal(policy.lowRiskTodoistTaskChanges.requireCompleteCriticalFields, true);
    assert.equal(policy.lowRiskTodoistTaskChanges.referenceDerivedExactTargetAllowedWhenLowRisk, true);
    assert.equal(
      policy.lowRiskTodoistTaskChanges.formattingOnlySourceOfTruth,
      "todoist-task-content-or-explicit-user-instruction",
    );
    assert.ok(policy.lowRiskTodoistTaskChanges.allowedWhenExactAndExplicit.includes("clean-up-formatting"));
    assert.ok(policy.lowRiskTodoistTaskChanges.allowedWhenExactAndExplicit.includes("clean-up-wording"));
    assert.ok(policy.lowRiskTodoistTaskChanges.allowedWhenExactAndExplicit.includes("add-detail"));
    assert.ok(policy.lowRiskTodoistTaskChanges.allowedWhenExactAndExplicit.includes("mark-complete"));
  });

  it("keeps inferred, ambiguous, destructive, and external-impact actions approval-gated", () => {
    assert.ok(policy.lowRiskAdditiveActions.approvalStillRequiredWhen.includes("critical-fields-inferred-from-image-or-ocr"));
    assert.ok(policy.lowRiskAdditiveActions.approvalStillRequiredWhen.includes("date-year-time-timezone-or-calendar-is-uncertain"));
    assert.ok(policy.lowRiskAdditiveActions.approvalStillRequiredWhen.includes("edits-deletes-moves-completes-or-sends"));
    assert.ok(policy.lowRiskAdditiveActions.approvalStillRequiredWhen.includes("invites-messages-books-pays-purchases-or-submits-forms"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("delete-reopen-or-move-task"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("bulk-edits"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("ambiguous-task-target"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("reference-derived-target-is-unclear"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("critical-update-content-inferred-from-image-or-ocr"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("replace-description-without-explicit-replace-instruction"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("shared-or-project-wide-change"));
    assert.ok(policy.lowRiskTodoistTaskChanges.approvalStillRequiredWhen.includes("sensitive-content"));
  });

  it("defines a narrow promotion process for future trusted routines", () => {
    assert.equal(policy.trustLadder[0].mode, "confirm-before-action");
    assert.equal(policy.trustLadder[1].mode, "trusted-routine");
    assert.equal(policy.trustLadder[2].mode, "permanent-approval-required");
  });

  it("keeps high-risk actions approval-gated", () => {
    assert.ok(actionsForDomain("calendar").includes("respond-to-invite"));
    assert.ok(actionsForDomain("todoist").includes("delete-task"));
    assert.ok(actionsForDomain("min-golf").includes("book-tee-time"));
    assert.ok(actionsForDomain("memory").includes("remember-sensitive-preference"));
    assert.ok(actionsForDomain("min-golf").includes("pay-greenfee"));
    assert.ok(actionsForDomain("min-golf").includes("check-in"));
    assert.ok(actionsForDomain("sensitive-local-data").includes("extract-secrets"));
    assert.ok(actionsForDomain("purchases-and-finance").includes("trade"));
  });

  it("requires complete approval prompt context", () => {
    assert.deepEqual(policy.approvalPromptRequiredFields, [
      "agent",
      "action",
      "target",
      "expectedEffect",
      "risk",
      "approvalOptions",
    ]);
  });

  it("logs decisions without what they were about", () => {
    assert.deepEqual(policy.approvalLog.fields, ["at", "action", "proposal", "decision", "reason", "outcome"]);
    assert.deepEqual(policy.approvalLog.neverIncludes, ["titles-names-or-values", "what-the-user-wrote", "credentials"]);
    assert.equal(policy.approvalLog.keptDays, 90);
    assert.equal(policy.auditLogFields, undefined);
  });
});
