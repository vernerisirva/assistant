#!/usr/bin/env node
/**
 * Runs an evaluation's stand-ins, its way out, the twin's Gateway and the programme, until it gets SIGTERM.
 * `npm run eval -- up` starts it. If the Gateway ends by itself it is started again, as launchd does for the Hilla in daily
 * use, and that is noted.
 */
import { appendFileSync, chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { certificates } from "./lib/certificates.mjs";
import { TIMEZONE } from "./lib/clock.mjs";
import { addLine, readState, writeState } from "./lib/files.mjs";
import { createOutbound } from "./lib/outbound.mjs";
import { PORTS, places } from "./lib/places.mjs";
import { readRecords } from "./lib/records.mjs";
import { readRequest } from "./lib/requests.mjs";
import { createRunner } from "./lib/runner.mjs";
import { createScriptedModel } from "./lib/scripted-model.mjs";
import { followTurns, isAnyOpen } from "./lib/turns.mjs";
import { endLeftover, endWithFamily, prepare, runJob, startGateway } from "./lib/twin.mjs";
import { STAND_IN_HOSTS, createWorld } from "./lib/world.mjs";
import { SCENARIOS } from "./scenarios/index.mjs";

const p = places();
const { scriptedModel = false, signIn = false, openclaw } = readState(join(p.private, "settings.json"), {});
const day = () => new Date().toISOString().slice(0, 10);
const note = (event, more = {}) => addLine(join(p.log, `supervisor-${day()}.jsonl`), { at: new Date().toISOString(), event, ...more });

const testBot = readState(p.testBot);
const world = createWorld({ folder: p.world, timezone: TIMEZONE, testBot: testBot && { known: testBot, remember: (known) => writeState(p.testBot, known) }, log: (entry) => addLine(join(p.log, `stand-ins-${day()}.jsonl`), { at: new Date().toISOString(), ...entry }) });
const outbound = createOutbound({
  standIns: world.standIns,
  certificate: certificates({ keys: p.keys, certs: p.certs, hosts: STAND_IN_HOSTS }),
  // An OpenClaw from a folder of its own comes with its plugin, and what it is missing it should say, not fetch.
  rules: { model: !scriptedModel, signIn, packages: !openclaw },
  own: [PORTS.gateway, PORTS.world],
  log: (entry) => addLine(join(p.log, `outbound-${day()}.jsonl`), { at: new Date().toISOString(), ...entry }),
});
const model = scriptedModel ? createScriptedModel() : null;

let gateway = null;
let isWanted = false;
let starts = 0;
let startedAt = 0;

function startTheGateway() {
  isWanted = true;
  if (gateway) return;
  startedAt = Date.now();
  const child = startGateway(p);
  gateway = child;
  starts += 1;
  note("gateway started", { pid: child.pid, starts });
  const keep = (chunk) => appendFileSync(join(p.log, `gateway-${day()}.log`), chunk, { mode: 0o600 });
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  child.on("close", (code, signal) => {
    note("gateway ended", { code, signal, wanted: isWanted });
    gateway = null;
    if (isWanted) setTimeout(() => isWanted && startTheGateway(), 10_000);
  });
}

/** Once, as macOS would. @param signal SIGKILL for a Gateway that is torn away in the middle of something */
async function stopTheGateway({ signal = "SIGTERM" } = {}) {
  isWanted = false;
  const pid = gateway?.pid;
  if (pid) await endWithFamily(pid, signal);
}

const LONGEST_SILENCE_MS = 90_000;
/** After a few crashes, OpenClaw starts without Telegram, and nobody would get an answer. */
const isFetchingMessages = () => world.telegram.askedAt() > startedAt && Date.now() - world.telegram.askedAt() < LONGEST_SILENCE_MS;
const isHealthy = async () => isFetchingMessages() && fetch(`http://127.0.0.1:${PORTS.gateway}/healthz`, { signal: AbortSignal.timeout(3_000) }).then(({ ok }) => ok, () => false);

/** Every turn there was, also from before this start and those of the scheduled jobs. */
const all = followTurns(p, { from: "start" });
const isBusy = () => world.telegram.person.isTyping() || isAnyOpen(all.read(), { since: startedAt, now: Date.now() });

/** What the scenarios write by themselves can't go through Telegram, where only somebody at the app can write. */
const needsMadeUpChat = (carryOut) => (...args) => {
  if (world.relay) throw new Error("This twin's chat goes through Telegram's test servers, so nothing is written there by itself. Before a programme: npm run eval -- telegram-bot --off");
  return carryOut(...args);
};

/** What the harness may ask for. The names are those of the person's side and of the world. */
const calls = {
  status: async () => ({ pid: process.pid, gateway: gateway?.pid ?? null, isHealthy: await isHealthy(), isBusy: isBusy(), starts, scriptedModel, testBot: testBot?.bot.username ?? null }),
  "gateway.restart": async ({ signal } = {}) => {
    await stopTheGateway({ signal });
    startTheGateway();
  },
  "gateway.stop": () => stopTheGateway(),
  "gateway.start": () => startTheGateway(),
  "job.run": (name) => runJob(p, name),
  "chat.say": (text, options) => world.telegram.person.say(text, options),
  "chat.press": (messageId, label) => world.telegram.person.press(messageId, label),
  "chat.again": (messageId) => world.telegram.person.deliverAgain(messageId),
  "chat.read": (options) => ({ messages: world.telegram.person.messages(options), isTyping: world.telegram.person.isTyping(), waiting: world.telegram.state.updates.length }),
  "chat.fail": (method, failure) => void world.telegram.failing.set(method, failure),
  "telegram.check": () => {
    if (!world.relay) throw new Error("This twin has no bot on Telegram's test servers. Give it one: npm run eval -- telegram-bot");
    return world.relay.check();
  },
  "todoist.read": () => world.todoist.state,
  "todoist.add": (...args) => world.todoist.person.add(...args),
  "todoist.complete": (id) => world.todoist.person.complete(id),
  "todoist.remove": (id) => world.todoist.person.remove(id),
  "todoist.fail": (failure) => void world.todoist.failing.push(failure),
  "todoist.works": () => void world.todoist.failing.splice(0),
  "calendar.read": () => world.calendar.state,
  "calendar.add": (event) => world.calendar.person.add(event),
  "calendar.remove": (id) => world.calendar.person.remove(id),
  "calendar.fail": (times) => void (world.calendar.failing.times = times),
  "stocks.read": () => world.stocks.state,
  "stocks.publish": (kind, entry) => world.stocks.publish(kind, entry),
  "stocks.outage": (host, status) => world.stocks.outage(host, status),
  "model.script": (...steps) => model.script(...steps),
  "model.requests": () => model.requests,
  "programme.start": needsMadeUpChat((options) => runner.start(options)),
  "programme.status": () => runner.status(),
  "programme.pause": (why) => runner.pause(why),
  "programme.resume": () => runner.pause(null),
  "programme.end": (why) => runner.end(why),
  "programme.run": needsMadeUpChat((ids, about) => runner.run(ids, about)),
};

const runner = createRunner({
  folder: p.programme,
  scenarios: SCENARIOS,
  act: (name, ...args) => calls[name](...args),
  person: world.telegram.person,
  hilla: {
    follow: () => followTurns(p),
    records: () => readRecords(p, { world: { todoist: world.todoist.state, calendar: world.calendar.state } }),
    isHealthy,
    isBusy,
    limits: () => {
      all.read();
      return all.limits();
    },
  },
});
const LOOK_EVERY_MS = 20_000;
let lastWait = null;
/** Looks whether something is due. Why nothing happens is noted when the reason changes. */
async function look() {
  const said = await runner.next().catch((error) => `a problem: ${error.message}`);
  if (said !== lastWait) note("programme", { said });
  lastWait = said;
}

const controlServer = createServer(async (request, response) => {
  let answer;
  try {
    const { call, args = [] } = await readRequest(request);
    if (!Object.hasOwn(calls, call)) throw new Error(`No such call: ${call}`);
    answer = { result: (await calls[call](...args)) ?? null };
  } catch (error) {
    answer = { error: error.message };
  }
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
});

const listen = (server, ...where) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(...where, resolve);
  });

async function stop() {
  note("stopping");
  await stopTheGateway();
  world.relay?.close();
  world.telegram.close();
  world.stocks.close();
  for (const server of [controlServer, world.server, outbound, model?.server]) server?.close();
  rmSync(p.control, { force: true });
  rmSync(p.supervisor, { force: true });
  process.exit(0);
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);

mkdirSync(p.log, { recursive: true, mode: 0o700 });
rmSync(p.control, { force: true });
await listen(world.server, PORTS.world, "127.0.0.1");
await listen(outbound, PORTS.outbound, "127.0.0.1");
if (model) await listen(model.server, PORTS.model, "127.0.0.1");
endLeftover(p);
prepare(p, { scriptedModel });
startTheGateway();
await listen(controlServer, p.control);
chmodSync(p.control, 0o600);
writeState(p.supervisor, { pid: process.pid, startedAt: new Date().toISOString() });
note("ready");
setInterval(look, LOOK_EVERY_MS);
