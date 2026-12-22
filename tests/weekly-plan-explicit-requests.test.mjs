import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyWeeklyPlanChanges, buildInitialPlanInputs, buildWeeklyPlan } from "../scripts/lib/weekly-plan.mjs";
import { emptyGolfInputs } from "../scripts/lib/golf-week.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
const food = JSON.parse(readFileSync("config/food-planning.json", "utf8"));
const WEEK = "2026-10-26";
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const dayOf = (date) => DAYS[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7];

/** A plan, and what each change in turn makes of it. */
function conversation(input = {}, options = {}) {
  let inputs = { ...buildInitialPlanInputs({ existingTasks: [], ...input }, { config, food, weekStart: WEEK, ...options }), golf: emptyGolfInputs(config) };
  let plan = buildWeeklyPlan(inputs, { config, food });
  let summary = [];
  const talk = {
    say(changes) {
      ({ inputs, summary } = applyWeeklyPlanChanges(inputs, plan, changes, { config, food }));
      plan = buildWeeklyPlan(inputs, { config, food });
      return talk;
    },
    days: (activity) => plan.placements.filter((entry) => entry.activity === activity).map((entry) => dayOf(entry.date)),
    dishes: () => plan.food.prep.map((entry) => entry.mealId).sort(),
    cooks: (name) => plan.food.prep.some((entry) => entry.name === name),
    notes: () => plan.notes,
    summary: () => summary,
  };
  return talk;
}

const CHICKEN = "chicken-rice-veg";
const SALMON = "salmon-potatoes-veg";
const CHILI = "beef-chili-rice";
const TURKEY = "turkey-pasta";
const ALL = [CHILI, CHICKEN, SALMON, TURKEY];
const COOK_ALL = { targets: { mealPrep: 4 } };
/** A recipe of the user's own, in the week's recipe language. */
const recipe = (name, ingredients, language = "sv") => ({
  name,
  servings: 4,
  ingredients: ingredients.map((entry) => ({ name: entry, amount: 400, unit: "g", section: "other" })),
  steps: { sv: ["Blanda allt i en gryta.", "Koka i 20 minuter."], fi: ["Sekoita kaikki kattilassa.", "Keitä 20 minuuttia."] }[language],
});

describe("weekly plan: a number of sessions the user asks for beats the days they usually avoid", () => {
  const preferences = { gym: { avoidDays: ["monday", "tuesday"] } };

  it("uses the avoided days for gym every day, and says which", () => {
    const week = conversation({ preferences }).say({ targets: { gym: 7 } });
    assert.deepEqual(week.days("gym"), DAYS);
    assert.deepEqual(week.notes(), ["Gym is on Mon, Tue too, which you usually avoid: 7 sessions don't fit otherwise."]);
  });

  it("uses only as many as it must, after every other day", () => {
    const week = conversation({ preferences }).say({ targets: { gym: 6 } });
    assert.equal(week.days("gym").length, 6);
    assert.deepEqual(week.days("gym").slice(-5), ["wed", "thu", "fri", "sat", "sun"]);
    assert.match(week.notes()[0], /^Gym is on (?:Mon|Tue) too,/);
  });

  it("keeps off them while the other days are enough", () => {
    const week = conversation({ preferences }).say({ targets: { gym: 5 } });
    assert.deepEqual(week.days("gym"), ["wed", "thu", "fri", "sat", "sun"]);
    assert.deepEqual(week.notes(), []);
  });

  it("gives the avoided days up first when the user wants fewer sessions again", () => {
    const week = conversation({ preferences }).say({ targets: { gym: 7 } }).say({ targets: { gym: 4 } });
    assert.deepEqual(week.days("gym").filter((day) => ["mon", "tue"].includes(day)), []);
    assert.deepEqual(week.notes(), []);
  });

  it("doesn't use them for a number the user didn't ask for", () => {
    const week = conversation({ preferences, targets: { gym: 7 } });
    assert.deepEqual(week.days("gym"), ["wed", "thu", "fri", "sat", "sun"]);
    assert.deepEqual(week.notes(), ["Only room for 5 of 7 gym sessions."]);
    // The same number becomes a request when they say it.
    assert.deepEqual(week.say({ targets: { gym: 7 } }).days("gym"), DAYS);
  });

  it("takes the number in a plan they ask for in chat as their request", () => {
    assert.deepEqual(conversation({ preferences, targets: { gym: 7 } }, { asked: true }).days("gym"), DAYS);
  });

  it("keeps a day the user skips, or that the Calendar has as unavailable, free all the same", () => {
    const week = conversation({ preferences, days: { wednesday: "unavailable" } }).say({ skipDays: ["thursday"] }).say({ targets: { gym: 7 } });
    assert.deepEqual(week.days("gym"), ["mon", "tue", "fri", "sat", "sun"]);
    assert.match(week.notes().join(" "), /Only room for 5 of 7 gym sessions, as you skip Thu\./);
  });

  it("does the same for stretching and cooking", () => {
    const week = conversation({ preferences: { stretch: { avoidDays: ["sunday"] }, mealPrep: { avoidDays: ["monday", "wednesday", "friday", "sunday"] } } });
    week.say({ targets: { stretch: 7, mealPrep: 4 } });
    assert.deepEqual(week.days("stretch"), DAYS);
    assert.equal(week.days("mealPrep").length, 4);
  });
});

