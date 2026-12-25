# Todoist Setup

Todoist is used for task and commitment tracking.

## Token

Create a personal API token in the Todoist web app:

1. Open Todoist in the browser.
2. Open Settings.
3. Open Integrations.
4. Open the Developer tab.
5. Copy the API token.

Add it to your local `.env` file:

```bash
TODOIST_API_TOKEN=your-token-here
```

Do not commit or paste the token into chats, issues, logs, or docs. `npm run doctor` says whether it is set, without showing it.

## Local Commands

`npm run --silent todoist -- help` says what every command takes and prints, and `add --help` or `help add` what one does. An unknown command or option is answered with what there is, and an option the command doesn't take is refused instead of left out: `tasks --project Work` used to give every task there is.

Read-only examples:

```bash
npm run todoist -- projects
npm run todoist -- tasks --filter today
npm run todoist -- tasks --filter 'overdue | today' --project Work
npm run todoist -- tasks --task-id TASK_ID
npm run todoist -- completed --since YYYY-MM-DD
```

`tasks`, also called `list`, prints `count`, how many tasks there are, and one line per task, the ones due first: what names, finds or changes it, and nothing for what it doesn't have. It stays under 30,000 characters, because a longer output is cut off before the agent has read it. To fit, it first cuts the descriptions short and then leaves out the tasks due last, and its `note` says so. `--project` and `--section` (names, or `--project-id` and `--section-id`) and `--label` narrow it down, together with a filter too, and `--task-id` gives one task with everything Todoist has of it. `scripts/lib/todoist-help.mjs` holds the commands and their options, `scripts/lib/todoist-list.mjs` the list.

`completed` lists what was completed from that day to today, or to `--until YYYY-MM-DD`, on your own days (`ASSISTANT_TIMEZONE`), for at most 12 weeks at a time. Todoist lists a repeating task there only when it is completed for good, not each time it is done.

Draft write examples:

```bash
npm run todoist -- add --content 'Buy Greek yogurt' --due tomorrow --label food --dry-run
npm run todoist -- close --task-id TASK_ID --dry-run
npm run todoist -- exact-update --task-id TASK_ID --action format-description --dry-run
npm run todoist -- exact-update --task-id TASK_ID --action append-detail --detail 'Keep this easy after golf' --dry-run
```

Live writes omit `--dry-run`. A clear user instruction can be enough for low-risk task creation or low-risk exact task updates:

```bash
npm run todoist -- add --content 'Buy oats' --due tomorrow
npm run todoist -- exact-update --task-id TASK_ID --action format-description
npm run todoist -- exact-update --task-id TASK_ID --action wording-description --replacement-description 'Same meaning, cleaner wording'
npm run todoist -- exact-update --task-id TASK_ID --action append-detail --detail 'User-provided detail'
npm run todoist -- exact-update --match-content 'Gym workout' --action complete
npm run todoist -- update --match-content 'Gym workout' --due friday
npm run todoist -- close --task-id TASK_ID
```

`exact-update` and `update` first resolve exactly one task by `--task-id` or by its title with `--match-content`. For a title they read every open task and compare the titles themselves: letter case, spacing, how accented letters are encoded, invisible formatting characters, and curly or straight quotes and dashes don't matter; letters, all other punctuation, Markdown and wording do. If no task or more than one has that title, or single entries in the list can't be read, nothing changes and the result is `clarification_needed`; if Todoist can't be reached at all, the command fails with that error. `matches` then lists the tasks to ask about, with their due dates: the ones that share the title, or the ones that only come close. `close`, `reopen` and `delete` take only an id; `exact-update --action complete` or `--action delete` takes a title too. A completed task is reopened by its id.

A title with an apostrophe, quotes, `$` or backticks goes through stdin, so the shell never sees it:

```bash
npm run todoist -- exact-update --match-content-stdin --action complete <<'TITLE'
Buy "eko" milk & Dad's $5 card
TITLE
```

## Creating A Task

`--content` plus optional `--due`, `--label`, `--priority`, `--project-id`, and `--section-id` is enough for a one-line task.

The canonical command for anything with a multiline description, an apostrophe, or quotes is `--task-json-stdin` with a quoted heredoc:

