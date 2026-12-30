# Project Structure

This repo is the source of truth for Hilla's prompts, config templates, safety policy, helper scripts, tests, and docs. OpenClaw runtime files are generated locally.

## Source Directories

- `agents/`: source prompts and standing orders.
- `agents/personal/skills/<skill>/SKILL.md`: OpenClaw skills for the personal agent: `calendar-planning`, `coaching`, `contract-renewals`, `min-golf`, `stock-watch` and `travel-deals`. `render:config` copies them into `.openclaw/workspace-personal/skills/`, where OpenClaw discovers them; the model sees only each skill's name and description until it reads the file, so skills do not count against the project-doc budget either.
- `agents/personal/guides/`: detailed feature guides that a helper serves on demand, such as `npm run --silent focus -- guide`, `npm run --silent playbook -- guide`, `npm run --silent weekly-plan -- guide` and `npm run --silent assistant:status -- guide`. They are not rendered into workspaces and do not count against the project-doc budget.
- `config/`: JSON configuration templates used by render scripts and tests.
- `scripts/`: command-line helpers for config rendering, status, routines, Todoist, memory, Min Golf, and quiet ops.
- `scripts/lib/`: reusable helper modules with unit coverage.
- `tests/`: Node test suite.
- `evals/`: an evaluation in which a made-up person talks with a second Hilla (`docs/operations/evaluation.md`). Nothing that Hilla itself runs uses it.
- `docs/`: product, architecture, operations, security, setup, and Codex-facing guidance.

## Generated Runtime Directories

