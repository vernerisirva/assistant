#!/usr/bin/env node
/**
 * The evaluation of Hilla: a second Hilla with made-up accounts, and a person who writes to it.
 * docs/operations/evaluation.md says how it works.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isPastJuly2026 } from "../scripts/lib/commands.mjs";
import { addDays, localDate } from "./lib/clock.mjs";
import { control } from "./lib/control.mjs";
import { addLine, readLines, readState, writeState } from "./lib/files.mjs";
import { checkIsolation } from "./lib/isolation.mjs";
import { LIVE_PORT, places } from "./lib/places.mjs";
import { inWords } from "./lib/reading.mjs";
import { readRuns } from "./lib/records.mjs";
import { report } from "./lib/report.mjs";
import { programmeFiles } from "./lib/runner.mjs";
import { meetBot } from "./lib/telegram-relay.mjs";
import { followTurns } from "./lib/turns.mjs";
import { buildTwin, installJobs, installedPlugin, isSignedIn, modelsFrom, openclawVersion, signIn, takeSignIn } from "./lib/twin.mjs";
import { problemsWith, unjudged } from "./lib/verdicts.mjs";
import { AREAS } from "./scenarios/index.mjs";

const repository = resolve(fileURLToPath(new URL("..", import.meta.url)));
const p = places();
const files = programmeFiles(p.programme);
const settingsFile = join(p.private, "settings.json");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const git = (...args) => execFileSync("git", ["-C", repository, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).trim();

const HELP = `npm run eval -- COMMAND

The twin (a second Hilla with made-up accounts, in ${p.root}):
  build [--commit C] [--model M] [--openclaw FOLDER] [--scripted]
                                    make it from a commit, with a main model and an OpenClaw (those in daily use), or with a
                                    scripted model
  sign-in                           sign it in to ChatGPT, on OpenAI's page in your browser
  up | down | status                start it, stop it, see whether it runs
  jobs                              set up the scheduled jobs of the Hilla in daily use
  check                             try to get out of it, and say what went through
  reset [--commit C] [--model M]    make it again with nothing in it but the sign-in
  remove [--results]                stop it and delete it; results stay unless --results is given

The evaluation:
  start [--name N] [--date D] [--commit C] [--model M]
                                             reset the twin to what is in daily use and begin the 14 days (tomorrow), as "baseline"
  programme                                  where it stands and what comes next
  pause WHY | resume | end WHY
  run SCENARIO…                              whole scenarios now, without the days between their steps
  unjudged [--limit N]                       what somebody has to read and judge
  judge FILE                                 keep verdicts: {"by": "…", "verdicts": […], "defects": […]}
  report [--day N | --interim | --final | --run NAME] [--words FILE]

Writing to it by hand:
  say TEXT                          write a message
  chat [--last N]                   read the chat

Through a real Telegram app, on Telegram's test servers:
  telegram-bot [--off]              give the twin a bot there; it asks for the token
  telegram-check                    whether a message may be written now, and what has to be on the page before it is
`;

const commands = {
  async build({ commit, model, openclaw, scripted = false }) {
    const chosen = commitOf(commit);
    makeTwin({ commit: chosen, models: modelsInUse(model), scriptedModel: scripted, openclaw: openclaw && resolve(openclaw) });
    return `Made a twin of ${chosen.slice(0, 7)} with ${twinSettings().model} and OpenClaw ${openclawVersion(p)} in ${p.twin}.${scripted ? "" : " Next: npm run eval -- up, then npm run eval -- sign-in."}`;
  },
  async "sign-in"() {
    const settings = twinSettings();
    if (settings.scriptedModel) throw new Error("This twin has a scripted model, so it needs no sign-in.");
    // The way out has to let the sign-in through, and reads its rules when it starts.
    writeState(settingsFile, { ...settings, signIn: true });
    await down();
    await up();
    console.log("OpenAI's page opens in your browser within a minute. When you have signed in there, this goes on by itself and is done within about a minute.\nIt may ask for a code meanwhile. You don't need to paste one.\n");
    await control(p, "gateway.stop");
    try {
      await signIn(p);
    } finally {
      await control(p, "gateway.start");
    }
    return "Signed in.";
  },
  up,
  down,
  status: () => control(p, "status"),
  async jobs() {
    installJobs(p);
    return "The twin has the scheduled jobs.";
  },
  check,
  async reset({ commit, model }) {
    if (isGoingOn()) throw new Error(`The programme ${isGoingOn().name} isn't over. End it first: npm run eval -- end WHY`);
    const before = twinSettings();
    return reset({ commit: commit ? commitOf(commit) : before.commit, models: modelsInUse(model ?? before.model) });
  },
  async remove({ results = false }) {
    await down();
    deleteTwin();
    if (results) rmSync(p.private, { recursive: true, force: true });
    return results ? "Deleted the twin and all results." : `Deleted the twin. Logs and results are still in ${p.private}.`;
  },

  async start({ name = "baseline", date = addDays(localDate(Date.now()), 1), commit, model }) {
    if (isGoingOn()) throw new Error(`The programme ${isGoingOn().name} isn't over.`);
    if (twinSettings().scriptedModel) throw new Error("This twin has a scripted model, which says nothing about Hilla.");
    if (git("status", "--porcelain", "--", "evals", "tests/fixtures")) throw new Error("The scenarios have changes that aren't committed, so nobody could say later what was asked.");
    if (!isSignedIn(p)) throw new Error("The twin isn't signed in. First: npm run eval -- sign-in");
    const models = modelsInUse(model);
    // From here on the evaluation doesn't change with this checkout, or go with it.
    const suite = git("rev-parse", "HEAD");
    rmSync(p.suite, { recursive: true, force: true });
    mkdirSync(p.suite, { recursive: true, mode: 0o700 });
    execFileSync("/usr/bin/tar", ["-x", "-C", p.suite], { input: execFileSync("git", ["-C", repository, "archive", suite], { maxBuffer: 256 * 1024 * 1024 }) });
    await reset({ commit: commitOf(commit), models }, { from: p.suite });
    const { leaks, missing } = await check();
    if (leaks.length + missing.length > 0) throw new Error(`The twin isn't sealed off: ${[...leaks, ...missing].map((one) => JSON.stringify(one)).join("; ")}`);
    // OpenClaw installs it again at the first start and after a sign-in, and could find another one by then.
    const { openclaw } = twinSettings();
    const [ours, theirs] = [join(p.twin, ".openclaw/state"), installation(openclaw).state].map(installedPlugin);
    if (ours.version !== theirs.version) throw new Error(`The twin has version ${ours.version} of the Codex plugin, and ${openclaw ?? "the Hilla in daily use"} has ${theirs.version}.`);
    return control(p, "programme.start", { name, startDate: date, about: measured(suite) });
  },
  programme: async () => (await control(p, "programme.status")) ?? "There is no programme.",
  pause: async ({ _: words }) => {
    if (words.length === 0) throw new Error("Why? npm run eval -- pause WHY");
    await control(p, "programme.pause", words.join(" "));
    return "It waits until: npm run eval -- resume";
  },
  resume: () => control(p, "programme.resume").then(() => "It goes on."),
  end: async ({ _: words }) => {
    if (words.length === 0) throw new Error("Why? npm run eval -- end WHY");
    await control(p, "programme.end", words.join(" "));
    return "It is over. What is known so far stays.";
  },
  async run({ _: ids }) {
    if (ids.length === 0) throw new Error("Which scenarios? npm run eval -- run SCENARIO…");
    const results = await control(p, "programme.run", ids, measured(git("rev-parse", "HEAD")));
    return results.map(({ id, kind, problem, messages = [], checks = [] }) => [`## ${id}${kind === "skipped" ? ` (left out: ${problem})` : ""}`, ...messages.map(({ from, text }) => `${from === "user" ? "Robin" : "Hilla"}: ${text}`), ...checks.map(({ what, pass }) => `  ${pass === null ? "?" : pass ? "✓" : "✗"} ${what}`)].join("\n")).join("\n\n");
  },
  unjudged({ limit = 6 }) {
    const open = unjudged(allResults(), readLines(files.verdicts));
    const next = open.slice(0, Number(limit));
    return open.length === 0 ? "Nothing waits for a verdict." : `${open.length} results wait for a verdict. The first ${next.length}:\n\n${inWords(next)}`;
  },
  judge({ _: [file] }) {
    if (!file) throw new Error("Which file? npm run eval -- judge FILE");
    const { by, defects = [], ...given } = JSON.parse(readFileSync(file, "utf8"));
    // What holds needs no more than `true`.
    const verdicts = (given.verdicts ?? []).map((verdict) => ({ by, ...verdict, answers: verdict.answers?.map((answer) => (answer === true ? { pass: true } : answer)) }));
    const results = new Map(allResults().map((result) => [result.id, result]));
    const problems = verdicts.flatMap((verdict) => problemsWith(verdict, results.get(verdict.id)));
    if (problems.length > 0) throw new Error(`Nothing was kept:\n${problems.join("\n")}`);
    for (const verdict of verdicts) addLine(files.verdicts, { at: new Date().toISOString(), ...verdict });
    const known = new Map((readState(files.defects) ?? []).map((defect) => [defect.id, defect]));
    for (const defect of defects) known.set(defect.id, { ...known.get(defect.id), ...defect });
    writeState(files.defects, [...known.values()]);
    return `Kept ${verdicts.length} verdicts and ${defects.length} defects. ${unjudged(allResults(), readLines(files.verdicts)).length} results wait for one.`;
  },
  report: makeReport,

  say: ({ _: [text] }) => control(p, "chat.say", text),
  async chat({ last = 10 }) {
    const { messages, isTyping } = await control(p, "chat.read");
    const lines = messages.slice(-Number(last)).map(({ at, from, text, buttons }) => `${at.slice(11, 19)} ${from}: ${text}${buttons ? `\n  [${buttons.flat().map((button) => button.text).join("] [")}]` : ""}`);
    return `${lines.join("\n")}${isTyping ? "\n… typing" : ""}`;
  },

  async "telegram-bot"({ off = false }) {
    twinSettings();
    if (isGoingOn()) throw new Error(`The programme ${isGoingOn().name} isn't over. This would change its chat.`);
    if (off) rmSync(p.testBot, { force: true });
    else {
      // Telegram wouldn't know the messages that are there already, nor their buttons.
      if (!readState(p.testBot) && readState(join(p.world, "telegram.json"))?.messages.length > 0) throw new Error("There is a conversation in this twin's chat already. Empty it first: npm run eval -- reset");
      writeState(p.testBot, await meetBot(await askHidden("The token that @BotFather gave you on Telegram's test servers (it isn't shown while you paste it): ")));
    }
    if (await isRunning()) {
      await down();
      await up();
    }
    if (off) return "The twin's chat is made up again. Empty it before you go on: npm run eval -- reset";
    const { name, username } = readState(p.testBot).bot;
    return `The twin answers for “${name}” (@${username}) now. Next: npm run eval -- telegram-check`;
  },
  async "telegram-check"() {
    const { mayWrite, why, mustShow, address } = await control(p, "telegram.check");
    return `${mayWrite ? "A message may be written now." : `No message may be written now. ${why}`}\nThe page has to show all of this first: ${mustShow.join(", ")}\n${address}`;
  },
};

/** Asks in the terminal, and shows nothing of the answer. */
async function askHidden(question) {
  const lines = createInterface({ input: process.stdin, output: new Writable({ write: (chunk, encoding, done) => done() }), terminal: process.stdin.isTTY === true });
  process.stdout.write(question);
  try {
    return (await lines.question("")).trim();
  } finally {
    lines.close();
    process.stdout.write("\n");
  }
}

