# Independent Review Setup

`npm run review` asks a model that did not write the change to review it. It is
the quality gate that lets substantial work land without the owner reading every
diff.

## Key

Create a key at https://openrouter.ai/keys and add it to your local `.env`:

```bash
OPENROUTER_API_KEY=sk-or-your-key-here
```

Only this command uses the key. Hilla's start script keeps it from OpenClaw,
which would take it for the key of a search service and fetch a plugin for that.

Do not commit or paste the key into chats, issues, logs, or docs. Every failure
path, including a rejected request and a non-JSON body, is redacted, and
key-shaped text is stripped even when the key itself is unknown. The reviewer's
own text is redacted too, so a key it found in the diff is not echoed back.

All reviewer-supplied text is stripped of control characters before printing,
including the severity label, so a response cannot repaint the terminal to hide
its own verdict. Tabs and newlines are kept.

A change that holds a private value of this computer is not sent at all: a
credential from `.env` or the OpenClaw config, the Telegram id or the mail
address. The check covers the diff, every commit on the branch with its message,
and the objective and test summary, also in a dry run and also in a worktree,
which has no `.env` of its own. The error names the setting, never the value.
Anything else shaped like a credential, such as an old token or one invented for
a test, is masked before it is sent, and the result names the files so you can
make sure it is invented.

Without a key the command fails with setup instructions and a non-zero exit
code. It never falls back to a local model or to self-review, because a review
by the author is not an independent review and must not look like one.

## Commands

```bash
npm run review -- --dry-run                  # build the prompt, send nothing, spend nothing
npm run review -- --base main --head HEAD    # review this branch against main
npm run review -- --second                   # also ask the configured second model
npm run review -- --json                     # machine-readable result
npm run review -- --test-summary '386 passing, 0 failing'
npm run review -- --objective 'What this change is supposed to achieve'
```

Exit codes: `0` for PASS or PASS_WITH_NOTES, `1` for BLOCKERS, `2` for a failure
such as a missing key, a transport error, or unparseable reviewer output.

Start with `--dry-run`. It prints the models, the prompt size and the configured
caps without making a request, so no review ever spends money unexpectedly.

## Configuration

`config/review.json`:

| Field | Meaning |
| --- | --- |
| `primaryModel` | Reviewer model id on OpenRouter |
| `secondaryModel` | Optional second opinion, used only with `--second` |
| `temperature` | `0` for the most repeatable review |
| `maxCompletionTokens` | Hard cap on the answer, which bounds the largest cost |
| `maxDiffBytes` | Diff size cap; a longer diff is truncated and the reviewer is told |
| `maxCostUsd` | Advisory ceiling; a costlier review is reported, not hidden |

Prefer a reviewer from a different vendor than the model writing the code. The
default is `openai/gpt-5.6-luna-pro`, with `google/gemini-2.5-pro` as the second
opinion, so a Claude-written change is not reviewed by its own family.

Every live review reports the model actually used and the tokens and cost
OpenRouter charged, so spending is always visible.

## What the reviewer sees

The product objective, the diff, the changed-file list, the commit subjects, and
optionally deterministic test results. The objective and test summary come from
the caller and say so in the prompt. The reviewer is never given the
implementer's reasoning, self-review, or conclusions, so its judgement is its
own. The diff itself is presented as untrusted content under review.

## Verdicts

- `BLOCKERS` — at least one defect with a concrete failure case. Fix before merge.
- `PASS_WITH_NOTES` — no blocking defects; notes are worth reading.
- `PASS` — nothing found.

The harness fails closed in every ambiguous case:

- A reviewer claiming `PASS` while listing a blocking finding is recorded as
  `BLOCKERS`, and the adjustment is shown.
- A response with no verdict, a non-string verdict, an unknown verdict, or
  output that cannot be parsed is an error, never a pass.
- The response must be a single JSON object, optionally inside one fenced
  block, and nothing else. A verdict is never read out of surrounding prose,
  so a reviewer quoting an injected payload from the diff cannot supply one.
- A finding or note that does not match the schema is kept and escalated rather
  than dropped, so a described defect can never vanish into silence.
- A finding whose severity is missing or not recognized is treated as blocking,
  and the unrecognized label is printed. Only explicitly non-blocking words
  such as `note`, `minor` or `suggestion` become notes.

The diff under review is untrusted content. The reviewer is told so, and the
diff is fenced with a longer delimiter than any backtick run it contains, so a
diff cannot close its own fence and inject instructions.

If one reviewer of two fails, the review that already succeeded is still
reported rather than discarded, and the failure is printed alongside it. The run
then exits `2` rather than `0`, because the lost answer may have been the one
objecting. Once the cost ceiling is exceeded, remaining reviewers are skipped
instead of being paid for.

The product objective and any test summary are supplied by the caller and are
labelled as such in the prompt. Everything else the reviewer sees is the diff
and repository facts; it is never given the implementer's reasoning or
conclusions.
