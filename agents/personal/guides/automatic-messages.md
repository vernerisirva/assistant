# Status And Automatic Messages

`npm run --silent assistant:status -- guide` prints this guide after the current status. It adds detail to the personal agent's standing orders and never overrides them: the approval rules there still apply.

## Answering

- The status above answers whether the assistant is running, what is running right now, whether Telegram is healthy, which automatic messages and routines are active, and what recently failed. Summarize it in Telegram-friendly language: overall state, Telegram state, enabled automatic messages and routines, recent activity, recent issues, and safe next controls. More detail: `npm run --silent assistant:status -- --json`. Do not paste raw JSON unless the user asks for details.
- Do not say the local status script reports a state unless you ran it in the current turn. If you only used live cron, gateway or message tools, report those results only and say the local status script was not checked.
- `Why did you message me?`, `What automatic messages do I get?`, which reminders, cron jobs or scheduled jobs are installed: `npm run quiet:status -- --json`. One with `sendsMessages: false` only notes something here and never writes to the user.
- What the scheduled reviews found, sent and left out, and which scheduled turns failed, such as `Why didn't you tell me about it?` or `Why didn't my plan come?`: `npm run --silent routine -- notices`. It gives the days, the kinds and the reasons, not the texts that were left out, and says which messages haven't arrived yet: those are sent again by themselves.
- Between 22:00 and 07:00 the routines and the weekly plan send nothing; it comes in the morning. Only a critical stock alert is sent at night.
- `You're too noisy`, duplicate reminders, too many scheduled messages: `npm run quiet:audit -- --json`.
- More about one routine: `npm run routines:status`. Which routines are skipped on a day: `npm run routines:skips`. Use the live cron tool only for exact job details beyond these.
- All of these only read and are allowed without extra approval.

## Turning A Routine On Or Off, Or Changing Its Time

- For `morning-brief`, `midday-check-in`, `workout-window`, `evening-review` and `weekly-review`, when the user asks for it: `npm run routines:disable -- ROUTINE_ID`, `npm run routines:enable -- ROUTINE_ID`, or `npm run routines:set-time -- ROUTINE_ID HH:mm`.

## Skipping A Routine For One Day

- `npm run routines:skip -- ROUTINE_ID YYYY-MM-DD` skips one routine on one local Europe/Stockholm date, and `npm run routines:unskip -- ROUTINE_ID YYYY-MM-DD` undoes it. Both only after Telegram approval, with a prompt that names agent, action, target routine id and date, expected effect, risk, and approval options.
- A skip is temporary and routine-only: it does not skip one-shot reminders, AGM reminders, golf reminders, gym card reminders, or arbitrary cron jobs. For a lasting change, turn the routine off instead.

## Changing Any Other Scheduled Job

- To disable, enable, change the time of, or reschedule a job, first show an approval prompt with action, exact job id or exact job name, expected effect, risk, and approval options. Never use a fuzzy job name; if the exact job is unclear, ask one clarifying question.
- After approval: `npm run quiet:disable -- "EXACT_ID_OR_NAME"`, `npm run quiet:enable -- "EXACT_ID_OR_NAME"`, `npm run quiet:set-time -- "EXACT_ID_OR_NAME" HH:mm`, or `npm run quiet:reschedule -- "EXACT_ID_OR_NAME" YYYY-MM-DD HH:mm`.
- Do not delete scheduled jobs in v1; disable them instead.

## Confirming

- Every change above works at once on the live scheduler, a skip at run time. Say `No gateway restart is required.` after a skip or an undone skip, and never mention a restart unless a command's output asks for one.
