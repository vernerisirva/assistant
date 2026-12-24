/** What a memory is called, whatever the assistant writes, and a memory file that is damaged or changed by two at once. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { readSavedGolfRoutines } from "../scripts/lib/golf-week.mjs";
import { savedRecipeLanguage } from "../scripts/lib/memory.mjs";
import { nameOf } from "../scripts/lib/memory-names.mjs";
import { findPlaybook, listCoachingSettings, savePlaybook, updatePlaybook } from "../scripts/lib/playbooks.mjs";
import { runMemoryCli } from "../scripts/memory.mjs";
import { runRoutineCli } from "../scripts/routine.mjs";

const OCTOBER = "2026-10-01T10:00:00.000Z";
const NOVEMBER = "2026-11-05T10:00:00.000Z";
const NOW = "2026-12-23T10:00:00.000Z";
const config = (name) => JSON.parse(readFileSync(new URL(`../config/${name}.json`, import.meta.url), "utf8"));

/** A store of its own for one test; the ids count up from mem-1. */
function memoryTest(name, run) {
  it(name, async () => {
    const dir = mkdtempSync(join(tmpdir(), "assistant-memory-names-"));
    const path = join(dir, "preferences.json");
    let id = 0;
    const cli = (argv, input, now = NOW) =>
      runMemoryCli(argv, { memoryPath: path, now, idGenerator: () => `mem-${(id += 1)}`, stdin: Readable.from([JSON.stringify(input ?? {})]) });
    try {
      await run({
        dir,
        path,
        cli,
        remember: (entry, now) => cli(["remember", "--json-stdin"], { sensitivity: "low", until: "none", avoid: "none", replaces: "none", ...entry }, now),
        list: async () => (await cli(["list"])).entries.map(({ category, key, value }) => [`${category}/${key}`, value]),
        entries: () => JSON.parse(readFileSync(path, "utf8")).entries,
        text: () => readFileSync(path, "utf8"),
        /** As an older version left it. */
        write: (entries) => writeFileSync(path, JSON.stringify({ version: 1, entries: entries.map((entry, index) => ({ id: `old-${index + 1}`, sensitivity: "low", source: "telegram", createdAt: OCTOBER, updatedAt: OCTOBER, ...entry })) })),
        routine: (argv) => runRoutineCli(argv, { schedules: config("schedules"), food: config("food-planning"), memoryPath: path, now: NOW }),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

describe("a memory's name", () => {
  for (const [language, keys, values] of [
    ["English", ["Gym Days", "gym_days", " gym  days.", "schedule/gym-days"], ["gym on Mondays", "gym on Tuesdays", "gym on Tuesdays and Fridays", "no fixed gym days any more"]],
    ["Swedish", ["äter-frukost", "Äter frukost".normalize("NFD"), "ater_frukost", "äter–frukost"], ["äter frukost hemma", "äter frukost på jobbet", "äter frukost hemma igen", "äter sällan frukost"]],
    ["Finnish", ["työpäivä", "Työpäivä".normalize("NFD"), "tyopaiva", "TYÖPÄIVÄ"], ["aloittaa työt kahdeksalta", "aloittaa työt yhdeksältä", "tekee töitä kotoa", "tekee töitä toimistolla"]],
  ]) {
    memoryTest(`is the same however the assistant writes it from one chat to the next, so the newest word counts (${language})`, async (memory) => {
      const chats = [OCTOBER, NOVEMBER, "2026-12-01T10:00:00.000Z", NOW];
      for (const [index, key] of keys.entries()) {
        const { entry } = await memory.remember({ category: "schedule", key, value: values[index] }, chats[index]);
        assert.deepEqual([entry.id, entry.createdAt, entry.updatedAt], ["mem-1", OCTOBER, chats[index]], key);
      }
      assert.deepEqual((await memory.list()).map(([, value]) => value), [values.at(-1)]);
    });
  }

  memoryTest("comes to what an older version saved when it is read, and into the file with its next change", async (memory) => {
    memory.write([{ category: "work", key: "Focus_Hours", value: "mornings" }, { category: "golf", key: "pre_round_routine", value: "Before a round: ten putts, five chips" }]);
    const before = memory.text();
    assert.deepEqual(await memory.list(), [["golf/pre-round-routine", "Before a round: ten putts, five chips"], ["work/focus-hours", "mornings"]]);
    assert.equal(memory.text(), before, "reading changes nothing");

    await memory.remember({ category: "work", key: "focus-hours", value: "afternoons" });
    assert.deepEqual(memory.entries().map(({ id, key, value }) => [id, key, value]), [["old-1", "focus-hours", "afternoons"], ["old-2", "pre_round_routine", "Before a round: ten putts, five chips"]]);

    // A routine by that name is the one that is saved already, not a second one.
    assert.equal(findPlaybook(memory.path, { name: "pre-round routine" }).playbook.id, "old-2");
    const routine = { name: "Pre-round routine", domain: "golf", trigger: "Before a round", steps: ["Three tee shots"] };
    assert.throws(() => savePlaybook(memory.path, routine, { replyText: "Save it as my pre-round routine", now: NOW }), { code: "PLAYBOOK_EXISTS" });
  });

  it("is one for each preference that code reads, whatever it is called", () => {
    const names = {
      "food/recipe-language": ["food Recipe Language", "food recipe_language", "food recipes-language", "food receptspråk", "food reseptien-kieli", "food reseptikieli", "general recipe-language", "tone language of recipes", "general språk på recept", "food receptens språk", "food språk", "food ruokaohjeiden kieli"],
      "golf/normal-week": ["golf normal-golf-week", "golf Normal week", "golf usual_week", "golf vanlig vecka", "golf normaali golfviikko", "golf vanlig golfvecka", "golf min_vanliga_golfvecka", "golf tavallinen-golfviikko", "schedule my normal golf week", "schedule vanlig golfvecka"],
      "golf/cue-word": ["golf cue word", "golf Cue_Word", "golf swing-cue", "golf golf-cue-word", "general golf-cue-word"],
      "work/deep-work-block": ["work deep work block", "work deepwork_block", "work djup arbetsblock", "work djuparbetsblock", "work djupt-arbete-pass", "work syvätyöjakso", "work syvän_työn_jakso", "work syva tyo blokki"],
      "sleep/target-wake-time": ["sleep wake-up-time", "sleep Target wake time", "sleep väckningstid", "sleep mål väckningstid", "sleep heräämisaika", "sleep tavoiteherätysaika"],
      // Something else, or not surely the same.
      "food/recipe-ideas": ["food recipe ideas"],
      "general/language": ["general language"],
      "golf/cue-card": ["golf cue card"],
      "schedule/normal-week": ["schedule normal-week"],
      "schedule/wake-up-time": ["schedule wake-up time"],
      "sleep/usual-wake-up-time": ["sleep usual wake-up time"],
      "work/deep-work-time": ["work deep work time"],
      "golf/next-week": ["golf next week"],
      "general/mothers-birthday": ["general Mother's birthday", "general mother’s_birthday", "general mothers birthday"],
      "work/cue-word": ["work cue-word"],
    };
    for (const [name, called] of Object.entries(names)) {
      for (const text of called) {
        const [category, ...key] = text.split(" ");
        assert.equal(Object.values(nameOf({ category, key: key.join(" ") })).join("/"), name, text);
      }
    }
  });

  memoryTest("belongs to the newest of the entries an older version saved apart, and to a temporary one while that holds", async (memory) => {
    memory.write([
      { category: "golf", key: "normal-week", value: "18 holes Monday and Wednesday" },
      { category: "golf", key: "normal-golf-week", value: "18 holes Tuesday and Thursday", updatedAt: NOVEMBER },
      { category: "golf", key: "cue_word", value: "smooth" },
      { category: "golf", key: "cue-word", value: "commit", updatedAt: NOVEMBER },
      { category: "golf", key: "Cue word", value: "tempo", until: "2099-01-03" },
    ]);
    assert.equal(readSavedGolfRoutines(memory.path).normalWeek, "18 holes Tuesday and Thursday");
    assert.equal(readSavedGolfRoutines(memory.path).saved.cueWord, "tempo");
    assert.deepEqual(listCoachingSettings(memory.path).map(({ value }) => value), ["tempo", "commit"]);

    // What the user says now changes the one that counts.
    const { entry } = await memory.remember({ category: "golf", key: "usual golf week", value: "18 holes Saturday and Sunday" });
    assert.deepEqual([entry.id, entry.key], ["old-2", "normal-week"]);
    assert.equal(readSavedGolfRoutines(memory.path).normalWeek, "18 holes Saturday and Sunday");
  });

  memoryTest("is its category's own: the same key elsewhere is another memory", async (memory) => {
    await memory.remember({ category: "work", key: "start", value: "starts at nine" });
    await memory.remember({ category: "golf", key: "Start", value: "likes early tee times" });
    assert.deepEqual(await memory.list(), [["golf/start", "likes early tee times"], ["work/start", "starts at nine"]]);
  });

  memoryTest("has a letter or a digit in it", async (memory) => {
    await assert.rejects(memory.remember({ category: "general", key: "?!", value: "likes tea" }), /key needs a letter or a digit/);
  });
});

describe("the language of recipes", () => {
  memoryTest("is remembered in the user's own words, in English, Swedish and Finnish", async (memory) => {
    for (const [value, language] of [
      ["Finnish", "fi"], ["Finnish.", "fi"], ["recipes in Finnish please", "fi"], ["finska", "fi"], ["recept på finska, tack", "fi"], ["suomi", "fi"], ["suomeksi kiitos", "fi"], ["fi (suomi)", "fi"],
      ["Swedish", "sv"], ["always in Swedish", "sv"], ["svenska", "sv"], ["på svenska från och med nu", "sv"], ["ruotsiksi", "sv"], ["reseptit ruotsiksi", "sv"],
    ]) {
      const { entry } = await memory.remember({ category: "food", key: "recipe language", value });
      assert.equal(entry.value, value);
      assert.equal(savedRecipeLanguage(memory.path), language, value);
    }
    assert.equal(memory.entries().length, 1);
  });

  memoryTest("is Swedish or Finnish, or nothing changes and the assistant hears why", async (memory) => {
    await memory.remember({ category: "food", key: "recipe-language", value: "Finnish" });
    const before = memory.text();
    for (const value of ["English", "på engelska", "englanniksi", "recipes in Danish", "saksaksi", "Finnish and Swedish", "svenska eller finska", "suomeksi ja ruotsiksi", "not Finnish", "inte på finska längre", "ei ruotsiksi", "Finnish, not English", "whatever fits"]) {
      await assert.rejects(memory.remember({ category: "food", key: "recipe-language", value }), /recipes in Swedish or Finnish, all of them in one language.*ask which of the two/, value);
    }
    assert.equal(memory.text(), before);
    assert.equal(savedRecipeLanguage(memory.path), "fi");
  });

  memoryTest("counts under its own name, and the assistant hears so when it is saved as something else", async (memory) => {
    for (const [category, key, value] of [["food", "cooking", "wants recipes in Finnish"], ["general", "matlagning", "recepten på finska"], ["food", "ruoanlaitto", "reseptit suomeksi"], ["food", "cooking", "recipes in English are fine"]]) {
      const { remembered, note } = await memory.remember({ category, key, value });
      assert.deepEqual([remembered, /^Meal plans take the language of their recipes only from food\/recipe-language\./.test(note)], [true, true], value);
    }
    for (const [key, value] of [["recipe-language", "Finnish"], ["cookbook", "likes the Finnish one"], ["recipes", "prefers quick recipes"]]) {
      assert.equal((await memory.remember({ category: "food", key, value })).note, undefined, value);
    }
  });

  memoryTest("counts on the days it holds, and isn't taken from a sensitive memory", async (memory) => {
    memory.write([
      { category: "food", key: "recipe-language", value: "Swedish" }, { category: "food", key: "recipe_language", value: "Finnish while my mother visits", until: "2027-01-03" },
      { category: "general", key: "recipe language", value: "Finnish", sensitivity: "sensitive", updatedAt: NOVEMBER },
    ]);
    assert.deepEqual(["2027-01-03", "2027-01-04"].map((day) => savedRecipeLanguage(memory.path, { day })), ["fi", "sv"]);
  });
});

describe("a damaged memory file", () => {
  for (const [why, text] of Object.entries({
    "it is damaged or cut off": '{"version":1,"entries":[{"id":"a","category":"food","key":"x","value":"synthetic 7319',
    "it is empty": "\n",
    "this is not a format it is known to have": '{"version":2,"entries":[]}',
    "entry 2 of 2 is damaged": '{"version":1,"entries":[{"id":"a","category":"food","key":"x","value":"synthetic 7319"},null]}',
  })) {
    memoryTest(`is left as it is, and every command says what is wrong: ${why}`, async (memory) => {
      writeFileSync(memory.path, text);
      const routine = { name: "Meeting prep", domain: "work", trigger: "Before a meeting", steps: ["Read the agenda"] };
      for (const attempt of [
        () => memory.remember({ category: "food", key: "tea", value: "likes tea" }),
        () => memory.cli(["list"]),
        () => memory.cli(["forget", "--id", "a"]),
        () => memory.cli(["unprotect", "--id", "a"]),
        async () => savePlaybook(memory.path, routine, { replyText: "Save it as my meeting prep checklist", now: NOW }),
      ]) {
        await assert.rejects(attempt, (error) => {
          assert.equal(error.code, "MEMORY_UNREADABLE");
          assert.ok(error.message.startsWith(`The memory file (preferences.json) can't be read: ${why}. Nothing in it was changed. Tell the user`), error.message);
          assert.doesNotMatch(error.message, /synthetic|7319/);
          return true;
        });
      }
      assert.equal(memory.text(), text);
      assert.deepEqual(readdirSync(memory.dir), ["preferences.json"]);
    });
  }

  memoryTest("doesn't stop a routine, which says so", async (memory) => {
    writeFileSync(memory.path, "{");
    const brief = await memory.routine(["morning-brief"]);
    assert.match(brief.telegramPrompt, /Use memory:\n- What the user asked Hilla to remember can't be read right now, so nothing here goes by it\. Tell them: the memory file has to be repaired\.\n\nCover:\n- calendar-pressure/);
    const scheduled = await memory.routine(["weekly-review", "--scheduled"]);
    assert.match(scheduled.telegramPrompt, /can't be read right now, so nothing here goes by it\. That is a failure to report: the memory file has to be repaired, and only the user can do that\./);
  });
});

describe("two changes to a routine at the same time", () => {
  /** Another process that has the memory file, and saves `document` in it before it lets go. */
  async function another(path, document) {
    const worker = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
       import(workerData.stateFile).then(({ withFileLockSync, writeFileAtomicSync }) =>
         withFileLockSync(workerData.path, () => {
           parentPort.postMessage("has it");
           Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
           writeFileAtomicSync(workerData.path, workerData.text);
         }));`,
      { eval: true, workerData: { path, text: JSON.stringify(document), stateFile: new URL("../scripts/lib/state-file.mjs", import.meta.url).href } },
    );
    const done = once(worker, "exit");
    await once(worker, "message");
    return { done };
  }
  const RESET = { name: "Bad-shot reset", domain: "golf", trigger: "After a poor shot", steps: ["Walk away", "Slow exhale"] };
  const savedWith = (steps) => ({
    version: 1,
    entries: [{ id: "theirs", category: "golf", key: "bad-shot-reset", value: "a routine", sensitivity: "low", source: "telegram", createdAt: NOW, updatedAt: NOW, until: null, playbook: { name: RESET.name, trigger: RESET.trigger, steps, cue: null } }],
  });

  memoryTest("both stay", async (memory) => {
    savePlaybook(memory.path, RESET, { replyText: "Save it as my bad-shot reset", now: NOW });
    const other = await another(memory.path, savedWith([...RESET.steps, "Pick a target"]));
    const changed = updatePlaybook(memory.path, { name: "bad-shot reset" }, { addStep: "Say: next shot" }, { replyText: "Add a step to my bad-shot reset: say next shot", now: NOW });
    await other.done;
    assert.equal(changed.status, "updated");
    assert.deepEqual(memory.entries().map(({ playbook }) => playbook.steps), [["Walk away", "Slow exhale", "Pick a target", "Say: next shot"]]);
  });

  memoryTest("don't let a second new one take the first one's place", async (memory) => {
    const other = await another(memory.path, savedWith(["Smile", "Next shot"]));
    assert.throws(() => savePlaybook(memory.path, RESET, { replyText: "Save it as my bad-shot reset", now: NOW }), { code: "PLAYBOOK_EXISTS" });
    await other.done;
    assert.deepEqual(memory.entries().map(({ id, playbook }) => [id, playbook.steps]), [["theirs", ["Smile", "Next shot"]]]);
  });
});
