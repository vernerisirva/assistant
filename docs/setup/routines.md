# Routines Setup

Routine Phase 1 generates memory-aware Telegram briefing templates. The helper reads:

- `config/schedules.json`
- `config/food-planning.json`
- `.openclaw/state/memory/preferences.json`

It does not send messages, create tasks, edit calendars, or perform side effects by itself.

Scheduled Routine Phase 1 installs OpenClaw cron jobs that send the routine check-ins through Telegram. The jobs use the same helper output and still keep every side effect behind approval.

## Commands

Morning brief:

```bash
npm run routine -- morning-brief
```

Example morning brief output shape:

```text
Morning Brief (personal)

Cover:
- calendar-pressure: Flag only conflicts, deadlines, or tight transitions.
- must-do-tasks: List up to 3 tasks that matter today.
- quick-wins: List 1-2 small actions that reduce friction.
- health-routine-anchor: Choose one realistic food, movement, sleep, or recovery anchor.
- one-thing-to-avoid: Name one preventable source of friction.
- suggested-day-plan: Give a simple morning, midday, and afternoon plan.
- proposed-changes: Suggest a Todoist or Calendar change only when useful.

Morning brief rules:
- Read and summarize configured context only.
- Proposed Todoist or Calendar changes require a separate explicit user action.
- Do not modify Todoist, Calendar, Gmail, memory, or routines from the morning brief.
```

Midday health check-in:

```bash
npm run routine -- midday-check-in
```

Workout window:

```bash
npm run routine -- workout-window
```

Evening review:

```bash
npm run routine -- evening-review
```

Weekly review:

```bash
npm run routine -- weekly-review
```

The weekly review is a decision check, not a recap. Example output shape:

```text
Weekly Review (personal)

Look at the coming week and what is still open from this one for:
- decision: A meaningful decision the user has not made yet.
- change: A new outside development, such as an email, a Calendar change or published news, that changes an existing plan.
- deadline: A deadline that needs a choice, not just doing a task already planned in Todoist.
- approval: An approval or essential missing information the user still owes, such as a weekly plan held for an OK. A weekly plan in its review window is not one: it applies by itself.
- conflict: A real scheduling conflict or an unforeseen blocker.
- failure: A connection Hilla relies on that stopped working and needs the user to fix it, such as an expired sign-in.
- opportunity: A chance that ends or has to be taken soon, in something the user plans, follows or asked about.
- risk: Something that costs the user money, time or a plan if nothing is done.
- not-news: Leave out what is already planned in Todoist or the weekly plan, exercise lists, start times, tips, motivation, recaps, generic priorities, and alerts already sent.

Weekly review rules:
- At most 3 items, each as What changed, Why it matters and Decision needed, with a Deadline or Source when known. If nothing qualifies, say so in one line.
- Proposed actions only: Todoist or Calendar changes require confirmation.
- Do not modify Todoist, Calendar, Gmail, memory, or routines from the weekly review.
```

### Scheduled runs write only when something needs the user

The user follows Todoist directly, so a scheduled routine never repeats what is planned there. Its job runs the helper with `--scheduled`:

```bash
npm run --silent routine -- weekly-review --scheduled
```

That template, for any routine, looks only for a decision, a change, a deadline that needs a choice, an approval or information someone waits for, a conflict, a connection that stopped working and needs the user, an opportunity, or a risk, in the routine's own window: today, the rest of today, this evening, tomorrow, or the coming week. It lists what the user was sent in the last five weeks. The agent hands what it found to the notice and returns the notice's `text` as the job's final answer:

```bash
npm run --silent routine -- weekly-review --scheduled --findings-json-stdin <<'JSON'
{"items": [{"kind": "decision", "whatChanged": "…", "whyItMatters": "…", "decision": "…", "deadline": "2026-10-29", "source": "Gmail, 25 Oct"}]}
JSON
```

The notice (`scripts/lib/routine-notice.mjs`) writes each finding as `What changed`, `Why it matters` and `Decision needed`, then `Deadline` and `Source`: three in full, any others in a line each. With nothing left the text is exactly `NO_REPLY`, which the Gateway's cron delivery never posts; the run history records such a run as `not-delivered`. A routine whose commands keep failing (after one fix of its JSON) is not silent: its final answer is one short line saying it could not run and why.

**Nothing is lost for how it is written.** A deadline is read in the forms people and programs write (`2026-12-31T12:00:00+02:00`, `31.12.2026 klo 12`, `Thu 31 December, 5 pm`; `scripts/lib/notice-deadline.mjs`), on the user's clock and across a clock change. What the agent can correct goes back to it once, with what is wrong: a missing part, an outside finding without its source, a date that can be two days (`5/1/2027`), doesn't exist or has a wrong weekday, a text that is too long. If it is still wrong the second time, the finding is sent as far as it goes, and says what isn't known, such as ``Deadline: “5/1/2027” as it was written, so check the date``.

