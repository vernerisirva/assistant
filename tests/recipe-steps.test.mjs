import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cookingTask, normalizeCustomRecipe, resolveRecipe } from "../scripts/lib/recipes.mjs";

const SWEDISH = {
  name: "Kycklinggryta",
  servings: 4,
  ingredients: [
    { name: "kycklingfilé", amount: 600, unit: "g", section: "meat-fish" },
    { name: ["gul lök", "gula lökar"], amount: 2, unit: "st", section: "produce" },
    { name: ["vitlöksklyfta", "vitlöksklyftor"], amount: 4, unit: "st", section: "produce" },
    { name: ["röd paprika", "röda paprikor"], amount: 1, unit: "st", section: "produce" },
    { name: "grädde", amount: 4, unit: "dl", section: "dairy" },
    { name: "krossade tomater", amount: 1, unit: "burk", section: "canned" },
    { name: "smör", amount: 2, unit: "msk", section: "dairy" },
    { name: "salt", toTaste: true },
  ],
  steps: ["Skär kycklingen i bitar.", "Låt grytan sjuda."],
};
const FINNISH = {
  name: "Kanapata",
  servings: 4,
  ingredients: [
    { name: ["broilerin fileesuikale", "broilerin fileesuikaleita"], amount: 600, unit: "g", section: "meat-fish" },
    { name: ["sipuli", "sipulia"], amount: 2, unit: "kpl", section: "produce" },
    { name: ["kerma", "kermaa"], amount: 4, unit: "dl", section: "dairy" },
  ],
  steps: ["Kuori sipulit ja paista ne pannulla.", "Anna padan hautua kannen alla."],
};
/** The second step as it reads when the recipe for four is cooked for `portions`. */
const cooked = (source, step, portions) => {
  const language = source === FINNISH ? "fi" : "sv";
  const recipe = resolveRecipe(normalizeCustomRecipe({ ...source, portions, steps: [source.steps[0], step] }, { language }), { language });
  return { text: recipe.steps[1], unscaled: recipe.unscaled ?? [], task: cookingTask(recipe).description };
};

describe("the user's own recipe for another number of portions", () => {
  it("scales the amounts its steps repeat, together with the ingredients", () => {
    for (const [step, portions, expected] of [
      ["Häll i 2 dl grädde och låt sjuda.", 2, "Häll i 1 dl grädde och låt sjuda."],
      ["Häll i 2 dl grädde och låt sjuda.", 8, "Häll i 4 dl grädde och låt sjuda."],
      ["Häll i 4 dl grädde och låt sjuda.", 6, "Häll i 6 dl grädde och låt sjuda."],
      ["Bryn 600 g kycklingfilé i 2 msk smör.", 8, "Bryn 1,2 kg kycklingfilé i 4 msk smör."],
      ["Rör ner 1 ½ dl grädde.", 8, "Rör ner 3 dl grädde."],
      ["Rör ner 1,5 dl grädde.", 2, "Rör ner ¾ dl grädde."],
      ["Späd med 1–2 dl vatten.", 8, "Späd med 2–4 dl vatten."],
      ["Koka upp en halv liter vatten.", 8, "Koka upp 1 l vatten."],
      ["Tillsätt 1 burk krossade tomater.", 8, "Tillsätt 2 burkar krossade tomater."],
      ["Tillsätt en burk krossade tomater och sjud i 20 minuter.", 8, "Tillsätt 2 burkar krossade tomater och sjud i 20 minuter."],
      ["Smält två matskedar smör i en gryta.", 8, "Smält 4 msk smör i en gryta."],
      ["Hacka 2 gula lökar fint.", 2, "Hacka 1 gul lök fint."],
      ["Hacka två lökar fint.", 8, "Hacka 4 lökar fint."],
      ["Strimla 1 röd paprika.", 8, "Strimla 2 röda paprikor."],
      ["Pressa ner 4 klyftor vitlök.", 2, "Pressa ner 2 klyftor vitlök."],
      ["Pressa ner 2 klyftor vitlök.", 2, "Pressa ner 1 klyftor vitlök."],
    ]) {
      const { text, unscaled } = cooked(SWEDISH, step, portions);
      assert.deepEqual([text, unscaled], [expected, []], `${step} for ${portions}`);
    }
  });

  it("does so in Finnish as well", () => {
    for (const [step, portions, expected] of [
      ["Lisää 2 dl kermaa ja anna kiehua.", 2, "Lisää 1 dl kermaa ja anna kiehua."],
      ["Kuori ja hienonna 2 sipulia.", 8, "Kuori ja hienonna 4 sipulia."],
      ["Kuori ja hienonna 2 sipulia.", 2, "Kuori ja hienonna 1 sipuli."],
      ["Kuori ja hienonna kaksi sipulia.", 8, "Kuori ja hienonna 4 sipulia."],
      ["Mittaa kattilaan puoli litraa vettä.", 8, "Mittaa kattilaan 1 l vettä."],
      ["Ruskista 600 g suikaleita 5 minuuttia 200 asteessa.", 2, "Ruskista 300 g suikaleita 5 minuuttia 200 asteessa."],
    ]) {
      const { text, unscaled } = cooked(FINNISH, step, portions);
      assert.deepEqual([text, unscaled], [expected, []], `${step} for ${portions}`);
    }
  });

  it("leaves times, temperatures, sizes and shares as they are, without a word", () => {
    for (const step of [
      "Låt sjuda i 10–15 minuter på svag värme, rör om 2 gånger.",
      "Baka i 200 °C i 35 min, eller tills innertemperaturen är 72 grader.",
      "Skär kycklingen i 3 cm stora bitar och löken i 8 klyftor.",
      "Koka potatisen i vatten med 1 tsk salt per liter.",
      "Lägg i kycklingen, en filé i taget, i en stor panna.",
      "Tillsätt tomaterna från burken (400 g) och såsen från steg 1.",
      "Häll i resten av grädden och hälften av smöret.",
      "Fördela i {portions} lådor.",
    ]) {
      const { text, unscaled } = cooked(SWEDISH, step, 8);
      assert.deepEqual([text, unscaled], [step.replace("{portions}", "8"), []], step);
    }
  });

  it("names the numbers it can't be sure of in the task, instead of guessing or refusing the recipe", () => {
    const { text, unscaled, task } = cooked(SWEDISH, "Forma 8 bollar av 600 g kycklingfilé och lägg dem på 2 plåtar.", 2);
    assert.equal(text, "Forma 8 bollar av 300 g kycklingfilé och lägg dem på 2 plåtar.");
    assert.deepEqual(unscaled, [{ text: "8 bollar", step: 2 }, { text: "2 plåtar", step: 2 }]);
    assert.match(task, /\n\nObs: receptet är skrivet för 4 portioner, och det här är inte omräknat: 8 bollar \(steg 2\), 2 plåtar \(steg 2\)\./);
    assert.match(cooked(FINNISH, "Muotoile seoksesta 8 palloa.", 2).task, /\n\nHuom: resepti on kirjoitettu 4 annokselle, eikä näitä ole laskettu uudelleen: 8 palloa \(vaihe 2\)\./);
  });

  it("keeps every word for the recipe's own portions", () => {
    const step = "Bryn 600 gram kycklingfilé i två matskedar smör och forma 8 bollar.";
    const { text, unscaled, task } = cooked(SWEDISH, step, 4);
    assert.deepEqual([text, unscaled], [step, []]);
    assert.doesNotMatch(task, /Obs:/);
  });
});
