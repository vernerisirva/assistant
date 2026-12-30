# Daily Operation Runbook

Run diagnostics:

```bash
npm run doctor
```

Check assistant runtime and Telegram automation status:

```bash
npm run assistant:status
npm run --silent assistant:status -- --json
```

Use this before changing schedules or restarting the gateway. The command is read-only and redacts local secrets.

It reads the gateway log the running service actually writes: the installed LaunchAgent's `StandardOutPath`, then OpenClaw's default `~/Library/Logs/openclaw/gateway.log`, then the legacy `.openclaw/state/logs/gateway.log`. It prints which file it used. The gateway counts as up from the last line that says it started (`[gateway] ready`, or `http server listening`) until a later shutdown line, however long ago that start was, because hot config reloads do not log a new start.

Render config after changing `.env` or `config/agents.json`:

```bash
npm run render:config
```

`config/schedules.json`, `config/approval-policy.json`, and `config/food-planning.json` are repository defaults for prompts, docs, and tests. Routines are available as helper commands through `npm run routine`, and scheduled Telegram check-ins can be installed with `npm run routines:install`.

Start the local OpenClaw gateway:

```bash
npm run start:openclaw
```

Planned/default routines to verify after OpenClaw automation is configured:

- Morning brief at 08:00, installed disabled by default.
- Midday check-in at 12:30, installed disabled by default: Todoist already holds the planned day.
- Workout window at 17:30 (the middle of 16:00–19:00), installed disabled by default for the same reason.
- Evening review at 21:00, installed disabled by default.
- Weekly review on Sunday at 19:00: a decision check that sends nothing unless something needs the user (see `docs/setup/routines.md`).

Starting the gateway alone does not prove these routines are running automatically in the first skeleton.

When the assistant proposes a side effect, approve it only if the action, target, expected effect, and risk are clear. Natural approvals such as `approve`, `ok`, `that's ok`, `yes do it`, or `go ahead` are enough after a clear approval prompt.

Low-risk additive actions do not need a second approval when the user explicitly asks and all critical fields are complete and unambiguous. Examples: build a Calendar creation preview from typed details, create a Todoist task from clear text, or remember a low-risk preference explicitly requested by the user. Calendar creation v1 is preview-only and never creates an event.

Low-risk Todoist updates also do not need a second approval when one exact personal task is clear and the user explicitly asks for formatting cleanup, wording cleanup, adding detail, rename, append or replace a description/comment, change due date, add/remove labels, or marking that one task complete. A screenshot/reference-derived exact Todoist target is allowed for those low-risk updates. For formatting-only cleanup, use the screenshot/reference only to identify the task, fetch or read the actual Todoist task content, and reformat that fetched content without adding substantive content. Ask for clarification when the target is ambiguous. Ask for approval when non-Todoist details are inferred from image/OCR, Todoist update content is inferred rather than fetched or explicitly provided, dates or targets are uncertain, another person is affected, or the action deletes, reopens, moves, bulk edits, changes shared/project-wide tasks, sends, invites, books, pays, purchases, submits forms, or touches sensitive memory.

## Calendar Planning

Calendar planning v1 analyzes an explicit, normalized read-only event snapshot from the existing OpenClaw/Telegram Calendar context. It does not implement a Calendar API client or fetch events itself.

```bash
npm run calendar:plan -- today --events-json path/to/events.json
npm run calendar:plan -- week --events-json path/to/events.json --date 2026-07-09
```

`--events-json /dev/stdin` takes the events from a pipe. The `calendar-planning` skill reads them with `gog` and hands them over that way.

Each event needs `title`, `start`, and `end` ISO timestamps; `location`, `calendar`, and `busy` are optional. The output summarizes calendar pressure, free blocks, meeting clusters, back-to-back risks, and focus/workout/admin windows. It is strictly read-only: no create, edit, delete, invite, RSVP, email, booking, or Calendar mutation is implemented. A possible focus block is only a proposal, for example: `Proposed change: block 14:00-15:00 for focused work. I can't add it to your calendar, so that is up to you.`

