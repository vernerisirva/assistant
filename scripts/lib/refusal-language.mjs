/**
 * Whether a reply turns down what was asked, in English, Swedish and Finnish.
 *
 * Nothing is done after a reply that isn't a yes, so what a no settles is that
 * the question is closed: a "yes" that comes later is for something else. A
 * question closed by mistake is asked once more, but one left open can take a
 * yes that was never meant for it. So `isPlainNo`, after which the matter is
 * left at that, knows every word of the reply, while any no in it is enough
 * for `isNo`.
 */
import { YES_TO, addsNothing, approvalReplyText, normalizeApprovalText, phrasesIn, plainText, readYes, setOf, withoutDots } from "./approval-language.mjs";
import { clausesOf, isFinnish, isUnsure, saysNo, word } from "./plan-words.mjs";

/** A no whatever the question was. */
const NO = setOf(
  "no|nope|nah|no no|no way|no thanks|no thanks anyway|no thank you|not that|not this|dont|do not|dont do it|dont do that|do not do it|please dont|i dont want it|i dont want that|i dont want to|no need|not needed|cancel|cancel it|cancel that|stop|skip it|skip that|forget it|forget that|forget about it|never mind|nevermind|drop it|scrap it|scrap that|leave it|leave them|leave it be|leave it as is|leave it as it is|leave them as they are|leave everything as it is|leave the tasks|leave the tasks as they are|keep it as it is|keep them as they are|keep the tasks as they are|decline|declined|i decline|reject|reject it|rejected|not approved|do not approve|dont approve|dont change anything|dont change it|dont change them|i changed my mind|ive changed my mind|thanks anyway|hell no|please no|no please|rather not|id rather not|i dont think so|i dont think i want that|lets not|no lets not|no its fine|nah its fine|leave that|leave that one|leave that one alone|leave it alone|let it be|let them be|no longer needed|its not needed|dont bother|no actually|actually no|on second thought no|on second thoughts no|no after all|not after all|hold off|abort|changed my mind|scratch that|skip|decline it|nothing|none of them|none of it|neither|neither of them|not either of them|not that one|not this one",
  "nej|nä|nää|naa|nänä|nej nej|nej tack|nej tack ändå|nej då|nix|absolut inte|gör inte det|gör det inte|gör inget|gör ingenting|ändra inget|ändra ingenting|ändra inte|det behövs inte|behövs inte|avbryt|avbryt det|stopp|stoppa|strunta i det|strunta i den|skit i det|glöm det|hoppa över det|låt det vara|låt dem vara|låt dom vara|låt bli|låt det vara som det är|låt dem vara som de är|behåll det som det är|behåll dem som de är|lämna det|lämna dem|lämna det som det är|lämna dem som de är|jag vill inte|jag vill inte det|jag vill inte ha det|jag ändrade mig|jag har ändrat mig|avböj|godkänner inte|jag godkänner inte|inte godkänt|tack ändå|nej förresten|nej vänta|förresten nej|nej absolut inte|helst inte|jag vill helst inte|inte det|låt den vara|låt den vara som den är|låt det bero|vi låter det vara|vi låter den vara|vi struntar i det|vi skiter i det|strunt i det|skippa|skippa det|skippa den|det är inte nödvändigt|inte nödvändigt|det behöver du inte|det behöver du inte göra|ångrade mig|jag ångrade mig|jag ångrar mig|jag har ångrat mig|ändrade mig|glöm bort det|glöm den|inget av det|ingen av dem|inget av dem|inte någon av dem|lämna den|lämna den som den är|rör inget|rör inte|inte den|inte den där|inte den här",
  "ei|ei ei|eipä|eipä sittenkään|ei kiitos|ei kiitos kuitenkaan|ei käy|ei missään nimessä|ei todellakaan|ei tarvitse|ei tarvii|ei tartte|ei tartte tehdä|ei tehdä|ei tehdä sitä|älä|älä tee|älä tee sitä|älä tee mitään|älä muuta|älä muuta mitään|peru|peru se|perutaan|peruuta|peruuta se|keskeytä|seis|unohda|unohda se|unohda koko juttu|anna olla|antaa olla|anna niiden olla|jätä|jätä se|jätä ne|jätä se sikseen|jätä ennalleen|jätä se ennalleen|jätä ne ennalleen|jätä väliin|jätetään väliin|pidä ennallaan|en halua|en halua sitä|en hyväksy|muutin mieleni|mä muutin mieleni|hylkää|hylätty|kiitos kuitenkin|kiitti kuitenkin|ei sittenkään|ei sitten|ei kuitenkaan|en sittenkään|en haluakaan|en halua sittenkään|en halua kuitenkaan|ei mitään|älä viitsi|älä sittenkään|älä teekään|älä tee sittenkään|ei tarvitse kiitos|ei tarvitse tehdä|ei tarvitse tehdä mitään|ei tarvi|ei tarvis|ei tarvetta|ei tartte kiitos|jätetään|jätetään se|jätetään sikseen|jätetään tekemättä|jätetään se tekemättä|jätä tekemättä|annetaan olla|annetaan sen olla|anna sen olla|anna sen olla noin|antaa sen olla|muutin mielen|muutin mieltäni|mieli muuttui|mieleni muuttui|peruutetaan|perutaan se|hylkään|en hyväksy sitä|ei kumpaakaan|ei kumpikaan|ei mikään niistä|ei mitään niistä|unohda koko homma|skippaa|skippaa se|skipataan|ei sitä|ei tätä|ei tuota",
);

