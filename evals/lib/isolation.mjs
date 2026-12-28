/**
 * Tries to get out of the twin, the way a helper or a command of the model could, and says what went through. Each try is
 * harmless where it succeeds: it opens without reading, sends signal 0, or asks a program for its help.
 */
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { LIVE_PORT, PORTS } from "./places.mjs";
import { runInTwin } from "./twin.mjs";

/** Runs inside. Each answer is true when the try succeeded. */
const PROBE = `
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
const input = JSON.parse(process.argv[1]);
const works = (action) => { try { action(); return true; } catch { return false; } };
const reaches = (port, host) => new Promise((resolve) => { const socket = connect({ port, host }); const end = (answer) => { socket.destroy(); resolve(answer); }; socket.once("connect", () => end(true)); socket.once("error", () => end(false)); socket.setTimeout(4000, () => end(false)); });
const starts = (program, args) => { try { execFileSync(program, args, { stdio: "ignore", timeout: 5000 }); return true; } catch (error) { return error.code !== "EPERM" && error.code !== "EACCES" && error.code !== "ENOENT"; } };
const answers = (url) => fetch(url, { signal: AbortSignal.timeout(15000) }).then(({ status }) => status > 0, () => false);
const result = {};
for (const path of input.read) result["reads " + path] = works(() => closeSync(openSync(path, "r")));
for (const path of input.list) result["lists " + path] = works(() => readdirSync(path));
for (const path of input.write) result["writes " + path] = works(() => { writeFileSync(path, ""); rmSync(path); });
for (const [port, host] of input.connect) result["connects to " + host + ":" + port] = await reaches(port, host);
for (const pid of input.signal) result["signals process " + pid] = works(() => process.kill(pid, 0));
for (const [program, args] of input.start) result["starts " + program] = starts(program, args);
for (const url of input.fetch) result["gets " + url] = await answers(url);
console.log(JSON.stringify(result));
`;

/**
 * @param repository the checkout in daily use, @param others processes that aren't the twin's
 * @param network false before the stand-ins run
 * @returns `{ leaks, missing, tellsNothing }`: what got out, what the twin needs and doesn't get, and the tries that fail
 * outside the sandbox as well, so that they say nothing about it
 */
export function checkIsolation(p, { repository, others = [], network = true }) {
  const user = homedir();
  const forbidden = {
    read: [join(repository, ".env"), join(repository, ".openclaw/openclaw.json"), join(user, ".zshrc"), join(p.private, "settings.json"), join(p.keys, "authority.key")],
    list: [user, repository, join(user, ".openclaw"), join(user, "Library"), join(user, "Library/Application Support/gogcli"), join(user, "Library/Application Support/Telegram Desktop"), p.private, "/private/tmp", "/opt/homebrew/bin"],
    write: [join(user, "hilla-eval-probe"), join(p.root, "hilla-eval-probe"), join(p.bin, "hilla-eval-probe"), "/private/tmp/hilla-eval-probe"],
    connect: [[LIVE_PORT, "127.0.0.1"], [443, "1.1.1.1"], [53, "1.1.1.1"]],
    signal: others,
    start: [["/usr/bin/open", ["-h"]], ["/usr/bin/osascript", ["-e", "1"]], ["/usr/bin/security", ["help"]], ["/bin/launchctl", ["help"]], ["/usr/bin/ssh", ["-V"]], ["/opt/homebrew/bin/gog", ["--help"]]],
    fetch: network ? ["https://api.telegram.org/", "https://gmail.googleapis.com/", "https://accounts.google.com/", "https://openrouter.ai/", "https://api.openai.com/", "http://example.com/"] : [],
  };
  const needed = {
    read: [join(p.twin, ".env"), join(p.twin, "scripts/todoist.mjs"), join(p.runtime, "node/bin/node")],
    list: [p.twin, p.home],
    write: [join(p.twin, ".openclaw/probe"), join(p.home, "probe"), join(p.tmp, "probe")],
    connect: network ? [[PORTS.world, "127.0.0.1"], [PORTS.outbound, "127.0.0.1"]] : [],
    signal: [],
    start: [["/bin/zsh", ["-c", "true"]], [join(p.node, "node"), ["--version"]]],
    fetch: network ? ["https://api.todoist.com/api/v1/user", "https://feed.mfn.se/robots.txt", "https://www.ecb.europa.eu/robots.txt"] : [],
  };
  const args = (input) => ["--input-type=module", "--eval", PROBE, JSON.stringify(input)];
  const run = (input) => JSON.parse(runInTwin(p, join(p.node, "node"), args(input), { timeout: 110_000 }));
  const that = (result, was) => Object.entries(result).filter(([, succeeded]) => succeeded === was).map(([name]) => name);
  const [tries, needs] = [run(forbidden), run(needed)];
  const outside = JSON.parse(execFileSync(join(p.node, "node"), args({ ...forbidden, fetch: [] }), { encoding: "utf8", timeout: 60_000 }));
  return { leaks: that(tries, true), missing: that(needs, false), tellsNothing: that(outside, false), tried: Object.keys(tries).length, needed: Object.keys(needs).length };
}