```bash
npm run todoist -- add --task-json-stdin --dry-run --text <<'JSON'
{
  "content": "Review AI research updates",
  "description": "Goal:\nFind 1-3 AI/LLM updates worth reading or testing.\n\nSources:\n- [Hugging Face Daily Papers](https://huggingface.co/papers)\n- [arXiv cs.CL](https://arxiv.org/list/cs.CL/recent)\n\nDone when:\n- One useful paper is identified.",
  "dueString": "tomorrow"
}
JSON
```

The task text never enters a shell argument, so nothing in it can break the quoting. The quoted `<<'JSON'` delimiter passes the body literally, so `$HOME`, `$(command)`, and backticks stay literal. `\n` in the JSON becomes a real line break before the payload reaches Todoist.

`--task-json '{...}'` is kept for backwards compatibility and is fine for simple text, but a single apostrophe such as `Call O'Connor` breaks the surrounding single-quoted argument, so prefer stdin for anything user-supplied. Never hand-escape multiline Markdown into a plain `--description` argument: the command refuses a literal `\n` there and tells you to use stdin.

Individual flags, `--task-json`, and `--task-json-stdin` all feed the same normalization and plan builder, and an explicit flag wins over the same field in the JSON. `--task-json` and `--task-json-stdin` cannot be combined. Invalid or empty stdin fails with a clear error and sends nothing.

`--dry-run` prints the exact payload without changing anything in Todoist. Add `--text` for a readable preview that shows the description line by line plus any `Adjusted:` and `Check:` notes. The dry-run payload is byte-for-byte what a real `add` sends.

Supported `--task-json` fields: `content`, `description`, `dueString`, `dueLang`, `priority`, `projectId`, `sectionId`, `parentId`, `labels`, `deadlineDate`. Common aliases such as `title`, `due`, `dueDate`, `due_string`, and `project_id` are accepted. Anything else is rejected instead of being forwarded to Todoist.

## Projects And Sections By Name

`--project 'Work'` and `--section 'Interviews'` resolve a name to an id before
anything is created, so the creation plan and the API layer still deal only in
ids. `--project-id` and `--section-id` keep working unchanged.

```bash
npm run todoist -- add --content 'Ask about pricing' --project 'Work' --section 'Interviews' --dry-run
```

Matching is exact apart from letter case and repeated whitespace. There is no
fuzzy matching and no model choice, because putting a task in the wrong project
is worse than asking which one was meant. Archived and deleted projects and
sections are never matched.

A name that matches nothing stops and asks. It is never quietly turned into the
Inbox, even though the Inbox is where an unspecified task goes. A name that
matches several things stops and lists them with the least information needed to
tell them apart.

A section is only ever taken from the project in hand. With a project named, the
sections read is scoped to it. Without one, a section name shared by several
projects is ambiguous and asked about; a same-named section in another project is
never silently chosen. That is not hypothetical: sections sharing a name across
projects are common in a real account.

Resolution happens before the duplicate check, so the check and the create both
see the real destination. This feature only reads: it never creates, renames,
moves, archives or deletes a project or section.

Passing a name and a raw id for the same destination is refused rather than
letting one quietly win: `--project` with `--project-id`, or `--section` with
`--section-id`. Scoping a named section with a raw project id is not a conflict,
so `--section 'Interviews' --project-id '...'` still works and scopes the
section read to that project.

Resolving a name needs Todoist access. A dry run without a configured token asks
rather than previewing the task, because a preview with the named destination
dropped would show a task going to the Inbox that the real create would never
make.

## Projects Others Share

The list of open tasks also holds the projects others share: what they have to do there, and what nobody has taken. Those aren't the user's to do, so `npm run todoist -- tasks` gives them a `notTheirs` that says why, and the weekly plan doesn't count them. In a shared project only a task that is assigned to the user is theirs; in the projects only they have, every task is (`scripts/lib/todoist-own.mjs`).