- `.openclaw/openclaw.json`: rendered config.
- `.openclaw/workspace-*`: generated per-agent workspaces.
- `.openclaw/agents/*`: generated OpenClaw agent directories.
- `.openclaw/state`: runtime state, including the Gateway's SQLite database (cron jobs and their run history), memories, weekly plans (`weekly-plan/`), the disposable focus session record (`focus/`), scheduled messages that haven't arrived yet (`outbox/`, owner-only), what the scheduled routines found and which turns failed (`routines/notices.json`, owner-only), the private contract register (`contracts/`, owner-only, one file per contract, with the renewal watch's notes in `contracts/watch/`), the register of open decisions (`decisions/register.json`, owner-only), the private stock watchlist (`stock-watch/`, owner-only: `watchlist/` records, the monitor's events, source health and report dates in `monitor/`, each event's importance, analysis, alert and answer plus the outbox in `alerts/`, the alert preferences in `preferences.json`, public listing caches in `cache/`), and Telegram state.

## Scheduled Jobs

The running Gateway's scheduler is the only source of truth for cron jobs and reminders. Scripts read and change it only through `scripts/lib/live-cron.mjs`, which calls the supported `openclaw cron` CLI. The old `.openclaw/state/cron/jobs.json` was migrated into the Gateway's database (renamed `jobs.json.migrated`) and is not read by anything.

Generated runtime files are local and private. They are ignored by git and should not be committed.

## Config Flow

1. Source prompts live in `agents/<agent>/AGENTS.md`.
2. Agent registry lives in `config/agents.json`.
3. Local env values live in `.env`.
4. `npm run render:config` renders `.openclaw/openclaw.json` and generated prompt workspaces.
5. The OpenClaw gateway loads the rendered config.

Rendering asks the installed OpenClaw for its version. From August 2026 on it writes the same settings in the form that is valid there (`inLaterForm`), says that nothing is left to be taken over, and pins what OpenClaw does differently by itself since then. So the config is rendered again right after an update, before the new version reads it (`docs/operations/openclaw-update.md`).

### What a Turn Is Shown and Given

`scripts/render-openclaw-config.mjs` decides what the runtime adds to an agent's turn:

- **Skills.** An agent sees its own skills from `agents/<agent>/skills/` plus three of OpenClaw's: `gog` (Calendar and Gmail), `browser-automation` (Min Golf) and `weather`. Skills installed on this Mac for other tools stay out, both from OpenClaw's list and from the one the Codex program makes itself. To give the agents another one, add its name to `SHARED_SKILLS`. This decides what an agent is told about, not what its shell can run.
- **Connected ChatGPT services.** The Codex program signs in with a ChatGPT account and can offer the agents the services connected to that account. That is off for Hilla: the agents reach Calendar and Todoist only through `gog` and Hilla's own helpers, with their checks and questions. The exception is reading mail, which keeps the functions of Gmail that search and read, by name; whatever sends or changes mail stays off.
- **Tools.** What Hilla has no use for is left out: changing the Gateway's configuration, other paired devices, writing its own skills, and making pictures, music, video or speech. `config/agent-access.json` decides this and the services; `docs/operations/daily-operation.md` says how to give something back. An OpenClaw from August 2026 or later gets a list of what the agents may use (`toolsGiven`): leaving out a single tool would take Codex's own commands away there, and the check of them.
- **Credentials.** The Telegram bot token, the Todoist token and the OpenRouter key are removed from the environment of what an agent runs. The helpers read them from `.env`. A test fails when `.env.example` gets a new credential that isn't on that list. Commands also run without `~/.zprofile` and `~/.zshrc`, which could load a key of their own, and find their programs through the Gateway's own `PATH`. zsh always reads `~/.zshenv`, so no key belongs in that file. `npm run doctor` says when a shell that Codex saved holds a credential.
- **Commands.** What `config/command-policy.json` lists runs at once, and its `stage` says what happens to anything else. The renderer sets this up in each agent's `codex-home` (`scripts/lib/codex-home.mjs`): a rules file, and a marked block in `config.toml` that has Codex ask `scripts/command-check.mjs`. Codex keeps settings of its own in that file, and they stay as they are. See "Which Commands Run" in `docs/security/approval-model.md`.
- **Other agents.** There are none: the personal agent does the work itself, and reads a skill when a subject needs one. OpenClaw would let it hand work only to a copy of itself, and the note that a copy is done comes after the answer: what the agent says to the note is then all the user gets. So Codex is started with room for one agent. `admin`, `health` and `research` were set up earlier and never used by it; they were retired in December 2026 (`docs/operations/daily-operation.md` has the way back).
- **Memory.** OpenClaw's own notes before it shortens a long conversation are off. Only the memory helper writes memory.
- **Who it is.** Its instructions come from the repository: `AGENTS.md`, and `SOUL.md` where there is one. OpenClaw's own texts for a new agent (`BOOTSTRAP.md`, `IDENTITY.md`, `SOUL.md`, `TOOLS.md`, `USER.md`) ask it to make itself up and to write down what it learns, so the renderer sets them aside (`docs/operations/housekeeping.md`), and `skipBootstrap` keeps OpenClaw from writing them again. To give an agent one of them, add it to `agents/<agent>/`. Until July 2026 the renderer also sees to a `HEARTBEAT.md` without tasks, in place of a missing one or OpenClaw's old text: otherwise the agent takes a turn of its own every half hour ("Turns The Agent Takes By Itself" in `docs/operations/daily-operation.md`).

### Prompt Size Budget

The agents run on the Codex harness, which gives a turn the `AGENTS.md` of the agent's workspace. By itself Codex would start at the top of the repository and add this repo's root `AGENTS.md`, the guide for people who program Hilla; `project_root_markers=[]` in `scripts/render-openclaw-config.mjs` keeps it out. Codex reads at most 32 KiB of these files. Anything past that is dropped without an error, and the end of an agent prompt holds its Confirm-before-action rules. `tests/agent-boundaries.test.mjs` fails when an agent prompt plus the root guide uses more than four fifths of it, so there is always room for a new rule, also if another version of Codex reads the guide again. Keep prompt additions compact, and check a new session's Codex rollout after large prompt changes.

`agents/personal/SOUL.md` is outside that budget: OpenClaw puts it in the system prompt it builds (its "Agent Soul" section, in each turn's developer instructions), scheduled turns included. It holds the personal agent's voice and the policy for messages the user did not ask for.

A new capability keeps its triggers and hard boundaries in the standing orders and moves the detail into `agents/personal/guides/<feature>.md`, which its helper prints when the agent runs it, or into a skill when it has no helper, such as `coaching`. The focus, playbook and weekly-plan guides work this way: the prompt says when to run `npm run --silent focus -- guide` or `npm run --silent playbook -- guide`, and tests pin both the pointer and the guide.

## Languages

Hilla writes to the user in English, Swedish or Finnish: the language of their latest message, or the one they have asked for.

- What the model writes or passes on follows the short "Language" rule in `agents/personal/AGENTS.md`. Helper texts, guidance and errors that the model reads stay in English.
- What a helper words itself, such as the weekly plan, renewal alerts and failure notices, is worded by `scripts/lib/wording.mjs`. The code has the English with a tag, ``t`Your discount ends ${date}.` ``, and `scripts/lib/texts/` has the Swedish and Finnish under the same English. `tests/wording.test.mjs` fails when one is missing or no longer used. Dates come from `scripts/lib/date-words.mjs`.
- Only the text that is about to be sent is made in the user's language (`inLanguage`). What the code stores, compares or logs stays in English, and `retell` words a stored text when it is shown. What the user or a model wrote, such as a focus for golf practice or how two offers differ, is kept as it was written (`retellIfOurs` where it could be either).
- A phrase a message asks the user to say has to be understood in each language. `tests/weekly-plan-language.test.mjs` checks that for the plan.
- `scripts/lib/user-language.mjs` finds the language: the memory `tone/message-language`, or else the newest message in the chat that is clear enough, or else English. It counts common words and needs no model. `npm run doctor` shows what it found.
- A scheduled turn has no message to go by, so the helper tells it which language to write in.

## Capability Registry

`scripts/lib/capabilities.mjs` is the only list of what Hilla tells the user it can do. Help answers come from it through `npm run --silent capabilities -- guide`, never from a feature list in a prompt or a doc, so no other file keeps one. Each entry has one side-effect profile (effect, approval, automatic), and actions with different boundaries are separate entries. A boundary users tend to assume, such as Calendar writes or sending email, is an entry marked not supported, with what Hilla offers instead.

A new capability adds its entry in the same change. `tests/capabilities.test.mjs` fails when an available entry has no helper script or defining prompt or guide section behind it, when its approval disagrees with `config/approval-policy.json`, or when a pinned entry disappears.

## Safety Flow

`config/approval-policy.json`, `docs/security/approval-model.md`, and agent prompts should agree. Tests enforce important prompt and policy boundaries in:

- `tests/approval-policy.test.mjs`
- `tests/approval-language.test.mjs`
- `tests/agent-boundaries.test.mjs`
- `tests/inbox-action.test.mjs`
