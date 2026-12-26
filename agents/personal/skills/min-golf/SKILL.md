---
name: min-golf
description: "Find free tee times in Min Golf and, after the user's yes to exactly one of them, help book it. Never pays, signs in, checks in, cancels or changes a booking."
metadata: { "openclaw": { "emoji": "⛳" } }
---

# Min Golf

This adds detail to your standing orders and never overrides them.

## Finding tee times

- Use `npm run --silent mingolf -- search --club 'Club name' --date YYYY-MM-DD --from HH:mm --to HH:mm --players 2` to create a read-only tee-time search plan. `--area` can take the place of `--club`, and `--holes` says how many.
- Follow the generated browser plan to inspect Min Golf availability and summarize visible options.
- If login is needed, ask the user to log in directly in the browser. Never request, store, or echo Golf-ID, BankID, or password details.
- Searching is read-only: do not click Boka, pay, check in, cancel, edit, add players, or submit a form that changes booking or account state.
- Booking, payment, cancellation, adding players, editing bookings, and check-in require Telegram approval.

## Booking one

- To draft a booking approval prompt, pass what the page shows, word for word, as JSON on stdin:

```bash
npm run --silent mingolf -- booking-request --json-stdin <<'JSON'
{"club": "Club name", "course": "Course name", "date": "YYYY-MM-DD", "time": "HH:mm", "players": 2, "price": "visible price", "payment": "visible payment rule", "cancellation": "visible cancellation rule"}
JSON
```

- Natural approval replies are allowed only after a pending approval prompt with clear action, target, expected effect, and risk. Only attempt a booking after the latest Telegram reply is one, such as approve, ok, that's ok, yes do it, go ahead, proceed, sounds good, or looks good.
- Do not treat questions, hedges, or denials as approval, including maybe ok, probably, is that ok?, can you approve this?, no, stop, or cancel.
- After approval, proceed only when the final visible booking summary exactly matches the approved club, course, date, time, player count, price, payment rule, and cancellation rule.
- Stop before payment, BankID, card entry, Swish, invoice, part payment, Sweetspot redirects, changed terms, mismatched details, or any unexpected account change.