## Calendar Creation Preview

Validate a single proposed personal event without contacting Google Calendar:

```bash
npm run calendar:create -- --title 'Gym' --date 2026-07-09 --start 17:30 --duration 60 --dry-run
```

The helper defaults the timezone to `Europe/Stockholm` and the calendar to the primary personal Calendar when neither is supplied. It returns one of: a policy-allowed preview / ready for a future safe create tool, clarification needed, or approval required. It never creates an event, even for a policy-allowed preview. Do not present its output as a completed Calendar change.

For a policy-allowed preview, use exactly one event with a clear title, date, start, and duration or end; no guests, recurrence, sensitive content, external impact, or existing event mutation. Ask for clarification for missing/ambiguous details, unclear timezone, possible duplicate, or unclear guests. Approval is required for guests/invitations, edit/delete/move, recurrence, multiple events, non-primary/shared Calendars, sensitive/other-person impact, uncertain screenshot/OCR-derived substantive content, booking/payment, or browser activity.

## Local Feedback

Capture explicit local feedback without sending it anywhere:

```bash
npm run feedback -- add --type useful --message 'That was useful'
npm run feedback -- add --type annoying --message 'That was annoying'
npm run feedback -- add --type improvement --message 'Morning brief was too long'
npm run feedback -- list
```

Feedback entries are append-only local runtime state at `.openclaw/state/feedback/feedback.jsonl`, which is ignored by Git. Each entry stores only timestamp, type, message, and source. Do not attach conversation context or the preceding assistant response. Sensitive feedback is not stored; ask the user to rephrase without private health, financial, or authentication details. Do not send feedback externally without explicit Telegram approval.

## Inbox Action Loop Checks

When the bot gives an unexpected approval prompt or acts too cautiously, check the intended handling path:

- `execute_then_confirm`: explicit low-risk action with complete details.
- `approval_required`: clear action that is risky, destructive, inferred, image/OCR-derived, or externally impactful.
- `clarify`: action-like message with missing critical details.
- `answer_only`: read-only question, status request, advice, or planning.

The classifier is deterministic and side-effect free; execution remains controlled by the relevant tool and approval policy.

Preview how Hilla would classify a Telegram message without taking action:

```bash
npm run inbox:debug -- "Can you book golf tomorrow morning?"
npm run inbox:debug -- --json 'Send email to Anna saying I will be late'
npm run inbox:debug -- --source screenshot --exact-task-target --complete-details 'Clean up the formatting of this Todoist task'
npm run inbox:debug -- --complete-details --target-calendar-clear 'Create calendar event Gym on 2026-07-09 at 17:30 for 60 minutes'
npm run inbox:debug -- "I just made a double bogey"
```

A coaching message shows its mode, context and question budget in a `Coaching:` block. Coaching is conversation only; a message that also asks for a task, event, reminder, email or booking keeps its normal action classification.

A next-action or focus message shows a `Focus:` block with its kind, the time it states, and whether it writes the focus record. Pass `--focus-active` to see how an in-session message such as `I'm stuck` is handled while a session is running:

```bash
npm run inbox:debug -- "I have 45 minutes, what should I do?"
npm run inbox:debug -- --focus-active 'I found another bug'
```

## Focus Sessions

A focus session is conversation state, not automation: nothing is scheduled and no reminder is sent. The record lives at `.openclaw/state/focus/session.json`, holds only the block's task facts, and is deleted when the session ends.

```bash
npm run --silent focus -- guide    # the focus and next-action guide the agent follows, with the current status
npm run --silent focus -- status   # read-only: running, overtime, or stale
npm run --silent focus -- end      # clear the record
```

A session counts as overtime for two hours after its planned end and as stale after that. A stale session is ignored until it is ended or replaced.

## Pending Actions

See what Hilla is waiting on from you. The command is read-only:

```bash
npm run --silent pending -- --text   # what the agent replies with
npm run --silent pending             # the same as JSON: items, notes, checked and unavailable sources
npm run --silent pending -- --answered --text   # what you agreed to and declined in the last 90 days
```

