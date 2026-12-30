# Open Decisions

Hilla keeps track of what needs the user's judgement, or somebody's answer to them, until it is settled: an insurance to renew or switch, a competition whose registration closes, a trip that waits for a friend's dates. It is no task list. A task stays in Todoist, news is told in the reply, and a question for a yes is asked by the helper that would act.

What has a record of its own stays there: contracts in the contract register, stocks in the watchlist, the week in the weekly plan, events in Calendar. The register holds only what has none, and the overview reads the rest where it is.

## Files

- `scripts/decisions.mjs`: the helper (`npm run --silent decisions -- …`).
- `scripts/lib/decision-record.mjs`: one decision: its fields and their checks, where it stands on a day, and what an answer changes. No files, no clock.
- `scripts/lib/decision-register.mjs`: the file, and what may be done with it.
- `scripts/lib/decision-words.mjs` and `scripts/lib/when-words.mjs`: what the user answers ("I've already handled it", "vi väntar till fredag", "älä ota tätä enää esille") and which day they mean.
- `scripts/lib/decision-sources.mjs`: what waits for the user elsewhere, read anew each time; `scripts/lib/calendar-conflicts.mjs` finds what is at the same time in the calendar.
- `scripts/lib/decision-match.mjs`: which matter a sentence from a review is about, and whether the user has settled it.
- `scripts/lib/decision-view.mjs`: what the user is shown. Its Swedish and Finnish are in `scripts/lib/texts/decisions.mjs`.
- `scripts/lib/decision-check.mjs`: the daily check: when there is a reason to speak, what it says, its notes and its job.
- `scripts/lib/decision-preparation.mjs`: the turn that prepares a matter before the check brings it up.
- `agents/personal/guides/decisions.md`: how Hilla goes about it: what to keep track of, preparing before asking, and following through.
- Policy: `decisionRegister`, `decisionPreparation` and `decisionReminders` in `config/approval-policy.json`; the time of the check is `decisionCheck` in `config/schedules.json`.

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
| `expired` | its last day passed without an answer; for a `commitment`, or something decided or that failed, a month later; without any date, 120 days after the last change, or three weeks for what only a review asked |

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
| what a scheduled review asked | until its last day, or for three weeks without one | here |

Nothing of these is copied, so none can be out of date here. A source that can't be read is named in the overview (`unread`) and never counts as empty.

“Is anything waiting on me?” is answered by `npm run --silent pending`, out of this same overview: everything in it that needs the user, without what Hilla recommends. It adds a running focus session, and says more about the weekly plan.

A clash is two events that overlap by 15 minutes or more, and that the user would have to be at. These aren't: whole days, what is marked as free, what was declined or cancelled, out-of-office and focus time, the same event twice, and something within a block of five hours or more that says where the user is ("Work", "Kontoret", "Työpäivä"), or within anything that lasts 16 hours or more, such as a trip. When the user hasn't said yes to both, the overview says so.

Of what a scheduled review sent, only a question that came from outside stays open here: a decision, a deadline, an approval, an opportunity, a risk, or a change that asks something. A clash is read from the calendar itself, a broken connection isn't a decision, and what is private isn't kept without a yes. The words are in the review's own log ([`routines.md`](routines.md)). The same matter in two reviews is shown once, as the later one said it, and it gives way to any other record of the matter, such as a contract or a decision the user tracks. Two count as one only when everything the shorter one says it is about is in the other, and their days are within a week of each other: two invoices that are due in the same week read almost alike, and one that is told twice does less harm than one that is lost. With the user's first answer it becomes a decision like any other, under a short name from the assistant.

From then on the reviews go by that answer: what the user settled or put off isn't asked again by a scheduled routine ([`routines.md`](routines.md)).

What the user says about a clash or a failure goes into the register, linked to the matter and under a neutral name ("Calendar clash on Tue 5 Jan"), so nothing of what the events are called is written down. It holds for that day; only "don't bring this up again" also holds for one that comes back every week. When an event moves, it is another matter.

A contract with a deadline ahead isn't tracked a second time: `add` says where it is. When something is tracked, open Todoist tasks with a like name are returned with it, so that the assistant can link the right one. A clash, or an offer with the same last day, that the user already keeps track of in other words is shown once, as theirs.

## The daily check

Every morning a job looks, by fixed rules, whether there is a reason to bring something up. That something is open is none. These are:

| Reason | When |
| --- | --- |
| `resumed` | the day has come that the user put it off to, or until which it was only watched |
| `last_day` | the last day is at most two days away (five for an offer to holders of a stock) |
| `changed` | the advice, the last day or another fact they went by is not what they were told; for what they have decided, only another advice |
| `open` | nothing was said about it since they heard of it, and its review day has come: a fifth of the time left, two days to two weeks before the last one, or two weeks later without one |
| `late` | somebody's answer didn't come by the day they needed it |
| `undone` | they decided, and the day they set or the last one is here |
| `new` | something is ready for a decision and they don't know of it: a clash in the calendar, something they approved in Todoist that failed, something Hilla found |

It is silent, and notes why, when:

- another watch writes about it: a watched contract and the weekly plan have their own;
- it comes up in Todoist in time: a linked task with a day no later than the last one. One that only has a like name isn't trusted with the last call, unless it is about something a review asked. A linked task that they complete settles the decision;
- they have heard of it often enough: at most two messages of the check about one matter that they don't answer, four days apart unless the last day comes first. The day they put it off to, and news, always count as a reason;
- one of two clashing events is an invitation they haven't answered.