/**
 * What each kind of question (`YES_TO`) asks to do, as "don't delete it", "ta inte bort den" and "älä poistakaan" say it.
 * Finnish has a form of its own after each kind of no: "älä poista", "ei poisteta", "en halua poistaa".
 */
const ACTS = Object.fromEntries(
  Object.entries({
    remove: [
      "delete|deleting|remove|removing|erase|clear|scrap|bin|get|throw|take",
      "ta|tar|radera|raderar|slänga|släng|slänger|plocka|rensa|stryk|stryka",
      "poista|pyyhi|hävitä|tuhoa|ota",
      "poisteta|pyyhitä|hävitetä|tuhota|oteta",
      "poistaa|pyyhkiä|hävittää|tuhota|ottaa|poistavan|poistat|poistaisit",
    ],
    save: [
      "save|saving|store|storing|remember|record|note|add|write|follow|track|watch",
      "spara|sparar|kom|lagra|notera|anteckna|skriv|skriva|lägg|lägga|minns|följ|följa|bevaka",
      "tallenna|muista|merkitse|kirjaa|kirjoita|lisää|laita|pistä|seuraa",
      "tallenneta|muisteta|merkitä|kirjata|kirjoiteta|lisätä|laiteta|seurata",
      "tallentaa|muistaa|merkitä|kirjata|kirjoittaa|lisätä|laittaa|seurata|tallennat|tallentaisit",
    ],
    change: [
      "change|changing|edit|touch|move|moving|update|alter|reschedule|rename|make",
      "ändra|ändrar|rör|röra|flytta|flyttar|byt|byta|uppdatera|gör|göra",
      "muuta|muokkaa|siirrä|koske|vaihda|päivitä|tee",
      "muuteta|muokata|siirretä|vaihdeta|päivitetä|tehdä",
      "muuttaa|muokata|siirtää|koskea|vaihtaa|päivittää|tehdä|muutat|siirrät",
    ],
    create: [
      "create|creating|make|add|adding|put|schedule|post|write",
      "skapa|skapar|lägg|lägga|lägger|gör|göra|sätt|sätta|skriv|skriva",
      "luo|lisää|tee|laita|pistä|kirjoita",
      "luoda|lisätä|tehdä|laiteta|kirjoiteta",
      "luoda|lisätä|tehdä|laittaa|kirjoittaa|luot|lisäät",
    ],
    complete: [
      "complete|close|mark|tick|check|finish",
      "bocka|bockar|markera|markerar|klarmarkera|avsluta|stäng|stänga",
      "kuittaa|merkitse|merkkaa|sulje|ruksaa",
      "kuitata|merkitä|merkata|suljeta|ruksata",
      "kuitata|merkitä|merkata|sulkea|ruksata",
    ],
    reopen: [
      "reopen|open|bring|restore",
      "öppna|öppnar|återöppna|återställ|återställa|ta|tar",
      "avaa|palauta|ota",
      "avata|palauteta|oteta",
      "avata|palauttaa|ottaa",
    ],
  }).map(([does, forms]) => [does, forms.map((words) => setOf(words))]),
);
/** The no that goes with each of those forms. */
const NOT = ["dont|not|never|didnt", "inte|ej", "älä|älkää|äläkä", "ei|eikä", "en|emme|ei"].map((words) => setOf(words));
/** Leaves things as they are, which is a no to changing or removing them. To "Shall I save it?", "keep it" is a yes. */
const KEEP = setOf(
  "keep|keeps|keeping|kept|stay|stays|leave",
  "behåll|behåller|behålla|kvar|stanna|stannar",
  "pidä|pidän|pidetään|säilytä|säilytän|säilytetään|jätä|jätän|jätetään|jäädä|jää|jääköön",
);
/** "Let it be", "låt den ligga", "anna sen olla". */
const [LET, BE] = [setOf("let|låt", "anna|annetaan|antaa|saa|saavat"), setOf("be|vara|ligga|stå|olla")];
const YES_IS_KEEPING = new Set(["save", "create"]);
const AWAY = setOf("out|away|off|bort|borta|pois");
/** Whoever still needs it doesn't want it gone. */
const NEED = setOf("need|needs|use|using", "behöver|behövs|använder", "tarvitsen|tarviin|tarvin|tarvitaan|käytän");
const IT = setOf("it|that|them|this|one", "den|det|dem|dom", "se|sen|sitä|ne|niitä|tätä|tuota|tota");
/** What stands around these words and changes nothing about them. */
const SMALL = setOf(
  "it|its|that|thats|this|them|these|those|one|ones|the|task|tasks|please|pls|and|after|all|yet|now|then|just|for|any|anything|of|actually|you|to|i|ill|id|im|we|lets|want|need|have|would|should|must|can|do|be|is|are|as|rather|really|still|anymore|on|in|my|list|let|there|here|where|both|either|today|while|a|thanks|thank|hey|oh|so|too|well|rid|out|away|off|up|down|back|done|open|again|alone",
  "den|det|dem|dom|denna|detta|här|där|uppgiften|uppgifterna|uppgift|snälla|och|är|du|ni|jag|vi|att|vill|ska|skall|får|kan|måste|behöver|bort|in|till|ner|upp|om|ihåg|på|i|listan|från|nu|än|ännu|då|ändå|bara|hellre|helst|fortfarande|så|länge|tills|vidare|vara|stå|ligga|ha|som|tack|gärna|båda|alla|några|någon|något|igen|klar|av|faktiskt|förresten|trots|allt|öppen|låt",
  "se|sen|sitä|ne|niitä|niiden|niistä|tämä|tämän|tätä|tää|toi|ton|tota|tuo|tuon|tuota|siitä|tehtävä|tehtävää|tehtävän|ja|pois|vielä|nyt|sitten|sittenkin|kuitenkin|enää|vaan|vain|mieluummin|minä|mä|mää|sinä|sä|me|halua|haluaisi|haluaisin|aio|että|saa|saavat|voi|voivat|on|olla|ole|kiltti|listalla|listalta|listalle|siellä|sieltä|sinne|siinä|siihen|rauhassa|rauhaan|ennallaan|ennalleen|tallessa|valmiiksi|tehdyksi|uudelleen|uudestaan|kiitos|kiitti|ihan|molemmat|kaikki|mitään|väliin|noin|näin|anna|annetaan|antaa|tarvitse|tarvii|tarvi|tartte|kannata",
);
/** "No keep it", as it is typed without the comma. */
const NO_FIRST = /^(?:(?:no|nope|nah|nej|na|naa|ei|eiku|eikun|oh|hmm|hm|wait|actually|vanta|forresten|hei|hey|okay|ok|well) )+/u;