It covers a weekly plan awaiting review, a change to an applied plan that waits for approval, whatever needs you in the list of open decisions below, and a running focus session. An unreadable source shows up under `unavailable`, not as an empty list.

### Open Decisions

What you have to choose or wait for, kept until it is settled:

```bash
npm run --silent decisions -- list      # what is open (--week, --waiting, --all)
npm run --silent decisions -- status    # counts and permissions, without what they are about
```

The list also has what is kept elsewhere: contracts within two months of a deadline, the weekly plan, an offer to the holders of a followed stock, something you approved in Todoist that failed, clashes in the calendar, and what the weekly review asked you. What can't be read now is named. How it works: [`docs/setup/decisions.md`](../setup/decisions.md).

Every morning at 08:40 the job `Assistant decisions: daily check` looks, by fixed rules, whether there is a reason to bring one of them up. One that lacks advice is prepared first by a turn of the assistant, at most one a day. You haven't allowed such messages, so it sends nothing and only notes what it would have said:

```bash
npm run --silent decisions -- check-log        # what it would have said in the last five weeks, and what it held back
npm run --silent decisions -- check-selftest   # the whole way, turn and all, on an invented decision
```

## Capabilities

See what Hilla tells the user it can do. The list comes from the registry in `scripts/lib/capabilities.mjs`, and the command is read-only:

```bash
npm run --silent capabilities                        # the full list, as sent for "What can you do?"
npm run --silent capabilities -- --tag golf          # one topic; --category todoist for one section
npm run --silent capabilities -- --automatic         # what runs on its own, with what is switched on now
npm run --silent capabilities -- --requires-approval # what needs an OK first
npm run --silent capabilities -- --read-only         # what only reads or advises
npm run --silent capabilities -- --all --json        # developer view, including disabled entries
npm run --silent capabilities -- guide               # the help guide the agent follows, with the full list
```

It checks which integrations are configured in `.env` and, only for views that show a scheduled capability, lists the live scheduler's jobs to say which are on. Configured is not the same as working: use `assistant:status` or a read-only Todoist query for that. If the scheduler cannot be read, scheduled entries say so instead of claiming on or off.

## Commands That Ask

`config/command-policy.json` lists the commands that Hilla runs without asking, and its `stage` says what happens to any other: nothing is checked (`off`), it runs and is noted (`watch`), or it asks (`enforce`). `docs/security/approval-model.md` has the rules. `npm run doctor` shows the stage, how many commands ran in the last 7 days, and which programs weren't on the list.

When Hilla asks, the chat shows the whole command with *Allow Once* and *Deny*. Nothing has happened yet. A yes runs it once; after a no, or five minutes without an answer, Hilla goes on without it.

- **To change the stage:** change that word, run `npm run render:config`, and restart the Gateway right after it with `~/.openclaw/bin/ai-assistant-launchd-wrapper gateway restart`. A turn that starts between the two reads only half of the change, and Codex may refuse it plain commands.
- **To stop refusals at once:** change `enforce` to `watch`. The next command runs, without the other two steps. `off` also removes what the check has put into the agents' folders, once it is rendered and the Gateway restarted.
- **To let a command run without asking:** add it to the list; it counts from the next command on. A new script in `package.json` belongs in one of the two lists there, and `npm test` fails until it is.

If `npm run doctor` or `npm run assistant:status` says that a scheduled run was refused something, add that program to the list, or have the job use a helper. If one says that the check failed, `npm run doctor` tries it and shows the error.

If Hilla suddenly asks about everyday commands, run `npm run doctor`. A `command-check` warning means that `npm run render:config` has to be run again. Without a warning, run `npm test`: it also tries the Codex that OpenClaw has installed, so do that after every update of OpenClaw.

## Contracts

The contract register lives at `.openclaw/state/contracts/`, one owner-only file per contract. Reading it is safe; every write is a preview until the user's yes comes back with the preview's digest (see `docs/setup/contracts.md`).

