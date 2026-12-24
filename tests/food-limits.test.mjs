/** Foods a memory rules out: how they are saved, and how a weekly plan leaves them out without saying which a sensitive memory names. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { isFood, namesOfIngredient } from "../scripts/lib/food-words.mjs";
import { rememberMemoryEntry } from "../scripts/lib/memory.mjs";
import { runMemoryCli } from "../scripts/memory.mjs";
import { runRoutineCli } from "../scripts/routine.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const NOW = "2026-10-20T10:00:00.000Z";
const config = (name) => JSON.parse(readFileSync(new URL(`../config/${name}.json`, import.meta.url), "utf8"));
const CHICKEN = "chicken-rice-veg"; // has soy sauce
const SALMON = "salmon-potatoes-veg";
const CHILI = "beef-chili-rice";
const TURKEY = "turkey-pasta";
const MUSHROOM = { en: ["mushroom"], sv: ["champinjon", "champinjoner", "svamp"], fi: ["herkkusieni", "herkkusieniä"] };
const PAPRIKA = { en: ["bell pepper"], sv: ["röd paprika", "röda paprikor"], fi: ["punainen paprika", "punaista paprikaa"] };
/** Nothing of it may show up anywhere but in the memory itself. */
const COELIAC = { category: "health", key: "synthetic-gut", value: "synthetic coeliac note 7319", avoid: ["gluten"] };
const COELIAC_WORDS = /gluten|coeliac|synthetic|7319|"health"/i;

/** Memory commands on one file; the ids count up from mem-1. */
function memoryAt(path) {
  let id = 0;
  const cli = (argv, input, now = NOW) =>
    runMemoryCli(argv, { memoryPath: path, now, idGenerator: () => `mem-${(id += 1)}`, stdin: Readable.from([JSON.stringify(input ?? {})]) });
  const remember = (entry, now) => cli(["remember", "--json-stdin"], { sensitivity: "low", until: "none", replaces: "none", ...entry }, now);
  return {
    cli,
    remember,
    async approve(entry) {
      const shown = await remember(entry);
      assert.equal(shown.status, "approval_required", JSON.stringify(shown));
      const saved = await remember({ ...entry, replyText: "yes", proposal: shown.proposal });
      assert.equal(saved.remembered, true, JSON.stringify(saved));
      return saved;
    },
    entries: () => JSON.parse(readFileSync(path, "utf8")).entries,
    write: (entries) => writeFileSync(path, JSON.stringify({ version: 1, entries: entries.map((entry, index) => ({ id: `old-${index}`, sensitivity: "low", createdAt: NOW, updatedAt: NOW, ...entry })) })),
  };
}