**A finding is left out only for what it is:**

- it is in Todoist or the weekly plan already (its only source), unless it is a conflict or a failure;
- it asks nothing of the user, or its kind says that it is a reminder, a recap or a tip;
- its deadline has passed, for a decision, a deadline, an approval or an opportunity;
- it says the same as one sent in the last five weeks. A deadline may come back once in its last week, and a failure or an approval that is still open a week later;
- the user has settled the matter or put it off ([`decisions.md`](decisions.md)), for a decision, a deadline, an approval or an opportunity. Everything the matter's name says it is about has to be in the finding, and their last days have to be within a week of each other. A change, a failure, a risk or a conflict is told all the same. So is what they put off, in its last week, for as long as the daily check of open decisions doesn't write to them;
- it is an exercise prescription such as `3 × 8` or a question about Hilla's own messages. Beside a real finding only those words go.

What Hilla itself waits for, such as a weekly plan held for an OK, is read from the stored plans and added by the notice, so the agent neither has to find it nor can report a plan that applies by itself.

The check reads what a finding says about itself. It cannot tell that a finding with an outside source is unimportant, or that its source doesn't say so; that stays the agent's judgement.

**The log.** `.openclaw/state/routines/notices.json` (readable only by its owner) holds what was sent, so that nothing is told twice: the first line of each finding and its deadline, for 35 days. Where that is an open decision ([`decisions.md`](decisions.md)), what it asked is kept with it, and one whose deadline is later stays until then, for 400 days at most. For a finding that was left out or had to be changed it holds the kind and a reason code for 60 days, never the text. `npm run --silent routine -- notices` puts it in plain words. A log that can't be read or written stops no notice.

**A message arrives, or is sent again.** The Gateway's scheduler sends what a job prints. When Telegram can't be reached it tries for about half a minute, and what a job says more than three hours late, because the computer slept, it never sends; the text is then gone. So the text is kept in `.openclaw/state/outbox/messages.json` (readable only by its owner) until it has arrived (`scripts/lib/outbox.mjs`). This holds for the notice of a scheduled routine and for what the weekly plan's apply check says. That check, which runs every 15 minutes without a model, looks after them. It asks the scheduler's run history whether a message was delivered and sends one that wasn't, with pauses that grow from 15 minutes to four hours; one that is more than an hour late says so. A finding that went back to the agent for a correction is sent as it is when the turn ends without one, and so is a notice the agent didn't return as its final answer. A text is deleted once it has arrived, or after five weeks. While the scheduler doesn't say whether a message arrived, it isn't sent again. `routine -- notices` lists what still waits.

**A turn that fails is tried again, or told.** When a scheduled turn fails for a reason that may pass (no network, a time-out, an overloaded model), the scheduler tries it again after 30 seconds and after 1, 5, 15 and 60 minutes (`cron.retry` in the rendered config). From August 2026 on OpenClaw has pauses of its own that can't be set: 30 seconds, 1 and 5 minutes. Otherwise, as when the sign-in to the model has expired, it waits for the job's next time, and a one-time reminder is over for good. It tells nobody. So the apply check looks at the jobs once an hour in the daytime and tells the user once what didn't come, why, and what helps (`scripts/lib/failed-turns.mjs`). It says nothing when the turn had done its job before it failed: the week has a plan, or the routine has handed in its findings. A Saturday turn that ends well but leaves no plan and says nothing counts as failed. From August 2026 on the scheduler also refuses every turn that was planned before the last sign-in to the model. The check then lets them all go on with the new one, starts what was refused in the last three hours, and says nothing about it. A job that keeps failing is told again after six days at the earliest, unless it has worked in between. One that runs every two hours or more often is told only when it has failed more often in a row than the scheduler tries. The log keeps the job's id, what kind of job it was, the scheduler's reason code and the time, for 60 days, but not the name of a reminder.

**Nights are quiet.** From 22:00 to 07:00 (`quietHours` in `config/schedules.json`) the routines and the weekly plan send nothing; the first check in the morning does. A job the user has put at such a time, for example a review at 22:30, does send then. The stock watch has the same hours of its own, which only a critical alert breaks. An answer in chat is never held back.

A routine the user asks for in chat is still the full briefing: `npm run routine -- workout-window` gives a complete session, and a weekly review asked for says in one line when nothing needs a decision.

### Where scheduled jobs live

The live OpenClaw Gateway scheduler is the only source of truth for scheduled jobs. OpenClaw 2026.7 keeps jobs, their run state and their history in the Gateway's SQLite state database. It imported the old `.openclaw/state/cron/jobs.json` once and renamed it `jobs.json.migrated`. Nothing reads that file any more, and editing it changes nothing.