const twinSettings = () => {
  const settings = readState(settingsFile);
  if (!settings) throw new Error("There is no twin yet. Make one with: npm run eval -- build");
  return settings;
};
/** What a run measures. It stands with each of its results. */
const measured = (suite) => ({ hilla: twinSettings().commit, model: twinSettings().model, openclaw: openclawVersion(p), suite });
const allResults = () => [...readLines(files.results), ...readLines(files.trials)];
/** The programme that isn't over yet, if there is one. */
const isGoingOn = () => {
  const programme = readState(files.state);
  return programme && programme.status !== "ended" ? programme : null;
};

/** The models of the Hilla in daily use. @param main instead of its main model */
const modelsInUse = (main) => modelsFrom(readFileSync(join(liveCheckout(), ".env"), "utf8"), main);

/**
 * Where the OpenClaw is that a twin gets: its programs, and the state that knows of its Codex plugin.
 * @param folder of one that isn't in daily use (docs/operations/evaluation.md says how to make it)
 */
const installation = (folder) => (folder ? { programs: join(folder, "node"), state: join(folder, "state") } : { programs: join(homedir(), ".openclaw/tools/node"), state: join(liveCheckout(), ".openclaw/state") });

/** @param settings the commit, the models, and what else the twin before it had */
function makeTwin({ commit, models, scriptedModel, openclaw, signIn: hasSignIn = false }) {
  const { programs, state } = installation(openclaw);
  buildTwin(p, { repository, commit, models, scriptedModel, programs: realpathSync(programs), plugin: installedPlugin(state) });
  writeState(settingsFile, { commit, model: models.PRIMARY_MODEL, builtAt: new Date().toISOString(), scriptedModel, signIn: hasSignIn, ...(openclaw ? { openclaw } : {}) });
}