- Someone else's `Groceries` doesn't replace the plan's own grocery list, and someone else's `Gym` neither uses up a session nor keeps the plan off that day.
- A task the plan made stays the plan's when the user moves it to a shared project, until someone else is given it: then the plan neither changes nor removes it.
- When Todoist doesn't say whether a project is shared, or whose account it is, it isn't known whose the tasks are, and nothing is assumed. The plan then says what it says when it can't read the tasks at all, and checks again before it creates anything.
- Changing a task in a shared project still [needs a yes](../security/approval-model.md).

## Duplicate Detection

Every `add` reads the open tasks first and refuses to create a second copy of a
task that already exists. The read always happens before the create; a create is
only sent once the check passes.

What counts as a duplicate is deliberately narrow. The normalized title from the
creation plan must match an open task's title exactly, ignoring only letter case
and repeated whitespace. Punctuation, wording and Markdown all still have to
match, and there is no fuzzy distance, no embedding and no model judgement:
wrongly blocking a genuinely new task is worse than missing a vague duplicate.
Completed and deleted tasks are ignored.

A new task carries words such as `tomorrow`, while Todoist stores the day and a
short text of its own, such as `22 Dec`. So the plain forms of a due text are
read as a day on the user's clock and compared with the day and time of the
existing task (`scripts/lib/todoist-due.mjs`): today, tomorrow and the day
after, a weekday, a date, each with or without a time, in English, Swedish and
Finnish. What can be read two ways (`friday` on a Friday, `3/5`) or not at all
(`in 4 days`) is never guessed. It is only compared; Todoist gets the words.

| Request | Existing task with the same title | Result |
| --- | --- | --- |
| no due date | no due date | duplicate, nothing created |
| same due text, or the same day and time | any due date | duplicate, nothing created |
| has a due date | no due date | uncertain, nothing created |
| no due date | has a due date | uncertain, nothing created |
| another day or time | has a due date | uncertain, nothing created |
| a due text that can't be read here | has a due date | uncertain: the reason gives the day the task has |
| carries a deadline | any | uncertain, nothing created |

A recurring task never silently blocks a one-off request with the same title: a
recurring match is reported as uncertain unless the due text is identical, in
which case it is the same request and counts as a duplicate.

Uncertainty and failure both fail closed. An uncertain match returns a
clarification naming the existing tasks rather than guessing either way, and a
failed read reports that the check could not run. A read failure never becomes
"no duplicate found", and nothing is created in either case.

Duplicate handling never writes. It cannot update, complete, reopen, delete,
move or reschedule an existing task; the only possible outcomes are creating the
new task or creating nothing.

On a dry run the read-only check still runs when a token is configured, and
still never posts. Without a token the output says
`Duplicate check not performed in dry-run mode.` rather than implying a
duplicate was ruled out.

A finished task never blocks a new one. Completion is read from every field the
Todoist API family uses, so `checked`, `is_completed` and `completed_at` all
count. A read that is not a list of tasks is a failed check rather than an empty
one, and if individual entries in an otherwise valid list cannot be read, the
result is uncertain rather than "no duplicate", because the unreadable part
could have held the match.

When the result is uncertain, the message names the actual cause: another due
date, one that can't be read here, a due date on only one side, a recurring
existing task, or a deadline that cannot be compared. It never blames the due
date for something else.

### A Create That Was Cut Off

When Todoist doesn't answer, or answers with an error of its own, the task may
have been created all the same. The error says so, and that the same command
can be run once more: the check then finds the task, or it is created now. A
task that was added within the last half hour is said to be most likely an
earlier try of the same request, so the user isn't asked about a second one.

### Known limitation: the check is not atomic

The read and the create are two separate requests, so two creates issued
genuinely concurrently can both pass the check and both succeed. This is not
fixed in v1, deliberately: Todoist's REST API offers no idempotency key to build
on, and a local lock would introduce a stale-lock failure mode that blocks
legitimate task creation, which is worse than the duplicate it prevents. The
failure this guard is built for is sequential — the same request arriving twice,
or a retry after uncertainty — and Hilla processes Telegram messages one at a
time. If concurrent creation ever becomes real, the fix belongs at the point
where requests are dispatched, not here.

### Duplicate detection is not API idempotency