`routines:*`, `quiet:*`, `assistant:status` and `weekly-plan -- status --jobs` all talk to the running Gateway through the supported CLI (`openclaw cron list|get|add|edit|enable|disable`). The first three go through one adapter, `scripts/lib/live-cron.mjs`. They use the Gateway's own OpenClaw: `OPENCLAW_CLI` if set, else `~/.openclaw/bin/openclaw`, else an `openclaw` on PATH that reports 2026.7.1 or newer. Inside an agent turn the Gateway sets `OPENCLAW_CLI=1` as a marker; that exact value names no command and is ignored. The CLI reads the Gateway token from the rendered config, so no token appears on a command line. The Gateway applies a change before the command returns, so none of these commands needs a Gateway restart. If the Gateway cannot be reached they say so. They never fall back to an old file.

Preview what an install would change, without changing anything:

```bash
npm run routines:plan
```

Install or update the scheduled Telegram check-ins:

```bash
npm run routines:install
```

The install is an upsert by exact job name, `Assistant routine: <id>`:

- a missing routine is added;
- an existing routine is edited in place, and only in the fields that differ from `config/schedules.json`;
- a routine that already matches is left alone, so a second install changes nothing.

Jobs with other names are never touched. If two live jobs share a routine's name, the install stops before changing anything. Afterwards it lists the jobs again and reports any routine that still differs and any other job that changed. By default only the Sunday weekly review is enabled. The morning brief, midday check-in, workout window and evening review are installed disabled, because the user follows the planned day in Todoist; each one still answers on request. An install switches a disabled routine off again, so turning one back on for good means changing `config/schedules.json`.

Review scheduled routine status:

```bash
npm run routines:status
```

It lists every live routine job with its next run, last run, last status and whether it is skipped today. It also names any configured routine that is not installed, or is installed twice.

Temporarily disable or re-enable one routine:

```bash
npm run routines:disable -- workout-window
npm run routines:enable -- workout-window
```

Change one routine time:

```bash
npm run routines:set-time -- morning-brief 08:30
```

These change only that one job, and the change is live immediately. Add `--dry-run` to see the job before and after without changing it. `set-time` keeps the job's days, timezone and stagger. A later `routines:install` sets time and enabled state back to `config/schedules.json`, so change the config to make a change permanent.

## Quiet Ops

Use quiet ops to inspect and control every live Gateway cron job, including ad hoc reminders, assistant routines and the weekly plan jobs:

```bash
npm run quiet:status -- --json
npm run quiet:audit -- --json
```

`quiet:status` lists all live jobs, enabled or not, with category, schedule, and next and last run state. `quiet:audit` flags:

- jobs named like the assistant's own that this repository doesn't set up;
- enabled jobs that fire at the same time;
- disabled installed jobs;
- upcoming one-shot reminders;
- the number of enabled daily recurring messages;
- any schedule kind quiet-ops does not understand. Such a job is shown as it is, never treated as cron or one-shot.

Mutations require an exact job id or exact job name. An ambiguous or unknown reference fails without changing anything:

```bash
npm run quiet:disable -- "Assistant routine: workout-window"
npm run quiet:enable -- "Assistant routine: workout-window"
npm run quiet:set-time -- "Assistant routine: midday-check-in" 13:15
npm run quiet:reschedule -- "Reminder: Renew gym card" 2026-06-19 09:00
```

Add `--dry-run` to see the job before and after without changing anything. A real mutation changes only the named field through `openclaw cron enable|disable|edit`:

- `set-time` changes only a cron job's minute and hour, and keeps its days, timezone and stagger;
- `reschedule` works only on one-shot jobs.

The change is live when the command returns, with no Gateway restart. Afterwards the command lists the jobs again and reports any other field or job that changed.

## Weekly Plan

The weekly plan is the one routine that creates Todoist tasks on its own, under a narrow standing authorization the user granted explicitly (see `docs/security/approval-model.md`).

Every Saturday at 09:00 Europe/Stockholm Hilla sends next week's (Monday-Sunday) complete plan for food, grocery shopping, gym, stretching and golf, and creates the resulting Todoist tasks after a 12-hour review window unless the plan is changed or cancelled. The plan never waits for golf answers: what the user hasn't said is a labelled default, and the review window starts when the plan has been shown.

How it works:

1. `Assistant weekly plan: propose` (Saturday 09:00, model-backed, personal agent) gathers read-only context: next week's Calendar load, non-sensitive memory, last week's plan. It passes that context as structured JSON to `npm run weekly-plan -- propose --send`. The job's message did not change when the plan stopped waiting for golf answers, so the installed job stays as it was.
2. The planner (`scripts/lib/weekly-plan.mjs` with `scripts/lib/golf-week.mjs`) builds the whole plan deterministically. It reads Todoist (with a short retry), picks activity counts from the agent's input, then the user's usual numbers, then the config defaults, and builds the golf week (below) with its defaults: no playing days means every golf day is practice, never an invented round, and no focus means a balanced mix for competitive play. It then places gym, stretching and meal prep around the golf load, gives each meal-prep session a dish with a complete recipe (below), derives one grocery list from those recipes, and builds the exact Todoist payloads through the shared task pipeline. The user's usual week can also have days they never want gym, stretching or cooking on ("no stretching on Mondays"); those stay free every week unless they ask for a session, or a number that needs the day, in that week. Or stretching goes with the gym (`usual.stretchOnGymDays`): one session on every gym day and none on other days, whatever number or days a memory gives. A gym session that is moved, skipped or added then takes its stretching along, in an applied plan as part of the same proposal, while a number or days of its own for stretching end that for one week. Existing Todoist tasks for the week count toward the targets and are never changed.
3. The plan is stored as v1, a `draft`, then sent; when the job runs late, at night, the first check in the morning sends it. Only a send that reaches Telegram makes it `pending`, with a review deadline 12 elapsed hours later, rounded up to the next quarter-hour apply check. The message shows each day's golf session, gym session and mobility routine, the dishes and the grocery list, labels the defaults, and ends with up to two optional questions (which days the user plays, what to focus on), asked once, and when the tasks will be created if nobody replies.
4. Golf answers are changes like any other. The personal agent maps a reply to structured fields with the user's exact words as `replyText` and runs `npm run weekly-plan -- revise`. Every playing day, hole count, competition, lesson, practice day, focus area and time limit must be found in those words, in English, Swedish or Finnish ("mon-friday", "måndag till fredag" and "maanantaista perjantaihin" name each day between); anything else is left out and asked about, never planned. The words are read clause by clause (`scripts/lib/golf-words.mjs` on `scripts/lib/plan-words.mjs`), so what they clearly say needs no question however it is put ("every single day", "varenda dag", "joka ikinen päivä", "every day except Sunday"), and a no, a doubt, or another activity's days and numbers count as nothing asked for ("not every day", "should I play every day?", "3 gym sessions"). A partial answer changes only what it says: "Playing Wednesday and Saturday" keeps the default focus, "Focus on wedges and putting" keeps everything else. The first playing days or focus re-plan the practice around them, keeping any session the user moved. Shortcuts work: "Same playing days as last week", "Use my normal golf week" (a saved `golf/normal-week` memory), "No specific technical focus, choose the practice balance", "I won't play any full rounds next week", "No golf next week".
5. Any other change, such as "Move wedges to Thursday", "Move the rest day to Friday", "Saturday is now a competition", "Gym on Tuesday and Thursday", "Gym 3 times", "No salmon" or "Make recipes in Finnish", is a `revise` too. A revision stores a new version, shows it with its new deadline, and restarts the 12-hour window, for example from 20:30 Saturday to 08:30 Sunday. A change that alters nothing keeps the version and its deadline, but what it said is noted on the plan and holds for later changes ("No turkey" while none is planned). What they ask for holds for that week: "Gym 4 times" says nothing about the next one, whose plan starts from the user's usual numbers again, and the reply says so. Only a number they clearly say should last ("from now on", "varje vecka", "tästä lähtien"; read by `scripts/lib/lasting-words.mjs`) becomes their usual one. It is kept with the plans (`inputs.usual`), survives a cancelled week, and can be said after a plan was applied too (`reconcile` with `usual`), where it changes no task by itself. When their words aren't clear, the number holds for the week and the reply says how to make it last. What the user asks for beats their saved preferences and what they said before: "Gym every day" uses the days they usually avoid as well, last and with a note, and a dish they ask for by name is cooked although they had ruled out what it is called. Skipping changes what the user means and no more: "Skip Friday", or being away, clears the whole day, golf with any round or lesson included, and the plan goes around it; "Skip Friday except the gym" keeps what they name; "Skip Thursday's gym" or "Skip Friday's golf" takes that one session out and gives it to no other day; a move goes to exactly the day they say. The newest word about a day wins: what they put on a skipped day afterwards goes there by itself, and a round or lesson that a change takes off its day is named in the reply. Changes never touch Todoist.
6. `revise` first records the change on the plan (`revisionHold`), before it works anything out, so the version the user saw never applies on its own while the change is open. What the user's words make clear is applied; a value they didn't give, an incomplete recipe or the agent's own question (`ask`) becomes one question, and the clear part waits on the plan with it, so the answer (even a plain "Yes" to the question) completes the change. The hold ends when the change is shown as a new version, when the user says "Keep the plan" (`keep`, after which the shown version applies at its deadline or the next check), or when the plan is cancelled. An OK while a change is open is not acceptance. An error leaves the hold in place until the change is finished or dropped.
7. An explicit "OK", "Looks good", "Create it", "Yes" or "Go ahead" to the displayed version applies it immediately. If Todoist can't be reached then, the reply says so, the plan stays pending, and "Try again" is a go-ahead too. "Skip this week", "Cancel the weekly plan" or "Don't create these" cancels it, and a cancelled plan never applies.
8. `Assistant weekly plan: apply due plans` is a command job that runs every 15 minutes with no model. It runs `node scripts/weekly-plan.mjs apply-due` and prints `NO_REPLY` when nothing is due. When a pending plan's deadline has passed, it creates exactly the stored operations of the displayed version and sends a per-item summary. A window that ends at night ends on time all the same; only the summary waits for the morning. The check also sends messages again that didn't arrive (above).