function memoryTest(name, run) {
  it(name, async () => {
    const dir = mkdtempSync(join(tmpdir(), "assistant-food-limits-"));
    try {
      await run(memoryAt(join(dir, "memory.json")), join(dir, "memory.json"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/** A week of plans next to its own memories, and what a plan cooks. */
function weekTest(name, run) {
  it(name, async () => {
    const week = createWeek();
    const memoryPath = join(week.stateDir, "memory.json");
    const memory = memoryAt(memoryPath);
    const dishes = () => (week.plan().reconciliations?.at(-1)?.targetPlan ?? week.plan().versions.at(-1).plan).food.prep.map((session) => session.mealId).sort();
    const files = () => readdirSync(join(week.stateDir, "weekly-plan"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");
    try {
      await run({ week, memory, memoryPath, dishes, files });
    } finally {
      week.cleanup();
    }
  });
}

const FOUR = { targets: { mealPrep: 4 } };
const LABELS = /Note: To leave out what you've asked me to avoid, I go by the ingredients\. Check the labels too\./;
const UNCHECKED = /Note: I can't check everything you've saved about food against the recipes, so look at the ingredients before you cook\./;

describe("a memory about food", () => {
  memoryTest("is saved only once the writer has said which foods it rules out, in any language and category", async (memory) => {
    const about = [
      ["food", "dinner", "prefers fish on Fridays"], ["health", "note", "persimmon makes my throat itch"], ["general", "me", "vegetarian since 2019"],
      ["general", "note", "tål inte nötter"], ["general", "note", "no red meat"], ["general", "note", "ei maitotuotteita"], ["schedule", "tävling", "ingen mjölk före tävling"], ["general", "muuta", "en syö sieniä"], ["admin", "leirit", "keliaakikko, omat eväät"],
    ];
    for (const [category, key, value] of about) {
      const asked = await memory.remember({ category, key, value });
      assert.deepEqual([asked.remembered, asked.status], [false, "food_unsaid"], value);
      assert.match(asked.guidance, /^Nothing is stored yet\. .*"avoid".*gluten.*"other".*"none".*ask them\.$/);
      assert.ok(!asked.guidance.includes(value));
      assert.notEqual((await memory.remember({ category, key, value, avoid: "none" })).status, "food_unsaid", value);
    }
    // Asked for together with whatever else is missing.
    const all = await memory.cli(["remember", "--json-stdin"], { category: "food", key: "visit", value: "no pork while my sister visits" });
    assert.match(all.guidance, /"until".*"avoid".*"sensitivity"/);
    // What has nothing to do with food is saved as before, and "none" leaves no trace on it.
    assert.deepEqual(Object.keys(await memory.remember({ category: "golf", key: "cue-word", value: "smooth" })), ["remembered", "entry"]);
    assert.equal("avoid" in (await memory.remember({ category: "work", key: "focus", value: "mornings", avoid: "none" })).entry, false);
    // Foods don't stay behind in silence when the text is about something else.
    await memory.remember({ category: "general", key: "me", value: "vegetarian since 2019", avoid: ["meat", "fish"] });
    assert.equal((await memory.remember({ category: "general", key: "me", value: "lives by the sea" })).status, "food_unsaid");
  });

  memoryTest("names a kind the planner knows, or a food in the three languages of the recipes", async (memory) => {
    const entry = { category: "food", key: "dislikes", value: "not my thing" };
    for (const avoid of [["nightshades"], ["gluten", ""], [{ sv: ["svamp"] }], [{ ...MUSHROOM, fi: [] }], [{ ...MUSHROOM, de: ["pilz"] }], [{ ...MUSHROOM, sv: ["x"] }], [{ ...MUSHROOM, sv: Array(9).fill("svamp") }], [{ ...MUSHROOM, sv: ["s".repeat(41)] }], Array(21).fill("pork"), [null], [7]]) {
      await assert.rejects(memory.remember({ ...entry, avoid }), /"avoid" is the list of what no dish in a meal plan may contain/, JSON.stringify(avoid));
    }
    const { entry: saved, note } = await memory.remember({ ...entry, avoid: ["Pork", { ...MUSHROOM, en: [" Mushroom "] }, "pork"] });
    assert.deepEqual(saved.avoid, ["pork", MUSHROOM]);
    assert.match(note, /^Meal plans leave out dishes with: pork, mushroom\. Say so in the reply\. .*already made keeps its dishes: offer to change one that is still open \(revise with "excludeIngredients"\)\.$/);
    assert.deepEqual((await memory.cli(["remember", "--category", "food", "--key", "meat", "--value", "white meat only", "--avoid", "red meat,pork", "--sensitivity", "low", "--replaces", "none"])).entry.avoid, ["pork", "red meat"]);
  });

  memoryTest("needs a yes to those foods too when it is sensitive, and never loses them on the way", async (memory) => {
    const shown = await memory.remember(COELIAC);
    assert.match(shown.text, /\nMeal plans leave out dishes with: gluten\.$/);
    assert.match(shown.guidance, /the same category, key, value, sensitivity, until, avoid and replaces, their exact reply/);
    // The yes was to gluten: not to more, not to nothing, and not to leaving it unsaid.
    const yes = { replyText: "yes", proposal: shown.proposal };
    for (const [avoid, status] of [[["gluten", "nuts"], "approval_required"], ["none", "approval_required"], [undefined, "food_unsaid"]]) {
      assert.equal((await memory.remember({ ...COELIAC, avoid, ...yes })).status, status);
    }
    assert.equal((await memory.remember({ ...COELIAC, ...yes })).remembered, true);
    assert.match((await memory.remember({ ...COELIAC, avoid: ["gluten", "other"] })).text, /\nMeal plans leave out dishes with: gluten\.\nNot all of it can be checked against recipes, and plans say so\.$/);

    // A new text for it has to say them again, and dropping them is shown.
    const change = { ...COELIAC, value: "synthetic note, short version" };
    assert.equal((await memory.remember({ ...change, avoid: undefined })).status, "food_unsaid");
    const drop = await memory.remember({ ...change, avoid: "none" });
    assert.match(drop.text, /\nNow: .*\(meal plans leave out dishes with: gluten\)\n.*\nMeal plans then leave nothing out because of it\.$/);
    assert.deepEqual(memory.entries()[0].avoid, ["gluten"]);
    // A yes to a change counts for the foods it was shown to replace, not for others that came since.
    const shorter = { ...change, avoid: ["gluten"] };
    const { proposal } = await memory.remember(shorter);
    await memory.approve({ ...COELIAC, avoid: ["gluten", "nuts"] });
    assert.equal((await memory.remember({ ...shorter, replyText: "yes", proposal })).status, "approval_required");
    await memory.approve(COELIAC);

    // Lifting the protection keeps them.
    const lift = await memory.cli(["unprotect", "--id", "mem-1"]);
    await memory.cli(["unprotect", "--json-stdin"], { id: "mem-1", replyText: "ok", proposal: lift.proposal });
    assert.deepEqual([memory.entries()[0].sensitivity, memory.entries()[0].avoid], ["low", ["gluten"]]);
  });

  memoryTest("keeps its foods when a write says nothing about them", async (memory, path) => {
    await memory.remember({ category: "food", key: "dislikes", value: "no mushrooms", avoid: [MUSHROOM] });
    rememberMemoryEntry(path, { category: "food", key: "dislikes", value: "no mushrooms at all" });
    assert.deepEqual(memory.entries()[0].avoid, [MUSHROOM]);
    // Code can't be asked, so one from before stays as it was.
    const { avoid, ...old } = COELIAC;
    memory.write([{ ...old, sensitivity: "sensitive" }]);
    assert.equal(rememberMemoryEntry(path, old).id, "old-0");
  });

  memoryTest("from before is asked about when it is saved again, although its text is the same", async (memory) => {
    const { avoid, ...old } = COELIAC;
    memory.write([{ ...old, sensitivity: "sensitive" }]);
    assert.equal((await memory.remember(old)).status, "food_unsaid");
    await memory.approve(COELIAC);
    assert.deepEqual(memory.entries().map((entry) => [entry.id, entry.avoid]), [["old-0", ["gluten"]]]);
    for (const again of [COELIAC, old]) {
      const { unchanged, note } = await memory.remember(again);
      assert.deepEqual([unchanged, note], [true, undefined]);
    }
    // A saved routine is none of this, whatever it says about food.
    const routine = { category: "golf", key: "warm-up", value: "Warm-up: 1. Eat a banana" };
    memory.write([{ ...routine, playbook: { name: "Warm-up", domain: "golf", steps: ["Eat a banana"] } }]);
    for (const avoid of ["none", undefined]) assert.equal((await memory.remember({ ...routine, avoid })).unchanged, true);
  });

  memoryTest("shows its foods only where its text may be shown", async (memory, path) => {
    await memory.approve(COELIAC);
    const list = await memory.cli(["list"]);
    const { telegramPrompt } = await runRoutineCli(["morning-brief"], { schedules: config("schedules"), food: config("food-planning"), memoryPath: path, now: NOW });
    for (const text of [JSON.stringify(list.entries), telegramPrompt]) assert.doesNotMatch(text, /gluten/i);
    assert.deepEqual((await memory.cli(["list", "--all"])).entries[0].avoid, ["gluten"]);
    assert.doesNotMatch(JSON.stringify(await memory.cli(["forget", "--id", "mem-1"])), /gluten|7319/i);
  });
});

describe("a weekly plan and a food that a sensitive memory rules out", () => {
  const saved = {
    "": (memory) => memory.approve(COELIAC),
    ", also when nobody marked the memory as sensitive": (memory) => memory.write([{ ...COELIAC, sensitivity: undefined }]),
  };
  for (const [which, save] of Object.entries(saved)) {
    weekTest(`leaves out every dish that has it, and says neither which food nor why${which}`, async ({ week, memory, dishes, files }) => {
      await save(memory);
      const shown = await week.ask(FOUR);
      assert.deepEqual(dishes(), [CHILI, SALMON]);
      assert.match(shown.telegramText, /Note: Only 2 dishes with a complete recipe are left, so meal prep is 2 instead of 4\./);
      assert.match(shown.telegramText, LABELS);
      for (const text of [JSON.stringify(shown), files(), JSON.stringify(await week.status())]) assert.doesNotMatch(text, COELIAC_WORDS);
    });
  }

  weekTest("does so in the scheduled plan too, from the first message to the tasks", async ({ week, memory, dishes, files }) => {
    await memory.approve(COELIAC);
    await week.apply({ input: { ...FOUR, food: { mealIds: [TURKEY] } } });
    assert.deepEqual(dishes(), [CHILI, SALMON]);
    assert.match(week.sent[0], LABELS);
    // Nobody asked for the pasta, so nobody is told about it.
    assert.doesNotMatch(week.sent[0], /Kalkon/);
    for (const text of [...week.sent, files(), JSON.stringify(week.todoist.tasks)]) assert.doesNotMatch(text, COELIAC_WORDS);
  });

  weekTest("cooks such a dish only when the user wants it anyway, for that week", async ({ week, memory, dishes, files }) => {
    await memory.approve(COELIAC);
    const shown = await week.ask({ food: { addMeals: [TURKEY] } });
    assert.ok(!dishes().includes(TURKEY));
    const [, name] = shown.telegramText.match(/Note: (.+) isn't planned: it has a food you've asked me to leave out\. Say "Cook \1 anyway" to have it\./);

    // Asking again is not the same as wanting it anyway.
    assert.match((await week.revise(1, { addMeals: [TURKEY], targets: { gym: 1 } })).telegramText, /isn't planned: it has a food/);
    assert.ok(!dishes().includes(TURKEY));
    const anyway = await week.revise(2, { cookAnyway: [name] });
    assert.ok(dishes().includes(TURKEY) && !dishes().includes(CHICKEN));
    assert.deepEqual(anyway.telegramText.match(/Note: .+ It's here because you want it anyway\./g), [`Note: ${name} has a food you've asked me to leave out. It's here because you want it anyway.`]);
    // It stays through other changes, until the user rules out something in it.
    await week.revise(3, { cookAnyway: [CHICKEN], targets: { gym: 2 } });
    assert.ok(dishes().includes(TURKEY) && dishes().includes(CHICKEN));
    await week.revise(4, { excludeIngredients: ["spenat"] });
    assert.ok(!dishes().includes(TURKEY));
    await week.revise(5, { allowIngredients: ["spenat"], targets: { mealPrep: 4 } });
    assert.ok(!dishes().includes(TURKEY));
    assert.doesNotMatch(files(), COELIAC_WORDS);

    await week.cancel();
    assert.doesNotMatch((await week.ask(FOUR, { saturday: "2026-10-31" })).telegramText, new RegExp(name));
  });

  weekTest("checks a recipe of the user's own the same way", async ({ week, memory, dishes }) => {
    await memory.approve({ category: "health", key: "synthetic-milk", value: "synthetic note", avoid: ["dairy", { en: ["shrimp"], sv: ["räka", "räkor"], fi: ["katkarapu", "katkarapuja"] }] });
    const stew = (name, second) => ({ name, servings: 4, ingredients: [{ name: second, amount: 2, unit: "dl", section: "other" }, { name: "jasminris", amount: 3, unit: "dl", section: "dry-goods" }], steps: ["Blanda allt.", "Koka i 20 minuter."] });
    const shown = await week.ask({ food: { addMeals: [stew("Gryta med grädde", "vispgrädde"), stew("Gryta med havre", "havregrädde"), stew("Räkgryta", "skaldjursmix")] } });
    for (const name of ["Gryta med grädde", "Räkgryta"]) assert.match(shown.telegramText, new RegExp(`Note: ${name} isn't planned: it has a food you've asked me to leave out`));
    assert.deepEqual(dishes().filter((id) => id.includes("gryta")), ["custom-gryta-med-havre"]);
  });

  weekTest("picks the dishes of an open plan again when asked, and nothing in it tells the food", async ({ week, memory, dishes, files }) => {
    await week.ask(FOUR);
    assert.match((await memory.approve(COELIAC)).note, /^Meal plans go by it from now on, and never say which food it is\. .*still open \(revise with \{\}, which picks its dishes again without writing the food into the plan\)\.$/);
    const again = await week.revise(1, {});
    assert.deepEqual([again.version, dishes()], [2, [CHILI, SALMON]]);
    assert.match(again.telegramText, LABELS);
    assert.doesNotMatch(files() + JSON.stringify(again), COELIAC_WORDS);
    assert.equal((await week.revise(2, {})).changed, false);
  });

  weekTest("changes the dishes of an open plan with its next change, and says so once", async ({ week, memory, dishes }) => {
    const before = await week.ask(FOUR);
    assert.equal(dishes().length, 4);
    await memory.approve(COELIAC);
    assert.equal((await week.show()).telegramText, before.telegramText);
    // The pasta they take out themselves needs no explanation.
    const changed = await week.revise(1, { targets: { gym: 2 }, removeMeals: [TURKEY] });
    assert.deepEqual(dishes(), [CHILI, SALMON]);
    assert.deepEqual(changed.telegramText.match(/Note: \S+ .*isn't planned/g).map((note) => note.split(" ")[1]), ["Kyckling"]);
    assert.doesNotMatch((await week.revise(2, { targets: { gym: 3 } })).telegramText, /isn't planned/);
  });

  weekTest("leaves the tasks of an applied plan alone, and says which dish ahead to look at", async ({ week, memory, dishes, files }) => {
    await week.apply({ input: FOUR });
    await memory.approve(COELIAC);
    // The chicken was cooked on Tuesday; the pasta is for Sunday.
    week.on("thu");
    const there = /(Kyckling|Pasta)[^·\n]* has a food you've asked me to leave out, but its task is already there\. Say "Swap \1[^"]+" for another dish\./g;
    for (const [changes, planned] of [
      [{ add: [{ activity: "gym", day: "saturday" }] }, ["+ gym:sat"]],
      [{ addMeals: [{ name: "Linsgryta", servings: 4, ingredients: [{ name: "röda linser", amount: 3, unit: "dl", section: "dry-goods" }], steps: ["Skölj linserna.", "Koka i 20 minuter."] }] }, ["+ mealPrep:sat"]],
    ]) {
      const proposal = await week.reconcile(changes);
      assert.deepEqual(week.changes().filter((change) => !change.includes("shopping")), planned);
      assert.deepEqual([...proposal.telegramText.matchAll(there)].map(([, name]) => name), ["Pasta"]);
      assert.ok(dishes().includes(TURKEY) && dishes().includes(CHICKEN));
    }
    // Only the dish they want gone gets another, and only one they want anyway stays without a word.
    await week.reconcile({ removeMeals: [TURKEY] });
    assert.ok(!dishes().includes(TURKEY));
    const anyway = await week.reconcile({ cookAnyway: [TURKEY] });
    assert.match(anyway.telegramText, /It's here because you want it anyway\./);
    assert.doesNotMatch(files(), COELIAC_WORDS);
  });

  weekTest("starts from the plan as it was made, also when only its tasks were kept", async ({ week, memory }) => {
    await week.apply({ input: FOUR });
    week.on("mon");
    await week.approve(await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }));
    await week.store.mutatePlan(week.plan().planId, async (document) => ({ ...document, reconciliations: document.reconciliations.map(({ targetPlan, ...record }) => record) }));
    await memory.approve(COELIAC);
    await week.reconcile({ moves: [{ activity: "gym", from: "saturday", to: "sunday" }] });
    assert.deepEqual(week.changes(), ["gym:sat → gym:sun"]);
  });

  weekTest("doesn't create a plan as it was when a memory has changed what fits", async ({ week, memory, dishes }) => {
    await week.fail({ input: FOUR });
    await memory.approve(COELIAC);
    week.at("2026-10-25T09:00:00.000Z");
    const shown = await week.accept("OK", 1);
    assert.deepEqual([shown.status, week.todoist.tasks.length, dishes()], ["pending", 0, [CHILI, SALMON]]);
    assert.match(shown.telegramText, LABELS);
  });

  weekTest("goes by it only while it holds, and as long as any day of that week", async ({ week, memory, dishes }) => {
    await memory.approve({ ...COELIAC, until: "2026-10-25" }); // the Sunday before
    await week.ask(FOUR);
    assert.equal(dishes().length, 4);
    await week.cancel();
    await memory.approve({ ...COELIAC, until: "2026-10-27" }); // the Tuesday
    await week.ask(FOUR);
    assert.deepEqual(dishes(), [CHILI, SALMON]);
    // On the Thursday it is over.
    week.on("thu");
    await week.revise(1, { targets: { mealPrep: 3 } });
    assert.ok(dishes().includes(CHICKEN) || dishes().includes(TURKEY));
  });

  weekTest("plans no cooking when nothing is left, instead of something that doesn't fit", async ({ week, memory, dishes }) => {
    await memory.approve({ ...COELIAC, avoid: ["gluten", "seafood", "beef"] });
    const shown = await week.ask(FOUR);
    assert.deepEqual(dishes(), []);
    assert.match(shown.telegramText, /No meal prep this week[\s\S]*Note: Only 0 dishes with a complete recipe are left/);
    assert.doesNotMatch(shown.telegramText, LABELS);
  });
});

describe("a weekly plan and a food the user just doesn't like", () => {
  weekTest("says which it is, and cooks it again when they allow it", async ({ week, memory, dishes }) => {
    await memory.remember({ category: "food", key: "dislikes", value: "no bell pepper", avoid: [PAPRIKA] });
    const shown = await week.ask({ ...FOUR, food: { addMeals: [CHICKEN] } });
    assert.deepEqual(dishes(), [SALMON, TURKEY]);
    assert.match(shown.telegramText, /isn't planned: it has röd paprika, and you said no röd paprika\. Say "Allow röd paprika" to cook it\./);
    assert.doesNotMatch(shown.telegramText, /what you've asked me to avoid/);
    await week.revise(1, { cookAnyway: [CHICKEN], targets: { mealPrep: 4 } });
    assert.deepEqual(dishes(), [CHICKEN, SALMON, TURKEY]);
    await week.revise(2, { allowIngredients: ["röd paprika"], targets: { mealPrep: 4 } });
    assert.equal(dishes().length, 4);
  });
});

describe("a weekly plan that can't check what the user has saved about food", () => {
  const cases = {
    "because no recipe shows it": (memory) => memory.approve({ ...COELIAC, avoid: ["gluten", "other"] }),
    "because an old note about health mentions food": (memory) => memory.write([{ category: "health", key: "gut", value: "ei gluteenia", sensitivity: "sensitive" }]),
    "because an old note about food names none it knows": (memory) => memory.write([{ category: "food", key: "dislikes", value: "never okra" }]),
    "because an old note elsewhere is about a diet": (memory) => memory.write([{ category: "general", key: "me", value: "vegetarian" }]),
    "because it names foods in a way nobody knows": (memory) => memory.write([{ category: "food", key: "dislikes", value: "no okra", avoid: ["okra"] }]),
  };
  for (const [why, save] of Object.entries(cases)) {
    weekTest(`says so, ${why}`, async ({ week, memory, memoryPath, dishes }) => {
      await save(memory, memoryPath);
      const { telegramText } = await week.ask({});
      assert.match(telegramText, UNCHECKED);
      assert.doesNotMatch(telegramText, LABELS);
      assert.doesNotMatch(telegramText, /gluten|okra/i);
      assert.ok(dishes().length > 0);
    });
  }

  weekTest("says that it goes by no memory at all when they can't be read", async ({ week, memoryPath, dishes }) => {
    writeFileSync(memoryPath, "{");
    const { telegramText } = await week.ask({});
    assert.match(telegramText, /Note: I couldn't read what you've asked me to remember, so this plan doesn't go by it, nor by the foods you've asked me to leave out: look at the ingredients before you cook\./);
    assert.doesNotMatch(telegramText, UNCHECKED);
    assert.ok(dishes().length > 0);
  });

  weekTest("doesn't say so when nothing saved is about food", async ({ week, memory }) => {
    memory.write([
      { category: "health", key: "knee", value: "synthetic knee note", sensitivity: "sensitive" }, { category: "golf", key: "snack", value: "banana on the 9th" },
      { category: "general", key: "travel-day", value: "Travel day: 1. Pack vegan snacks", playbook: { name: "Travel day" } }, { category: "food", key: "recipe-language", value: "finska" }, { category: "food", key: "breakfast", value: "likes oats", avoid: [] },
    ]);
    assert.doesNotMatch((await week.ask({})).telegramText, /leave out|can't check/i);
  });
});

describe("the kinds of food the planner knows", () => {
  const FOODS = {
    gluten: [["vetemjöl", "färsk pasta", "sojasås", "ströbröd", "pizzadeg", "havregryn", "ruisleipää", "vehnäjauhoja", "nuudeleita"], ["röd currypasta", "glutenfri pasta", "gluteeniton pasta", "rismjöl", "bovetemjöl", "maissijauhoja", "jauhettu mustapippuri"]],
    dairy: [["mjölk", "vispgrädde", "smör", "fetaost", "crème fraiche", "laktosfri grädde", "maitoa", "voita", "juustoraaste", "maitorahkaa"], ["kokosmjölk", "havregrädde", "jordnötssmör", "ostronskivling", "kaurakermaa", "maapähkinävoita", "juustokuminaa", "vegansk ost"]],
    lactose: [["vispgrädde", "maitoa"], ["laktosfri grädde", "laktoositonta maitoa"]],
    eggs: [["ägg", "äggula", "majonnäs", "kananmuna", "munia"], ["äggplanta", "munakoiso"]],
    nuts: [["valnötter", "cashewnötter", "mandelmjöl", "pähkinöitä", "manteleita"], ["jordnötter", "muskotnöt", "nötfärs", "kokosnöt", "mandelpotatis", "maapähkinöitä"]],
    peanuts: [["jordnötssmör", "maapähkinöitä"], ["valnötter"]],
    soy: [["japansk soja", "tofu", "soijakastiketta"], ["tomatsås"]],
    sesame: [["sesamfrön", "tahini", "seesaminsiemeniä"], ["linfrön"]],
    legumes: [["kidneybönor", "röda linser", "kikärtor", "papuja", "herneitä"], ["linfrön"]],
    shellfish: [["räkor", "blåmusslor", "ostron", "katkarapuja", "sinisimpukoita"], ["lax", "röd currypasta"]],
    celery: [["rotselleri", "grönsaksbuljong", "kasvisliemikuutio"], ["persilja"]],
    mustard: [["dijonsenap", "sinappia"], ["tomatpuré"]],
    citrus: [["citron", "limejuice", "sitruunamehua"], ["citrongräs", "sitruunaruohoa"]],
    alcohol: [["rödvin", "öl", "punaviiniä", "olutta"], ["vitvinsvinäger", "viinietikkaa", "viinirypäleitä", "smör", "mjöl"]],
  };
  it("find the ingredients of Swedish and Finnish recipes that have them, and no others", () => {
    const has = (kind, name) => isFood(kind, namesOfIngredient({ id: "x", name }));
    for (const [kind, [having, without]] of Object.entries(FOODS)) {
      assert.deepEqual(having.filter((name) => !has(kind, name)), [], `${kind} missed`);
      assert.deepEqual(without.filter((name) => has(kind, name)), [], `${kind} wrongly found`);
    }
    // The word itself is no kind, and still not the vegetable that starts like it.
    for (const [food, other] of [["ägg", "äggplanta"], ["egg", "eggplant"], ["muna", "munakoiso"], ["kala", "kalamataoliivit"]]) assert.equal(has(food, other), false, other);
  });
});