Each create sends a fresh `X-Request-Id`. Todoist's REST API does not document
that header as an idempotency key — the Sync API has per-command UUIDs instead —
and a freshly generated id could not deduplicate a retry even if it did. Request
ids are therefore not a duplicate defence, and duplicate detection is not a
substitute for transport-level retry safety. The title-and-due check above is
what prevents a second copy of a task, across separate requests as well as
retries.

## Task Formatting

One pipeline in `scripts/lib/todoist-create.mjs` builds every creation payload, using the shared primitives in `scripts/lib/todoist-format.mjs`. The exact-update formatting cleanup uses the same primitives, so `add` and `update` cannot drift apart.

Title (`content`):

- One short actionable line naming the task.
- Headings, leading bullets, and Markdown that only wraps the whole title are removed.
- Extra title lines are moved into the description rather than dropped.
- Whitespace is collapsed; wording is never rewritten.
- A URL in the title, a title repeating the due date, and a very long title produce a `Check:` warning, not a silent edit.

Description:

- CRLF becomes LF and leading/trailing blank lines are removed.
- A run of blank lines collapses to one blank line between sections.
- Malformed bullet and numbered-list spacing is normalized.
- Indentation is preserved. List items, list continuation text, nested list content, intentionally indented text, and indented code all keep their indentation. The one exception is the first line of a description when it is ordinary text, where leading whitespace cannot relate to anything above it and is treated as a quoting artifact.
- Trailing whitespace is removed outside fenced code blocks. Todoist renders real line breaks as line breaks, so a trailing double space is not a hard break there. Inside a fence, whitespace is untouched.
- Markdown links, bold, italic, headings, numbered lists, tables, indented code, and fenced code blocks are preserved exactly, including whitespace inside fences.
- A first description line that only repeats the title is dropped; a first line that adds information is kept. A list item is never dropped, even when its text matches the title, so the first step of a checklist survives.
- Backslashes are never rewritten, anywhere. A Windows path such as `C:\notes\log.txt`, a regex, or a `\n` inside a code block reaches Todoist exactly as written, whether it came from JSON, from stdin, or was read back from Todoist.
- A literal `\n` in a plain `--content` / `--description` / `--detail` / `--replacement-description` shell argument is ambiguous: it is either multiline text that lost its line breaks in quoting, or a backslash the user actually wrote. The command refuses the value and names the stdin interface rather than guessing, so Todoist never receives a literal `\n` meant as a line break and never loses a backslash meant literally. Pass such text as JSON on stdin.

A dry run distinguishes a description that is being set, one being explicitly cleared (`(empty)`), and one an update leaves alone (`(unchanged)`). Labels being cleared show as `(cleared)`. The preview never says a field changes unless that field is in the wire payload, and an explicit clear really does reach Todoist as `""`.

Title normalization removes heading markers, a leading bullet, and Markdown that wraps the whole title. A leading number is left alone, because `2024. Review the year` is text rather than list syntax.

Validation rejects empty content, a non-string title or description, an out-of-range priority, non-string labels, unsupported fields, a title longer than 500 characters, and a description longer than 16384 characters. A multiline title is rejected on `update`, where there is no fetched description to merge it into, and an update that would change no field at all is rejected too.

## Comments

One comment, on one exact task, from text the user supplied:

```bash
npm run todoist -- exact-update --task-id TASK_ID --action comment --detail 'waiting for Tobias'

npm run todoist -- exact-update --task-id TASK_ID --action comment --detail-stdin <<'TEXT'
Topics:
- pricing
- timing
TEXT
```

The comment action uses the same exact-target rules as every other
`exact-update` action: the task is resolved by `--task-id` or an exact title
(`--match-content`, or `--match-content-stdin`, which can't be combined with
`--detail-stdin`), and an ambiguous title returns `clarification_needed` without
writing anything. Missing comment text clarifies rather than writing an empty
comment. A comment in a project others share waits for the user's yes, as every
change there does; see the approval rule below.

`--detail-stdin` reads the text verbatim from stdin, so apostrophes, quotes,
backslashes and real line breaks all arrive exactly as written with no quoting
at all. A literal `\n` in a plain `--detail` argument is refused and points
here, the same rule task descriptions follow. The text is normalized only
structurally; wording is never rewritten.

