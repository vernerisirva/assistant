# Updating OpenClaw

An update changes four things at once: OpenClaw, the Node.js it runs with, its Codex plugin (with the list of models that the ChatGPT account offers it), and the form of its records. The last one goes one way only: an older OpenClaw refuses records that a newer one has moved. So try a version in a copy first, and go back with a backup.

Hilla works with OpenClaw 2026.7.1 and, since December 2026, with 2026.11.35. `isPastJuly2026` in `scripts/lib/commands.mjs` tells the two apart, by the version that is installed.

## What depends on the version

| What | Where | What to look for in the release notes |
| --- | --- | --- |
| The config | `scripts/render-openclaw-config.mjs` | new, renamed and removed settings, new defaults |
| The tools the agent gets | `config/agent-access.json`, `toolsGiven` | new tools stay out until they are named there |
| The commands that ask | `config/command-policy.json`, `scripts/lib/codex-home.mjs` | how Codex asks, and its hooks |
| Corrections while it starts | `scripts/lib/openclaw-repairs.mjs` | whether they are still needed, and still fit |
| The Mac's service | `scripts/lib/launchd.mjs` | who starts, stops and updates it |
| The scheduler | `scripts/lib/live-cron.mjs`, `scripts/lib/own-turns.mjs` | reasons, retries, turns that nobody asked for |
| Its own records | `scripts/lib/chat-record.mjs`, `sqlite.mjs`, `housekeeping.mjs` | where conversations, questions and the sign-in are kept |

## Try it first

**1. A folder of its own.** Nothing of the installation in daily use changes. `engines` in OpenClaw's `package.json` says which Node.js it needs.

```bash
NEW=~/openclaw-2026.11.35; NODE=24.24.0
mkdir -m 700 $NEW && mkdir $NEW/node $NEW/bin $NEW/state $NEW/home && cd $NEW
curl -fsSLO https://nodejs.org/dist/v$NODE/node-v$NODE-darwin-arm64.tar.gz
curl -fsSL https://nodejs.org/dist/v$NODE/SHASUMS256.txt | grep darwin-arm64.tar.gz | shasum -a 256 -c
tar -xzf node-v$NODE-darwin-arm64.tar.gz -C node --strip-components 1
export HOME=$NEW/home PATH=$NEW/node/bin:$PATH    # in this shell only: npm and OpenClaw leave nothing in yours
npm install -g --prefix $NEW/node --ignore-scripts --no-audit --no-fund openclaw@2026.11.35
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' $NEW/node/bin/node $NEW/node/lib/node_modules/openclaw/dist/entry.js > bin/openclaw && chmod 755 bin/openclaw
export OPENCLAW_STATE_DIR=$NEW/state OPENCLAW_CONFIG_PATH=$NEW/state/openclaw.json OPENCLAW_NO_AUTO_UPDATE=1 OPENCLAW_SERVICE_REPAIR_POLICY=external
bin/openclaw plugins install npm:@openclaw/codex@2026.11.35 --pin
```

Run OpenClaw's own `doctor --fix` with `npm_config_offline=true` there, or it downloads what it misses. A key it finds is enough for that: with one for OpenRouter it wants the plugin of a search service. Hilla's start script keeps that key from it.

**2. The tests that take an installed version.** `HILLA_TEST_OPENCLAW` is the folder, `HILLA_TEST_CODEX` the `codex` program below its `state/npm/`.

```bash
HILLA_TEST_OPENCLAW=~/openclaw-2026.11.35 HILLA_TEST_CODEX=… npm test
```