/** Whether a clause says not to do what was asked, or to leave it as it is, and holds nothing else. */
function saysNotTo(clause, does) {
  const said = withoutDots(normalizeApprovalText(clause)).replace(/^no need to(?= )/u, "dont");
  return [said, said.replace(NO_FIRST, "")].some((text) => {
    const words = text.split(" ").filter(Boolean);
    // Finnish joins its "after all" to the word, "älä poistakaan", and has an ending for being told politely: "älkää poistako".
    const isIn = (set) => (one) => set.has(one) || set.has(one.replace(/(?:kaan|ko)$/u, ""));
    const has = (set) => words.some(isIn(set));
    const isOnly = (...sets) => words.every((one) => [SMALL, ...sets].some((set) => isIn(set)(one)));
    if ((ACTS[does] ?? []).some((act, index) => isOnly(act, NOT[index]) && has(act) && has(NOT[index]) && !has(KEEP))) return true;
    if (NOT.some(has) || has(AWAY)) return false;
    return (!YES_IS_KEEPING.has(does) && isOnly(KEEP) && (has(KEEP) || (has(LET) && has(BE)))) || (does === "remove" && isOnly(NEED) && has(NEED) && has(IT));
  });
}

// --- The reply -------------------------------------------------------------------

const isQuestion = (text) => /[?？]/u.test(text);
const HUM = setOf("hmm|hm|eh|uh|um|wait|sorry", "vänta|förlåt|öh", "oota|odota|anteeksi");
const isFiller = (phrase) => addsNothing(phrase) || HUM.has(phrase);
const holdsOnlyFiller = (text) => phrasesIn(text, (phrase) => (isFiller(phrase) ? "filler" : null)).length > 0;
/** Made of the phrases of a no alone. */
const isMadeOfNo = (text) => phrasesIn(text, (phrase) => (NO.has(phrase) ? "no" : isFiller(phrase) ? "filler" : null)).some(({ kind }) => kind === "no");
const WELL = word("(?<=^no )(?:hyvä|kiva|hienoa?|joo|juu|okei|selvä|sitten?|siis|kyllä|totta)");
/** The reply with its no said once, "nooo" and 👎 too, and without the Finnish "no" that is a "well": "no hyvä", "no niin". */
function asSaid(reply) {
  const text = plainText(reply).replace(/👎|❌|🚫|🛑/gu, " no ").replace(/(?<!\p{L})(n)o{2,}(?!\p{L})|(?<!\p{L})(n)e{2,}j+(?!\p{L})|(?<!\p{L})(e)i{2,}(?!\p{L})/giu, (_, no, nej, ei) => (no ? `${no}o` : nej ? `${nej}ej` : `${ei}i`)).trim();
  return isFinnish(text) || WELL.test(text) ? text.replace(/^no(?= )/iu, "").trim() : text;
}
/** What an agreeing clause looks like, also after the "no" that Swedes begin a sentence with: "nej det ser bra ut". */
const isYes = (clause, does) => [clause, withoutDots(normalizeApprovalText(clause)).replace(NO_FIRST, "")].some((text) => readYes(text, YES_TO[does]) !== null);