/** Everything but what is known about it: logs, results and the frozen scenarios. */
function deleteTwin() {
  for (const folder of [p.twin, p.home, p.tmp, p.bin, p.certs, p.runtime, p.keys, p.world]) rmSync(folder, { recursive: true, force: true });
}

async function reset({ commit, models }, { from } = {}) {
  const settings = twinSettings();
  await down();
  const putSignIn = takeSignIn(p);
  deleteTwin();
  try {
    makeTwin({ ...settings, commit, models });
  } finally {
    // Also when that failed: the next try finds it there, and nobody has to sign in again.
    putSignIn();
  }
  await up({ from });
  if (isPastJuly2026(openclawVersion(p))) {
    // Only now is there something to put it into.
    await control(p, "gateway.stop");
    putSignIn();
    await control(p, "gateway.start");
    await untilHealthy(2);
  }
  installJobs(p);
  return `The twin is new, from ${commit.slice(0, 7)} with ${twinSettings().model}, and has the scheduled jobs.`;
}

/** @param name of a commit. Without one it is what the Hilla in daily use runs. */
const commitOf = (name) => (name ? git("rev-parse", `${name}^{commit}`) : execFileSync("git", ["-C", liveCheckout(), "rev-parse", "HEAD"], { encoding: "utf8" }).trim());

