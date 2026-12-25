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
    { name: "ägg", amount: 2, unit: "st", section: "dairy" },
    { name: ["citron", "citroner"], amount: 1, unit: "st", section: "produce" },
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
    { name: ["suola", "suolaa"], amount: 2, unit: "tl", section: "pantry", staple: true },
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
      ["Pressa ner 2 klyftor vitlök.", 2, "Pressa ner 1 klyfta vitlök."],
      ["Pressa ner 1 klyfta vitlök.", 8, "Pressa ner 2 klyftor vitlök."],
      ["Hacka en lök och strimla två paprikor.", 8, "Hacka 2 lökar och strimla 4 paprikor."],
      ["Stek två kycklingfiléer i taget om 4 kycklingfiléer inte får plats.", 2, "Stek två kycklingfiléer i taget om 2 kycklingfiléer inte får plats."],
      ["Skär 2 kycklingfiléer i strimlor.", 2, "Skär 1 kycklingfilé i strimlor."],
      ["Skär en kycklingfilé i strimlor.", 8, "Skär 2 st kycklingfilé i strimlor."],
      ["Skala 2 stora lökar.", 8, "Skala 4 stora lökar."],
      ["Lägg i 2 filéer.", 8, "Lägg i 4 filéer."],
      ["Lägg på 2 skivor citron.", 8, "Lägg på 4 skivor citron."],
      ["Strö över en nypa salt.", 8, "Strö över 2 nypor salt."],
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
      ["Kuori ja hienonna 2 kappaletta sipulia.", 2, "Kuori ja hienonna 1 kappale sipulia."],
      ["Lisää puoli sipulia ja 1 mm suolaa.", 8, "Lisää 1 sipuli ja 2 mm suolaa."],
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
      "Hetta upp en stor panna och ta fram ett durkslag.",
      "Lägg en kycklingfilé på varje tallrik.",
      "Banka ut filéer om 125 g och smörj en ugnsform på 2 liter.",
      "Låt marinera i 2 h och skiva löken 5 mm tjock.",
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
    for (const [step, named] of [
      ["Forma 1 limpa och pensla med en halv äggula.", ["1 limpa", "en halv äggula"]],
      ["Lägg en skiva citron på toppen.", ["en skiva citron"]],
      ["Skala 1 stor lök.", ["1 stor lök"]],
      ["Tillsätt en 400 g burk krossade tomater.", ["400 g burk"]],
      ["Skär 2 morötter i slantar.", ["2 morötter"]],
    ]) {
      const { text: same, unscaled: numbers } = cooked(SWEDISH, step, 8);
      assert.deepEqual([same, numbers.map(({ text: number }) => number)], [step, named]);
    }
    assert.match(cooked(FINNISH, "Muotoile seoksesta 8 palloa.", 2).task, /\n\nHuom: resepti on kirjoitettu 4 annokselle, eikä näitä ole laskettu uudelleen: 8 palloa \(vaihe 2\)\./);
  });

  it("keeps every word for the recipe's own portions", () => {
    const step = "Bryn 600 gram kycklingfilé i två matskedar smör och forma 8 bollar.";
    const { text, unscaled, task } = cooked(SWEDISH, step, 4);
    assert.deepEqual([text, unscaled], [step, []]);
    assert.doesNotMatch(task, /Obs:/);
  });
});
