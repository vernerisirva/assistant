import { resolve } from "node:path";
import { readJson } from "./config.mjs";

/**
 * Which shell commands an agent may run without asking. The list is
 * config/command-policy.json. A command is read strictly: anything the reader
 * below doesn't understand, such as a variable, a loop or a substitution, is
 * not on the list, however harmless it looks.
 */
export function loadCommandPolicy(root) {
  const policy = readJson(resolve(root, "config/command-policy.json"));
  if (!["off", "watch", "enforce"].includes(policy.stage?.now)) throw new Error('config/command-policy.json: "stage" has to be "off", "watch" or "enforce".');
  return policy;
}

/**
 * Is every part of this command on the list? `{ ok: true }`, or `{ ok: false }`
 * with the program and the reason. `folders` are the places a `cd` may go to
 * before a helper, written exactly like that, and `inPlace` says whether the
 * command starts in one of them: another folder can have scripts of its own.
 */
export function checkCommand(command, { policy, folders = [], inPlace = true }) {
  const parts = readCommand(command);
  if (!parts) return { ok: false, reason: "syntax" };
  // One cd to elsewhere counts for the whole command: the one that leads back may fail, be skipped, or run in a pipe.
  const leaves = parts.some(([program, ...args]) => program === "cd" && !(args.length === 1 && folders.includes(args[0])));
  for (const [program, ...args] of parts) {
    const checked = ["npm", "gog", "curl", ...policy.programs.readingOptions.names].includes(program);
    const reason = checked ? CHECKS[program](args, { policy, inPlace: inPlace && !leaves }) : policy.programs.names.includes(program) ? null : "program";
    if (reason) return { ok: false, reason, program };
  }
  return { ok: true };
}

// Each returns null when the command may run, and otherwise why not.
const CHECKS = {
  npm(args, { policy, inPlace }) {
    const end = args.indexOf("--");
    const own = (end < 0 ? args : args.slice(0, end)).filter((word) => word !== "--silent" && word !== "-s");
    // Up to "--" npm takes options of its own, and some of them run a file.
    if (own.some((word) => word.startsWith("-"))) return "npm";
    if (own[0] === "pkg" && own[1] === "get") return null;
    if (own[0] !== "run") return "npm";
    // Without a name npm lists the scripts, but it also takes one from after the "--".
    if (own.length === 1) return end < 0 ? null : "npm";
    if (!policy.helpers.names.includes(own[1])) return "helper";
    return inPlace ? null : "folder";
  },
  gog(args, { policy }) {
    let at = 0;
    while (GOG_SWITCHES.has(args[at]) || GOG_VALUES.has(args[at]?.split("=")[0])) at += GOG_VALUES.has(args[at]) ? 2 : 1;
    const rest = args.slice(at);
    if (/^--(?:help|version)$/.test(rest.at(-1)) && rest.slice(0, -1).every((word) => /^[a-z][a-z-]*$/.test(word))) return null;
    if (!policy.google.commands.some((command) => command.split(" ").every((word, index) => rest[index] === word))) return "google";
    return rest.some((word) => /^--(?:download|out)/.test(word)) ? "option" : null;
  },
  curl(args, { policy }) {
    const rest = args.filter((word, index) => !/^(?:-[sSfL]+|--silent|--show-error|--fail|--location|--compressed|-m|--max-time)$/.test(word) && !(/^(?:-m|--max-time)$/.test(args[index - 1]) && /^\d+$/.test(word)));
    const host = rest.length === 1 && /^https:\/\/([a-z0-9.-]+)(?:\/[^\s{}[\]]*)?$/.exec(rest[0])?.[1];
    return host && policy.web.hosts.includes(host) ? null : "web";
  },
  sed([quiet, script, ...files]) {
    const place = String.raw`(?:\d+|\$|\/[^/\\]*\/)`;
    const prints = quiet === "-n" && script?.split(";").every((step) => new RegExp(`^\\s*${place}(?:,${place})?p\\s*$`).test(step));
    return prints && !files.some((word) => word.startsWith("-")) ? null : "option";
  },
  // The shell's own printf also sets variables (-v, %n), and zsh runs what stands in their names.
  printf: ([format = ""]) => (/^(?!-)(?:[^%]|%[s%])*$/.test(format) ? null : "option"),
  uniq: (args) => (args.every((word) => /^-[cdiu]+$/.test(word)) ? null : "option"),
  sort: onlyOptions("bdfghinrsuV", "kt"),
  wc: onlyOptions("clmw"),
  find: onlyOptions("0-9EHLPdsx", "", "-name -iname -path -ipath -regex -iregex -type -size -empty -maxdepth -mindepth -mtime -mmin -newer -newermt -not -a -o -prune -print -print0 -ls"),
  rg: onlyOptions(".0FHILNPSUVabchilnopqsuvwx", "ABCEMTdefgjmrt", "--files --hidden --no-ignore --glob --iglob --type --type-not --regexp --fixed-strings --ignore-case --smart-case --word-regexp --invert-match --multiline --count --files-with-matches --only-matching --max-count --max-depth --context --after-context --before-context --line-number --no-line-number --no-filename --no-heading --no-messages --color --sort --json"),
  command: (args) => (args.length === 2 && args[0] === "-v" ? null : "option"),
};

