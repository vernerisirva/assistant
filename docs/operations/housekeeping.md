# Housekeeping

What Hilla leaves on the disk under `.openclaw/`, how long it is kept, and how it goes. The rules are in `config/housekeeping.json`; the code is `scripts/lib/housekeeping.mjs`.

## Look

```bash
npm run housekeeping
```

This shows what may go now, by rule and with sizes, and gives it an id. It changes nothing. `--json` adds every path. `npm run doctor` shows the total.

| Rule | What it is | Kept | How it goes |
| --- | --- | --- | --- |
| `log-space` | Empty space in the log databases of the Codex program | - | Freed in place (`VACUUM`); no entry is lost |
| `browser-cache` | Pages the browser saved to load them faster; its settings and sign-ins stay | 30 days after the last use | Deleted |
| `plugin-copies` | Codex's copies of its plugin catalogue | 30 days after the last use | Deleted |
| `compile-cache` | Compiled programs, kept to start faster | 30 days | Deleted |
| `records` | Technical records of old turns: scheduled runs, and the tool calls behind the chat | 60 days | Set aside for 30 days, then deleted |
| `old-settings` | Old copies of settings, jobs and stores, from before OpenClaw moved them | 90 days | Set aside for 30 days, then deleted |

There is no rule, and so nothing ever goes, for:

- what was said in the chat (`<session>.jsonl` and the ones kept when a session starts afresh; from August 2026 on OpenClaw has it in the agent's database, and moves the files to `session-sqlite-import-archive/`);
- sessions that are in use, however long they have been silent, and Codex's record of the thread each of them goes on with. When OpenClaw's index of an agent's sessions or its store can't be read, all of that agent's records stay;
- what Hilla keeps for the user: memory, weekly plans, contracts, open decisions, the stock watch, feedback, the approval log;
- credentials, the Gateway's own databases and installed plugins;
- anything outside `.openclaw/`, also behind a link that leads there.

## Clean up

```bash
npm run housekeeping -- apply HK-20261225T1730-0123456789
```

This does exactly what the look with that id showed. When any of it has changed since, it does nothing and asks for a new look. What has grown old after the look isn't touched, so an id can be used days later.

A file that can't go is named and doesn't keep the others.

## Put back

What is set aside lies in `.openclaw/cleanup/<day>/`, under the path it had:

```bash
npm run housekeeping -- undo 2026-12-25
```

This puts everything from that day back, except where there is something again. After 30 days a clean-up deletes it for good. Caches aren't set aside: they come back by themselves.

## Once a month

`monthly.on` in `config/housekeeping.json` is off: nothing goes without someone running the command. With it on, a job without a model cleans up by the same rules once a month and sends no message unless it fails:

```bash
npm run housekeeping -- install --dry-run
npm run housekeeping -- install
```

To stop it, set `monthly.on` to `false` (the job then fails and says so) or switch off the job: `npm run quiet:disable -- "Assistant housekeeping: monthly"`.

## Jobs nobody needs

`npm run doctor` warns about scheduled jobs that are named like Hilla's own ("Assistant …") but that the repository doesn't set up, and `npm run quiet:audit` lists them with their ids. Jobs with other names are the user's own reminders. The repository has no command that deletes a job: look at it first, keep a copy of what it was, and use OpenClaw's `openclaw cron rm <id>`.

## Agents

`config/agents.json` has one agent, `personal`, and `render:config` writes its instructions from the repository. OpenClaw's own texts for a new agent (`BOOTSTRAP.md`, `IDENTITY.md`, `TOOLS.md`, `USER.md`, and `SOUL.md` where the repository has none) ask it to make itself up and to write down what it learns, so `render:config` sets them aside in `.openclaw/cleanup/<day>/`.

An agent that is taken out of `config/agents.json` leaves its folders behind: `.openclaw/agents/<id>`, `.openclaw/workspace-<id>` and, with what was said to it, `.openclaw/state/agents/<id>`. The rules above go on working inside them, and none takes a whole folder. `admin`, `health` and `research` were retired in December 2026; "Bringing A Retired Agent Back" in `docs/operations/daily-operation.md` says how their folders are set aside and come back.