```bash
npm run --silent contracts -- status     # counts, unreadable records, permissions; no contract details
npm run --silent contracts -- list       # active contracts with price and next important date
npm run --silent contracts -- upcoming   # contract dates in the next 120 days
```

An unreadable record is listed by file name under `status` and skipped everywhere else. Delete it only with the user's OK (`remove` with its id), or fix the file by hand.

The renewal watch is the command job `Assistant contracts: renewal watch` (09:30 daily). It researches offers only at a contract's review point, at most one isolated agent turn per run:

```bash
npm run --silent contracts -- watch-status    # the job, the last check, open deadlines, research and deliveries (no contract details)
npm run --silent contracts -- watch           # preview today's alerts without research or state changes
npm run --silent contracts -- alerts          # recent alerts, to match a reply to what was sent
```

A failed delivery is printed again by the next runs, at most three times; `watch-status` counts failed and unconfirmed alerts. A failed research turn is retried once the next morning. Set up or repair the job with `npm run --silent contracts -- watch-install --dry-run` first, then without `--dry-run`.

## Stocks

The stock watchlist lives at `.openclaw/state/stock-watch/`, one owner-only file per security, with the monitor's notes in `monitor/` and the alert notes in `alerts/`. Reading it is safe; following a stock, a thesis, ownership and removal are previews until the user's yes (see `docs/setup/stocks.md`).

```bash
npm run --silent stocks -- status           # counts, unreadable records, permissions; no company names
npm run --silent stocks -- list             # followed and paused stocks
npm run --silent stocks -- monitor-status   # the hourly job, the last run, each source's health, alerts, deliveries and model turns in counts
npm run --silent stocks -- events --days 1  # what the monitor found today, with importance
npm run --silent stocks -- alerts           # recent stock messages and whether each was delivered
```

The monitor is the command job `Assistant stocks: watch monitor` (minute 7 of every hour, 30-minute timeout). It checks sources without a model, then messages the user about what matters; a model runs only to analyse an important official release, at most once per run and six times a day. A failing source shows as failing under `monitor-status` and `show`, never as "nothing new". A failed delivery is printed again by the next runs, at most three times; `monitor-status` counts failed and unconfirmed messages. Set up or repair the job with `npm run --silent stocks -- monitor-install --dry-run` first, then without `--dry-run`. Pause it with Quiet Ops like any job, or all its messages with `preferences` on the user's request.

## Personal Playbooks

Saved routines live in the memory store. Reading them is safe; saving or changing one needs the user's exact words and goes through the guide's quoted-heredoc commands.

```bash
npm run --silent playbook -- list                       # saved playbooks and coaching settings
npm run --silent playbook -- show --name 'bad-shot reset'
npm run --silent playbook -- guide                      # the playbook and debrief guide the agent follows
npm run inbox:debug -- "That reset worked really well today"
```

Create a Todoist task. Use `--content` for a one-line task, and `--task-json-stdin` as the canonical command whenever the description has more than one line or the text contains apostrophes or quotes:

```bash
npm run todoist -- add --content 'Call dad' --due tomorrow --dry-run

npm run todoist -- add --task-json-stdin --dry-run --text <<'JSON'
{
  "content": "Prepare Tobias meeting",
  "description": "Topics:\n- Time estimate\n- MVP to production path\n\nOutcome:\nAgree the next concrete development step.",
  "dueString": "tomorrow"
}
JSON
```

The task text never enters a shell argument, so apostrophes, quotes, `$HOME`, `$(command)`, and backticks are safe and stay literal. `\n` in the JSON becomes a real line break instead of literal text in Todoist. `--dry-run` prints the exact payload without calling Todoist, and `--text` shows the description line by line. Every input form feeds one normalization pipeline, so the same task looks the same whichever command was used. See `docs/setup/todoist.md` for the formatting policy.

Preview or run exact Todoist updates after one task has been resolved:

```bash
npm run todoist -- exact-update --task-id TASK_ID --action format-description --dry-run
npm run todoist -- exact-update --task-id TASK_ID --action append-detail --detail 'User-provided detail' --dry-run
npm run todoist -- exact-update --match-content 'Gym workout' --action complete
```

