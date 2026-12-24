// "From now on" in English, Swedish and Finnish, and all that only sounds like it.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { saysItLasts } from "../scripts/lib/lasting-words.mjs";

const read = (texts, options, expected) => {
  for (const text of texts) assert.equal(saysItLasts(text, options), expected, text);
};
const lasts = (texts, options = { activity: "gym" }) => read(texts, options, true);
const doesnt = (texts, options = { activity: "gym" }) => read(texts, options, false);

describe("words that say something should last", () => {
  it("in English", () => {
    lasts([
      "One more thing: gym should be three times a week from now on. This time on Monday, Wednesday and Saturday.",
      "Three gym sessions each week, please",
      "Gym 4x per week going forward please",
      "From next week on gym 4 times",
      "Starting in January, gym three times a week",
      "Gym 3 times, until I say otherwise",
      "New default: gym 3x",
      "Make four gym sessions my normal",
      "Change gym to 4 and keep it that way",
      "Can we do gym 4 times a week from now on?",
      "Remember that I want gym four times a week",
      "No more than three gym sessions every week",
      "Cut gym down to 2 every week",
    ]);
  });

  it("in Swedish", () => {
    lasts([
      "Planera tre gympass varje vecka. Den här gången på måndag, onsdag och lördag.",
      "Fr.o.m. nu kör vi gym 3 ggr/vecka",
      "from nästa vecka gym 4 ggr",
      "Hädanefter bara två gympass",
      "Gym fyra gånger, och så framöver",
      "Tills vidare gym två gånger i veckan",
      "Gym tre gånger, tills jag säger något annat",
      "Byt till 4 gympass och låt det vara så",
      "Det ska alltid vara två gympass",
      "Inte mer än tre gympass varje vecka",
    ]);
  });

  it("in Finnish", () => {
    lasts([
      "Tästä lähtien sali kolme kertaa viikossa",
      "Joka viikko neljä salia",
      "Ensi viikosta alkaen sali neljä kertaa",
      "Tammikuusta eteenpäin sali kolmesti",
      "Jatkossa salia ei kuin kahdesti",
      "Tee kolmesta salista vakio",
      "Sali kahdesti kunnes toisin sanon",
      "Vaihda neljään salitreeniin ja pidä se niin",
      "Voisitko laittaa salin neljä kertaa viikossa tästä eteenpäin?",
    ]);
  });

  it("not in how often, a single week, or a word that means something else", () => {
    doesnt([
      "Gym four times a week", "Gym 4 times next week", "Gym every day next week", "Just this once gym 5 times", "Gym 4 times for now",
      "Gym tre gånger i veckan", "Gym tre gånger nästa vecka", "Bara den här veckan", "Gym en gång",
      "Sali kolme kertaa viikossa", "Sali kolme kertaa ensi viikolla", "Vain tällä viikolla sali kerran", "Sali maanantaista aina perjantaihin",
    ]);
  });

  it("not in a no, a doubt, a condition or a question", () => {
    doesnt([
      "Gym 4 times, but not every week", "I don't want gym four times every week", "Don't make gym permanent", "Gym 4 times every week is too much",
      "Maybe gym 4 times from now on", "If work calms down, gym 4 times every week", "Should I go to the gym 4 times every week?", "Is gym every week too much?",
      "Inte varje vecka, bara nu", "Kanske gym varje vecka", "Gym varje vecka funkar inte",
      "Ei joka viikko", "Ehkä sali joka viikko", "Kannattaako käydä salilla joka viikko?",
    ]);
  });

  it("not in what already is, was, or always happens", () => {
    doesnt([
      "I went to the gym every week in October", "I've always gone 3 times, so gym 4 this week", "Gym the same as always", "Always so tired after work, gym on Saturday",
      "Jag har tränat varje vecka", "Som alltid gym två gånger", "Jag hoppar alltid över fredagar, så gym på torsdag",
      "Olen käynyt salilla joka viikko", "Kuten aina, sali kahdesti", "Aina niin väsynyt, sali lauantaille",
    ]);
  });
});

describe("what the lasting words are about", () => {
  it("each activity has the time that is said with it", () => {
    const both = "Stretching five times every week and gym twice this week";
    lasts([both, "From now on, stretching five times. Gym 4 times next week."], { activity: "stretch" });
    doesnt([both, "From now on, stretching five times. Gym 4 times next week.", "From now on golf three times each week", "Gym not every week and stretching every week"]);
    lasts(["Gym 3 times this week, 4 from now on", "4 gym sessions next week, and every week after that", "Tällä viikolla sali kahdesti, jatkossa kolmesti"]);
    doesnt(["Gym 3 times this week, and no salmon from now on", "Tällä viikolla sali kahdesti, jatkossa ei lohta"]);
    lasts(["Matlagning tre gånger varje vecka", "Jatkossa kokkaus kerran viikossa"], { activity: "mealPrep" });
  });

  it("without an activity they are about what was just said", () => {
    lasts(["Four times a week from now on", "Gym 4 times. Keep it like that from now on."]);
    lasts(["Four times a week from now on"], { activity: "stretch" });
    doesnt(["Gym 4 times. Keep it like that from now on."], { activity: "stretch" });
  });

  it("none of it any more is as lasting, and only when they want none", () => {
    const never = ["No gym from now on", "I don't want gym anymore", "Aldrig mer gym", "Ei enää salia jatkossa", "Älä laita salia enää koskaan"];
    lasts(never, { activity: "gym", none: true });
    doesnt(never);
    doesnt(["No gym next week", "Inget gym nästa vecka", "Ei salia ensi viikolla"], { activity: "gym", none: true });
  });

  it("nothing at all says nothing", () => {
    doesnt(["", "OK", undefined, null], {});
  });
});
