/**
 * How what the user says now changes what they said before: in other words, months later, for a while, or from a later day.
 * Each test is a few chats, with their own dates; what counts in between is read as routines, plans and the assistant read it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { foodLimits } from "../scripts/lib/food-limits.mjs";
import { readSavedGolfRoutines } from "../scripts/lib/golf-week.mjs";
import { memoriesOn, savedRecipeLanguage } from "../scripts/lib/memory.mjs";
import { readsAsLater } from "../scripts/lib/memory-time.mjs";
import { savePlaybook } from "../scripts/lib/playbooks.mjs";
import { runMemoryCli } from "../scripts/memory.mjs";
import { runRoutineCli } from "../scripts/routine.mjs";

const OCTOBER = "2026-10-01T10:00:00.000Z";
/** A Wednesday. */
const DECEMBER = "2026-12-23T10:00:00.000Z";
const JANUARY = "2027-01-15T10:00:00.000Z";
const FEBRUARY = "2027-02-10T10:00:00.000Z";
const config = (name) => JSON.parse(readFileSync(new URL(`../config/${name}.json`, import.meta.url), "utf8"));

/** A store of its own for one test; the ids count up from mem-1. */
function memoryTest(name, run) {
  it(name, async () => {
    const dir = mkdtempSync(join(tmpdir(), "assistant-memory-changes-"));
    const path = join(dir, "preferences.json");
    let id = 0;
    const cli = (argv, input, now = DECEMBER) =>
      runMemoryCli(argv, { memoryPath: path, now, idGenerator: () => `mem-${(id += 1)}`, stdin: Readable.from([JSON.stringify(input ?? {})]) });
    const said = (text) => {
      const [name, ...value] = text.split(": ");
      const [category, key] = name.split("/");
      return { category, key, value: value.join(": ") };
    };
    const memory = {
      path,
      cli,
      /** `text` is "category/key: value"; the assistant has said everything about it but what it takes the place of. */
      remember: (text, now, more) => cli(["remember", "--json-stdin"], { ...said(text), sensitivity: "low", until: "none", from: "none", avoid: "none", ...more }, now),
      /** The same after the user's yes to what they were shown. */
      async approve(text, now, more) {
        const shown = await memory.remember(text, now, { sensitivity: "sensitive", ...more });
        assert.equal(shown.status, "approval_required", JSON.stringify(shown));
        return memory.remember(text, now, { sensitivity: "sensitive", ...more, replyText: "ok", proposal: shown.proposal });
      },
      list: async (now) => (await cli(["list"], undefined, now)).entries.map(short),
      all: async (now) => (await cli(["list", "--all"], undefined, now)).entries.map(short),
      forget: (which, now) => cli(["forget", "--id", which], undefined, now),
      /** The memories in a routine's prompt. */
      async routine(now) {
        const { telegramPrompt } = await runRoutineCli(["morning-brief"], { schedules: config("schedules"), food: config("food-planning"), memoryPath: path, now });
        return telegramPrompt.split("\n").filter((line) => /^- (?:food|health|schedule|golf|work|sleep|tone|general|admin)\//.test(line)).map((line) => line.slice(2));
      },
      avoided: (day) => foodLimits(memoriesOn(path, day)).avoided,
      stored: () => readFileSync(path, "utf8"),
      entries: () => JSON.parse(readFileSync(path, "utf8")).entries,
      write: (entries) => writeFileSync(path, JSON.stringify({ version: 1, entries: entries.map((entry, index) => ({ id: `old-${index + 1}`, sensitivity: "low", source: "telegram", createdAt: OCTOBER, updatedAt: OCTOBER, ...entry })) })),
    };
    try {
      await run(memory);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
/** "category/key: value", and what a list says about when it counts. */
const short = ({ category, key, value, from, until, pausedUntil, over, replacedBy }) =>
  [`${category}/${key}: ${value}`, from && `from ${from}`, until && `until ${until}`, pausedUntil && `paused until ${pausedUntil}`, over && (replacedBy ? `replaced by ${replacedBy}` : "over")].filter(Boolean).join(" | ");

describe("a change of mind", () => {
  for (const [language, first, second, third] of [
    ["English", "food/salmon: likes salmon", "food/dislikes: doesn't eat salmon any more", "food/salmon: eats salmon again"],
    ["Swedish", "food/lax: gillar lax", "food/ogillar: äter inte lax längre", "food/lax: äter lax igen"],
    ["Finnish", "food/lohi: tykkää lohesta", "food/inhokit: ei syö enää lohta", "food/lohi: syö taas lohta"],
    ["English, then Swedish", "food/fish: salmon twice a week", "food/kost: ingen fisk längre", "food/fish: fish is fine again"],
  ]) {
    memoryTest(`in other words, months later, takes the older one's place, and so does the next one (${language})`, async (memory) => {
      await memory.remember(first, OCTOBER);
      await memory.remember("golf/cue-word: commit", OCTOBER);
      const before = memory.stored();

      // December: the assistant is shown what may be about the same thing, and nothing is saved before it has looked.
      const asked = await memory.remember(second, DECEMBER, { avoid: ["salmon"] });
      assert.deepEqual([asked.remembered, asked.status], [false, "related"]);
      assert.deepEqual(asked.related, [{ id: "mem-1", name: first.split(": ")[0], value: first.split(": ")[1], saved: "2026-10-01" }]);
      assert.match(asked.guidance, /^Nothing is stored yet\. .*what the user says now comes before what they said earlier.*"replaces": the ids.*"replaces": "none".*ask the user first\.$/);
      assert.equal(memory.stored(), before);

      const saved = await memory.remember(second, DECEMBER, { avoid: ["salmon"], replaces: ["mem-1"] });
      assert.match(saved.note, new RegExp(`It takes the place of ${first.split(":")[0]}, which nothing uses any more; list --all still shows it`));
      assert.deepEqual(await memory.list(), [second, "golf/cue-word: commit"].toSorted());
      assert.deepEqual(await memory.routine(DECEMBER), [`${second.replace(":", " (saved 2026-12-23):")}`, "golf/cue-word (saved 2026-10-01): commit"].toSorted());
      assert.ok((await memory.all()).includes(`${first} | replaced by ${second.split(":")[0]}`), "what held before can still be told from what holds");
      assert.deepEqual(memory.avoided("2026-12-28"), ["salmon"]);

      // February: the older name again. What took its place is what this is about, whatever words it has.
      const again = await memory.remember(third, FEBRUARY);
      assert.deepEqual([again.status, again.related.map(({ id }) => id)], ["related", ["mem-3"]]);
      const back = await memory.remember(third, FEBRUARY, { replaces: ["mem-3"] });
      assert.match(back.note, /Meal plans may have salmon in them again\. Say so in the reply\./);
      assert.deepEqual(await memory.list(FEBRUARY), [third, "golf/cue-word: commit"].toSorted());
      assert.deepEqual(memory.avoided("2027-02-15"), []);
      assert.equal((await memory.all(FEBRUARY)).length, 4);
    });
  }

  memoryTest("is noticed across categories and languages, and for foods by what they are", async (memory) => {
    for (const [earlier, now, avoid = "none"] of [
      ["schedule/gym-days: Monday and Thursday", "health/träning: tränar på tisdagar numera"],
      ["work/meetings: prefers meetings before noon", "schedule/palaverit: palaverit vasta iltapäivällä"],
      ["tone/telegram: keep replies short", "general/messages: longer answers please"],
      ["sleep/sanggaende: i säng 22.30", "sleep/nukkumaan: nukkumaan klo 23"],
      ["food/friday: tacos with beef", "food/diet: vegetarian now", ["meat"]],
      ["food/snack: räkor på fredagar", "food/diet: no shellfish", ["shellfish"]],
      ["food/friday: shrimp tacos", "food/skaldjur: inga skaldjur längre", ["shellfish"]],
      ["food/toast: cheese toast after training", "food/diet: no milk products", ["dairy"]],
      ["golf/bunkers: bunkers on Sundays", "golf/bunkerträning: ingen bunkerträning i vinter"],
      ["general/coffee: two cups in the morning", "health/kahvi: ei kahvia enää"],
    ]) {
      const { entry } = await memory.remember(earlier, OCTOBER, { replaces: "none" });
      const { status, related } = await memory.remember(now, DECEMBER, { avoid });
      assert.deepEqual([status, related?.[0].id], ["related", entry.id], now);
    }
  });

  memoryTest("is noticed when two only rule out the same foods, and by what took the place of the same name", async (memory) => {
    await memory.remember("food/principles: vegetarian since 2019", OCTOBER, { avoid: ["meat", "fish"] });
    const vegan = await memory.remember("food/ways: only plants", DECEMBER, { avoid: ["meat", "fish", "dairy", "eggs"] });
    assert.deepEqual(vegan.related.map(({ id }) => id), ["mem-1"]);

    // "Tacos" was replaced by something that shares no word with it, and now comes back.
    await memory.remember("schedule/friday: board games", OCTOBER);
    await memory.remember("schedule/after-work: straight home", DECEMBER, { replaces: ["mem-2"] });
    assert.deepEqual((await memory.remember("schedule/friday: board games", JANUARY)).related.map(({ id }) => id), ["mem-3"]);
  });

  memoryTest("isn't seen in a weekday, or in a word two categories only happen to share", async (memory) => {
    await memory.remember("schedule/sauna: sauna on Friday", OCTOBER);
    assert.equal((await memory.remember("schedule/library: library on Friday")).remembered, true);
    await memory.remember("general/gifts: books about jazz", OCTOBER);
    assert.equal((await memory.remember("work/focus: jazz while writing")).remembered, true);
  });

  memoryTest("about something else is saved at once, with what else its category has", async (memory) => {
    await memory.remember("food/breakfast: likes Greek yogurt", OCTOBER);
    await memory.remember("golf/tee-time: prefers morning tee times", OCTOBER);
    const saved = await memory.remember("food/spice: likes spicy food");
    assert.equal(saved.remembered, true);
    assert.deepEqual(saved.others, [{ id: "mem-1", name: "food/breakfast", value: "likes Greek yogurt", saved: "2026-10-01" }]);
    assert.match(saved.note, /"others" is what else is saved in this category\. If one of them no longer holds after this, run this again with its id in "replaces"\./);
    // Which is what the assistant does when it sees more in them than words can tell.
    const again = await memory.remember("food/spice: likes spicy food", DECEMBER, { replaces: ["mem-1"] });
    assert.deepEqual([again.entry.id, await memory.list()], ["mem-3", ["food/spice: likes spicy food", "golf/tee-time: prefers morning tee times"]]);
  });

  memoryTest("that isn't one leaves both, and readers can tell which is newer", async (memory) => {
    await memory.remember("work/meetings: prefers meetings before noon", OCTOBER);
    await memory.remember("work/meeting-room: books the small room for meetings", DECEMBER, { replaces: "none" });
    const { telegramPrompt } = await runRoutineCli(["morning-brief"], { schedules: config("schedules"), food: config("food-planning"), memoryPath: memory.path, now: DECEMBER });
    assert.match(telegramPrompt, /- work\/meeting-room \(saved 2026-12-23\): .*\n- work\/meetings \(saved 2026-10-01\): .*\n- Where two of these disagree, one with a last day counts while it holds, and otherwise the one saved last\.\n/);
    // A list says it too, for a chat and for the weekly plan; one alone needs no such note.
    assert.match((await memory.cli(["list"])).note, /^Each counts from its "from" to its "until", and one with "pausedUntil" not before that day has passed\. What the user says now comes before all of them\. Where two of these disagree, /);
    await memory.forget("mem-1");
    assert.deepEqual(Object.keys(await memory.cli(["list"])), ["entries"]);
  });

  memoryTest("under the same name says what that name said before", async (memory) => {
    await memory.remember("golf/practice: short game", OCTOBER);
    const saved = await memory.remember("golf/practice: putting");
    assert.deepEqual(saved.previous, { value: "short game", updatedAt: OCTOBER });
    assert.match(saved.note, /What this name said before is in "previous"\. If that was about something else, save it again under a name of its own\./);
    assert.equal((await memory.remember("golf/practice: putting")).previous, undefined);
  });
});

describe("what meal plans leave out", () => {
  memoryTest("doesn't come back when the newer memory rules out more, and does when it rules out less", async (memory) => {
    await memory.remember("food/salmon: no salmon", OCTOBER, { avoid: ["salmon"] });
    const wider = await memory.remember("food/dislikes: no fish at all", DECEMBER, { avoid: ["fish"], replaces: ["mem-1"] });
    assert.doesNotMatch(wider.note, /in them again/);
    const narrower = await memory.remember("food/dislikes: no shellfish", JANUARY, { avoid: ["shellfish"], replaces: "none" });
    assert.match(narrower.note, /Meal plans may have fish in them again/);
  });
});

describe("an exception", () => {
  const USUAL = "food/dinner: salmon twice a week";
  const VEGAN = ["food/january: vegan", DECEMBER, { until: "2027-01-31", avoid: ["meat", "fish", "dairy", "eggs"] }];

  memoryTest("holds until its last day, and what it was one to counts again by itself", async (memory) => {
    await memory.remember(USUAL, OCTOBER);
    const [text, now, more] = VEGAN;
    assert.equal((await memory.remember(text, now, more)).status, "related");
    const saved = await memory.remember(text, now, { ...more, replaces: ["mem-1"] });
    assert.match(saved.note, /holds until Sun 31 Jan 2027, .* Until then it takes the place of food\/dinner, which counts again afterwards\./);

    const before = memory.stored();
    assert.deepEqual(await memory.list(JANUARY), [`${USUAL} | paused until 2027-01-31`, "food/january: vegan | until 2027-01-31"]);
    assert.deepEqual(await memory.routine(JANUARY), ["food/dinner (saved 2026-10-01, paused until 2027-01-31): salmon twice a week", "food/january (until 2027-01-31): vegan"]);
    assert.ok(memory.avoided("2027-01-31").includes("fish"));
    assert.deepEqual(await memory.list(FEBRUARY), [USUAL]);
    assert.deepEqual(await memory.routine(FEBRUARY), ["food/dinner (saved 2026-10-01): salmon twice a week"]);
    assert.deepEqual(memory.avoided("2027-02-01"), []);
    assert.equal(memory.stored(), before, "nothing has to be written for that");
  });

  for (const [how, end] of [
    ["forgotten", (memory) => memory.forget("mem-2", JANUARY)],
    ["replaced by something that lasts", (memory) => memory.remember("food/eating: eats everything again", JANUARY, { replaces: ["mem-2"] })],
  ]) {
    memoryTest(`that is ${how} before its last day is over at once`, async (memory) => {
      await memory.remember(USUAL, OCTOBER);
      await memory.remember(...VEGAN.slice(0, 2), { ...VEGAN[2], replaces: ["mem-1"] });
      const result = await end(memory);
      assert.ok((await memory.list(JANUARY)).includes(USUAL), "the usual counts again");
      assert.deepEqual(memory.avoided("2027-01-20"), []);
      if (result.forgotten) {
        assert.deepEqual(result.countsAgain.map(({ id, value }) => [id, value]), [["mem-1", "salmon twice a week"]]);
        assert.match(result.note, /counts again\. Say so in the reply, and forget it too if they meant that\./);
      }
    });
  }

  memoryTest("that was replaced leaves the usual alone when it is forgotten later", async (memory) => {
    await memory.remember(USUAL, OCTOBER);
    await memory.remember(...VEGAN.slice(0, 2), { ...VEGAN[2], replaces: ["mem-1"] });
    await memory.remember("food/eating: eats everything again", JANUARY, { replaces: ["mem-2"] });
    assert.equal((await memory.forget("mem-2", JANUARY)).countsAgain, undefined);
    assert.deepEqual(await memory.list(JANUARY), [USUAL, "food/eating: eats everything again"]);
  });

  memoryTest("never pauses a routine that has its name", async (memory) => {
    savePlaybook(memory.path, { name: "Pre-round routine", domain: "golf", trigger: "Before the round", steps: ["Target", "Breathe out"], cue: "commit" }, { replyText: "Save this as my pre-round routine", now: OCTOBER, idGenerator: () => "routine" });
    await memory.remember("golf/pre-round-routine: only ten minutes to warm up", DECEMBER, { until: "2026-12-31", replaces: "none" });
    assert.deepEqual(memoriesOn(memory.path, "2026-12-24").map(({ id }) => id).toSorted(), ["mem-1", "routine"]);
  });

  memoryTest("that the user decides to keep takes the usual's place for good", async (memory) => {
    await memory.remember(USUAL, OCTOBER);
    await memory.remember(...VEGAN.slice(0, 2), { ...VEGAN[2], replaces: ["mem-1"] });
    await memory.remember("food/january: vegan", JANUARY, { avoid: ["meat", "fish", "dairy", "eggs"], replaces: "none" });
    assert.deepEqual(await memory.list("2027-06-01T10:00:00.000Z"), ["food/january: vegan"]);
  });

  memoryTest("doesn't stand in the way of what the user says after it", async (memory) => {
    await memory.remember(USUAL, OCTOBER);
    await memory.remember(...VEGAN.slice(0, 2), { ...VEGAN[2], replaces: ["mem-1"] });
    // January: "salmon tonight and every week again". The exception is about this, so the assistant has to say what becomes of it.
    const text = "food/dinner: salmon every week";
    assert.deepEqual((await memory.remember(text, JANUARY)).related.map(({ id }) => id), ["mem-2"]);
    const kept = await memory.remember(text, JANUARY, { replaces: "none" });
    assert.match(kept.note, /^It doesn't count until Sun 31 Jan 2027 has passed: food\/january takes its place until then\..*"replaces"/);
    await memory.remember(text, JANUARY, { replaces: ["mem-2"] });
    assert.deepEqual(await memory.list(JANUARY), [text]);
    assert.deepEqual(memory.entries().map(({ id, replaces }) => [id, replaces]), [["mem-1", ["mem-2"]], ["mem-2", undefined]]);
  });

  memoryTest("to something that rules out a food holds on its own days only, and a plan's week goes by all of its days", async (memory) => {
    await memory.remember("food/pork: no pork", OCTOBER, { avoid: ["pork"] });
    const saved = await memory.remember("food/christmas: ham at my parents'", DECEMBER, { until: "2026-12-26", replaces: ["mem-1"] });
    assert.match(saved.note, /Until Sat 26 Dec 2026 meal plans may have pork in them again/);
    assert.deepEqual(["2026-12-26", "2026-12-27"].map(memory.avoided), [[], ["pork"]]);
  });
});

describe("a change that starts later", () => {
  for (const [language, now, later] of [
    ["English", "work/office: in the office on Tuesdays and Thursdays", "work/office: in the office every day from 1 February"],
    ["Swedish", "work/kontoret: på kontoret tisdagar och torsdagar", "work/kontoret: på kontoret varje dag från och med 1 februari"],
    ["Finnish", "work/toimisto: toimistolla tiistaisin ja torstaisin", "work/toimisto: toimistolla joka päivä 1.2. alkaen"],
  ]) {
    memoryTest(`changes nothing before its first day, and needs no reminder on it (${language})`, async (memory) => {
      await memory.remember(now, OCTOBER);
      const asked = await memory.remember(later, DECEMBER, { from: undefined, until: undefined });
      assert.deepEqual([asked.remembered, asked.status], [false, "unstarted"]);
      assert.match(asked.guidance, /^Nothing is stored yet\. This sounds as if it starts later: .*"from".*YYYY-MM-DD \(today is Wed 23 Dec 2026, 2026-12-23\).*"from": "none" if it holds already/);

      const saved = await memory.remember(later, DECEMBER, { from: "2027-02-01" });
      assert.match(saved.note, new RegExp(`^It counts from Mon 1 Feb 2027, and nothing uses it before that\\. Say so in the reply\\. What is saved as ${now.split(":")[0]} now counts until then\\.$`));
      const before = memory.stored();
      assert.deepEqual(await memory.list("2027-01-31T10:00:00.000Z"), [`${now} | until 2027-01-31`, `${later} | from 2027-02-01`]);
      assert.deepEqual(memoriesOn(memory.path, "2027-01-31").map(short), [`${now} | until 2027-01-31`]);
      assert.deepEqual(await memory.list("2027-01-31T23:30:00.000Z"), [later], "in the user's time zone");
      assert.deepEqual(await memory.all(FEBRUARY), [later, `${now} | replaced by ${now.split(":")[0]}`]);
      assert.equal(memory.stored(), before);
    });
  }

  memoryTest("is asked for its first day, and for its last one only when it names an end", async (memory) => {
    const ask = async (text) => (await memory.remember(text, DECEMBER, { from: undefined, until: undefined })).guidance;
    for (const text of ["work/hours: shorter days from 1 February", "work/hours: kortare dagar från och med den 1 februari", "work/hours: lyhyemmät päivät 1.2. alkaen"]) {
      assert.doesNotMatch(await ask(text), /"until"/, text);
      assert.match(await ask(text), /"from"/, text);
    }
    const both = await ask("work/hours: shorter days from 1 February until the end of March");
    assert.match(both, /"until": its last day.*"from", its first day/);
    assert.equal(both.match(/today is/g).length, 1);
  });

  memoryTest("takes the place of what another name says from that day", async (memory) => {
    await memory.remember("schedule/gym: gym on Mondays and Wednesdays", OCTOBER);
    const saved = await memory.remember("health/training: strength training only on Fridays", DECEMBER, { from: "2027-01-10", replaces: ["mem-1"] });
    assert.match(saved.note, /It takes the place of schedule\/gym from that day on, which nothing uses then/);
    assert.deepEqual(await memory.routine(DECEMBER), ["health/training (from 2027-01-10, saved 2026-12-23): strength training only on Fridays", "schedule/gym (until 2027-01-09): gym on Mondays and Wednesdays"]);
    assert.deepEqual(await memory.list(JANUARY), ["health/training: strength training only on Fridays"]);
  });

  memoryTest("is corrected in place, and another time of the same kind stands beside it", async (memory) => {
    await memory.remember("schedule/away: in Umeå", DECEMBER, { from: "2027-03-01", until: "2027-03-05" });
    await memory.remember("schedule/away: in Umeå", DECEMBER, { from: "2027-03-02", until: "2027-03-06" });
    await memory.remember("schedule/away: in Oslo", DECEMBER, { from: "2027-05-10", until: "2027-05-12", replaces: "none" });
    const { note } = await memory.remember("schedule/away: in Turku", DECEMBER, { until: "2026-12-27", replaces: "none" });
    assert.match(note, /schedule\/away also has an entry that begins on Tue 2 Mar 2027 \(id mem-1\) and counts from then on/);
    assert.deepEqual(await memory.list(), ["schedule/away: in Turku | until 2026-12-27", "schedule/away: in Umeå | from 2027-03-02 | until 2027-03-06", "schedule/away: in Oslo | from 2027-05-10 | until 2027-05-12"]);
    const on = (day) => memoriesOn(memory.path, day).map(({ value }) => value);
    assert.deepEqual(["2026-12-27", "2027-03-01", "2027-03-06", "2027-05-10"].map(on), [["in Turku"], [], ["in Umeå"], ["in Oslo"]]);
  });

  memoryTest("reaches the weekly plan in the week it holds", async (memory) => {
    await memory.remember("golf/normal-week: 18 holes Wednesday", OCTOBER);
    await memory.remember("golf/normal-week: 18 holes Tuesday and Saturday", DECEMBER, { from: "2027-04-05" });
    await memory.remember("food/recipe-language: Swedish", OCTOBER);
    await memory.remember("food/recipe-language: Finnish", DECEMBER, { from: "2027-01-04" });
    assert.deepEqual(["2027-03-29", "2027-04-05"].map((day) => readSavedGolfRoutines(memory.path, { day }).normalWeek), ["18 holes Wednesday", "18 holes Tuesday and Saturday"]);
    assert.deepEqual(["2026-12-28", "2027-01-04"].map((day) => savedRecipeLanguage(memory.path, { day })), ["sv", "fi"]);
  });

  memoryTest("has a first day that can be, and one that has come is no first day any more", async (memory) => {
    for (const from of ["1.2.2027", "February", "2027-02-30"]) await assert.rejects(memory.remember("work/shift: early", DECEMBER, { from }), /from is the first day this holds, as YYYY-MM-DD, or "none"/);
    await assert.rejects(memory.remember("work/shift: early", DECEMBER, { from: "2027-02-01", until: "2027-01-31" }), /can't begin on 2027-02-01 and be over after 2027-01-31/);
    await memory.remember("work/shift: late", OCTOBER);
    assert.equal("from" in (await memory.remember("work/shift: early", DECEMBER, { from: "2026-12-23" })).entry, false);
    assert.deepEqual(memory.entries().map(({ value, from }) => [value, from]), [["early", undefined]], "it changes what holds now");
  });

  it("is told from what holds already, in English, Swedish and Finnish", () => {
    const later = [
      "gym on Tuesdays from 1 March", "starting in January no coffee", "new job starts 2027-02-01", "as of next week meetings only in the morning", "after Christmas gym three times a week", "switches to the early shift in February", "from tomorrow vegetarian",
      "gym på tisdagar från och med 1 mars", "fr.o.m. mars på kontoret", "börjar nytt jobb den 1 februari", "med start i januari inget kaffe", "från nästa vecka möten bara på förmiddagen", "från i morgon vegetariskt",
      "sali tiistaisin 1.3. alkaen", "maaliskuusta alkaen toimistolla", "ensi viikosta lähtien palaverit vain aamuisin", "uusi työ alkaa 1.2.", "joulun jälkeen sali kolmesti viikossa",
    ];
    const already = [
      "works from 9 to 17", "gym from Monday to Friday", "starts the day with coffee", "no meetings after lunch", "changes the sheets on Sundays", "moved here in March 2022", "birthday is 12 March",
      "jobbar från 9 till 17", "gym från måndag till fredag", "börjar dagen med kaffe", "inga möten efter lunch", "byter lakan på söndagar",
      "töissä yhdeksästä viiteen", "sali maanantaista perjantaihin", "aloittaa päivän kahvilla", "ei palavereita lounaan jälkeen", "syntymäpäivä 12.3.",
    ];
    assert.deepEqual(later.filter((text) => !readsAsLater(text)), []);
    assert.deepEqual(already.filter((text) => readsAsLater(text)), []);
  });
});

describe("a sensitive memory and an ordinary one", () => {
  const YOGURT = "food/breakfast: likes Greek yogurt";
  const LACTOSE = ["health/synthetic: synthetic lactose note 7319", DECEMBER, { sensitivity: "sensitive", avoid: ["lactose"] }];

  memoryTest("the yes covers what it takes the place of, as that was when it was shown", async (memory) => {
    await memory.remember(YOGURT, OCTOBER);
    const [text, now, more] = LACTOSE;
    const shown = await memory.remember(text, now, { ...more, replaces: ["mem-1"] });
    assert.equal(shown.status, "approval_required");
    assert.match(shown.text, /\nIt takes the place of food\/breakfast: likes Greek yogurt\n/);
    assert.match(shown.guidance, /the same category, key, value, sensitivity, from, until, avoid and replaces, their exact reply/);
    const yes = { replyText: "ok", proposal: shown.proposal };
    assert.equal((await memory.remember(text, now, { ...more, ...yes, replaces: "none" })).status, "approval_required", "not a yes to leaving it");

    // Before the user answers, they change their breakfast in another chat. The yes was to losing the yogurt.
    await memory.remember("food/breakfast: oat porridge", DECEMBER, { replaces: "none" });
    const late = await memory.remember(text, now, { ...more, ...yes, replaces: ["mem-1"] });
    assert.deepEqual([late.status, late.text.includes("food/breakfast: oat porridge")], ["approval_required", true]);
    assert.match(late.guidance, /yes to something else/);

    await memory.remember(text, now, { ...more, replaces: ["mem-1"], replyText: "ok", proposal: late.proposal });
    assert.deepEqual(await memory.routine(DECEMBER), []);
    const { entries, sensitiveHidden } = await memory.cli(["list"]);
    assert.deepEqual([entries, sensitiveHidden.byCategory], [[], { health: 1 }]);
    // Nothing tells what replaced it, not even the full list.
    assert.ok((await memory.all()).includes("food/breakfast: oat porridge | over"));
  });

  memoryTest("a yes to a sensitive one never stores it as an ordinary one", async (memory) => {
    // Nothing in these words gives it away: only the assistant's judgement made it sensitive.
    const text = "schedule/thursdays: leaves at three";
    const shown = await memory.remember(text, DECEMBER, { sensitivity: "sensitive" });
    assert.match(shown.text, /^Remember this as a sensitive memory\?\n(?:.*\n)*Lists and routines leave it out\.$/);
    for (const sensitivity of ["low", undefined]) {
      const saved = await memory.remember(text, DECEMBER, { sensitivity, replyText: "ok", proposal: shown.proposal });
      assert.equal(saved.entry.sensitivity, "sensitive");
      assert.deepEqual(await memory.list(), []);
      memory.write([]);
      shown.proposal = (await memory.remember(text, DECEMBER, { sensitivity: "sensitive" })).proposal;
    }
  });

  memoryTest("the yes covers the days it holds", async (memory) => {
    const text = "health/leave: synthetic leave note 7319";
    const days = { sensitivity: "sensitive", from: "2027-02-01", until: "2027-03-31" };
    const shown = await memory.remember(text, DECEMBER, days);
    assert.match(shown.text, /\nhealth\/leave: synthetic leave note 7319 \(from Mon 1 Feb 2027 until Wed 31 Mar 2027\)\n/);
    assert.match(shown.guidance, /the same category, key, value, sensitivity, from, until and avoid, their exact reply/);
    const yes = { replyText: "ok", proposal: shown.proposal };
    for (const other of [{ from: "2027-01-01" }, { from: "none" }, { until: "2027-04-30" }]) {
      assert.equal((await memory.remember(text, DECEMBER, { ...days, ...other, ...yes })).status, "approval_required");
    }
    assert.equal((await memory.remember(text, DECEMBER, { ...days, ...yes })).remembered, true);
  });

  memoryTest("what counts again is named, and a sensitive one says no more than its name", async (memory) => {
    await memory.approve("health/knee: synthetic knee note 7319", OCTOBER, { replaces: "none" });
    await memory.approve("health/recovery: synthetic note 4821", DECEMBER, { replaces: ["mem-1"] });
    const { countsAgain } = await memory.forget("mem-2", JANUARY);
    assert.deepEqual(countsAgain.map(({ id, key }) => [id, key]), [["mem-1", "knee"]]);
    assert.doesNotMatch(JSON.stringify(countsAgain), /7319/);
  });

  memoryTest("a pause by a sensitive one doesn't say by what", async (memory) => {
    await memory.remember(YOGURT, OCTOBER);
    await memory.approve(LACTOSE[0], DECEMBER, { ...LACTOSE[2], until: "2027-01-31", replaces: ["mem-1"] });
    const listed = JSON.stringify([await memory.cli(["list"]), await memory.routine(JANUARY)]);
    assert.match(listed, /pausedUntil/);
    assert.doesNotMatch(listed, /synthetic|7319|lactose/);
    const forgotten = await memory.forget("mem-2", JANUARY);
    assert.deepEqual(forgotten.countsAgain.map(({ value }) => value), ["likes Greek yogurt"]);
    assert.doesNotMatch(JSON.stringify(forgotten), /7319|lactose/);
  });

  memoryTest("an ordinary one never takes the place of what is protected, nor of a routine, and is never shown them", async (memory) => {
    await memory.approve("food/allergy: synthetic peanut note 7319", OCTOBER, { avoid: ["peanuts"], replaces: "none" });
    savePlaybook(memory.path, { name: "Peanut butter routine", domain: "work", trigger: "Before lunch", steps: ["Eat a peanut butter sandwich"] }, { replyText: "Save it as my peanut butter routine", now: OCTOBER, idGenerator: () => "routine" });
    const before = memory.stored();
    const peanuts = "food/snacks: likes peanut butter";
    const saved = await memory.remember(peanuts);
    assert.equal(saved.remembered, true);
    assert.doesNotMatch(JSON.stringify(saved), /7319|Before lunch/);
    await memory.forget(saved.entry.id);
    for (const [id, problem] of [["mem-1", /food\/allergy is a sensitive memory, and an ordinary one can't take its place/], ["routine", /work\/peanut-butter-routine is a saved routine, and a memory can't take its place/], ["mem-77", /No memory has the id "mem-77"/]]) {
      await assert.rejects(memory.remember(peanuts, DECEMBER, { replaces: [id] }), problem);
    }
    assert.deepEqual(JSON.parse(memory.stored()), JSON.parse(before));
    assert.deepEqual(memory.avoided("2026-12-28"), [], "and no plan says which food it is");
    assert.deepEqual(foodLimits(memoriesOn(memory.path, "2026-12-28")).unfitAmong([{ id: "satay", name: "Satay", ingredients: [{ name: "jordnötssmör" }] }]), ["satay"]);
  });

  memoryTest("a name they share from an older version ends neither", async (memory) => {
    memory.write([
      { category: "food", key: "Nut_allergy", value: "synthetic nut note 7319", sensitivity: "sensitive", avoid: ["nuts"] },
      { category: "food", key: "nut-allergy", value: "carries wipes", updatedAt: DECEMBER, avoid: [] },
    ]);
    assert.deepEqual(foodLimits(memoriesOn(memory.path, "2026-12-28")).unfitAmong([{ id: "pesto", name: "Pesto", ingredients: [{ name: "cashewnötter" }] }]), ["pesto"]);
    assert.deepEqual(await memory.list(), ["food/nut-allergy: carries wipes"]);
  });

  memoryTest("a change to a sensitive one can take the place of another, which the user is shown", async (memory) => {
    await memory.approve("health/knee: synthetic knee note 7319", OCTOBER, { replaces: "none" });
    const text = "health/recovery: synthetic, runs without trouble again";
    const shown = await memory.remember(text, DECEMBER, { sensitivity: "sensitive", replaces: ["mem-1"] });
    assert.match(shown.text, /\nIt takes the place of health\/knee: synthetic knee note 7319\n/);
    await memory.remember(text, DECEMBER, { sensitivity: "sensitive", replaces: ["mem-1"], replyText: "ok", proposal: shown.proposal });
    assert.deepEqual(await memory.all(), ["health/knee: synthetic knee note 7319 | over", text]);
  });
});

describe("forgetting", () => {
  memoryTest("the newest word brings back the one before it, not the ones before that", async (memory) => {
    await memory.remember("food/fish: likes fish", OCTOBER);
    await memory.remember("food/dislikes: no fish", DECEMBER, { replaces: ["mem-1"], avoid: ["fish"] });
    await memory.remember("food/fridays: fish on Fridays only", JANUARY, { replaces: ["mem-2"] });
    assert.deepEqual(await memory.list(JANUARY), ["food/fridays: fish on Fridays only"]);
    const { countsAgain } = await memory.forget("mem-3", JANUARY);
    assert.deepEqual(countsAgain.map(({ id }) => id), ["mem-2"]);
    assert.deepEqual(await memory.list(JANUARY), ["food/dislikes: no fish"]);
  });

  memoryTest("something that was replaced already changes nothing that counts", async (memory) => {
    await memory.remember("food/fish: likes fish", OCTOBER);
    await memory.remember("food/dislikes: no fish", DECEMBER, { replaces: ["mem-1"], avoid: ["fish"] });
    await memory.remember("food/fridays: fish on Fridays only", JANUARY, { replaces: ["mem-2"] });
    assert.equal((await memory.forget("mem-2", JANUARY)).countsAgain, undefined);
    assert.deepEqual(await memory.list(JANUARY), ["food/fridays: fish on Fridays only"]);
    await memory.forget("mem-1", JANUARY);
    assert.doesNotMatch(memory.stored(), /mem-1|mem-2|replaces/, "and leaves no trace of it");
  });
});

describe("one thing that an older version saved twice", () => {
  memoryTest("is what was saved last, and the other one is what held before", async (memory) => {
    memory.write([
      { category: "schedule", key: "gym_days", value: "Mondays" },
      { category: "schedule", key: "gym-days", value: "Tuesdays", updatedAt: DECEMBER },
    ]);
    assert.deepEqual(await memory.routine(DECEMBER), ["schedule/gym-days (saved 2026-12-23): Tuesdays"]);
    assert.deepEqual(await memory.all(), ["schedule/gym-days: Tuesdays", "schedule/gym-days: Mondays | replaced by schedule/gym-days"]);
    const { countsAgain } = await memory.forget("old-2");
    assert.deepEqual(countsAgain.map(({ value }) => value), ["Mondays"], "which the user hears when they forget the newer one");
  });

  memoryTest("isn't two whose names have no letters", async (memory) => {
    memory.write([{ category: "general", key: "!!!", value: "likes jazz" }, { category: "general", key: "???", value: "books are a good gift", updatedAt: DECEMBER }]);
    assert.deepEqual((await memory.list()).length, 2);
  });
});