`--match-content` needs the task's whole title and acts only when exactly one open task has it. Otherwise nothing changes and the result lists the tasks to choose from: ask one clarifying question, then use `--task-id`.

## Weekly Plan

Every Saturday at 09:00 Hilla sends next week's complete, editable plan: food, grocery shopping, gym, stretching and a six-day golf week with one rest day, or golf every day when you say so. It never waits for you: until you say which days you're playing and what to focus on, golf days are practice with a balanced focus, labelled as defaults, and the plan asks those two questions once. Every cooked dish gets its own recipe task, the one grocery list holds only what those dishes need plus what you add, and gym and stretching tasks name every exercise with sets, repetitions or hold times. The gym programme changes a few exercises every six weeks; the task says which block and week it is. Unless it is changed or cancelled, its Todoist tasks are created 12 hours after the latest version was shown. An explicit OK creates them immediately. A change you ask for holds the plan from the moment it arrives: nothing is created while Hilla works on it or waits for your answer, until the new version is shown, you say Keep the plan, or you skip the week. Full behavior and the standing authorization are in `docs/setup/routines.md` and `docs/security/approval-model.md`.

```bash
npm run --silent weekly-plan -- status            # pending? when does it apply? which version? applied?
npm run --silent weekly-plan -- show              # current plan text
npm run --silent weekly-plan -- status --jobs     # also show the two installed Gateway jobs
npm run --silent weekly-plan -- install --dry-run # preview job installation
```

Tasks you already have in Todoist count: a gym session of yours is one of the week's, and with a grocery task of yours the plan makes no second list. In a project others share, only what is assigned to you counts, not what others have to do there or nobody has taken.

State lives in `.openclaw/state/weekly-plan/`. A plan file is the authority for what will be created. Never edit it by hand: the apply step refuses a plan whose content changed after it was shown.

Run a routine manually:

```bash
npm run routine -- morning-brief
npm run routine -- midday-check-in
npm run routine -- workout-window
npm run routine -- evening-review
npm run routine -- weekly-review
```

The morning brief is a short, read-only daily plan. It covers calendar pressure, up to three must-do tasks, quick wins, one health/routine anchor, one thing to avoid, a morning/midday/afternoon plan, and any useful Todoist or Calendar suggestions. Suggestions do not change Todoist or Calendar; a separate explicit user request must follow the approval policy.

A scheduled job adds `--scheduled` (`npm run --silent routine -- weekly-review --scheduled`): nobody asked for that message, so it looks only for decisions, changes, deadlines that need a choice, approvals, conflicts, connections that need fixing, opportunities and risks, and its final answer is `NO_REPLY` unless one of them needs the user. If its commands keep failing it says so in one line. `docs/setup/routines.md` describes the notice it sends.

What the scheduled routines found, sent and left out in the last weeks, and why, which scheduled turns failed, and which messages haven't arrived yet (read-only):

```bash
npm run --silent routine -- notices
```

Preview scheduled routine jobs:

```bash
npm run routines:plan
```

Review current scheduled routine status:

```bash
npm run routines:status
```

Inspect temporary routine-only skips:

```bash
npm run routines:skips
```

Skip or unskip one assistant routine for one Europe/Stockholm date. Replace `YYYY-MM-DD` with the intended local date:

```bash
npm run routines:skip -- workout-window YYYY-MM-DD
npm run routines:unskip -- workout-window YYYY-MM-DD
```

Routine skips do not disable future runs and do not affect one-shot reminders. Run `npm run routines:install` once to upsert skip-aware cron prompts; after that, changing `skips.json` does not require a gateway restart.

Review all automatic assistant messages and reminders:

```bash
npm run quiet:status -- --json
npm run quiet:audit
```

Scheduled jobs live in the running Gateway's scheduler, not in a repo file. Every command below talks to it through the OpenClaw CLI, and a change is live when the command returns: no Gateway restart, no `render:config`. The retired `.openclaw/state/cron/jobs.json` is read by nothing. See `docs/setup/routines.md` for details.