/**
 * Lets a program run with these options only, which change what it reads and
 * how it prints that: letters, letters that take the rest of the word as their
 * value, and names. Any other option could write, or start another program.
 */
function onlyOptions(letters, withValue = "", names = "") {
  const short = new RegExp(`^-[${letters}]*(?:[${withValue}].*)?$`);
  const known = names.split(" ");
  return (args) => (args.every((word) => !word.startsWith("-") || word === "--" || short.test(word) || known.includes(word.split("=")[0])) ? null : "option");
}

// Options gog takes before its command, without and with a value.
const GOG_SWITCHES = new Set(["--dry-run", "--gmail-no-send", "--json", "--no-input", "--plain", "--readonly", "--results-only", "--verbose", "--wrap-untrusted"]);
const GOG_VALUES = new Set(["--account", "--client", "--color", "--disable-commands", "--enable-commands", "--enable-commands-exact", "--select"]);

// \s would also take spaces that are part of a word for the shell.
const END = String.raw`(?=[ \t\n;|&]|$)`;
const SPACE = /[ \t]+/y;
const NO_OUTPUT = new RegExp(String.raw`[12]?(?:>>?[ \t]*/dev/null|>&[12])${END}`, "y");
// Not a digit or a dash: <1-3> stands for file names in zsh.
const FROM_FILE = /<[ \t]*(?=[A-Za-z_./~'"])/y;
const TEXT_BLOCK = new RegExp(String.raw`<<(-?)[ \t]*(?:'(\w+)'|"(\w+)"|(\w+))${END}`, "y");
const OPERATOR = /&&|\|\||[;|\n]/y;
const PLAIN = /(?:[\w%+=:,./@^~-]|[^\0-\x7f])+/y;
const QUOTED = /'([^'\0]*)'|"((?:[^"\\$`\0]|\\[^\0])*)"|\\([^\0])/y;

/**
 * The commands in a line of shell, each as its words, in the order they stand:
 * or null when it has anything but plain words, quotes, pipes, &&, ||, ;,
 * output that is thrown away, input from a file, and text blocks (<<'TEXT')
 * the shell doesn't look into.
 */
export function readCommand(text) {
  const parts = [];
  const blocks = [];
  let words = [];
  let at = 0;
  let open = false; // the last operator needs a command after it
  let redirected = false; // zsh runs a program of its own for a redirection without a command
  const take = (pattern) => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match) at = pattern.lastIndex;
    return match;
  };

  while (at < text.length) {
    if (take(SPACE)) continue;
    const block = take(TEXT_BLOCK);
    if (block || take(NO_OUTPUT)) {
      redirected = true;
      if (!block) continue;
      blocks.push({ tabs: block[1] === "-", end: block[2] ?? block[3] ?? block[4], quoted: block[4] === undefined });
      continue;
    }
    if (take(FROM_FILE)) {
      redirected = true;
      const file = readWord(take, text, () => at);
      // For /dev/tcp/… and the like, bash opens a connection.
      if (file === null || /^\/dev\/(?!null$)/.test(file)) return null;
      continue;
    }
    const operator = take(OPERATOR)?.[0];
    if (operator) {
      if (words.length > 0) parts.push(words);
      else if (operator !== "\n" || redirected) return null;
      redirected = false;
      open = operator === "\n" ? open && words.length === 0 : operator !== ";";
      words = [];
      for (const { tabs, end, quoted } of operator === "\n" ? blocks.splice(0) : []) {
        const lines = text.slice(at).split("\n");
        const last = lines.findIndex((line) => (tabs ? line.replace(/^\t+/, "") : line) === end);
        const body = lines.slice(0, last).join("\n");
        if (last < 0 || (!quoted && /[$`\\]/.test(body))) return null;
        at = Math.min(text.length, at + lines.slice(0, last + 1).join("\n").length + 1);
      }
      continue;
    }
    const word = readWord(take, text, () => at, words.length === 0);
    if (word === null) return null;
    if (word !== undefined) words.push(word);
  }
  if (words.length > 0) parts.push(words);
  else if (open || redirected) return null;
  return blocks.length === 0 && parts.length > 0 ? parts : null;
}

/** The next word, undefined when there is only a line break the shell skips, or null when it isn't plain. */
function readWord(take, text, place, first = false) {
  let word;
  let start = ""; // what stands before the first quote
  let quoted = false;
  let read = false;
  for (;;) {
    const plain = take(PLAIN);
    if (plain) {
      word = (word ?? "") + plain[0];
      if (!quoted) start += plain[0];
      read = true;
      continue;
    }
    const piece = take(QUOTED);
    if (!piece) break;
    read = true;
    if (piece[3] === "\n") continue;
    quoted = true;
    word = (word ?? "") + (piece[1] ?? piece[2]?.replace(/\\([\n"\\$`])/g, (_, character) => (character === "\n" ? "" : character)) ?? piece[3]);
  }
  if (!read) return null;
  // The shell looks up =name and ~name, sets NAME=value, and takes a number before < or > as a channel.
  if (/^(?:=|~(?!\/))|[=:]~/.test(start) || (first && /^\w+\+?=/.test(start)) || (/^\d+$/.test(start) && !quoted && /[<>]/.test(text[place()]))) return null;
  return word;
}
