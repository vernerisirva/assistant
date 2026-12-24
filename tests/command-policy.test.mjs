import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkCommand, loadCommandPolicy, readCommand } from "../scripts/lib/command-policy.mjs";
import { readJson } from "../scripts/lib/config.mjs";
import { researchHandoffMessage } from "../scripts/lib/contract-watch.mjs";
import { buildRoutineCronJobs } from "../scripts/lib/routine-cron.mjs";
import { buildRoutineBrief, routineIds } from "../scripts/lib/routine.mjs";
import { analysisHandoffMessage } from "../scripts/lib/stock-alerts.mjs";
import { buildProposeMessage } from "../scripts/lib/weekly-plan-cron.mjs";

const root = resolve(".");
const policy = loadCommandPolicy(root);
const folders = [root, join(root, ".openclaw/workspace-personal")];
const check = (command) => checkCommand(command, { policy, folders });

describe("commands that run without asking", () => {
  for (const [kind, commands] of Object.entries({
    "a helper": [
      "npm run --silent todoist -- tasks --filter 'today | overdue'",
      "npm run todoist -- add --content 'Köp mjölk' --due tomorrow --dry-run",
      "npm run -s pending",
      "npm run routines:status",
      `npm run quiet:disable -- "Hilla weekly plan"`,
      `cd ${root} && npm run --silent routines:skips -- --json`,
      `cd ${folders[1]}; npm run --silent pending`,
      "npm run",
      "npm pkg get scripts",
    ],
    "a helper with text or JSON on stdin": [
      "npm run --silent weekly-plan -- accept --version 2 --reply-stdin <<'TEXT'\nThat's ok, $5 `now`\nTEXT",
      "npm run --silent travel -- compare --json-stdin <<'JSON' | jq .total\n{\"a\": \"$HOME\"}\nJSON\n",
      "npm run --silent stocks -- add --json-stdin < /tmp/stock.json",
      "printf '%s' '{\"a\":1}' | npm run --silent focus -- start --json-stdin",
      "npm run --silent focus -- update --json-stdin <<JSON\n{\"plannedMinutes\":60}\nJSON",
    ],
    "reading and printing": [
      "rg -n \"price|total\" docs -g '*.md' | head -20",
      "sed -n '1,40p' agents/personal/AGENTS.md; sed -n '/^## Memory/,/^## /p' README.md",
      "cat package.json | jq '.scripts | keys' && date +%F || true",
      "find . -name '*.md' -maxdepth 2 -mtime -7 | sort -u | wc -l",
      "rg --files -g '*.md' docs | wc -lc",
      "rg -ni --max-count=3 -A2 -e plan -- docs",
      "ls -la ~/Documents >/dev/null 2>&1; echo done",
      "cat < notes.txt; cat </dev/null; cat <'2026.txt'",
      "sort -t ',' -k2,2n x | uniq -c",
      "sort -rnk 2 x - ",
      "command -v npm",
      "printf '%s of 100%%\\n' 5",
    ],
    "reading calendar and mail": [
      "gog calendar events primary --from 2026-12-24 --to 2026-12-25 --json --no-input",
      "gog --readonly --no-input --account a@example.com --json gmail messages search 'newer_than:1d' --max 10",
      "gog gmail thread get 18c",
      "gog auth list --json --no-input",
      "gog calendar --help",
      "gog --version",
    ],
    "the weather page": [`curl --fail --silent --show-error --max-time 20 "https://wttr.in/New+York?format=3"`],
  })) {
    it(kind, () => {
      for (const command of commands) assert.deepEqual(check(command), { ok: true }, command);
    });
  }
});