/**
 * A no and nothing else: "no thanks", "nej, behåll den", "ei, älä poista sitä". "No, make it Sunday" is a change, and "not
 * now" isn't an answer yet.
 * @param does what the question asks to do, a key of `YES_TO`; without it, only a no to anything counts
 */
export function isPlainNo(reply, does) {
  const text = asSaid(reply);
  if (isMadeOfNo(text)) return true;
  if (approvalReplyText(text) === null) return false;
  const clauses = clausesOf(text).map((clause) => (isMadeOfNo(clause) || saysNotTo(clause, does) ? "no" : holdsOnlyFiller(clause) ? "filler" : null));
  return clauses.includes("no") && !clauses.includes(null);
}

// Turned down without a "no" in it, or put off, which closes a question just as well: it has to be asked again then.
const DROPPED = word(
  [
    "cancel|skip|abort|decline|reject|wrong (?:one|task)|(?:drop|forget|leave) (?:it|that|them|about)|never ?mind|changed? my mind|hold off|later|(?:an)?other time|some other time",
    "avbryt|skippa|strunta?|fel uppgift|skit i|glöm|hoppa över|låt (?:den|det|dem|dom)|(?:ång|änd)ra(?:r|t|de)? mig|senare|en annan gång|avvakta",
    "peru|perutaan|peruuta|väärä|skippaa|unohda|anna (?:\\p{L}+ )?olla|antaa (?:\\p{L}+ )?olla|jätetään|muutin miel\\p{L}+|miele?ni muuttui|myöhemmin|toiste|hylkään?",
  ].join("|"),
);
const KEPT = word("keep(?:ing)? (?:it|that|this|them|these|the|both|all|my)|(?:it|that|they) stays?|still (?:need|use)|behåll(?:a|er)?|behöver (?:den|det|dem|dom)|pidä|pidän|pidetään|säilyt\\p{L}+|jätä|tarvitsen|tarviin|tarvin");
// "I don't need it any more" gives the reason to remove it.
const NOT_NEEDED = word(
  "(?:do not|don't|dont|no longer|never|not) (?:\\p{L}+ )?(?:need|use)|behöver (?:\\p{L}+ ){0,2}(?:inte|ej)|(?:inte|ej) (?:längre )?(?:behöv|använd)\\p{L}*|en (?:enää )?(?:tarvitse|tarvi|tarvii|käytä)|ei (?:enää )?(?:tarvita|käytetä)|useless|pointless|onödig\\p{L}*|turha\\p{L}*",
);
const NO_IDEA = word("no idea|ingen aning|ei (?:mitään )?(?:hajua\\p{L}*|aavistusta\\p{L}*)");