Install or update scheduled routine jobs:

```bash
npm run routines:plan      # what would change; changes nothing
npm run routines:install
```

The installer upserts jobs named `Assistant routine: ...` by exact name. It edits only the fields that differ from config, adds missing routines, and never touches other jobs. A second run changes nothing.

Control one scheduled routine:

```bash
npm run routines:disable -- workout-window
npm run routines:enable -- workout-window
npm run routines:set-time -- morning-brief 08:30
```

Control any live Gateway cron or reminder job with an exact job id or exact job name:

```bash
npm run quiet:disable -- "Assistant routine: workout-window"
npm run quiet:enable -- "Assistant routine: workout-window"
npm run quiet:set-time -- "Assistant routine: midday-check-in" 13:15
npm run quiet:reschedule -- "Reminder: Renew gym card" 2026-06-19 09:00
```

Use `--dry-run` before a mutation when the target is not obvious: it shows the job before and after and changes nothing. A real mutation changes only the intended field. Afterwards it lists the jobs again and reports anything else that changed.

## Gateway Service

The Gateway runs as the LaunchAgent `ai.openclaw.gateway`. OpenClaw installs it itself, through a small wrapper the repo provides:

```bash
npm run install:launchd -- --dry-run   # show the plan; writes and starts nothing
npm run install:launchd                # install or refresh; restarts only when needed
```

The installer uses the OpenClaw that normal Gateway operations use, checked in this order:

1. `OPENCLAW_CLI`, if set to a path or command (the `OPENCLAW_CLI=1` marker the Gateway sets in agent turns is ignored);
2. the managed `~/.openclaw/bin/openclaw`;
3. an `openclaw` on PATH, but only if it reports 2026.7.1 or newer.

It never guesses an nvm install path, and if nothing qualifies it fails and lists what it checked. Then it:

- writes `~/.openclaw/bin/ai-assistant-launchd-wrapper`, which loads the project `.env` except for the key of `npm run review`, points OpenClaw at `.openclaw/openclaw.json` and `.openclaw/state`, and runs the chosen OpenClaw from the project directory;
- keeps or creates the Gateway token in the rendered config, without printing it;
- runs `openclaw gateway install --wrapper <wrapper> --port 18789`.

OpenClaw writes the plist, its protected service environment and its log path (`~/Library/Logs/openclaw/gateway.log`). It leaves an installation that already matches alone, and the installer restarts the service only when the wrapper changed. The installer does not pass `.env` values to OpenClaw's installer, so they are not copied into the service environment. `assistant:status` reads the log path from the installed plist, so the two always agree. Use `--dry-run` rather than reinstalling a healthy Gateway just to check the installer.

An OpenClaw from August 2026 or later looks after a service only while its state is in `~/.openclaw`, and Hilla's is in the project. For such a version the installer writes the plist itself, like OpenClaw's own, and has launchd start it. The wrapper then says that somebody else looks after the service (`OPENCLAW_SUPERVISOR_MODE=external`), so OpenClaw refuses to install, start, stop or update itself, also with `/update` in the chat. Restarting works, on the computer and with `/restart` in the chat.

```bash
~/.openclaw/bin/ai-assistant-launchd-wrapper gateway restart   # restart
launchctl bootout gui/$(id -u)/ai.openclaw.gateway             # stop, until the next login
npm run install:launchd                                        # start again
```

Always go through the wrapper: `~/.openclaw/bin/openclaw` alone looks in `~/.openclaw` and not in the project. A later version lets a running turn end before it stops, for up to five minutes. New versions: [Updating OpenClaw](openclaw-update.md).

### Giving A Tool Or The Connected Services Back

`config/agent-access.json` says what Hilla's agents can reach besides her own helpers. The services connected to the ChatGPT account are off, and `except` keeps single functions of one by name. The tools of OpenClaw that Hilla has no use for are left out one by one. This is Hilla's setting only: the ChatGPT account, the Codex app and other programs on the Mac keep theirs, and nothing is disconnected there.

