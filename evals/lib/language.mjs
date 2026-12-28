/** Which of the three languages a text is in, by its small words. Words that two of them have say nothing. */
const WORDS = {
  en: "the and to of you that with your this not are was will can have or if but done added noted saved removed got from they it's i've there when what next week today tomorrow should would which only also",
  sv: "och att det är inte jag du som på för med den till av har kan om ett din ditt så vill från eller men ska nu klart klar när idag imorgon lagt vill också bara vilken vilka nästa vecka mig dig finns blir sparat tog behöver",
  fi: "ja ei että mutta kun jos niin voin sinun minä tai myös ovat tämä nyt sen oli olen haluat onko vielä kuin sitten tehtävä lisäsin joka mitä ole huomenna tänään tehty selvä kiitos tallensin poistin ensi viikolla viikko ennen jälkeen kello sinulla sinulle vain kaikki",
};
const OF = new Map(Object.entries(WORDS).flatMap(([language, words]) => words.split(" ").map((word) => [word, language])));
/** Finnish says with endings what the others say with small words. */
const FINNISH_ENDING = /(?:ss[aä]|st[aä]|ll[aä]|lt[aä]|lle|ksi|tt[aä]|nsa|nsä|mme|vat|vät|minen|iin|een)$/;

/** @returns "en", "sv" or "fi", or null when too little points to one of them */
export function languageOf(text) {
  const counts = { en: 0, sv: 0, fi: 0 };
  // Titles and quotes may be in another language than what is said about them.
  const said = text.replace(/https?:\/\/\S+/g, " ").replace(/[“”"«»][^“”"«»]{1,120}[“”"«»]/g, " ").toLowerCase();
  for (const word of said.match(/\p{L}+(?:'\p{L}+)?/gu) ?? []) {
    const language = OF.get(word) ?? (word.length > 5 && FINNISH_ENDING.test(word) ? "fi" : null);
    if (language) counts[language] += 1;
  }
  const [[first, most], [, second]] = Object.entries(counts).sort(([, one], [, other]) => other - one);
  return most > 0 && most > second * 1.3 ? first : null;
}