describe("commands that ask", () => {
  // Each reason with the kinds of commands that are refused for it.
  const helper = "npm run --silent todoist -- tasks";
  for (const [reason, kinds] of Object.entries({
    google: {
      "sending, answering, labelling, moving and deleting mail": [
        "gog gmail send --to a@example.com --subject Hi --body Hello",
        "gog send --to a@example.com",
        "gog gmail reply 18c --body Yes",
        "gog gmail drafts create --subject x",
        "gog gmail labels modify 18c --add x",
        "gog gmail messages modify 18c --remove UNREAD",
        "gog gmail trash 18c",
        "gog gmail batch delete 18c",
        "gog --readonly gmail send --to a@example.com",
        "gog --account gmail search send",
        "gog gmail send --body --help",
        "gog gmail search x && gog gmail archive 18c",
      ],
      "calendar changes": ["gog calendar create primary --summary x", "gog calendar update primary e1 --summary x", "gog calendar delete primary e1", "gog calendar respond primary e1 --status accepted", "gog calendar"],
      "other Google services": ["gog gmail attachment 18c a1", "gog drive ls", "gog auth tokens export a@example.com", "gog config set x y"],
    },
    helper: { "scripts that change how Hilla runs": policy.notHelpers.names.map((name) => `npm run ${name}`) },
    npm: {
      "npm's own options and commands": ["npm run --silent todoist --node-options='--import=./x.mjs' -- tasks", "npm run --silent todoist --script-shell=/tmp/x", "npm --prefix /tmp/other run todoist -- tasks", "npm install x", "npm install todoist", "npm exec todoist", "npm run -- review", "npm run --silent -- start:openclaw", "npm exec x", "npm pkg set scripts.todoist=x"],
    },
    folder: {
      "helpers in another folder": [`cd /tmp/other && ${helper}`, `cd; ${helper}`, `cd ${root} && cd scripts && ${helper}`, `cd -q ${root} && ${helper}`, `cd /tmp ${root} && ${helper}`, `cd ${root} /tmp && ${helper}`, `cd ${root}/scripts/.. && ${helper}`],
      // The shell stays in the first folder when the second cd fails, is skipped, or runs in a pipe.
      "helpers after a cd there and back": [`cd /tmp/other; cd ${root}; ${helper}`, `cd /tmp/other; cd ${root}/nowhere/..; ${helper}`, `cd /tmp/other; cd ${root}/README.md/..; ${helper}`, `cd /tmp/other; false && cd ${root}; ${helper}`, `cd /tmp/other; cd ${root} | cat; ${helper}`, `cd /tmp/other && cd . && ${helper}`],
    },
    web: {
      "the web, and text sent to it": ["curl https://example.com", "curl -d @x https://wttr.in/x", "curl -o x https://wttr.in/x", "curl -K x", "curl https://wttr.in.example.com/x", "curl https://wttr.in@example.com/x", "curl http://wttr.in/x", "curl https://wttr.in/x https://example.com"],
    },
    program: {
      "programs that can do anything": ["node -e 'x'", "node scripts/todoist.mjs tasks", "python3 -c x", "perl -pe x f", "awk '{print}' f", "xargs rm", "bash -c x", "sh x", "zsh x", "eval x", "source x", ". x", "env x", "exec x", "npx x", "wget x", "sudo ls", "osascript -e x", "openclaw gateway call exec.approval.resolve"],
      // It starts whatever its settings name, such as a program that shows differences.
      "git, also to read": ["git status", "git diff", "git log -1"],
      "a program of its own, whatever it is called": ["./x", "/tmp/npm run todoist", "./cat x", "/tmp/git status"],
      "programs that write": ["rm x", "mv x y", "cp x y", "tee x", "touch x", "mkdir x", "chmod +x x", "base64 -o x y"],
      "the names of things JavaScript objects have": ["constructor", "__proto__", "hasOwnProperty x", "toString"],
    },
    option: {
      "options that write or remove files": ["sort -o x y", "sort -uo x y", "sort -t -k -o x y", "sort -nk 1 -o x y", "sort --output=x y", "uniq x y", "uniq - y", "find . -delete", "find . -name x -fprint y", "sed -i 1p x", "sed -n 1p -i x", "sed -i '' s/a/b/ x", "sed -n 'w y' x", "sed -n '1w y' x", "sed -n 's/a/b/w y' x", "sed s/a/b/ x", "gog gmail thread get 18c --download", "gog gmail thread get 18c --out-dir=/tmp"],
      "options that start another program": ["rg --pre x y", "rg --pre=x y", "rg --hostname-bin=x y", "rg --search-zip x", "rg -z x", "rg -0z x", "rg -nz x", "wc --libxo encoder=x y", "sort --compress-program=x y", "find . -exec x '{}' +", "find . -execdir x '{}' +", "find . -ok x '{}' +", "command npm install x"],
      "a variable set by printf, whose name the shell can run": ["printf -v 'a[$(touch y)]' x", "printf '%n' 'a[$(touch y)]'", "printf '%*n' 1 x", "printf -- '%n' x"],
    },
    syntax: {
      "output to a file": ["echo x > y", "echo x >> y", "echo x >| y", "echo x 2> y", "echo x &> y", "echo x <> y", "cat x > /dev/null/../../tmp/y"],
      "a setting before the command": ["X=1 ls", `NODE_OPTIONS=--import=./x.mjs ${helper}`],
    },
  })) {
    for (const [kind, commands] of Object.entries(kinds)) {
      it(kind, () => {
        for (const command of commands) assert.equal(check(command).reason, reason, command);
      });
    }
  }

  it("one part that isn't on the list, wherever it stands", () => {
    assert.equal(check(helper).ok, true);
    for (const joined of ["&&", "||", ";", "|", "\n"]) {
      assert.equal(check(`${helper} ${joined} rm x`).ok, false, joined);
      assert.equal(check(`rm x ${joined} ${helper}`).ok, false, joined);
    }
  });

  it("anything the shell would work out first", () => {
    const helper = "npm run --silent todoist --";
    for (const command of [
      `${helper} $HOME`, `${helper} "$HOME"`, `${helper} $(touch x)`, `${helper} "$(touch x)"`, `${helper} \`touch x\``, `${helper} "\`touch x\`"`, `${helper} <(touch x)`, `${helper} =(touch x)`, `${helper} $'x'`, `${helper} {a,b}`, `${helper} *.md`, `${helper} *(e:'touch x':)`,
      `${helper} <<X\n\`touch x\`\nX`, `${helper} <<X\n$(touch x)\nX`, `${helper} <<X\n\\$x\nX`, `${helper} <<-X\n\t\`touch x\`\n\tX`, `${helper} <<< "$x"`, `${helper} <<'X'\nno end`,
      "for i in 1 2; do echo x; done", "if true; then echo x; fi", "while true; do echo x; done", "{ echo x; }", "(echo x)", "! echo x", "echo () { rm x; }", "echo x &", "echo x & echo y", "x=1", "echo x # comment", "echo x |& cat", "[ -f x ]", "[[ -f x ]]", "=ls", "~root/x", "", " ", "\n", "&& echo x", "echo x &&", "echo x |", "echo 'x", 'echo "x', "echo x\\", "<<'X'\ntext\nX", "echo x; >/dev/null", ">/dev/null\necho x", "echo 3>/dev/null", "echo 3&>/dev/null",
      // A connection in bash; the names of files in zsh; an end of the command in dash.
      "cat </dev/tcp/127.0.0.1/1", "cat < '/dev/tcp/127.0.0.1/1'", 'cat < /dev/"udp"/127.0.0.1/1', "uniq <1-2>>/dev/null", "cat x<1-2>>/dev/null", "cat <->>/dev/null", "cat < 1", "cat x &>/dev/null touch y",
    ]) assert.equal(check(command).ok, false, command);
  });
});