When something fails, it stays visible and nothing unshown applies:

- If the Saturday send fails, the plan stays an unshown `draft`: it never applies, the job's reply says it couldn't be delivered, and the apply check sends it again after 15, 30 and 60 minutes, then every two hours, quietly, until its week ends. The window starts from the send that succeeds. A scheduled draft that no send ever touched (the job stopped in between) is sent the same way after ten minutes. `status` reports the tries and the next one.
- If Todoist can't be read when the plan is built, the plan says so instead of treating Todoist as empty. At the deadline the apply check reads Todoist anyway; if that week has gym, golf, stretching, cooking or grocery tasks the plan didn't account for, it creates nothing, says so once, and waits for an explicit OK, a change or a cancel. A revision of such a plan counts Todoist's tasks if it can read them then.
- Only one run works on a plan at a time: it holds the plan's lock (`.openclaw/state/weekly-plan/locks/`). A request to Todoist that isn't answered within 30 seconds is given up, so a run hardly ever hangs. A lock whose run was killed, hung or slept with the computer is taken over by the next check: 2 minutes after a process that has ended was last seen, after 15 minutes without a sign of life, and after 20 minutes in any case, whatever program has its process number by then. The next run goes on where the plan file says, and a run that comes back after that changes nothing more: it may only store a step, which comes before the step itself, under a lock that is still its own. `status` says when a plan is late, and how the tries went.
- If Todoist can't be reached at the deadline, or something unexpected goes wrong, the next checks try again without a word, eight in all; then the plan is `failed`: none of its tasks exist, the user is told why, and nothing is tried again by itself. The plan stays open for what they decide (`scripts/lib/weekly-plan-recovery.mjs`). "OK" or "Try again" (`accept`) creates it exactly as shown, once, while that still is the plan for the days left and the tasks Todoist has. When it isn't, because days have passed or they made a task themselves, they first see a new version for the days left with a 12-hour window of its own. A change (`revise`), asking for the plan again (`propose --reply`, or the Saturday job when it is next week's) and "Keep the plan" show it again as well, and "Skip this week" closes it. A failed plan is over with its week.
- If only some of the tasks couldn't be created, the summary names each, and `status` lists what is still missing from today on: sessions, golf days, and groceries for cooking that no list covers. "OK" to the summary or "Create the missing ones" (`accept`) creates just those, exactly as shown, when the plan and the week are as they were. When they aren't, because the plan was changed since, the grocery day has passed, or the user made such a task themselves, it proposes them for approval like any change to an applied plan. Tasks the user completed, moved, edited or removed stay as they are, and an activity a day already has isn't added twice. What an approved change couldn't make isn't part of the plan as it was left: asking for the same change again proposes what is left of it.
- If a change the user asked for is still open an hour after the deadline it held up, the apply check says once that nothing was created and how to finish, keep or skip it; it never resumes the old version on its own. A held plan whose week is over is closed when the next week's plan starts.
- A change that arrives after the plan was applied, or while it is being applied, waits for the apply and is then reported as too late: `revise` changes nothing and undoes nothing. Correcting the created tasks is an ordinary Todoist change the user approves: `reconcile` (same change JSON as `revise`) makes only the change the user asked for and what it needs: the tasks of a skipped day or session go, and nothing takes their place. What they say holds for later changes also when it changes no task, such as a day off that had nothing on it. It plans the rest of the week again only when the user's own words ask for exactly that (`"replan": "…"` in the same JSON): missed sessions and ones whose day no longer suits them get new days, and what is done, changed by the user or on a day they chose stays. It proposes exactly what to add, change or remove, keeping every task that already fits and leaving alone days that have passed and tasks the user changed, completed, removed or made, and `reconcile-apply` makes exactly that proposal after an explicit approval, refusing it if Todoist changed in between, and closes it after a plain "No". One that nobody answers, or that was cut off, shows in `status` and `npm run pending` until then, or until a day it touches has passed. A time, recurrence or anything else only the user adds to a task counts as their change, and a task the plan can't prove it made is never treated as its own. A cut-off approval re-checks every unfinished change before making it, and a new comparison ends it first. It never creates the week again and never retries a failed change on its own.
- A week that has already started (a late answer, or a plan asked for mid-week) plans only the days left, keeps a golf-free day in them unless the user wants golf every day, and never catches up on missed golf days. When the window ends after the day the plan is shown, the message says that day's tasks are only created with an OK before it ends.
- If a plan file for the week can't be read, `propose` refuses to start a second plan beside it.
- An earlier week's undelivered draft, or a plan still waiting for an OK, is closed once its week is over and the next week's plan starts.

Plans stored before golf answers became optional may still be `awaiting_input`. `answer` builds such a week from the user's golf words with defaults for the rest; `propose --send` or `propose --reply` for that week (`--input-json '{"weekStart":"YYYY-MM-DD"}'`) builds it with defaults for everything unanswered. Both keep the stored answers, re-read Todoist, plan only days that haven't passed, and show the plan before its window starts. A legacy week still unanswered when the next week's plan starts is cancelled.

### The golf week

The golf part plans one week toward consistently good competitive golf:

- The user's rounds, competitions, lessons and named practice days are fixed points, and golf tasks already in Todoist for the week count toward the golf days. Practice fills the other days up to six golf days (`golf.activeDays`), with one golf-free day: after a competition or full round, or on a heavy work day. That is a default: the user can ask for fewer golf days, or for golf every day ("Seven golf days", "No rest day", "I don't need a rest day", "Ingen vilodag", "Golfia joka päivä"), and naming golf on all seven days ("practice Monday to Friday, 18 holes Saturday and Sunday") is seven golf days too. "Golf only on weekdays" leaves the weekend without golf. Seven never comes from a guess. A round the user only might play ("Maybe 9 holes on Friday") is noted on its day, which keeps its practice or rest, and becomes a round only when the user confirms it. Last week's rounds are never copied into a new week unless the user asks for the same playing days.
- Golf days are not hard days. A practice day is full, moderate or light: lighter next to a full round, two days before a competition, on a heavy work day, or with little time. Two or more full rounds cap all practice at moderate, three at light. A week with no golf-free day keeps all practice moderate, light next to a full round and at least every third day. The day before a competition is light competition preparation, with no technique changes.
- Practice follows a priority: the main focus gets most sessions, the second focus fewer, and the rest is upkeep, such as scoring under pressure, a 9-hole practice round when there are few rounds, or short game. A focus that has several sessions ends its last one with a measurable pressure test; the others end with a routine finish, so not every session is a test. Heavier development work goes early in the week. Without a focus the week is a balanced mix of wedges, putting, short game, long game, scoring and on-course play, every second session ending with a test.
- It plans training, not swing technique. A technical priority appears only in the user's or their coach's words; otherwise a range session says to work on the current priority from their lesson or coach.
- It uses the user's saved golf cue word and the names of their saved pre-round routine, bad-shot reset and competition routine, read only when the plan is built or its golf defaults are replaced in chat; the scheduled Saturday plan uses neutral wording. It never writes memory or playbooks, never reads weather, keeps no golf statistics, and sends no post-round messages.

### Food, gym and stretching

- Every meal-prep session cooks one dish from `config/food-planning.json`, where each dish is a complete recipe in Swedish and Finnish: portions, time, oven temperature and mode, every ingredient with its amount, numbered steps and storage advice. The dishes take turns: a session without one gets a dish that was never planned, or else the one planned longest ago, after any the user added or prefers. That goes by the earlier weeks as they ended up, without those the user cancelled or never saw, and is settled when a plan is first made (`food.lastPlanned` in its inputs). A session keeps its dish across revisions, so changing one meal changes only that session. What the user rules out is matched in English, Swedish and Finnish, inflected or not ("laxen", "kanaa"), and by kind ("fish", "red meat", "gluten") (`scripts/lib/food-words.mjs`); a word no recipe uses is reported instead of silently ignored. An exclusion can have exceptions ("no meat, but chicken is fine"), and an added dish with an excluded ingredient the user may not have thought of isn't planned: the plan names the ingredient and how to allow it. A session is never planned without a complete recipe: with too few dishes left after exclusions, the plan has fewer sessions and says so.
- Foods that the user's memories rule out are left out from the first version on, also in the Saturday plan. The planner reads them itself. For a sensitive memory it takes only the foods, and says neither which they are nor why ([Foods To Leave Out](memory.md#foods-to-leave-out)).
- The recipe is scaled to the planned portions once (`scripts/lib/recipes.mjs`), and both the cooking task and the grocery list are built from that one scaled recipe, so their amounts always agree.
- One grocery task a week, the day before the first cooking. When that day is off, busy or has a full round, it is the last good day before; the cooking's own day only when the week has none earlier, and then the cooking task says to shop first. The planner's own cooking leaves a day for it, so it starts on Tuesday at the earliest unless the user wants to cook on Monday.
- A plan that is only created after the shopping day, because it was changed late or the computer was off, gets its list on the next good day, for the cooking that is left. The lists for that are stored with the plan (`shopping.later`), so nothing is made up when it is created. A list that is still open once its day has passed, with none of its dishes due yet, still counts as not bought: a change to the food updates it and gives it a new day instead of adding a second one.
- The grocery list holds exactly what the planned dishes need, by store section, with oil, salt and spices last as basics to check at home, plus items the user explicitly added. Nothing else: no breakfast, snack or backup top-ups, and the Saturday run cannot add dishes, groceries or portions because no user chose them. A grocery the user adds must be named in the recipe language; an English name is refused so the agent translates it. A dish the user adds gets its own meal-prep session (meal prep +1 when none is free), never only groceries.
- Recipes are Swedish by default; Finnish when the user asks (`recipeLanguage`) or has a saved `food/recipe-language` memory. A recipe the user supplies must be complete and translated; the planner converts its lb, oz, cups, tbsp, tsp and °F to g, dl, msk, tsk and °C (volume stays volume), refuses text that still reads as English or imperial, and asks for any missing amount, unit or step instead of guessing. When it is cooked for another number of portions, now or after a later change, the amounts its steps repeat ("2 dl grädde", "två lökar") are scaled with the ingredients; times, temperatures and sizes stay, and a number that may or may not follow the portions ("8 bollar") stays and is named under the steps.
- Gym sessions and 15-minute mobility routines are structured in `config/weekly-plan.json` (`scripts/lib/workouts.mjs` renders them): every exercise with sets × repetitions or time and rest, a warm-up, load as repetitions in reserve and the length; every movement with its hold time or repetitions per side and a cue. Each name is a link to a page that shows that exercise, Swedish where a good one was found, never a search (`link`; the tests refuse one without). The links are only in the tasks: a plan's message names the session, and automatic messages leave exercises out (`scripts/lib/routine-notice.mjs`). A plan made before keeps its tasks as they are; one that is changed gets the links. The day before a round or competition the gym day gets the session with less leg work, with a set less per leg exercise. A change to a plan leaves every other session what it was, whether it still waits or is applied: skipping, adding or moving one renames none of them. Only when a round is added to a plan that still waits may two gym sessions trade places, so that the one before the round has less leg work; before a competition they do so in an applied plan as well.
- The gym sessions follow a programme (`activities.gym.programme`): four related full-body sessions, `Helkropp A1`, `B1`, `A2` and `B2`, which a week goes through in turn, so three gym days have the first three and two have A1 and B1. It starts on `startsOn`, a Monday; weeks before it have the two `sessions` above it. From there the calendar alone decides: `weeksPerBlock` weeks with the same exercises, then the next of its `blocks`, and after the last the first again, also across a new year. Previewing, changing or skipping a plan never moves it, and a week away is one of the block's weeks. Sets, repetitions and rest belong to an exercise's place in the session, so the work and the length stay the same when a place has other exercises in other blocks (a list with one per block); that is so for two of a session's exercises at most between blocks, and the basic lifts stay. The task names the block, the week, what is new and when to add weight. How long a block is and which exercises change are practical choices, not something research settles. Each session also names the mobility routine that goes with it.
- Gym keeps off competition days (`gymOffCompetitions` in a plan's inputs; plans from before that rule keep their gym where it is). The session goes to the best other day of the same week with its exercises and its mobility: rather not beside another gym day, nor two days in a row straight into the competition, and with little leg work the day before one. One day a week stays free of both gym and competitions, so four sessions fit beside two competition days, and with more of them the plan has fewer sessions and says why in one line. In a plan whose tasks exist this is a proposal to approve like any other, and tasks that are done, changed or the user's own stay. Ordinary rounds of 9 or 18 holes share their day with gym. What the user asks for comes first: a gym day they chose stays, and a number of sessions they ask for in a week uses the free day, and a competition day when it must.

Todoist tasks: one per golf day, such as `Golf practice — Wedges 50–100 m`, `Golf — 18-hole round`, `Golf — Competition` or `Golf — Lesson`, with the whole session in the description (focus, timed blocks, mental focus, success criterion; a round's process objective and reset). Then `Gym – Helkropp A1` (the whole session), `Rörlighet – Tisdag, 15 minuter` (the whole routine), one `Matlagning – Kyckling med ris och grönsaker` per cooked dish (the whole recipe), and one `Matinköp för veckan` task with the week's grocery list. Each task is due on its day. Plans shown before these formats keep the tasks they were shown with; a revision builds the new formats.

Idempotency and failures:

- Each operation has a stable id (`gym:2026-09-29`), a persisted outcome, and a deterministic Todoist request id. Finished operations are never repeated, even if the check fires twice or the gateway restarts.
- If the process stops mid-apply, the plan stays `applying`. The next check resumes it: an interrupted operation is re-checked against Todoist before it is attempted again.
- Tasks that already exist with the same title and date are recorded as `already_exists`, never duplicated. The same title on another date, such as last week's session, is a different task.
- Transient Todoist errors (429, 5xx, network) are retried at most twice, and Todoist is re-checked before each retry. Other errors are not retried.
- If some operations fail, the plan ends `applied_with_errors` and the summary lists each failed item. If none succeed, it ends `failed`. Neither is retried automatically. When the user asks for what failed, only that is tried again, with the same request ids: an add that was sent and failed counts as interrupted, so one that reached Todoist after all is found instead of repeated, and is never treated as certainly the plan's own. Operations whose date has already passed are recorded as `skipped_past_date` instead of creating overdue tasks.

Commands:

```bash
npm run --silent weekly-plan -- status            # pending? when? which version? applied? undelivered or waiting for an OK?
npm run --silent weekly-plan -- show              # the current plan text
npm run --silent weekly-plan -- propose           # preview only; stores nothing, never applies
npm run --silent weekly-plan -- revise --expect-version N --changes-json-stdin  # a change or golf answer (see the guide)
npm run --silent weekly-plan -- answer --input-json-stdin  # golf answers for a legacy awaiting_input week
npm run --silent weekly-plan -- guide             # the personal agent's weekly-plan guide, with the status
npm run --silent weekly-plan -- install --dry-run # preview the two Gateway cron jobs
npm run --silent weekly-plan -- install           # install or update them through the Gateway
npm run --silent weekly-plan -- status --jobs     # plan status plus installed job state
```

The two jobs are installed through the Gateway cron CLI, `openclaw cron add/edit`, like every other scheduled job (see "Where scheduled jobs live" above).

## Renewal Watch

`Assistant contracts: renewal watch` is one command job at 09:30 every day. It checks the dates of the contracts the user asked Hilla to watch and prints an alert, announced to Telegram, only when a contract reaches a milestone before its earliest action deadline. A model runs only at a contract's research point, as one isolated personal-agent turn the job starts and waits for. It never changes a contract and never creates Todoist tasks. Install it with `npm run --silent contracts -- watch-install` (after `--dry-run`); `docs/setup/contracts.md` has the design, the bounds and the self-test.

## Telegram Use

The personal agent should use the routine output as a briefing template, then gather live context from configured tools where appropriate: Calendar, Gmail, Todoist, memory, food planning, and health context. Scheduled cron jobs should return the final Telegram text only; they must not call Telegram or message-sending tools themselves because cron delivery sends the final answer.

The assistant may summarize, draft, recommend, and check in. Side effects still require Telegram approval. The morning brief is planning-only: it may propose Todoist or Calendar changes, but it must not execute them from the routine.

The assistant may run quiet-ops status and audit commands for questions like "what automatic messages are scheduled?" or "audit notification noise." Disabling, enabling, changing a time, or rescheduling a reminder is a side effect: the assistant must show the exact job id or exact job name and wait for Telegram approval before running the command.

Scheduled messages never ask about their own timing, tone or detail level; the user can ask for a change at any time. If the user's feedback looks like a stable preference, the assistant asks before storing it as memory.

## Unasked Messages

Todoist holds the planned work and its details, and the user follows it directly. Telegram is Hilla's attention and decision channel. A message the user did not ask for needs at least one of:

1. new material information;
2. a concrete decision the user has to make;
3. an approaching deadline the existing plan does not cover;
4. an approval, or essential missing information;
5. an unexpected failure that needs attention;
6. a scheduled planning proposal or a reminder the user asked for.

A task already planned in Todoist is not a reason. Hilla does not send "today is gym day", a session's exercises, a start time, water or kit tips, meal-prep nudges, motivation or productivity tips, or recaps; without a reason the answer is exactly `NO_REPLY`. New information about something that also has a task is still news: when a report the user plans to read changes the picture, the alert says what changed, not what the task says.

An unasked message reads `What changed`, `Why it matters`, `Decision needed`, then `Deadline` only when it is relevant and verified and `Source` for outside information, with no advice, encouragement or closing question. The Saturday weekly plan is the exception: it shows the exact stored plan, because what was shown is what applies. Stock and renewal alerts keep their own wording and their own once-only tracking.

The agent-facing copy of this policy is the `Unasked messages` section of `agents/personal/SOUL.md`, which OpenClaw puts in the personal agent's system prompt; the personal standing orders hold a one-line rule. Questions the user asks (what is in Todoist today, show my workout, remind me to train tonight, help me plan my day) are answered normally.

## Memory Boundary

Routines may suggest new memories from repeated patterns, but inferred memories must not be stored silently. The assistant should ask before storing inferred memories, and sensitive memories require Telegram approval.