/**
 * Whether there is a no in the answer to a question, whatever else it says: "no, I still need it", "not now", "nej, ta
 * söndag istället". Someone who asks back, isn't sure, or says yes as well has not turned it down yet.
 */
export function isNo(reply, does) {
  const text = asSaid(reply);
  if (isPlainNo(text, does)) return true;
  const clauses = clausesOf(text);
  if (isQuestion(text)) return clauses.length > 1 && isPlainNo(clauses[0], does);
  // "Yes. No wait, keep it": the last word counts.
  if (clauses.length > 1 && isPlainNo(clauses.at(-1), does)) return true;
  if (clauses.some((clause) => isYes(clause, does))) return false;
  return clauses.some((clause) => {
    if (isUnsure(clause) || NO_IDEA.test(clause) || (does === "remove" && NOT_NEEDED.test(clause))) return false;
    return saysNo(clause) || DROPPED.test(clause) || (!YES_IS_KEEPING.has(does) && KEPT.test(clause));
  });
}

/**
 * Whether something the user wrote in the chat turned a question down, though nobody passed it on as the answer.
 * @param isNext it was the first thing they wrote after the question. A bare "no" in a later message is for what they were
 *   asked last, and only one that says what not to do is for this
 */
export function turnsDown(message, does, { isNext }) {
  const text = asSaid(message);
  const clauses = clausesOf(text);
  if (isQuestion(text) ? !isNext : clauses.some((clause) => isYes(clause, does))) return false;
  if (isQuestion(text)) return isNo(text, does);
  return clauses.some((clause) => (isNext && isPlainNo(clause, does)) || saysNotTo(clause, does));
}
