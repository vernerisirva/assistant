/** Memories that hold only for a while: until when they are used, and what is left of them afterwards. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { readSavedGolfRoutines } from "../scripts/lib/golf-week.mjs";
import { readsAsTemporary } from "../scripts/lib/memory-time.mjs";
import { formatPlaybookList, listCoachingSettings, listPlaybooks, savePlaybook } from "../scripts/lib/playbooks.mjs";
import { runMemoryCli } from "../scripts/memory.mjs";
import { runRoutineCli } from "../scripts/routine.mjs";

/** A Wednesday. */
const NOW = "2026-12-23T10:00:00.000Z";
const config = (name) => JSON.parse(readFileSync(new URL(`../config/${name}.json`, import.meta.url), "utf8"));

/** A store of its own for one test; the ids count up from mem-1. */
function memoryTest(name, run) {
  it(name, async () => {
    const dir = mkdtempSync(join(tmpdir(), "assistant-memory-until-"));
    const path = join(dir, "preferences.json");
    let id = 0;
    const cli = (argv, input, now = NOW) =>
      runMemoryCli(argv, { memoryPath: path, now, idGenerator: () => `mem-${(id += 1)}`, stdin: Readable.from([JSON.stringify(input ?? {})]) });
    const memory = {
      path,
      remember: (entry, now) => cli(["remember", "--json-stdin"], { sensitivity: "low", avoid: "none", ...entry }, now),
      async approve(entry, now) {
        const shown = await memory.remember({ sensitivity: "sensitive", ...entry }, now);
        assert.equal(shown.status, "approval_required", JSON.stringify(shown));
        return memory.remember({ sensitivity: "sensitive", ...entry, replyText: "ok", proposal: shown.proposal }, now);
      },
      cli,
      list: async (now) => (await cli(["list"], undefined, now)).entries.map(short),
      all: async (now) => (await cli(["list", "--all"], undefined, now)).entries.map(short),
      /** The memory lines a routine puts in its prompt. */
      async routine(now) {
        const { telegramPrompt } = await runRoutineCli(["morning-brief"], { schedules: config("schedules"), food: config("food-planning"), memoryPath: path, now });
        return telegramPrompt.split("\n").filter((line) => /^- (?:food|health|schedule|golf|work|general)\//.test(line)).map((line) => line.slice(2));
      },
      stored: () => readFileSync(path, "utf8"),
      write: (entries) => writeFileSync(path, JSON.stringify({ version: 1, entries })),
    };
    try {
      await run(memory);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
const short = ({ key, value, until, over }) => [key, value, ...(until ? [until] : []), ...(over ? ["over"] : [])];

describe("a memory with a last day", () => {
  for (const [language, value] of [
    ["English", "no dairy until Tuesday 5 January"],
    ["Swedish", "inga mjölkprodukter till och med tisdag den 5 januari"],
    ["Finnish", "ei maitotuotteita tiistaihin 5. tammikuuta asti"],
  ]) {
    memoryTest(`is used through that day in the user's time zone, and only memory management shows it later (${language})`, async (memory) => {
      const saved = await memory.remember({ category: "food", key: "dairy", value, until: "2027-01-05" });
      assert.deepEqual([saved.remembered, saved.entry.until], [true, "2027-01-05"]);
      assert.match(saved.note, /holds until Tue 5 Jan 2027, .*Say so in the reply/);

      const lastMinute = "2027-01-05T22:59:00.000Z"; // 23:59 in Stockholm
      assert.deepEqual(await memory.list(lastMinute), [["dairy", value, "2027-01-05"]]);
      assert.deepEqual(await memory.routine(lastMinute), [`food/dairy (until 2027-01-05): ${value}`]);

      const nextDay = "2027-01-05T23:01:00.000Z";
      const before = memory.stored();
      assert.deepEqual(await memory.list(nextDay), []);
      assert.deepEqual(await memory.routine(nextDay), []);
      assert.deepEqual(await memory.all(nextDay), [["dairy", value, "2027-01-05", "over"]]);
      assert.equal(memory.stored(), before);

      const { forgotten } = await memory.cli(["forget", "--id", "mem-1"], undefined, nextDay);
      assert.equal(forgotten, true);
      assert.deepEqual(await memory.all(nextDay), []);
    });
  }

  memoryTest("stands beside the lasting one with its name, which counts again afterwards", async (memory) => {
    const usual = ["breakfast", "oat porridge"];
    const thisWeek = ["breakfast", "only fruit and tea", "2026-12-27"];
    await memory.remember({ category: "food", key: usual[0], value: usual[1] });
    const saved = await memory.remember({ category: "food", key: thisWeek[0], value: thisWeek[1], until: thisWeek[2] });
    assert.match(saved.note, /food\/breakfast before stays, and counts again afterwards/);

    // The one that counts now comes first: some readers take the first with a name.
    assert.deepEqual(await memory.list(), [thisWeek, usual]);
    assert.deepEqual(await memory.list("2026-12-28T08:00:00.000Z"), [usual]);

    // Each is changed by a write of its own kind.
    await memory.remember({ category: "food", key: "breakfast", value: "only berries", until: "2026-12-26" });
    const lasting = await memory.remember({ category: "food", key: "breakfast", value: "rye bread with egg", until: "none" });
    assert.match(lasting.note, /food\/breakfast also has an entry that holds until Sat 26 Dec 2026 \(id mem-2\).*Forget it if this takes its place now/);
    assert.deepEqual(await memory.list(), [["breakfast", "only berries", "2026-12-26"], ["breakfast", "rye bread with egg"]]);
  });

  memoryTest("lasts from now on when the user says so, and never because nobody said until when", async (memory) => {
    await memory.remember({ category: "food", key: "dinner", value: "vegetarian while my sister visits", until: "2026-12-30" });
    const before = memory.stored();
    const undated = await memory.remember({ category: "food", key: "dinner", value: "vegetarian" });
    assert.deepEqual([undated.remembered, undated.status], [false, "undated"]);
    assert.match(undated.guidance, /^Nothing is stored yet\. What is saved under this name holds until 2026-12-30\./);
    assert.equal(memory.stored(), before);

    await memory.remember({ category: "food", key: "dinner", value: "vegetarian", until: "none" });
    await memory.remember({ category: "general", key: "flat", value: "the flat is ready 2027-02-01", until: "none" });
    assert.deepEqual(await memory.list("2027-06-01T08:00:00.000Z"), [["dinner", "vegetarian"], ["flat", "the flat is ready 2027-02-01"]]);
  });

  memoryTest("is not changed any more once it is over", async (memory) => {
    await memory.remember({ category: "schedule", key: "away", value: "in Bergen", until: "2026-12-26" });
    // Its last day is still one of its days.
    await memory.remember({ category: "schedule", key: "away", value: "in Oslo", until: "2026-12-27" }, "2026-12-26T22:00:00.000Z");
    const january = "2027-01-04T08:00:00.000Z";
    await memory.remember({ category: "schedule", key: "away", value: "in Turku", until: "2027-01-08" }, january);
    await memory.remember({ category: "schedule", key: "away", value: "tells the neighbours before every trip" }, "2027-01-09T08:00:00.000Z");
    assert.deepEqual(await memory.all("2027-01-09T08:00:00.000Z"), [
      ["away", "tells the neighbours before every trip"],
      ["away", "in Turku", "2027-01-08", "over"],
      ["away", "in Oslo", "2026-12-27", "over"],
    ]);
  });

  memoryTest("has a real day that has not passed", async (memory) => {
    const entry = { category: "schedule", key: "away", value: "in Oslo" };
    for (const until of ["2026-12-22", "2025-12-30"]) await assert.rejects(memory.remember({ ...entry, until }), /has passed.*today, 2026-12-23/);
    for (const until of ["Sunday", "2027-02-30", "5.1.2027", "2027-1-5", 20270105]) await assert.rejects(memory.remember({ ...entry, until }), /YYYY-MM-DD, or "none"/);
    assert.deepEqual(await memory.all(), []);
    assert.equal((await memory.remember({ ...entry, until: "2026-12-23" })).remembered, true);
  });
});

describe("a memory that sounds temporary and comes without a last day", () => {
  for (const [language, value] of [["English", "no gym on Friday this week"], ["Swedish", "ingen gym på fredag den här veckan"], ["Finnish", "ei salia perjantaina tällä viikolla"]]) {
    memoryTest(`is not stored before the writer says until when, or that it lasts (${language})`, async (memory) => {
      const asked = await memory.remember({ category: "schedule", key: "gym", value });
      assert.deepEqual([asked.remembered, asked.status, asked.entry], [false, "undated", undefined]);
      assert.match(asked.guidance, /^Nothing is stored yet\. .*"until".*YYYY-MM-DD \(today is Wed 23 Dec 2026, 2026-12-23\).*"until": "none" if the user means it to last.*ask them\.$/);
      assert.deepEqual(await memory.all(), []);

      // How private it is and until when it holds are asked for together.
      const both = await memory.cli(["remember", "--json-stdin"], { category: "schedule", key: "gym", value });
      assert.equal(both.status, "unclassified");
      assert.match(both.guidance, /"until": "none".*"sensitivity": "sensitive"/);

      // One that lasts after all shows how old its words are.
      await memory.remember({ category: "schedule", key: "gym", value, until: "none" });
      assert.deepEqual(await memory.routine("2027-03-01T08:00:00.000Z"), [`schedule/gym (saved 2026-12-23): ${value}`]);
    });
  }

  it("is told from one that lasts, in English, Swedish and Finnish", () => {
    const temporary = [
      "no dairy until 5 January", "in Oslo 3-10 January", "eating light for two weeks", "vegetarian while my sister visits", "the pool is closed for the rest of the month",
      "for now I skip breakfast", "travelling next week", "dentist on 2027-01-14", "no alcohol in January", "party on New Year's Eve", "renew the card by the end of March",
      "inga mjölkprodukter till den 5 januari", "bortrest 3–10 januari", "vegetariskt i två veckor", "gymmet stängt t.o.m. måndag", "just nu hoppar jag över frukosten",
      "ledig januari ut", "så länge mamma är här lagar hon maten", "ingen träning resten av veckan", "nasta vecka jobbar jag hemma",
      "ei maitotuotteita 5. tammikuuta asti", "reissussa 3.–10.1.", "kasvisruokaa kahden viikon ajan", "sali kiinni loppuvuoden", "toistaiseksi ei aamupalaa",
      "äiti kokkaa niin kauan kuin on täällä", "ens viikko Lapissa", "talla viikolla vain kevyita iltoja", "tipaton tammikuu",
    ];
    const lasting = [
      "gym on Mondays and Thursdays", "sleeps until 8 on weekends", "works until 17", "my birthday is 12 March", "until further notice no pork", "paid on the 25th", "up to 4 portions per dish",
      "every year on 5 January we go skiing", "moved here in March 2022", "coffee before noon only",
      "gym på måndagar och torsdagar", "jobbar till 17", "fyller år den 12 mars", "tre pass i veckan", "tills vidare inget fläsk", "lön den 25:e", "flyttade hit i mars 2022", "aldrig möten före 9",
      "sali maanantaisin ja torstaisin", "töissä kello 17 asti", "syntymäpäivä 12.3.", "kolme treeniä viikossa", "palkka tulee 25. päivä", "ei palavereita ennen yhdeksää", "kesämökki Porvoossa",
    ];
    assert.deepEqual(temporary.filter((text) => !readsAsTemporary(text)), []);
    assert.deepEqual(lasting.filter((text) => readsAsTemporary(text)), []);
  });
});

describe("a sensitive memory with a last day", () => {
  const PILLS = { category: "health", key: "antibiotics", value: "one tablet in the morning and one in the evening" };

  memoryTest("needs a yes to that day too", async (memory) => {
    const shown = await memory.remember({ ...PILLS, sensitivity: "sensitive", until: "2026-12-30" });
    assert.match(shown.text, /health\/antibiotics: one tablet in the morning and one in the evening \(until Wed 30 Dec 2026\)/);
    assert.equal(shown.approvalPrompt.until, "2026-12-30");
    assert.match(shown.guidance, /the same category, key, value, sensitivity, until and avoid, their exact reply/);
    const answer = { ...PILLS, sensitivity: "sensitive", replyText: "ok", proposal: shown.proposal };
    for (const until of ["2027-12-30", "none"]) {
      const other = await memory.remember({ ...answer, until });
      assert.equal(other.status, "approval_required", until);
      assert.match(other.guidance, /yes to something else/);
    }
    assert.deepEqual(await memory.all(), []);
    assert.equal((await memory.remember({ ...answer, until: "2026-12-30" })).entry.sensitivity, "sensitive");

    // Changing only the day is a change like any other, and shows both.
    const longer = await memory.remember({ ...PILLS, until: "2027-01-02" });
    assert.equal(longer.status, "approval_required");
    assert.match(longer.text, /\(until Sat 2 Jan 2027\)\nNow: .* \(until Wed 30 Dec 2026\)/);

    // A yes to one change is none to it once the day it was shown with has been changed.
    const fewer = { ...PILLS, value: "one tablet in the morning", until: "2026-12-30" };
    const { proposal } = await memory.remember(fewer);
    await memory.remember({ ...PILLS, until: "2027-01-02", replyText: "ok", proposal: longer.proposal });
    assert.equal((await memory.remember({ ...fewer, replyText: "ok", proposal })).status, "approval_required");
    assert.deepEqual(await memory.all(), [["antibiotics", PILLS.value, "2027-01-02"]]);
  });

  memoryTest("stays protected and out of ordinary lists after it", async (memory) => {
    const evenings = { category: "general", key: "the-group", value: "meets at the usual place" };
    await memory.approve({ ...evenings, until: "2026-12-30" });
    const later = "2027-02-01T08:00:00.000Z";
    assert.deepEqual(await memory.cli(["list"], undefined, later), { entries: [] });
    assert.deepEqual(await memory.all(later), [["the-group", evenings.value, "2026-12-30", "over"]]);
    // Nothing but the entry that is over says that this is private, whoever calls the new one ordinary.
    assert.equal((await memory.remember({ ...evenings, value: "has a new place" }, later)).status, "approval_required");
  });
});

describe("what reads memory", () => {
  memoryTest("takes for a plan what holds in its week, not what ends before", async (memory) => {
    await memory.remember({ category: "golf", key: "cue-word", value: "smooth" });
    await memory.remember({ category: "golf", key: "cue-word", value: "commit", until: "2026-12-27" });
    const cueOn = (day) => readSavedGolfRoutines(memory.path, { day }).saved.cueWord;
    assert.deepEqual([cueOn("2026-12-21"), cueOn("2026-12-28")], ["commit", "smooth"]);
  });

  memoryTest("shows coaching settings with their last day", async (memory) => {
    await memory.remember({ category: "golf", key: "cue-word", value: "smooth" });
    await memory.remember({ category: "golf", key: "cue-word", value: "commit", until: "2099-12-31" });
    assert.match(formatPlaybookList([], listCoachingSettings(memory.path)), /golf\/cue-word: commit \(until 2099-12-31\); golf\/cue-word: smooth \(paused until 2099-12-31\)$/);
  });

  memoryTest("saves a routine beside a temporary note with its name", async (memory) => {
    const note = ["wind-down-routine", "phone stays on, waiting for a call", "2026-12-27"];
    await memory.remember({ category: "sleep", key: note[0], value: note[1], until: note[2] });
    assert.deepEqual(listPlaybooks(memory.path), []);
    const routine = { name: "Wind-down routine", domain: "sleep", trigger: "At ten in the evening", steps: ["Phone away", "Dim the lights"] };
    const saved = savePlaybook(memory.path, routine, { replyText: "Save this as my wind-down routine", now: NOW });
    assert.deepEqual([saved.status, saved.replaced], ["saved", false]);
    assert.deepEqual((await memory.list()).map(([key, , until]) => [key, until]), [["wind-down-routine", "2026-12-27"], ["wind-down-routine", undefined]]);
  });
});

describe("memories saved before they could have a last day", () => {
  const old = (key, value, createdAt, more = {}) => ({ id: `old-${key}`, category: "schedule", key, value, sensitivity: "low", source: "telegram", createdAt, updatedAt: createdAt, ...more });

  memoryTest("end after a date they were written ahead of, and nothing rewrites them", async (memory) => {
    memory.write([
      old("dentist", "Dentist next Wednesday, 2026-06-03, at nine", "2026-05-27T08:00:00.000Z"),
      old("trip", "Boat trip 2027-02-10 to 2027-02-14, tickets are booked", "2026-10-01T08:00:00.000Z"),
      old("round", "Shot 82 on 2026-05-31, best round so far", "2026-05-31T18:00:00.000Z"),
      old("job", "New job starts 2026-08-17", "2026-06-20T08:00:00.000Z"),
      old("gym", "No gym this week", "2026-10-05T08:00:00.000Z"),
      old("yoga", "Yoga on Mondays", "2026-10-05T08:00:00.000Z"),
      old("odd", "Nobody knows", "2026-10-05T08:00:00.000Z", { until: "soon" }),
    ]);
    const before = memory.stored();
    assert.deepEqual(await memory.routine(NOW), [
      "schedule/gym (saved 2026-10-05): No gym this week",
      "schedule/job (saved 2026-06-20): New job starts 2026-08-17",
      "schedule/odd (saved 2026-10-05): Nobody knows",
      "schedule/round (saved 2026-05-31): Shot 82 on 2026-05-31, best round so far",
      "schedule/trip (until 2027-02-14): Boat trip 2027-02-10 to 2027-02-14, tickets are booked",
      "schedule/yoga (saved 2026-10-05): Yoga on Mondays",
    ]);
    assert.deepEqual((await memory.all(NOW)).filter((entry) => entry.includes("over")).map(([key]) => key), ["dentist"]);
    assert.equal(memory.stored(), before);
  });
});
