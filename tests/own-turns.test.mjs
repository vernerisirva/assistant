import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { keepFromOwnTurns, ownRounds, takesOwnTurns } from "../scripts/lib/own-turns.mjs";

/** What OpenClaw wrote into a new workspace until it was corrected: a page of its manual. The last line counts as a task. */
const OLD_TEXT = [
  "```markdown",
  "# Keep this file empty (or with only comments) to skip heartbeat API calls.",
  "",
  "# Add tasks below when you want the agent to check something periodically.",
  "```",
  "",
  "## Related",
  "",
  "- [Heartbeat config](/gateway/config-agents)",
  "",
].join("\n");

describe("the turns an agent takes by itself", () => {
  let folder;
  let file;
  before(() => {
    folder = mkdtempSync(join(tmpdir(), "own-turns-"));
    file = join(folder, "HEARTBEAT.md");
  });
  after(() => rmSync(folder, { recursive: true, force: true }));

  const NOTHING_TO_DO = {
    "an empty file": "",
    "blank lines": "\n  \n\n",
    "headings": "# Daily\n\n### Later\n##\n",
    "a comment": "<!-- nothing -->\n",
    "a comment over several lines": "<!-- first\n- not a task\n-->\n",
    "two comments in one line": "<!-- a --><!-- b -->\n",
    "a comment that never ends": "<!-- first\n- not a task\n",
    "code fences": "```markdown\n# Daily\n```\n",
    "list items with nothing in them": "- \n*\n+ [ ]\n- [x]\n",
    "Windows line ends": "# Daily\r\n\r\n- [ ]\r\n",
  };
  const TASKS = {
    "a sentence": "Look at the calendar.\n",
    "a list item": "# Daily\n\n- Look at the calendar\n",
    "a box with something to do": "- [ ] Look at the calendar\n",
    "OpenClaw's list with intervals": "tasks:\n- name: mail\n  interval: 1h\n  prompt: Look at the mail\n",
    "a hashtag, which isn't a heading": "#calendar\n",
    "something after a comment": "<!-- a --> Look at the calendar\n",
    "a line under a heading that mentions a comment": "# Daily <!-- see below\n- Look at the calendar\n",
    "what is inside a code fence": "```\nLook at the calendar.\n```\n",
    "OpenClaw's old text": OLD_TEXT,
  };
  for (const [what, text] of Object.entries(NOTHING_TO_DO)) it(`don't come from ${what}`, () => {
    writeFileSync(file, text);
    assert.equal(takesOwnTurns(file), false);
  });
  for (const [what, text] of Object.entries(TASKS)) it(`come from ${what}`, () => {
    writeFileSync(file, text);
    assert.equal(takesOwnTurns(file), true);
  });

  it("come when the file is missing, and stop with the one that is written then", () => {
    rmSync(file, { force: true });
    assert.equal(takesOwnTurns(file), true);
    keepFromOwnTurns(file);
    assert.equal(takesOwnTurns(file), false);
  });

  it("stop when OpenClaw's old text is there", () => {
    writeFileSync(file, OLD_TEXT);
    keepFromOwnTurns(file);
    assert.equal(takesOwnTurns(file), false);
    assert.ok(!readFileSync(file, "utf8").includes("gateway/config-agents"));
  });

  it("go on when someone wrote a task, also into OpenClaw's old text", () => {
    for (const text of ["- Look at the calendar\n", `${OLD_TEXT}- Look at the calendar\n`]) {
      writeFileSync(file, text);
      keepFromOwnTurns(file);
      assert.equal(readFileSync(file, "utf8"), text);
    }
  });

  it("are a job in a later OpenClaw, for as long as that is on", () => {
    const names = (jobs) => ownRounds(jobs).map(({ name }) => name);
    const jobs = ["Proactive check (personal)", "Proactive check (second)", "Proactive check of the car", "Dentist"].map((name) => ({ name, enabled: true }));
    assert.deepEqual(names(jobs), ["Proactive check (personal)", "Proactive check (second)"]);
    assert.deepEqual(names(jobs.map((job) => ({ ...job, enabled: false }))), []);
  });

  it("aren't touched where there is nothing to do already", () => {
    writeFileSync(file, "<!-- mine -->\n");
    keepFromOwnTurns(file);
    assert.equal(readFileSync(file, "utf8"), "<!-- mine -->\n");
    assert.ok(existsSync(file));
  });
});