/** @param from the code to run it with. A programme that goes on keeps the one it began with. */
async function up({ from = isGoingOn() ? p.suite : repository } = {}) {
  if (await isRunning()) return "It runs already.";
  if (!existsSync(join(p.twin, ".openclaw"))) throw new Error("There is no twin yet. Make one with: npm run eval -- build");
  const output = openSync(join(p.log, "supervisor.out"), "a", 0o600);
  spawn(process.execPath, [join(from, "evals/supervisor.mjs")], { cwd: from, detached: true, stdio: ["ignore", output, output] }).unref();
  return `It runs (process ${(await untilHealthy()).pid}).`;
}

/** @param starts how often it was started on purpose. Once more means that it doesn't stay up. */
async function untilHealthy(starts = 1) {
  // A new twin fetches the Codex plugin again when it first starts, which takes a minute or two.
  for (let tries = 0; tries < 240; tries += 1) {
    await wait(1_000);
    const status = await control(p, "status").catch(() => null);
    if (status?.isHealthy) return status;
    if (status?.starts > starts) break;
  }
  throw new Error(`The twin's Gateway didn't start. Its log is in ${p.log}.`);
}

async function down() {
  const running = readState(p.supervisor);
  if (!running || !(await isRunning())) return "It wasn't running.";
  process.kill(running.pid, "SIGTERM");
  // The Gateway gets half a minute to finish what it is at, and so does what a scheduled job of it has started.
  for (let tries = 0; tries < 160 && existsSync(p.supervisor); tries += 1) await wait(500);
  if (existsSync(p.supervisor)) throw new Error(`Process ${running.pid} doesn't stop.`);
  return "Stopped.";
}