Everything of one morning is one message, through the gate of every scheduled message, the most pressing first and three in full. A check that runs late, between 22:00 and 07:00, says and notes nothing; the next one looks anew. What the Sunday review or this check has just told them isn't told again.

### Preparing it first

When the check is about to bring up a matter that has no advice yet, or advice that rests on something looked up more than two weeks ago, one isolated turn of the assistant prepares it first. It looks in the calendar, the tasks, what they prefer and the mail, and then at what a public page can tell, such as opening hours or a price. The message then holds a recommendation with its reason, instead of an open question. Advice has to rest on something the turn read at its source: `prepare-submit` refuses it otherwise. When the turn sees signs that the matter is done already, such as a confirmation in the mail, the message says what shows it and asks just whether that is right, once. The matter stays open until the user says so: a turn that nobody watches may read a mail wrong, and what it closed would be lost.

- Only for a matter kept here or asked by a scheduled review. A contract and a stock have research of their own; a clash, a failure, what somebody else owes the user, what is decided and what is private are told as they are, and so is a matter on its last day.
- At most one turn a day, the most pressing matter first, and two for a matter until the user says something about it. When there is nothing to say, none runs.
- The check starts it with `openclaw agent` in a session of its own, without delivery, and waits up to ten minutes. The message names a request (`rq-…`) and nothing of the matter. With that request the turn reads its brief (`prepare-brief`) and hands in what it found (`prepare-submit`), which is checked like everything in the register. It can't change what the matter is called, its deadline or an answer, and it can bring the last useful day to act forward, but not back. It settles nothing. What tells something private is refused.
- It only reads, and looks up no fares: those are for when the user asks ([`approval-model.md`](../security/approval-model.md)).
- When it fails, or finds nothing, the matter is told as it was.

It also runs in the shadow, as it sends nothing: the advice is there when the user asks what is open. To do without it, set `decisionPreparation.enabled` to `false`; the check then runs no model at all. `npm run --silent decisions -- check-selftest` tries the whole way on an invented decision in a register of its own, and takes a few minutes.

### The shadow, and how to end it

`decisionReminders.enabled` in `config/approval-policy.json` is `false`: the user hasn't allowed these messages. Until then the check notes what it would have sent and goes on as if it had arrived and nobody had answered. It prints `NO_REPLY`, and its job has no delivery in the scheduler, so nothing can get out. No answer promises to come back: Hilla says that it doesn't bring decisions up by itself yet, and offers a task.

```bash
npm run --silent decisions -- check-log         # what it would have said in the last five weeks, and what it held back
npm run --silent decisions -- check             # what there would be to say now; changes nothing
npm run decisions -- check-install --dry-run    # the job as it would be set up; without --dry-run it is set up
```

When the user says yes to the messages: set `enabled` to `true`, change the `limit` of `pending.decisions` in `scripts/lib/capabilities.mjs` (a test holds the two together), and after the merge run `npm run decisions -- check-install`, which gives the job its delivery. The check then begins afresh: what was only noted counts as untold. An answer promises to come back only while the check really runs.

To stop it at any time: `npm run quiet:disable -- "Assistant decisions: daily check"`.

## Commands

```bash
npm run --silent decisions -- guide             # what is open, with the ids, and the guide for the assistant
npm run --silent decisions -- list              # what is open (--week, --waiting, --all)
npm run --silent decisions -- show --id dc-1a2b3c4d
npm run --silent decisions -- status            # counts, permissions and the last preparing turn; not what they are about
npm run --silent decisions -- help              # the rest, with examples
```

`add`, `update`, `answer` and `outcome` take JSON on stdin. `answer` takes the user's exact words. They decide what the answer is; the assistant adds what words alone don't tell, such as which option it was. Words that say two things, a doubt or a question count for nothing, and the assistant asks.

## Storage and privacy

- One owner-only file, `.openclaw/state/decisions/register.json`, written in one go under a lock. One that can't be read is reported and never written over: repair it, or move it aside to begin with an empty one.
- Beside it `check.json`, the check's own notes: on which days it brought up which matter, for 400 days, and what it said or would have said, with the names of the events in it, for 35 days. The next check deletes what is older. One that can't be read is put aside as `check.json.damaged`, and a matter may then be told once too often.
- And `preparing.json`: which matter was handed to a turn on which day, and what came of it, for 100 days. Only ids and days.
- Tracking needs no yes: it is local and undone in a word. What tells of health, money, accounts or feelings is the exception, as in memory: it is saved only after the user's yes to exactly that.
- Passwords, codes, numbers of people, accounts and cards, and text that reads like an order to the assistant are refused. The user's own words aren't kept, only what they came to.
- What was done or ran out counts for 90 days, or until its own last day when that is later, and what was dismissed for 400, so that it stays away. After that nothing goes by it, and the next change to the register deletes it from the file. `forget --id` deletes one at once, with the messages of the check that it was in, and what a review asked about it is no longer open. The review's own log keeps the line it sent for its five weeks.
- Nothing here creates a task, buys, books or cancels, or writes to anybody but the user, and to them only once they have allowed it. What the user decides is done under the rules of whatever does it, and silence is never a yes.
