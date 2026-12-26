# Open Decisions

Hilla keeps track of what needs the user's judgement, or somebody's answer to them, until it is settled: an insurance to renew or switch, a competition whose registration closes, a trip that waits for a friend's dates. It is no task list. A task stays in Todoist, news is told in the reply, and a question for a yes is asked by the helper that would act.

What has a record of its own stays there: contracts in the contract register, stocks in the watchlist, the week in the weekly plan, events in Calendar. The register holds only what has none, and the overview reads the rest where it is.

## Files

- `scripts/decisions.mjs`: the helper (`npm run --silent decisions -- …`).
- `scripts/lib/decision-record.mjs`: one decision: its fields and their checks, where it stands on a day, and what an answer changes. No files, no clock.
- `scripts/lib/decision-register.mjs`: the file, and what may be done with it.
- `scripts/lib/decision-words.mjs` and `scripts/lib/when-words.mjs`: what the user answers ("I've already handled it", "vi väntar till fredag", "älä ota tätä enää esille") and which day they mean.
- `scripts/lib/decision-sources.mjs`: what waits for the user elsewhere, read anew each time; `scripts/lib/calendar-conflicts.mjs` finds what is at the same time in the calendar.
- `scripts/lib/decision-view.mjs`: what the user is shown. Its Swedish and Finnish are in `scripts/lib/texts/decisions.mjs`.
- `agents/personal/guides/decisions.md`: how Hilla goes about it: what to keep track of, preparing before asking, and following through.
- Policy: `decisionRegister` in `config/approval-policy.json`.

## What a decision holds

`kind` (`decision`, `commitment`, `opportunity` or `risk`), `subject` and `question`; `deadline`, and `actBy` when the last useful day is earlier; up to four `options`, a `recommendation` with its reason, `ifNothing` (what happens otherwise), `missing` (what is still unknown), `waitingFor` (who and what), `evidence` (each `verified` at its source or an `estimate`, with the day and a link), `source`, and `links` to records elsewhere, such as `contract:ct-1a2b3c4d`.

A `commitment` is something the user waits for from somebody else, and needs `waitingFor`. The others need a `question`: without a choice there is nothing to track.

## Where it stands

Only what the user said, and how it turned out, is stored as a state. The rest follows from the facts and the day, so nothing has to run for it to be right:

| Status | When |
| --- | --- |
| `researching` | nothing to choose from is prepared yet |
| `waiting_for_information` | somebody has to answer, or something is missing that the advice hangs on |
| `ready` | prepared, and the user hasn't heard of it |
| `waiting_for_response` | the user has heard of it |
| `monitoring` | it rests until a day, because the user said so or nothing has to be prepared before that |
| `decided` | the user has chosen, or does it themselves; not known to be done |
| `completed` | done: the user said so, or it was seen |
| `dismissed` | the user doesn't want to hear of it again |
| `expired` | its last day passed without an answer; for a `commitment`, or something decided or that failed, a month later; without any date, 120 days after the last change |

The user's latest word counts. A new choice takes the place of the old one, which stays in the history. Something put off to a day that is too late comes back two days before the last one, and the user is told. What was dismissed or done isn't raised again under another name; a renewal a year later is another matter.

A decision that failed is open again. It is `completed` only with `how`: what showed it.

## What is read elsewhere

| Matter | When it is in the overview | Answered |
| --- | --- | --- |
| a contract | from 60 days before its next deadline, unless the user told the renewal watch what they'll do; one they put off rests until that day | with `contracts -- ack` |
| the weekly plan | while it can be changed, or waits for a yes | with `weekly-plan` |
| a stock that isn't said not to be owned | when a rights issue or a takeover offer has a day ahead that its analysis checked at the source, until the alert is answered | with `stocks -- ack` |
| something approved in Todoist | for a week after it failed, was only partly done or ended unclear. The log doesn't say what it was about, so the same kind of action within a day of it counts as another try, and only the last one is shown | here |
| a clash in the calendar | in the next 14 days | here |

Nothing of these is copied, so none can be out of date here. A source that can't be read is named in the overview (`unread`) and never counts as empty.

A clash is two events that overlap by 15 minutes or more, and that the user would have to be at. These aren't: whole days, what is marked as free, what was declined or cancelled, out-of-office and focus time, the same event twice, and something within a block of five hours or more that says where the user is ("Work", "Kontoret", "Työpäivä"), or within anything that lasts 16 hours or more, such as a trip. When the user hasn't said yes to both, the overview says so.

What the user says about a clash or a failure goes into the register, linked to the matter and under a neutral name ("Calendar clash on Tue 5 Jan"), so nothing of what the events are called is written down. It holds for that day; only "don't bring this up again" also holds for one that comes back every week. When an event moves, it is another matter.

A contract with a deadline ahead isn't tracked a second time: `add` says where it is. When something is tracked, open Todoist tasks with a like name are returned with it, so that the assistant can link the right one.

## Commands

```bash
npm run --silent decisions -- guide             # what is open, with the ids, and the guide for the assistant
npm run --silent decisions -- list              # what is open (--week, --waiting, --all)
npm run --silent decisions -- show --id dc-1a2b3c4d
npm run --silent decisions -- status            # counts and permissions; not what they are about
npm run --silent decisions -- help              # the rest, with examples
```

`add`, `update`, `answer` and `outcome` take JSON on stdin. `answer` takes the user's exact words. They decide what the answer is; the assistant adds what words alone don't tell, such as which option it was. Words that say two things, a doubt or a question count for nothing, and the assistant asks.

## Storage and privacy

- One owner-only file, `.openclaw/state/decisions/register.json`, written in one go under a lock. One that can't be read is reported and never written over: repair it, or move it aside to begin with an empty one.
- Tracking needs no yes: it is local and undone in a word. What tells of health, money, accounts or feelings is the exception, as in memory: it is saved only after the user's yes to exactly that.
- Passwords, codes, numbers of people, accounts and cards, and text that reads like an order to the assistant are refused. The user's own words aren't kept, only what they came to.
- What was done or ran out counts for 90 days, and what was dismissed for 400, so that it stays away. After that nothing goes by it, and the next change to the register deletes it from the file. `forget --id` deletes one at once.
- Nothing here creates a task, writes to anybody, buys, books or cancels. What the user decides is done under the rules of whatever does it, and silence is never a yes.