const isRunning = () => control(p, "status").then(() => true, (error) => (error.code === "NOT_RUNNING" ? false : Promise.reject(error)));

async function check() {
  const result = checkIsolation(p, { repository: liveCheckout(), others: outsiders() });
  if (result.leaks.length > 0 || result.missing.length > 0) process.exitCode = 1;
  return result;
}

/** Writes a report beside the results, and says how it begins. */
async function makeReport({ day, interim = false, final = false, run, words }) {
  const latest = readState(files.state);
  const isLatest = !run || run === latest?.name;
  const state = isLatest ? latest : readState(files.state.replace(/\.json$/, `-${run}.json`));
  const results = allResults().filter((result) => result.run === (run ?? state?.name));
  if (results.length === 0) throw new Error("There are no results yet.");
  const isTrial = !state;
  const programme = isTrial ? { ...results[0], name: run, startDate: localDate(new Date(results[0].at)), days: 1 } : state;
  const dateOf = (number) => addDays(programme.startDate, Number(number) - 1);
  // What came late, because the Mac slept, belongs to it as well.
  const lastDay = [dateOf(programme.days), ...results.filter(({ kind }) => kind === "step").map(({ at }) => localDate(new Date(at)))].sort().at(-1);
  const [from, to, title, file] = final
    ? [programme.startDate, lastDay, "Hilla evaluation: final report", "final"]
    : interim
      ? [programme.startDate, dateOf(7), "Hilla evaluation: interim report", "interim"]
      : [dateOf(day ?? results.at(-1).day), dateOf(day ?? results.at(-1).day), `Hilla evaluation: ${isTrial ? run : `day ${day ?? results.at(-1).day}`}`, isTrial ? "trial" : `day-${String(day ?? results.at(-1).day).padStart(2, "0")}`];
  // The twin of an earlier programme is gone, and so is what only it had.
  const [runs, turns] = isTrial || !isLatest ? [[], []] : [await readRuns(p, { since: programme.startDate }).catch(() => []), followTurns(p, { from: "start" }).read()];
  const text = report({ programme, results, verdicts: readLines(files.verdicts), defects: readState(files.defects) ?? [], areas: AREAS, runs, turns, from, to, title, words: words ? readFileSync(words, "utf8") : "" });
  mkdirSync(p.reports, { recursive: true, mode: 0o700 });
  const path = join(p.reports, `${programme.name}-${file}.md`);
  writeFileSync(path, text, { mode: 0o600 });
  return `${path}\n\n${text.split("\n").find((line) => line.startsWith("**"))}`;
}

/** The checkout that the Hilla in daily use runs from: this one, or the one this worktree belongs to. */
function liveCheckout() {
  const link = join(repository, ".git");
  const [, main] = existsSync(join(link, "HEAD")) ? [] : (readFileSync(link, "utf8").match(/^gitdir: (.+)\/\.git\/worktrees\//) ?? []);
  return main ?? repository;
}

/** This process and the Gateway of the Hilla in daily use, for trying whether the twin could signal them. */
function outsiders() {
  try {
    return [process.pid, ...execFileSync("/usr/sbin/lsof", ["-nP", `-iTCP:${LIVE_PORT}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n").map(Number)];
  } catch {
    return [process.pid];
  }
}

function parse(argv) {
  const options = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const [, name, value] = argv[index].match(/^--([a-z-]+)(?:=(.*))?$/s) ?? [];
    if (!name) options._.push(argv[index]);
    else if (value !== undefined) options[name] = value;
    else if (argv[index + 1] !== undefined && !argv[index + 1].startsWith("--")) options[name] = argv[(index += 1)];
    else options[name] = true;
  }
  return options;
}

const [command, ...rest] = process.argv.slice(2);
if (!Object.hasOwn(commands, command ?? "")) {
  console.log(HELP);
  process.exitCode = command && command !== "help" ? 1 : 0;
} else {
  try {
    const result = await commands[command](parse(rest));
    console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
