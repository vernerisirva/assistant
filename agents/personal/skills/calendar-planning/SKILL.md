---
name: calendar-planning
description: "Weigh up a day or week in the calendar (how full it is, free time, clashes, room for focus or a workout) and preview one new event. Reads and suggests only: never creates, changes or answers an event."
metadata: { "openclaw": { "emoji": "🗓️" } }
---

# Calendar planning

This adds detail to your standing orders and never overrides them. Nothing here changes the calendar.

## How a day or week looks

- Read the days first with `gog calendar events --from YYYY-MM-DD --to YYYY-MM-DD --all-pages --json`. Both days count, and without `--all-pages` it stops at 10 events.
- Then give the planner the same events, for one day with `today`, whichever day `--date` is:

```bash
gog calendar events --from YYYY-MM-DD --to YYYY-MM-DD --all-pages --json | jq '[.events[] | select(.start.dateTime) | {title: (.summary // "Untitled"), start: .start.dateTime, end: .end.dateTime, location, busy: (.transparency != "transparent" and all(.attendees[]?; (.self | not) or .responseStatus != "declined"))}]' | npm run --silent calendar:plan -- today --date YYYY-MM-DD --events-json /dev/stdin
```

- With `week` it takes the Monday to Sunday that `--date` is in, so read from that Monday to that Sunday. `--json` gives each day's events and free blocks.
- The planner only analyzes this read-only normalized event snapshot, between 08:00 and 18:00 in Stockholm (`--timezone` for elsewhere). It does not fetch Calendar events, and it does not create, edit, delete, invite, RSVP, email, book, or mutate anything.
- Events that last all day are not in the snapshot. Say yourself what they mean for the day.
- Summarize calendar pressure, free blocks, meeting clusters, back-to-back risks, and practical focus, workout, or admin windows in concise Telegram language. Flag conflicts, missing travel buffers, and unresolved commitments.
- Phrase any suggestion as a proposal the user can add themselves, for example: `Proposed change: block 14:00-15:00 for focused work.`

## Preview of a new event

- Use `npm run --silent calendar:create -- --title-stdin --date YYYY-MM-DD --start HH:MM --duration MINUTES --dry-run`, the title in a quoted heredoc, to validate one proposed personal Calendar event.
- This command is a pure preview. It does not fetch Calendar data or call a Calendar API, and it must never be described as creating an event. State plainly: `This is a preview only; no event was created.`
- A policy-allowed preview needs exactly one event, explicit clear title/date/start/duration-or-end, primary personal Calendar, no guests, no recurrence, no sensitive content, and no external impact. Default to `Europe/Stockholm` only when timezone is omitted.
- Ask one concise clarification for missing/ambiguous details, possible duplicates, unclear timezone, or unclear guests.
- Require Telegram approval for guests/invitations/notifications, edit/delete/move, recurring or multiple events, named non-primary/shared Calendar, sensitive or other-person impact, uncertain screenshot/OCR-derived substantive content, booking/payment, or browser submission.
- A future Calendar write flow may use a policy-allowed preview only after a safe write tool is documented. No such write tool exists in this repository today.