The one exception reads mail: `gog` is signed in for the calendar and not for Gmail. The functions listed there search and read, and none sends or changes anything. Once `gog` is signed in for reading Gmail too (`docs/setup/google.md`), the exception can go: `"except": []`.

An OpenClaw from August 2026 or later goes by `toolsGiven` instead of `toolsLeftOut`: it gives what is named there and nothing else, with only the `actions` that are named. So a tool that a later version brings stays out until somebody adds it.

To go back, set `"connectedServices": "on"`, or take a tool's name off `toolsLeftOut` and add it to `toolsGiven`. Then:

```bash
npm run render:config
~/.openclaw/bin/ai-assistant-launchd-wrapper gateway restart
npm run doctor
```

A running turn is cut off by the restart, so do it when none runs. `agent-access` in the doctor's answer says what is in use. The services act past Hilla's helpers and their questions, so giving them back means that the assistant can send or delete something in them without asking.

### Bringing A Retired Agent Back

Hilla is one agent, `personal`. `admin`, `health` and `research` were retired in December 2026, because nothing used them. What `personal` still needed of their orders is in its own and in its skills `calendar-planning` and `min-golf`. To bring them back, in this order:

1. **What they had saved.** If their folders under `.openclaw/` were set aside, they are in `.openclaw/cleanup/<day>/`, on a day of their own, until a clean-up 30 days later. Run `npm run housekeeping -- undo DAY` with that day, and before step 3: rendering writes new files in the same places, and `undo` leaves a file aside when there is one again. Once they are deleted, the agents start afresh, and nothing else is missing. `health`'s technical records from before the end of October were set aside earlier, by the clean-up of 26 December 2026. `undo 2026-12-26` puts them back in its folders, even while it is retired, together with the personal agent's.
2. **Their orders and settings.** Revert the commit that retired them (`git log --oneline -- config/agents.json` has it) in a pull request of its own, merge it and pull it. Each of them needs the name of its model in `.env`, as `.env.example` has it again after that; `npm run validate:env` says which one is missing.
3. **What runs.** `npm run render:config`, then `npm run doctor`. The Gateway takes over the list of agents by itself. The two skills stay in `.openclaw/workspace-personal/skills/`; they aren't offered any more, so they can be deleted.
4. **The two check-ins during the day**, `midday-check-in` and `workout-window`. They are off, and stay off. Only so that they name the agent they used to: `npm run routines:plan`, then `npm run routines:install`.

This changes nothing in the chat by itself: only `personal` answers there, and OpenClaw lets it hand nothing to another agent.

### When The Main Model Is Overloaded, Withdrawn Or Silent

`PRIMARY_MODEL` in `.env` answers. When it is overloaded, over its limit, doesn't respond or is no longer offered, `ROUTINE_MODEL` steps in, and the chat gets one line about it: `↪️ Model Fallback: … (selected …; …)`. OpenClaw 2026.7.1 then tries the main model again every five minutes and says when it is back. A later version tries it again with every message, gives the line once per conversation and doesn't say when it is back; when the main model is overloaded, its answer takes about a minute longer. Where both name the same model there is no spare.

OpenClaw 2026.7.1 can't do that by itself when both models use the same ChatGPT sign-in: it puts the sign-in on hold together with the model that failed. `scripts/lib/openclaw-repairs.mjs` corrects the two lines that are to blame while the Gateway starts, in memory and in no installed file. OpenClaw 2026.8.1 has both repairs.