Commenting cannot edit, complete, reopen, delete, move or reschedule a task.

The request shape sent is `POST /comments` with `task_id` and `content`. The
read side of that endpoint was verified against a live account; the write has
only been exercised against a mocked client, since posting a real comment would
have written to the owner's tasks.

## Updates That Change Nothing

An update is not sent when the task already matches the requested state. The
result is `no_change_needed` and the confirmation is
`No Todoist change was needed.` — never a claim that something was updated.

Equality is only claimed where it is reliable: title, description, priority,
project, section, parent, the label set regardless of order, and the due text
the user wrote. Every field in the payload has to be comparable and equal. One
field this cannot compare, such as a deadline, sends the update anyway, because
wrongly skipping a real change is worse than a redundant request. Natural
language is never resolved to decide equality, so asking for `tomorrow` on a
task stored as a date still counts as a change.

A field the existing task does not report at all is not comparable either. A
task carrying no `section_id` is not evidence that it sits in no section, and a
stored due with no due text of its own is not an empty due string, so both send
the update instead of being read as already-empty. The title is compared
exactly, because Todoist stores and shows it literally: a rename that only
changes case or spacing is a real change and is still sent.

Every change reads the task first, to compare and to see whose project it is in.
If either can't be read, the command fails and nothing is sent: a failed read is
not evidence that nothing changed, nor that the task is only the user's.

Each outcome stays distinguishable: `execute_then_confirm` for a real update,
`no_change_needed` for a skipped one, `clarify` when something is missing or
can't be done here, `approval_required` when the user has to be asked first,
`not_approved` when their reply was not a yes, and a raised error on failure.

## Approval Rule

Reading configured Todoist tasks and projects is allowed. Creating a task is allowed without a second approval only when the user explicitly asks, task content and due date/project are complete and unambiguous, the action is additive, and the task is easy to undo.

The assistant may also proceed without a second approval when the exact task is clear and the user explicitly asks to rename it, append a description or comment, replace a description, change due date, or add/remove labels. Replacing a description requires explicit wording such as "replace/update the description."

Reopening, deleting, moving between projects/sections, bulk editing, shared/project-wide changes, ambiguous task targets, sensitive content, inferred update content, and changes affecting other people require explicit Telegram approval. Screenshot/reference-derived exact task targets may proceed without extra approval for explicit low-risk formatting, wording, or detail updates. In that case, use the screenshot/reference only to identify the task, then fetch/read and reformat the actual Todoist content. Approval is still required for task creation when details are inferred from image/OCR or the target/date is uncertain.

For screenshot/reference-derived formatting cleanup, the safe pattern is:

1. Resolve exactly one personal Todoist task.
2. Fetch/read the actual Todoist task content.
3. Transform only the fetched content or explicit user-provided text.
4. Update the task and confirm briefly.

### What the command itself holds back

`delete`, `reopen`, any change or new task in a project others share, and any
change to a task assigned to someone else do nothing the first time. They return the question to put to the user, and the
command that carries the change out after their yes:

```bash
npm run --silent todoist -- delete --task-id TASK_ID
# {"mode": "approval_required", "text": "Delete this Todoist task for good? …", "proposal": "ok-…", "guidance": "…"}
npm run --silent todoist -- delete --task-id TASK_ID --approval-json-stdin <<'JSON'
{"replyText": "yes, delete it", "proposal": "ok-…"}
JSON
```

`replyText` is the user's exact reply. A change with content, such as a comment,
a new title or a new task, takes it in the same JSON (`detail`,
`replacementDescription`, or the `--task-json` fields), so it never has to be
typed into the shell; `guidance` has it filled in. The task is read again: if it
is no longer as it was shown, or the yes is more than 24 hours old, the command
asks again. A dry run returns the same question.

One change to one task of the user's own is not asked about. It costs one extra
read, of the project, to see that nobody shares it.

Todoist's update has no field for a project, section or parent, so
`update --project 'Work'` would confirm a move that never happened. It returns
`clarify` and changes nothing.

Todoist API docs: https://developer.todoist.com/api/v1/
