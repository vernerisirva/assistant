/**
 * How the user's own words are read when a weekly plan checks what they asked
 * for, in English, Swedish and Finnish: where one thing said ends and the next
 * begins, and whether what is said is a no.
 */

/** A pattern for whole words, in any language: `\b` only knows English letters. */
export const word = (body) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "iu");

// A clause ends at punctuation, and where the user goes on to something else: a "but", the "so" and "because" that join a
// request to its reason, or an "and" or a "please" with a request of its own ("… and I want you to", "… can you").
const NEXT_CLAUSE = new RegExp(
  [
    "[,;:.!?\\n()]|\\s[–—-]\\s",
    "(?<!\\p{L})(?:but|so(?! that)|then|because|since|men|så|därför|eftersom|mutta|vaan|joten|niin|koska)(?!\\p{L})",
    "(?<!\\p{L})(?:and|och|ja)(?=\\s+(?:i|we|please|now|then|want|need|can|could|would|jag|vi|vill|behöver|kan|snälla|nu|haluan|haluaisin|haluamme|voisit\\p{L}*|voit\\p{L}*|nyt|sitten)(?!\\p{L}))",
    "(?<!\\p{L})(?=(?:please|(?:can|could|would|will) you|snälla|(?:kan|skulle) du|voi(?:si)?tko)(?!\\p{L}))",
  ].join("|"),
  "iu",
);

/** What a message says, one thing at a time: a "no" in one clause says nothing about the next. */
export function clausesOf(text) {
  return String(text ?? "").split(NEXT_CLAUSE).filter((clause) => clause?.trim());
}

const NO = word(
  [
    "no|not|never|cannot|\\p{L}+n['’]t|(?:do|does|did|ca|wo|is|are|was|should|would|could|need|have|has)nt|nobody|no[- ]one|none|nothing|nope|nah",
    "without|instead of|rather than|avoid\\p{L}*|refrain\\p{L}*|stop|hardly|barely|unnecessary|needless|pointless",
    "nej|nä|nää|inte|ej|aldrig|ingen|inget|inga|ingenting|utan|i ?stället för|slipp\\p{L}*|undvik\\p{L}*|sluta|låt(?:er)? bli|onödigt|knappast",
    "ei|eikä|eivät|et|emme|ette|enkä|etkä|emmekä|älä|äläkä|älkää|ilman|väl(?:tä|ttä)\\p{L}*|lopeta|turha\\p{L}*|tuskin",
  ].join("|"),
);
// "En" is Finnish for "I don't", and Swedish for "a": "en ny plan", "en hel runda".
const FINNISH_NO = word("en");
const SWEDISH = word("jag|vi|du|och|att|på|för|av|till|med|är|nästa|ny|nya|nytt|hel|hela|halv|halva|veck\\p{L}*|\\p{L}*dag(?:en|ar|arna)?|gång\\p{L}*|rund\\p{L}*|\\p{L}*tim(?:me|mar)");
// Asked as a "couldn't you", a request is no less of one.
const POLITE = word("why (?:don|can|couldn)['’]?t (?:you|we)|why not|(?:can|couldn|won|wouldn)['’]?t (?:you|we)|(?:kan|kunde|skulle) (?:du|vi) inte|varför inte|miksi (?:et|emme)");

/** Whether a clause says no to something, or with `end` to what stands there: "I don't think we should | re-plan the week". */
export function saysNo(clause, end = clause.length) {
  const before = clause.slice(0, end).replace(new RegExp(POLITE.source, "giu"), " ");
  return NO.test(before) || (FINNISH_NO.test(before) && !SWEDISH.test(clause));
}