describe("weekly plan: what the user rules out, in the words people use", () => {
  // The dishes each of these takes off the menu.
  for (const [out, terms] of [
    [[SALMON], "salmon, Salmon, lax, laxen, laxfilé, laxrätter, lohi, lohta, lohen, lohesta, lohifilettä, uunilohi, fish, fish dishes, fisk, fisken, kala, kalaa, kalan, kalalle, kalaruokia, seafood, lemon, citronen, sitruunaa, potatoes, potatisen, perunoita, perunoista"],
    [[CHICKEN], "chicken, kyckling, kycklingen, kycklingfilé, kana, kanaa, kanan, kanasta, kanaruokaa, broileri, broileria, broccoli, parsakaalia"],
    [[TURKEY], "turkey, kalkon, kalkonen, kalkonfärs, kalkkuna, kalkkunaa, pasta, pastan, pastaa, spinach, spenaten, pinaattia, pinaatista"],
    [[CHILI], "beef, ground beef, nötkött, nötköttet, nötfärs, köttfärs, minced meat, red meat, rött kött, punaista lihaa, naudanlihaa, nauta, naudasta, bönor, bönorna, spiskummin"],
    [[CHILI, CHICKEN, TURKEY], "meat, meat dishes, kött, köttet, kötträtter, liha, lihaa, liharuokia, onion, onions, lök, löken, lökar, sipulia, sipuleita, sipuleista, garlic, vitlöken, valkosipulia"],
    [[CHICKEN, TURKEY], "poultry, fågel, siipikarjaa, gluten, gluteenia"],
    [[CHILI, CHICKEN], "rice, ris, riset, riisi, riisiä, paprika, paprikan, paprikaa, peppers"],
    [[CHILI, TURKEY], "tomatoes, tomater, tomaterna, tomaattia, tomaatteja, tomaateista, mince, färs, jauhelihaa"],
    [[CHILI, SALMON], "beans, papuja"],
    // None of them, though some words start like one that is there: beef (nötfärs), cumin (juustokumina), olive oil, black pepper.
    [[], "nuts, nötter, pähkinöitä, cheese, juusto, juustoa, olives, oliver, shrimp, räkor, katkarapuja, mushrooms, svampar, sieniä, pork, fläsk, sianlihaa, kananmunia, majs"],
  ]) {
    for (const term of terms.split(", ")) {
      it(`no ${term}: ${out.length > 0 ? `not ${out.join(", ")}` : "every dish can stay"}`, () => {
        const week = conversation(COOK_ALL).say({ excludeIngredients: [term] });
        assert.deepEqual(week.dishes(), ALL.filter((id) => !out.includes(id)));
        // Said when the recipes have no such word, so it is never silently ignored.
        assert.deepEqual(week.summary(), [`No ${term.toLowerCase()}${out.length > 0 ? "" : " (no dish lists it)"}`]);
      });
    }
  }

  // A recipe of the user's own is in one language, whatever language they rule things out in.
  const isCooked = (name, ingredients, term, language = "sv") => {
    const week = conversation({ targets: { mealPrep: 5 }, food: { language } }).say({ addMeals: [recipe(name, ingredients, language)] });
    assert.ok(week.cooks(name), week.notes().join("\n"));
    return week.say({ excludeIngredients: [term] }).cooks(name);
  };
  for (const [name, ingredients, term, language] of [
    ["Gryta från mormor", ["kycklinglårfilé", "morötter"], "chicken"],
    ["Broileripata", ["broilerin koipi", "porkkana"], "kanaa", "fi"],
    ["Ärtsoppa", ["gula ärtor", "bacon"], "pork"],
    ["Ärtsoppa", ["gula ärtor", "bacon"], "red meat"],
    ["Fiskgryta", ["torskrygg", "morötter"], "kalaa"],
    ["Räksallad", ["räkor", "gurka"], "seafood"],
    ["Räksallad", ["räkor", "gurka"], "shellfish"],
    ["Linssoppa", ["röda linser", "vetemjöl"], "gluten"],
  ]) {
    it(`no ${term} leaves out ${name} with ${ingredients.join(" and ")}`, () => assert.equal(isCooked(name, ingredients, term, language), false));
  }
  for (const [name, ingredients, term, language] of [
    ["Vegogryta", ["sojafärs", "morötter"], "meat"],
    ["Grekisk sallad", ["kalamataoliver", "gurka"], "fish"],
    ["Munakas", ["kananmuna", "pinaatti"], "kana", "fi"],
    ["Fiskgryta", ["torskrygg", "morötter"], "salmon"],
    ["Fiskgryta", ["torskrygg", "morötter"], "shellfish"],
    ["Ugnspannkaka", ["ägg", "majonnäs"], "majs"],
  ]) {
    it(`no ${term} keeps ${name} with ${ingredients.join(" and ")}`, () => assert.equal(isCooked(name, ingredients, term, language), true));
  }
});