A main model can also take a message and then say nothing. OpenClaw gives up after a minute, or after five when a tool was used before, asks no other model and tells nobody. The same file corrects that, also for later versions. While nothing was done or said yet, the spare steps in. Otherwise nothing is tried again, and the chat gets `⚠️ The model stopped answering, so I got stuck halfway. Something may be done already: ask me what, before you ask for it again.` With a later version the spare steps in after five minutes. When something was done already, Codex goes on asking the same model, and the turn continues where it was as soon as that answers. After half an hour the chat gets OpenClaw's own `⚠️ OpenClaw couldn't finish this request. Check the conversation before trying again. …`; nothing is done twice. `npm run doctor` says how the corrections stand (`spare-model`), also when the file can go. After an update of OpenClaw, try a silent model in a copy ([Updating OpenClaw](openclaw-update.md)).

After an overload, a limit or a withdrawal the spare answers the message from the beginning, also when the main model had already done part of it. A yes still counts only for the question it was for, and nothing is done twice in Todoist ([approval model](../security/approval-model.md#which-question-a-yes-answers)). An answer that was already sent can come once more in the spare's words.

A model that is gone for good leaves Hilla on the spare. What the account still offers this version of Codex is in `.openclaw/agents/personal/agent/codex-home/models_cache.json` (`slug`). To choose another main model, change `PRIMARY_MODEL` and run `npm run render:config`; the Gateway takes it over without a restart.

### Signing In To The Model Again

When an agent's sign-in to its model has expired, its scheduled turns fail and it doesn't answer in chat. Hilla says so once in Telegram, since that needs no model. The Gateway's wrapper runs any OpenClaw command with this project's settings, so these show the agent's sign-ins and sign in again:

```bash
~/.openclaw/bin/ai-assistant-launchd-wrapper models status --agent personal
~/.openclaw/bin/ai-assistant-launchd-wrapper models auth --agent personal login --provider openai --method oauth
```

Without the wrapper OpenClaw looks in its own folder, where it knows none of the agents.

A later version than July 2026 refuses the scheduled turns that were planned before the new sign-in. Nothing has to be done about that: Hilla's check lets them go on within the hour, or from 07:00 after a night ([Scheduled Routines](../setup/routines.md)).

### Not Announced On The Local Network

OpenClaw can announce the Gateway on the local network (Bonjour), so that its phone and Mac apps find it. Every device there can then see that OpenClaw runs on this Mac, and the Mac's name. That is off, because nothing needs it: Hilla uses none of those apps, and the Gateway takes connections from this Mac only. Telegram connects from here to the outside, and the scheduled jobs and all commands use the address `ws://127.0.0.1:18789`.

`discovery.mdns.mode` in `scripts/render-openclaw-config.mjs` says so, for Hilla's Gateway alone. Other OpenClaw installations and what macOS itself announces have nothing to do with it. To bring the announcement back:

```bash
sed -i '' '/mdns: {/,/}/ s/"off"/"minimal"/' scripts/render-openclaw-config.mjs
npm run render:config
```

The Gateway notices the change and restarts by itself; it waits up to five minutes for running turns to end. `dns-sd -B _openclaw-gw._tcp` lists what is announced on the network, until Ctrl-C.

### Turns The Agent Takes By Itself

OpenClaw can give the agent of the chat a turn every half hour, day and night, to see whether something is to be done. That is off, because nothing needs it. The chat, scheduled jobs, reminders, the watches of contracts and stocks, approvals, and messages that are sent again all have a way of their own.

It goes by `HEARTBEAT.md` in the agent's workspace: with nothing but comments in it, OpenClaw skips the turn before it calls the model (`empty-heartbeat-file`). What has a reason still wakes the agent: a reminder in the chat, a job that failed, a command that has finished, a restart. Only OpenClaw's note that a background task is done waits for the next message then, and Hilla starts no such tasks. OpenClaw's setting for the interval, `heartbeat.every`, isn't used, because 0 silences those as well.

To give the agent these turns again, write down what it should look at:

```bash
echo "- See whether anything needs the user today." >> .openclaw/workspace-personal/HEARTBEAT.md
```

They start within half an hour, without a restart. `render:config` leaves such a line alone, and `npm run doctor` says that the turns are on (`own-turns`). To stop them, take the line out again.

Since August 2026 OpenClaw has a scheduled job for these turns instead, `Proactive check (personal)`, and `HEARTBEAT.md` does nothing any more. It sets the job up once, during the update. `npm run doctor` says when it is on, and how to switch it off (`npm run quiet:disable -- ID`).
