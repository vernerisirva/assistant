# Product Overview

Hilla is a personal Telegram assistant that runs locally through OpenClaw. It helps with daily logistics, reminders, routines, health support, food planning, golf/admin tasks, research, and safe follow-through on personal commitments.

The product direction is practical rather than expansive:

- Keep one Telegram-facing assistant experience.
- Have one agent do the work, so that no answer depends on a hand-off.
- Make useful low-risk actions fast.
- Keep risky or externally visible side effects approval-gated.
- Prefer small improvements that make day-to-day use clearer, quieter, and more reliable.

## One Agent

Hilla is one agent, `personal`. It does the work itself, including on-demand coaching, and reads a skill when a subject needs one, such as the calendar, Min Golf, travel, contracts or stocks.

## Ask What Hilla Can Do

Ask `What can you do?` or `Help` at any time. Narrower questions get only the part that applies:

- `What can you do with golf?`, `What can you do with Todoist?`, `What can help me sleep better?`
- `What can you do automatically?`: what runs on its own, and whether it is switched on right now.
- `What needs my approval?`: which kinds of action wait for an OK, and which are done on a plain request.
- `What could you help me with right now?`: at most three suggestions that fit the conversation.

Every answer comes from one capability registry, `scripts/lib/capabilities.mjs`, not from the model's memory. `npm run capabilities` prints the same list. It separates what Hilla can do from what it only previews or drafts (a Calendar event, an email reply) and from what it does not support, so help never claims a feature that is not there. This page does not repeat the list, so it cannot drift from it.

## On-Demand Coaching

Hilla coaches when asked: golf and work performance, attention, staying present, recovering from mistakes, confidence, process routines, and sleep habits. It works like a practical coach. It asks only the questions that change the advice, picks one small intervention, and gives one action or cue. Five modes cover it: quick reset, in-performance, pre-performance setup, debrief, and sleep coaching.

Coaching is conversation only. It never creates tasks, events, reminders, or routines, runs on no schedule, and stores a playbook entry such as a golf cue word only when the user sets it explicitly. It is not therapy. It does not diagnose, and it points to professional care for persistent sleep problems or significant distress. The contract lives in `agents/personal/skills/coaching/SKILL.md`; `npm run inbox:debug -- "I just made a double bogey"` shows how a message would be handled.

## Playbooks And Debriefs

Hilla keeps the user's own routines so coaching stops inventing a new method each time:

- `Save that as my bad-shot reset`, `Remember this as my meeting prep routine`: saved only on an explicit request or a yes. `That reset worked really well today` gets an offer, not a save.
- `Use my pre-round routine`, `What's my bad-shot reset?`, `Show my playbooks`: coaching and focus use a saved routine that fits before anything new, unless the situation differs or the user asks for another approach.
- `Change my golf cue word to commit`, `Add one breath before the target step`: one exact change, or a question when the target is unclear.
- `Debrief my round`, `Debrief this focus session`: a few prompts, then `Keep`, `Adjust`, and `Possible lesson`. The lesson is saved only if the user says yes.

Playbooks live in the normal memory store. They hold behaviour, never conclusions about the person: `Before presentations: review the opening sentence for two minutes`, not `lacks confidence`.

## What's Waiting On You

`What are you waiting on from me?`, `Anything pending?`, or `What do I need to approve?` gets one read-only list of the things Hilla is genuinely waiting on: a weekly plan awaiting review, with the time it applies, a change to an applied plan that waits for approval, everything in the list of open decisions that needs the user, and a running focus session. So a question of the Sunday review, a contract with a deadline and a clash in the calendar are in both answers. The list is built from stored state and the calendar, never from conversation guesses, so a task that is due or a habit Hilla could suggest is not "pending". If a source cannot be read, Hilla says so instead of claiming nothing is waiting. Other approval questions asked in chat are not stored; Hilla adds one only if it asked it earlier in the same conversation.

## Focus And Next Action

Tell Hilla the situation and it helps pick the next action:

- `I have 45 minutes, what should I do?` gets one recommendation that fits the time, optionally a fallback, and one thing not worth starting. It works from what the user just said, then Todoist and Calendar state fetched now, then the running session and project, then saved preferences, and it never invents tasks or deadlines.
- `Start a 45-minute focus session on my thesis` sets up one block: outcome, first action, done-when, and what to ignore. `I'm stuck`, `I found another bug`, or `What next?` during the block get the immediate next step, without new scope. `Done` ends it and offers an optional 60-second debrief.
- `I'm working on my thesis` keeps recommendations on the thesis for this conversation. It is not stored.

A focus session is a small local record under `.openclaw/state/focus/`, holding task facts only and deleted when the session ends. There are no timers or scheduled messages, and recommendations never create, complete, or move Todoist tasks, touch Calendar, or add reminders. Hilla may offer to create a task, and then the normal Todoist rules apply.

## Product Priorities

1. Reliable Telegram operation.
2. Clear approvals for side effects.
3. Useful routines without notification noise.
4. Better task and calendar follow-through.
5. Maintainable prompts, config, docs, and tests.

Planning docs:

- Roadmap: `docs/product/roadmap.md`
- Backlog: `docs/product/backlog.md`