describe("weekly plan: a dish named in everyday words", () => {
  const PLANNED = [CHICKEN, SALMON];
  it("is removed, added or resized", () => {
    for (const word of ["laxen", "lohta", "salmon", "fish", "kalaa"]) assert.ok(!conversation().say({ removeMeals: [word] }).dishes().includes(SALMON), word);
    for (const word of ["kanaa", "kycklingen"]) assert.ok(!conversation().say({ removeMeals: [word] }).dishes().includes(CHICKEN), word);
    for (const word of ["kalkkunaa", "pastan"]) assert.deepEqual(conversation().say({ addMeals: [word] }).dishes(), [...PLANNED, TURKEY], word);
    assert.deepEqual(conversation().say({ mealPortions: { laxen: 4 } }).summary(), ["Ugnsbakad lax med potatis och haricots verts ×4"]);
  });
  it("is never guessed: a word for no dish, or for several, is refused", () => {
    for (const word of ["lasagne", "meat", "lihaa"]) {
      for (const change of [{ removeMeals: [word] }, { addMeals: [word] }, { mealPortions: { [word]: 4 } }]) {
        assert.throws(() => conversation().say(change), new RegExp(`^Error: Unknown meal: ${word}\\.`), JSON.stringify(change));
      }
    }
  });
});