**3. A copy of Hilla** with a scripted model, beside the one that is being evaluated ([Hilla's evaluation](evaluation.md)):

```bash
export HILLA_EVAL_HOME=~/robins-hilla-2 HILLA_EVAL_PORT=19889
npm run eval -- build --openclaw ~/openclaw-2026.11.35 --scripted && npm run eval -- up
```

Try there: an answer, a command, a question with a yes and with a no, a reminder, a routine that has nothing to say, the main model overloaded, gone and silent, a restart in the middle of a request, a new sign-in with jobs that were planned before it. [With a scripted model](evaluation.md#with-a-scripted-model) says how. Then `npm run doctor` and `assistant:status` in the copy.

**4. The move itself**, on a copy that was made with the old version and has some conversations: the steps below, and back again.

## Carry it out

At a quiet moment, from the main checkout, with `git status` clean and no warning in `npm run doctor` that you don't know already. Jobs that are switched off stay as they are. Hilla is away for three to four minutes. The backup shares its blocks with the original, so it takes no room at first, but leave some gigabytes free.

```bash
cd ~/AI-assistant
NEW=~/openclaw-2026.11.35; OLD_NODE=node-v24.15.0; NEW_NODE=node-v24.24.0
BACKUP=~/openclaw-backup-$(date +%F); HILLA=~/.openclaw/bin/ai-assistant-launchd-wrapper; SERVICE=gui/$(id -u)/ai.openclaw.gateway
```

**1. The programs beside the old ones.** Hilla still runs.

```bash
cp -c -R $NEW/node ~/.openclaw/tools/$NEW_NODE
```

**2. Stop, and back up.** Go on only when it says “Backed up.” If the folder is there from an earlier try, rename that one first.

```bash
launchctl bootout $SERVICE; while launchctl print $SERVICE >/dev/null 2>&1; do sleep 1; done
mkdir -m 700 $BACKUP && cp -c -R .openclaw $BACKUP/dot-openclaw && \
  cp -c -R ~/.openclaw/bin ~/Library/LaunchAgents/ai.openclaw.gateway.plist $BACKUP/ && echo "Backed up."
```

**3. Switch, and move the records.** The config is rendered before anything of the new version reads it: a config in the old form makes OpenClaw add dozens of plugins to it. Its doctor takes two minutes. It also installs the Codex plugin, from the packages that were downloaded for the trial; `npm_config_offline` keeps npm from fetching any other. If it names one that it couldn't get, find out first what wants it. Without a terminal as its input it asks for nothing, not even the Mac's keychain.

```bash
ln -sfn ~/.openclaw/tools/$NEW_NODE ~/.openclaw/tools/node
sed -i '' "s/$OLD_NODE/$NEW_NODE/" ~/.openclaw/bin/openclaw
npm run render:config
OPENCLAW_SERVICE_REPAIR_POLICY=external npm_config_cache=$NEW/home/.npm npm_config_offline=true \
  $HILLA doctor --fix --non-interactive < /dev/null
npm run render:config
```

**4. Start.**

```bash
npm run install:launchd && sleep 60
npm run --silent assistant:status
npm run doctor
npm test
```

Hilla answers in the chat half a minute after the start. `npm run doctor` names what is left to do. After the update from 2026.7.1 that is one job, `Proactive check (personal)`: OpenClaw makes it out of `HEARTBEAT.md`, and `npm run quiet:disable -- ID` switches it off.

**5. The model.** The new Codex may know other models: `slug` in `.openclaw/agents/personal/agent/codex-home/models_cache.json`, once Hilla has answered. Change `PRIMARY_MODEL` and `ROUTINE_MODEL` in `.env`, then `npm run render:config`.

**6. Later.** Hilla's four jobs without a model go on with the old Node.js, which does no harm. Before its folder is deleted, set them up again with the new one:

```bash
export PATH=~/.openclaw/tools/node/bin:$PATH
npm run weekly-plan -- install && npm run contracts -- watch-install && npm run stocks -- monitor-install && npm run decisions -- check-install
```

## Go back

What was said and done after the update is lost for Hilla; tasks and appointments stay as they are. In a new shell, set the variables from above once more, with the day of the backup in `BACKUP`.

```bash
launchctl bootout $SERVICE; while launchctl print $SERVICE >/dev/null 2>&1; do sleep 1; done
mv .openclaw $BACKUP/after && cp -c -R $BACKUP/dot-openclaw .openclaw
ln -sfn ~/.openclaw/tools/$OLD_NODE ~/.openclaw/tools/node && cp $BACKUP/bin/openclaw ~/.openclaw/bin/openclaw
npm run render:config && npm run install:launchd && sleep 30 && npm run doctor
```

If the models in `.env` were changed, change them back first. Keep the backup until the new version has gone through a whole week, with its Saturday plan and Sunday review, and delete it then: it holds private conversations and the sign-ins.

## What is different after 2026.7.1

- The repository looks after the Mac's service, and OpenClaw can't update itself from the chat ([Gateway Service](daily-operation.md#gateway-service)).
- When the main model fails, the spare may take longer, and the chat hears less about it ([When The Main Model Is Overloaded](daily-operation.md#when-the-main-model-is-overloaded-withdrawn-or-silent)).
- After a new sign-in Hilla's check lets the scheduled turns go on ([Signing In](daily-operation.md#signing-in-to-the-model-again)).
- A restart lets a running turn end first. OpenClaw goes on with a request that is cut off in a turn of its own, and Hilla's helpers know which message that one answers: what is done isn't done twice, and a “yes” doesn't count for a question that nobody has seen.
- Newer models have tools of Codex's own to write to the user (`send_message_to_user_async`, `request_user_input_async`). In the chat that arrives like any message. In a scheduled turn it is lost: only the final answer arrives, as OpenClaw tells each such turn.
- At each start the Gateway asks OpenClaw's plugin service (`clawhub.ai`) for its public list of plugins and the page of the Codex plugin. There is no setting for that. Nothing about Hilla goes along, and nothing is installed.
- OpenClaw's own log is in `.openclaw/state/logs/`, no longer in `/tmp/openclaw/`.