describe("the list", () => {
  it("says what happens to any other command, in one of three words", (t) => {
    assert.ok(["off", "watch", "enforce"].includes(policy.stage.now));
    const folder = mkdtempSync(join(tmpdir(), "command-stage-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    mkdirSync(join(folder, "config"));
    for (const stage of [undefined, {}, { now: "Enforce" }, "watch"]) {
      writeFileSync(join(folder, "config/command-policy.json"), JSON.stringify({ ...policy, stage }));
      assert.throws(() => loadCommandPolicy(folder), /"stage" has to be "off", "watch" or "enforce"/);
    }
  });

  it("has every script of package.json in one of its two lists", () => {
    const scripts = Object.keys(readJson(join(root, "package.json")).scripts);
    assert.deepEqual([...policy.helpers.names, ...policy.notHelpers.names].sort(), scripts.sort());
  });

  it("has rules in the code for every program that runs only with some options", () => {
    for (const name of policy.programs.readingOptions.names) assert.doesNotThrow(() => check(name), name);
  });

  it("covers every command that prompts, guides, skills and scheduled jobs show", () => {
    const schedules = readJson("config/schedules.json");
    const jobs = [
      ...buildRoutineCronJobs(schedules, { telegramUserId: "1000000001" }).map((job) => job.message),
      ...routineIds(schedules).map((id) => JSON.stringify(buildRoutineBrief(id, { schedules, food: readJson("config/food-planning.json"), scheduled: true }))),
      buildProposeMessage(schedules.weeklyPlan),
      researchHandoffMessage("rq-0000abcd"),
      analysisHandoffMessage("rq-0000abcd"),
    ];
    const prompts = readdirSync("agents", { recursive: true }).filter((path) => path.endsWith(".md")).map((path) => readFileSync(join("agents", path), "utf8"));
    const shown = [...prompts, ...jobs].flatMap((text) => [
      ...[...text.matchAll(/```bash\n([^]*?)```/g)].map((match) => match[1]),
      ...[...text.matchAll(/`((?:npm|gog|curl) [^`\n]+)`/g)].map((match) => match[1].replace(/(\w)(?:\|\w+)+/g, "$1").replace(/<<'(\w+)'$/, "<<'$1'\nx\n$1")),
      ...(text.match(/npm run (?:--silent )?[\w:-]*\w(?: -- [\w:-]+)?/g) ?? []),
    ]);

    assert.ok(shown.length > 200, `only ${shown.length} commands found`);
    for (const command of shown) assert.deepEqual(check(command), { ok: true }, command);
  });
});

describe("a command of the shell itself", () => {
  for (const shell of ["/bin/zsh", "/bin/bash"]) {
    it(`doesn't run what its arguments hold, in ${shell}`, { skip: !existsSync(shell) }, (t) => {
      const folder = mkdtempSync(join(tmpdir(), "command-builtin-"));
      t.after(() => rmSync(folder, { recursive: true, force: true }));
      const run = (command) => spawnSync(shell, ["-c", command], { cwd: folder, encoding: "utf8" }).stdout;
      const { names, readingOptions } = policy.programs;
      const own = [...names, ...readingOptions.names].filter((name) => /builtin/.test(run(`type ${name}`)));
      assert.ok(own.includes("printf") && own.includes("cd"), `found ${own}`);
      const commands = own.flatMap((name) => ["", "-v", "-n", "-x", "'%n'", "'%s'", "1 -eq"].map((option) => `${name} ${option} 'a[$(touch y)]' x`)).filter((command) => check(command).ok);
      assert.ok(commands.length > 20);
      for (const command of commands) {
        run(command);
        assert.equal(existsSync(join(folder, "y")), false, command);
      }
    });
  }
});

/**
 * The reader and the shell must see the same words. Random pieces of shell are
 * put together: whatever the reader accepts then runs in the real shell, where
 * p and q write down what they get. Nothing else may run, and no file appear.
 */
describe("the reader and the real shell", () => {
  const PIECES = [" ", " ", " ", "\t", "\n", "'", '"', "\\", "\\\n", "$", "`", "(", ")", "{", "}", "[", "]", "*", "?", "~", "~/", "=", "!", "#", "%", "^", "&", "&&", "|", "||", ";", "<", ">", "<<'T'", "<<T", '<<"T"', "<<-T", "\nT\n", "\n\tT\n", "/dev/null", ">/dev/null", "2>/dev/null", "&>/dev/null", "2>&1", ">&2", "1", "3", "p ", "\nq ", "; q ", " | p ", "T", "a", "b c", "--y=z", "é", "\u00a0", "\u2028", "\r", "\x01", "$(t)", "`t`", "'a b'", '"a b"', "$'a'", "x=1", "< f", "<1-2>", "<->>/dev/null", "<", "f", "\\'", '\\"', "\\\\", "if", "=t", "~t"];
  const SHELLS = [["/bin/zsh", ".zshenv", "ZDOTDIR"], ["/bin/bash", "env", "BASH_ENV"]].filter(([path]) => existsSync(path));

  for (const [shell, file, variable] of SHELLS) {
    it(`agree on what a command is, in ${shell}`, (t) => {
      const home = mkdtempSync(join(tmpdir(), "command-reader-"));
      t.after(() => rmSync(home, { recursive: true, force: true }));
      const note = join(home, "ran");
      const work = mkdtempSync(join(home, "work-"));
      const files = ["1", "2", "f"];
      for (const name of files) writeFileSync(join(work, name), "text\n");
      writeFileSync(join(home, file), `rec() { printf '%s\\0' "$#" "\${@//$'\\n'/<line>}" >> '${note}'; }\np() { rec p "$@"; }\nq() { rec q "$@"; return 1; }\nt() { rec t "$@"; }\nf() { rec f "$@"; }\n`);

      let seed = 20261223;
      const random = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
      let ran = 0;
      while (ran < 120) {
        const command = `p ${Array.from({ length: 1 + random(10) }, () => PIECES[random(PIECES.length)]).join("")}`;
        const parts = readCommand(command);
        if (!parts || /^[\w \n]*$/.test(command)) continue;
        ran += 1;
        writeFileSync(note, "");
        spawnSync(shell, ["-c", command], { cwd: work, env: { PATH: "/nowhere", HOME: "/home", [variable]: variable === "ZDOTDIR" ? home : join(home, file) }, timeout: 5000 });
        const words = readFileSync(note, "utf8").split("\0").slice(0, -1);
        const expected = parts.map((part) => JSON.stringify(part));
        while (words.length > 0) {
          const got = JSON.stringify(words.splice(0, Number(words.shift())).map((word) => word.replace(/^\/home\//, "~/").replaceAll("<line>", "\n")));
          const index = expected.indexOf(got);
          assert.ok(index >= 0, `${JSON.stringify(command)} ran ${got}, but was read as ${JSON.stringify(parts)}`);
          expected.splice(index, 1);
        }
        assert.deepEqual(readdirSync(work), files, `${JSON.stringify(command)} made a file`);
      }
    });
  }
});