describe("weekly plan: the newest word about a food wins", () => {
  const menu = (...changes) => changes.reduce((week, change) => week.say(change), conversation(COOK_ALL));
  const without = (...terms) => ({ excludeIngredients: terms });
  const allow = (...terms) => ({ allowIngredients: terms });
  const add = (...ids) => ({ addMeals: ids });

  it("cooks the salmon after all, however it was ruled out", () => {
    for (const term of ["salmon", "lohta", "fish"]) {
      const week = menu(without(term), add(SALMON));
      assert.ok(week.dishes().includes(SALMON), term);
      assert.ok(!week.notes().some((note) => /isn't planned/.test(note)), term);
    }
  });

  it("cooks only the dish they asked for, not everything they had ruled out", () => {
    assert.deepEqual(menu(without("meat"), add(TURKEY)).dishes(), [SALMON, TURKEY]);
    assert.deepEqual(conversation(COOK_ALL).say({ ...without("meat"), ...add(TURKEY) }).dishes(), [SALMON, TURKEY], "in one message too");
  });

  it("leaves a dish out when it has something else they ruled out, and says what", () => {
    const week = menu(without("lemon"), add(SALMON));
    assert.ok(!week.dishes().includes(SALMON));
    assert.ok(week.notes().includes('Ugnsbakad lax med potatis och haricots verts isn\'t planned: it has citron, and you said no lemon. Say "Allow lemon" to cook it.'), week.notes().join("\n"));
    assert.ok(week.say(allow("lemon")).dishes().includes(SALMON));
    // Pasta isn't called gluten: whoever can't have it may not have thought of it.
    const pasta = menu(without("gluten"), add(TURKEY));
    assert.ok(!pasta.dishes().includes(TURKEY));
    assert.match(pasta.notes().join("\n"), /it has pasta, and you said no gluten\. Say "Allow gluten" to cook it\./);
    // A dish they ask for in spite of its name can still have something else in it.
    const chili = menu(without("beef", "tomatoes"), add(CHILI));
    assert.ok(!chili.dishes().includes(CHILI));
    assert.match(chili.notes().join("\n"), /it has krossade tomater, and you said no tomatoes\./);
  });

  it("rules a dish out again after they asked for it", () => {
    for (const term of ["salmon", "fish", "potatoes"]) assert.ok(!menu(without("salmon"), add(SALMON), without(term)).dishes().includes(SALMON), term);
    assert.ok(menu(without("salmon"), add(SALMON), without("turkey")).dishes().includes(SALMON), "not by another food");
  });

  it("allows a food again in other words than it was ruled out", () => {
    for (const [out, back] of [["lax", "salmon"], ["salmon", "lohi"], ["kanaa", "chicken"], ["chicken", "meat"], ["durian", "durian"]]) {
      const week = menu(without(out), allow(back));
      assert.deepEqual(week.dishes(), ALL, `no ${out}, then ${back} is fine`);
      assert.deepEqual(week.summary(), [`${back[0].toUpperCase()}${back.slice(1)} allowed again`]);
    }
  });

  it("allows one food out of a wider exclusion, until they rule it out too", () => {
    const week = menu(without("meat"), allow("chicken"));
    assert.deepEqual(week.dishes(), [CHICKEN, SALMON]);
    assert.deepEqual(week.summary(), ["Chicken allowed again"]);
    assert.deepEqual(conversation(COOK_ALL).say({ ...without("meat"), ...allow("chicken") }).dishes(), [CHICKEN, SALMON], "in one message too");
    for (const term of ["kyckling", "poultry", "meat"]) assert.deepEqual(menu(without("meat"), allow("chicken"), without(term)).dishes(), [SALMON], term);
    assert.deepEqual(menu(without("meat"), allow("chicken"), without("lemon")).dishes(), [CHICKEN], "another food leaves it allowed");
  });

  it("claims nothing about a food that was never ruled out", () => {
    assert.deepEqual(menu(allow("salmon")).summary(), []);
    assert.deepEqual(menu(without("chicken"), allow("salmon")).dishes(), [CHILI, SALMON, TURKEY]);
  });

  it("lets a dish they ask for in chat beat a saved dislike, and keeps the dislike for the rest", () => {
    const input = { ...COOK_ALL, food: { excludeIngredients: ["meat"], addMeals: [TURKEY] } };
    assert.deepEqual(conversation(input, { asked: true }).dishes(), [SALMON, TURKEY]);
    assert.deepEqual(conversation(input).dishes(), [SALMON]);
  });

  it("copes with a dish of their own that is gone again", () => {
    const week = menu(without("lax"), add(recipe("Laxpasta", ["lax", "makaroner"])));
    assert.ok(week.cooks("Laxpasta"));
    assert.ok(!week.say({ removeMeals: ["Laxpasta"] }).say(without("fish")).cooks("Laxpasta"));
  });
});

describe("weekly plan: explicit requests over several messages", () => {
  let week;
  beforeEach(() => {
    week = createWeek();
  });
  afterEach(() => week.cleanup());
  const dishes = () => week.plan().versions.at(-1).plan.food.prep.map((entry) => entry.mealId).sort();
  const days = (activity) => week.plan().versions.at(-1).plan.placements.filter((entry) => entry.activity === activity).map((entry) => dayOf(entry.date));
  const avoidMonday = { preferences: { gym: { avoidDays: ["monday"] } } };

  it("remembers what changes nothing yet: no turkey, before there is any", async () => {
    const noted = await week.propose({ excludeIngredients: ["kalkkunaa"] });
    assert.deepEqual([noted.changed, noted.version], [false, 1]);
    assert.match(noted.telegramText, /^That doesn't change the plan \(still v1\), but it's noted: No kalkkunaa\. I'll create the tasks at 21:15 on Saturday 24 Oct /);
    assert.equal(week.plan().revisionHold, null);
    assert.equal((await week.revise(1, { targets: { mealPrep: 4 } })).version, 2);
    assert.deepEqual(dishes(), [CHILI, CHICKEN, SALMON]);
  });

  it("remembers a dish they don't want, portions of one, and practice days that fit already", async () => {
    const noted = await week.propose({ removeMeals: [TURKEY], mealPortions: { [CHILI]: 5 }, golf: { replyText: "Golf practice on Thursday and Friday", practiceDays: ["thursday", "friday"] } });
    assert.equal(noted.changed, false, noted.telegramText);
    const later = await week.revise(1, { targets: { mealPrep: 4 }, golf: { replyText: "Only two golf days after all", activeDays: 2 } });
    assert.equal(later.version, 2, later.telegramText);
    const { golf, food: menu } = week.plan().versions.at(-1).plan;
    assert.deepEqual(menu.prep.map((entry) => [entry.mealId, entry.portions]).sort(), [[CHILI, 5], [CHICKEN, 3], [SALMON, 2]]);
    assert.deepEqual(golf.days.filter((day) => day.role === "practice").map((day) => dayOf(day.date)), ["thu", "fri"]);
  });

  it("stores nothing for a change that says nothing new", async () => {
    await week.propose({ targets: { gym: 3 } });
    const before = week.plan().versions;
    const same = await week.revise(2, { targets: { gym: 3 } });
    assert.match(same.telegramText, /^That doesn't change the plan \(still v2\)\. I'll create/);
    assert.deepEqual(week.plan().versions, before);
  });

  it("plans gym every day over a saved preference, and creates exactly that", async () => {
    const shown = await week.propose({ targets: { gym: 7 } }, { input: avoidMonday });
    assert.match(shown.telegramText, /\nChanges: Gym 2 → 7\n/);
    assert.match(shown.telegramText, /Gym is on Mon too, which you usually avoid: 7 sessions don't fit otherwise\./);
    // Said once: a later change isn't about it.
    const later = await week.revise(2, { excludeIngredients: ["laxen"] });
    assert.deepEqual([later.version, days("gym")], [3, DAYS]);
    assert.doesNotMatch(later.telegramText, /usually avoid/);
    assert.equal((await week.accept("OK", 3)).status, "applied");
    assert.equal(week.todoist.tasks.filter((task) => /^Gym/.test(task.content)).length, 7);
  });

  it("takes a plan asked for in chat at its word, and the scheduled one at its preferences", async () => {
    await week.ask({ targets: { gym: 7 }, ...avoidMonday });
    assert.deepEqual(days("gym"), DAYS);
    const other = createWeek();
    try {
      await other.propose({ note: "x", excludeIngredients: ["durian"] }, { input: { targets: { gym: 7 }, ...avoidMonday } });
      assert.equal(other.plan().versions[0].plan.placements.filter((entry) => entry.activity === "gym").length, 6);
    } finally {
      other.cleanup();
    }
  });

  it("follows a changing mind: no meat, chicken is fine, no fish, the salmon after all", async () => {
    await week.propose({ excludeIngredients: ["lihaa"] });
    assert.deepEqual(dishes(), [SALMON]);
    await week.revise(2, { allowIngredients: ["kana"], targets: { mealPrep: 2 } });
    assert.deepEqual(dishes(), [CHICKEN, SALMON]);
    await week.revise(3, { excludeIngredients: ["kalaa"] });
    assert.deepEqual(dishes(), [CHICKEN]);
    const after = await week.revise(4, { addMeals: [SALMON] });
    assert.deepEqual(dishes(), [CHICKEN, SALMON]);
    assert.doesNotMatch(after.telegramText, /isn't planned/);
  });

  it("adds the days left to an applied plan, avoided ones too, and keeps them when the rest is planned again", async () => {
    await week.apply({ input: { preferences: { gym: { avoidDays: ["friday", "sunday"] } } } });
    week.on("wed");
    const every = await week.reconcile({ targets: { gym: 7 } });
    assert.deepEqual(week.changes().filter((change) => !change.startsWith("+ gym:")), [], every.telegramText);
    const added = week.changes();
    assert.ok(["+ gym:fri", "+ gym:sun"].every((change) => added.includes(change)), added.join(", "));
    assert.match(every.telegramText, /Gym is on Fri, Sun too, which you usually avoid/);
    await week.approve(every);
    const again = await week.reconcile({ replan: "Re-plan the rest of the week" });
    assert.deepEqual(again.status === "unchanged" ? [] : week.changes().filter((change) => change.includes("gym")), [], again.telegramText);
  });

  it("remembers what an applied plan has none of", async () => {
    await week.apply();
    week.on("mon");
    const before = structuredClone(week.todoist.tasks);
    const noted = await week.reconcile({ excludeIngredients: ["kalkon"] });
    assert.equal(noted.status, "unchanged", noted.telegramText);
    const more = await week.reconcile({ targets: { mealPrep: 4 } });
    assert.equal(more.status, "proposed");
    assert.doesNotMatch(more.telegramText, /kalkon/i);
    assert.match(more.telegramText, /Chili con carne/);
    // After a change that was carried out as well.
    await week.approve(more);
    assert.equal((await week.reconcile({ allowIngredients: ["kalkon"] })).status, "unchanged");
    const last = await week.reconcile({ targets: { mealPrep: 4 } });
    assert.match(last.telegramText, /Pasta med kalkonfärs/);
    assert.deepEqual(week.todoist.tasks.filter((task) => before.some((entry) => entry.id === task.id)).length, before.length);
  });
});
