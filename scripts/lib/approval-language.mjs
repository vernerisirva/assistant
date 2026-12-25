/**
 * Whether a reply is a plain yes to the question that is open, in English,
 * Swedish and Finnish.
 *
 * A yes can come in several parts: "Yes, looks good", "Ja tack, kör på", "Joo,
 * näyttää hyvältä". It counts only when every part of it is known: a yes, or a
 * word that adds nothing to one, such as "please". So there is no list of what
 * is refused. A question, a condition, a "but", a change or a no holds words
 * that no yes has, and the reply is something to ask about.
 *
 * A yes says nothing about what it is for. That is up to whoever asked: see
 * `checkConsent` in shown-proposal.mjs.
 */
export const approvalLanguagePolicy = {
  mode: "flexible-explicit",
  requiresPendingApprovalPrompt: true,
  acceptedExamples: [
    "approve",
    "ok",
    "okay",
    "that's ok",
    "yes do it",
    "yes, looks good",
    "ja, det ser bra ut",
    "joo, näyttää hyvältä",
    "go ahead",
    "proceed",
    "sounds good",
    "looks good",
    "sure",
  ],
  rejectedExamples: [
    "no",
    "do not approve",
    "stop",
    "cancel",
    "is that ok?",
    "maybe ok",
    "yes, but move gym to friday",
  ],
};

// --- The words of a yes ----------------------------------------------------------

/** Phones drop the dots: "lagg till", "nayttaa hyvalta". */
export const withoutDots = (text) => text.replace(/[äå]/g, "a").replace(/ö/g, "o");
const setOf = (...phrases) => new Set(phrases.join("|").split("|").map(withoutDots));
const whole = (...bodies) => new RegExp(`^(?:${bodies.map(withoutDots).join("|")})$`, "u");

const YES_FI = setOf(
  "joo|juu|jep|jeps|jees|jess|kyllä|kyl|kyl maar|no kyllä|no kyl maar|no totta kai|no tottakai|totta kai|tottakai|tietysti|tietenkin|todellakin|ehdottomasti|selvä|okei|hyvä on|hyväksyn|hyväksyn sen|hyväksyn tämän|hyväksy|hyväksy se|hyväksy tämä|hyväksytty|hyväksytään|vahvistan|vahvistettu|haluan|haluun|voit|saat|se on ok|tämä on ok|tää on ok",
  "tee se|tee vaan|tee niin|tee noin|tee näin|tee toi|tee tuo|tee tämä|tee tää|tehdään niin|tehdään noin|tehdään näin|niin tehdään|noin tehdään|näin tehdään|tehdään se|otetaan se|otetaan tämä|otetaan tää|toteuta|toteuta se|toteuta vaan|jatka|anna mennä|anna palaa|hoida|hoida homma|lyö lukkoon|siitä vaan|mee vaan|mene vaan|mennään vaan|menoksi|sinne vaan|laita vaan|pistä vaan|laita menemään|pistä menemään|näillä mennään|mennään näillä|näin mennään|mennään näin|sillä mennään|mennään sillä|tällä mennään|mennään tällä",
  "käy|käy hyvin|käy oikein hyvin|käy mulle|käy minulle|mulle käy|se käy|tämä käy|tää käy|se käy hyvin|se käy oikein hyvin|kelpaa|kelpaa hyvin|kelpaa mulle|sopii|sopii hyvin|sopii mainiosti|sopii mulle|sopii minulle|mulle sopii|se sopii|se sopii hyvin|passaa|passaa mulle|mulle passaa|toimii|toimii hyvin|toimii mulle|toimii minulle",
  "just noin|juuri noin|juurikin noin|just näin|juuri näin|juurikin näin|just niin|juuri niin|juurikin niin|just sitä|sitä just|juuri sitä|just sitä halusin|sitä just halusin|juuri sitä halusin",
);
const YES = setOf(
  "approve|approve it|approve this|approve that|approved|i approve|i approve it|i approve this|confirm|confirmed|i confirm|agreed|i agree|ok|okay|okey dokey|okie dokie|thats ok|thats okay|that is ok|that is okay|thats is ok|alright|all right|aight|yes|yess|yes i do|yes i would|yep|yeah|yup|aye|ya|sure|sure thing|for sure|of course|absolutely|totally|definitely|affirmative|by all means|bet|you bet|lgtm",
  "go|go ahead|go ahead with it|go ahead with that|go for it|go on|go on then|crack on|proceed|do it|do so|do that|please do|lets|lets do it|lets do that|lets go|lets go with that|lets go with it|make it happen|you can|you may|you can do that|save away|good to go|ship it",
  "fine|thats fine|that is fine|all good|good by me|good with me|ok by me|ok with me|ok for me|okay by me|okay with me|okay for me|fine by me|fine with me|all good from my side|good from my side|that works|works for me|that works for me|sounds like a plan",
  "exactly|exactly that|exactly like that|thats exactly it|thats the one|thats right|thats exactly right|thats correct|spot on|thats spot on|thats what i want|thats what i wanted|thats what i meant|correct|id like that|id love that|im happy with that|im happy with it|im happy with this|im fine with that|im ok with that|im good with that|that would be great|that would be lovely|that would be perfect",
  "ja|japp|jepp|jajamän|jajamensan|jo|jodå|jadå|jo men visst|jo men absolut|jo men det är klart|jo men det låter bra|javisst|visst|absolut|självklart|såklart|det är klart|klart det|gärna|gärna det|okej|okei|oki|oki doki|okidoki|det är ok|det är okej|det är ok för mig|det är okej för mig|ok för mig|okej för mig|godkänn|godkänn det|godkänn den|godkänn det här|godkänt|godkänd|godkänns|godkänner|jag godkänner|jag godkänner det|jag godkänner det här",
  "kör|kör på|kör på det|kör bara|kör du|kör hårt|kör vi|då kör vi|så kör vi|nu kör vi|vi kör|vi kör på det|det kör vi på|gör det|gör det du|gör så|vi gör så|så gör vi|då gör vi så|då gör vi det|vi gör det|det gör vi|det kan du göra|det får du|det får du gärna|det vill jag|det vill jag gärna|fixa det|in med den|in med det|sätt in den|sätt in det",
  "det går bra|det går jättebra|det går fint|det funkar|det funkar bra|det funkar fint|det funkar utmärkt|det funkar för mig|funkar för mig|det blir bra|blir bra|det blir jättebra|det blir toppen|det blir perfekt|det blir bra så|det stämmer|det stämmer bra|helt rätt|det är rätt|det är helt rätt|precis|precis så|exakt|exakt så|så vill jag ha det|precis så vill jag ha det",
  ...YES_FI,
);
// "Looks good to me", "det ser jättebra ut", "se näyttää tosi hyvältä", "hyvältä kuulostaa". "Seems" and "vaikuttaa" are doubts.
const VERDICT = whole(
  "(?:(?:that|this|it|the plan|everything|all(?: of (?:it|that))?)(?: all)? )?(?:looks?|sounds?)(?: (?:really|very|absolutely|all|exactly))? (?:good|great|perfect|right|fine|nice|lovely|excellent|brilliant|awesome|amazing|fantastic|wonderful|solid|spot on|ideal|correct|ok|okay)(?: (?:to|for) me| to go)?",
  "(?:(?:det|den|allt|planen)(?: här| där)? )?(?:ser|låter|känns)(?: (?:ju|verkligen|riktigt|väldigt|jätte|mycket|helt|precis))? (?:bra|jättebra|superbra|skitbra|asbra|toppen|perfekt|fint|jättefint|finfint|utmärkt|kanon|klockrent|kalas|prima|strålande|fantastiskt|grymt|nice|najs|rätt|okej|ok)(?: ut)?(?: (?:för|enligt) mig| tycker jag| det(?: här)?)?",
  "(?:(?:se|tämä|tää|toi|tuo|kaikki|suunnitelma|(?:mun|minun) mielestä) )?(?:näyttää|kuulostaa)(?: (?:tosi|oikein|todella|erittäin|juuri|just|aivan))? (?:hyvältä|hyvält|hyvälle|täydelliseltä|loistavalta|mahtavalta|upealta|mainiolta|oikealta|kivalta)(?: (?:mulle|minulle|minusta|musta|(?:mun|minun) mielestä))?",
  "(?:(?:tosi|oikein|todella|erittäin|aivan) )?(?:hyvältä|hyvält|täydelliseltä|loistavalta|mahtavalta|mainiolta|oikealta) (?:näyttää|kuulostaa)",
);

const FILLER_FI = setOf(
  "kiva|kivaa|hienoa|hieno|hyvä|oikein hyvä|ole hyvä|täydellistä|täydellinen|loistavaa|loistava|aivan loistava|mahtavaa|mahtava|upeaa|upea|mainiota|huippua|oujee|hyvä suunnitelma|hyvä idea|hyvä homma|kunnossa|kaikki kunnossa|kaikki ok|vaan|vaa|vain|nyt|sitten|hyvä näin|on hyvä|se on hyvä|tämä on hyvä|tää on hyvä|näin on hyvä",
);
/** Adds nothing to a yes, and is none by itself. */
const FILLER = setOf(
  "please|pls|perfect|perf|great|nice|good|cool|lovely|brilliant|awesome|amazing|excellent|wonderful|sweet|super|love it|good plan|great plan|good idea|great idea|good job|nice one|well done|thats great|thats perfect|thats lovely|thats grand|thats good|thats it|this is good|this is great|this is perfect|this is fine|its good|its great|its perfect|its fine|its ok|its okay|then|now|k|hilla",
  "snälla|toppen|perfekt|bra|jättebra|superbra|skitbra|asbra|fett bra|fint|snyggt|najs|kanon|klockrent|grymt|härligt|kalas|prima|underbart|utmärkt|strålande|bra plan|bra idé|bra jobbat|jag är nöjd|varsågod|bara|nu|då|det är bra|det är jättebra|det är toppen|det är perfekt",
  ...FILLER_FI,
);
const THANKS_FI = setOf("kiitos|kiitti|kiitos paljon|suuri kiitos|kiitos avusta");
// "Oh ok", "well, fine", "ok thanks" and "det går bra tack" take note, give in or turn something down; "oh yes, please" agrees.
const MUTTER = setOf(
  "oh|ah|aha|mm|mhm|mm hm|well|right|omg|aa|jaa|nåjo",
  "thanks|thank you|thx|ty|thanks a lot|thanks so much|thank you so much|many thanks|thanks for that|thanks for the help|thank you for the help",
  "tack|tack så mycket|tusen tack|stort tack|tack för det|tack för hjälpen",
  ...THANKS_FI,
);
const TEPID = setOf(
  "ok|okay|okey dokey|okie dokie|thats ok|thats okay|that is ok|that is okay|thats is ok|alright|all right|aight|fine|thats fine|that is fine|all good|totally",
  "okej|okei|oki|oki doki|okidoki|jo|visst|det är ok|det är okej|det är ok för mig|det är okej för mig|ok för mig|okej för mig|det går bra|det går fint|det går jättebra|selvä|hyvä on|kyl|se on ok|tämä on ok|tää on ok",
);
// Made of the words of a yes, and none: "it works now" only tells.
const NO_YES = setOf("just ok|just okay|just fine|just great|just perfect|all good now|that works now|bara okej|bara ok|det funkar nu|nu funkar det|det går bra nu|toimii nyt|nyt toimii|se toimii nyt|nyt se toimii");
// "Yes and" isn't finished. "Ja" is a yes in Swedish, and "and" after a word in Finnish.
const AND = setOf("and|just|och");
const FINNISH = new Set([...YES_FI, ...FILLER_FI, ...THANKS_FI]);
// "The plan here looks really good for me."
const LONGEST = 9;

// Turning something down. Nothing is done after a reply that isn't a yes, so this only settles that the question is closed.
const NO = setOf(
  "no|nope|nah|no no|no way|no thanks|no thanks anyway|no thank you|not that|not this|dont|do not|dont do it|dont do that|do not do it|please dont|i dont want it|i dont want that|i dont want to|no need|not needed|cancel|cancel it|cancel that|stop|skip it|skip that|forget it|forget that|forget about it|never mind|nevermind|drop it|scrap it|scrap that|leave it|leave them|leave it be|leave it as is|leave it as it is|leave them as they are|leave everything as it is|leave the tasks|leave the tasks as they are|keep it as it is|keep them as they are|keep the tasks as they are|decline|declined|i decline|reject|reject it|rejected|not approved|do not approve|dont approve|dont change anything|dont change it|dont change them|i changed my mind|ive changed my mind|thanks anyway",
  "nej|nä|nänä|nej nej|nej tack|nej tack ändå|nej då|nix|absolut inte|gör inte det|gör det inte|gör inget|gör ingenting|ändra inget|ändra ingenting|ändra inte|det behövs inte|behövs inte|avbryt|avbryt det|stopp|stoppa|strunta i det|strunta i den|skit i det|glöm det|hoppa över det|låt det vara|låt dem vara|låt dom vara|låt bli|låt det vara som det är|låt dem vara som de är|behåll det som det är|behåll dem som de är|lämna det|lämna dem|lämna det som det är|lämna dem som de är|jag vill inte|jag vill inte det|jag vill inte ha det|jag ändrade mig|jag har ändrat mig|avböj|godkänner inte|jag godkänner inte|inte godkänt|tack ändå",
  "ei|ei ei|ei kiitos|ei kiitos kuitenkaan|ei käy|ei missään nimessä|ei todellakaan|ei tarvitse|ei tarvii|ei tartte|ei tartte tehdä|ei tehdä|ei tehdä sitä|älä|älä tee|älä tee sitä|älä tee mitään|älä muuta|älä muuta mitään|peru|peru se|perutaan|peruuta|peruuta se|keskeytä|seis|unohda|unohda se|unohda koko juttu|anna olla|antaa olla|anna niiden olla|jätä|jätä se|jätä ne|jätä se sikseen|jätä ennalleen|jätä se ennalleen|jätä ne ennalleen|jätä väliin|jätetään väliin|pidä ennallaan|en halua|en halua sitä|en hyväksy|muutin mieleni|mä muutin mieleni|hylkää|hylätty|kiitos kuitenkin|kiitti kuitenkin",
);

/** What is a yes only to a question about just that: "Yes, save it". It never counts for another kind of question. */
export const YES_TO = Object.freeze({
  save: setOf(
    "save|save it|save that|save this|save them|store it|store that|remember it|remember that|remember this|keep it|record it",
    "spara|spara den|spara det|spara det här|spara dem|spara dom|spara gärna|kom ihåg det|kom ihåg den|kom ihåg det här",
    "tallenna|tallenna se|tallenna tämä|tallenna tää|tallenna ne|tallenna vaan|muista se|muista tämä",
  ),
  follow: setOf("follow it|start|start following|start following it|följ den|börja|börja följa den|bevaka den|seuraa sitä|aloita|aloita seuranta|ala seurata sitä"),
  remove: setOf("delete|delete it|remove|remove it|get rid of it", "ta bort|ta bort den|ta bort det|radera|radera den|radera det", "poista|poista se|poista vaan|poista pois|poista se pois|saa poistaa"),
  change: setOf(
    "change it|change them|make the change|make the changes|make these changes|make those changes|do the changes|approve the changes|i approve the changes",
    "ändra det|ändra den|ändra dem|ändra dom|gör ändringen|gör ändringarna|godkänn ändringarna|jag godkänner ändringarna",
    "muuta se|muuta ne|tee muutos|tee muutokset|tee ne|hyväksy muutokset|hyväksyn muutokset|hyväksyn muutoksen",
  ),
  create: setOf(
    "create it|create them|create these|create them all|create the plan|create the tasks|add them|add them all|add the tasks|put them in|put them in todoist|i approve the plan|approve the plan",
    "skapa den|skapa dem|skapa dom|skapa planen|skapa uppgifterna|lägg in den|lägg in det|lägg in dem|lägg in dom|lägg in uppgifterna|lägg till dem|godkänn planen|jag godkänner planen",
    "luo se|luo ne|luo vaan|luo tehtävät|luo suunnitelma|lisää ne|lisää vaan|lisää tehtävät|laita ne todoistiin|hyväksy suunnitelma|hyväksyn suunnitelman",
  ),
});

// What a yes to more than one question says instead of "it": how many, the words, and what "to them" is.
const SEVERAL = [
  [2, "both|both of them|them both|båda|båda två|bägge|molemmat|kumpikin", "to both|to both of them|till båda|till bägge|molempiin|molemmille|kumpaankin"],
  [3, "all three|all 3|alla tre|kaikki kolme", "to all three|to all 3|till alla tre|kaikkiin kolmeen|kaikille kolmelle"],
  [Infinity, "all|all of them|them all|everything|alla|allihop|allihopa|allt|kaikki|ihan kaikki", "to all|to all of them|to everything|till alla|till allihop|till allt|kaikkiin|kaikille|kaikkeen"],
].map(([count, words, to]) => ({ count, words: words.split("|"), to: to.split("|") }));
const IT = /(?<!\p{L})(?:it|them|den|det|dem|dom|se|ne)(?!\p{L})/u;

// Said the other way round from what it means.
const loose = (body) => body.replace(/ä/g, "[äa]").replace(/ö/g, "[öo]").replace(/å/g, "[åa]");
const IRONIC = new RegExp(
  `(?<!\\p{L})(?:${loose(
    [
      "yeah,? right|as if|oh,? (?:great|sure|wonderful|joy|perfect|yeah|fantastic|brilliant)|sure,? (?:because|cause|why not)|because (?:that|it) (?:worked|went|helped)|what could (?:possibly )?go wrong|just what i need(?:ed)?|like that(?:'ll| will| would)? (?:help|work)",
      "jo,? (?:visst|tjena|säkert|tack så mycket)|jaja|ja,? ja|visst,? (?:för|eftersom)|eller hur|som om|precis vad jag behöv\\p{L}*",
      "joo,? ?joo|joopa joo|juu,? ?juu|just joo|(?:joo|juu),? just(?!,? \\p{L})|just niin varmaan|joo varmaan|varmaan joo|no niinpä(?: niin)?|kyllä varmaan|vai niin|ihan kuin|juuri mitä tarvits\\p{L}*",
    ].join("|"),
  )})(?!\\p{L})|🙄|😒|🤨|🤡|👎|❌|🚫|🛑|(?<!\\S)/s(?!\\S)`,
  "iu",
);

// --- The reply -------------------------------------------------------------------

// A question mark in any script, an ellipsis, or two or more dots in a row:
// "ok？", "ok ❓", "ok…" and "ok..." ask or hesitate just like "ok?".
const QUESTION_OR_HESITATION = /[?¿؟⸮‽⁇⁈⁉❓❔？]|…|\.{2,}/u;
// The only emoji that may accompany a plain approval: 👍 (any skin tone), 👌, ✅, ✔ and ☑.
const POSITIVE_EMOJI = /\u{1F44D}[\u{1F3FB}-\u{1F3FF}]?|\u{1F44C}[\u{1F3FB}-\u{1F3FF}]?|\u2705|\u2714|\u2611/gu;
// Joy adds nothing to a yes and takes nothing from it; any other picture is something to ask about.
const JOY = /[\u{1F525}\u{1F4AA}\u{1F64C}\u{1F64F}\u{1F44F}\u{1F389}\u{1F4AF}\u{1F680}\u{1F60A}\u{1F60D}\u{1F60E}\u{1F600}\u{1F601}\u{1F603}\u{1F604}\u{1F973}\u{1F929}\u{1FAE1}\u2728]\uFE0F?/gu;
// "Yes," and "ok -" break off.
const BREAKS_OFF = /[,–-]\s*$/u;
// What is left of a plain reply: letters, digits, spaces and . , ! ' ’ ‘ -
const PLAIN_REPLY = /^[\p{L}\p{M}\p{N}\s.,!'’‘-]*$/u;

/**
 * The reply's words in comparable form, or null when the reply is not plain.
 * The raw text is checked before normalization, because normalizing alone would
 * turn "ok？", "ok…" and "ok 👎" into "ok". Any other emoji, symbol or
 * emoticon (":/", "🤔", "❌") makes the reply something to ask about, not an
 * approval.
 */
export function approvalReplyText(message) {
  if (message === undefined || message === null) return null;
  const raw = String(message).normalize("NFC").trim();
  if (!raw || raw.length > 240 || QUESTION_OR_HESITATION.test(raw)) return null;
  const words = raw.replace(/\uFE0F/g, "").replace(POSITIVE_EMOJI, " ");
  if (!PLAIN_REPLY.test(words)) return null;
  return normalizeApprovalText(words) || null;
}

/** The text as it was typed, with one kind of apostrophe and nothing invisible in it. */
export const plainText = (reply) => String(reply ?? "").normalize("NFC").replace(/[‘’`´]/g, "'").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim();

/** Whether the reply says yes and means no: "yeah right", "jo tjena", "joo joo". */
export const isIronic = (reply) => IRONIC.test(plainText(reply));

/**
 * A yes and nothing else, whichever way it is put together.
 * @param own what is a yes to this one question only, such as "delete it" (`YES_TO`)
 */
export function isPlainYes(reply, own = []) {
  if (isIronic(reply) || BREAKS_OFF.test(plainText(reply))) return false;
  // "Yesss" and "jepppp" are said with feeling; "jaaa" is a hesitation, so vowels stay as they are.
  const text = String(reply ?? "").replace(JOY, " ").replace(/([b-df-hj-np-tv-z])\1{2,}/giu, "$1");
  const ownYes = new Set([...own].map((phrase) => withoutDots(normalizeApprovalText(phrase))));
  const kindOf = (phrase) => {
    if (NO_YES.has(phrase)) return "none";
    if (AND.has(phrase)) return "and";
    if (YES.has(phrase) || ownYes.has(phrase) || VERDICT.test(phrase)) return "yes";
    return MUTTER.has(phrase) ? "mutter" : FILLER.has(phrase) ? "filler" : null;
  };
  const phrases = phrasesIn(text, kindOf, Math.max(LONGEST, ...[...ownYes].map((phrase) => phrase.split(" ").length)));
  phrases.forEach((part, index) => {
    if (part.phrase === "ja" && FINNISH.has(phrases[index - 1]?.phrase)) part.kind = "and";
  });
  const kinds = new Set(phrases.map(({ kind }) => kind));
  if (kinds.has("none") || phrases.at(-1)?.kind === "and") return false;
  const yes = phrases.filter(({ kind }) => kind === "yes").map(({ phrase }) => phrase);
  // "Yep yep" says nothing yet; "yep yep, do it" does.
  const isRepeated = (phrase) => yes.indexOf(phrase) !== yes.lastIndexOf(phrase);
  if (kinds.has("mutter") || yes.some(isRepeated)) return yes.some((phrase) => !TEPID.has(phrase) && !isRepeated(phrase));
  return yes.length > 0;
}

/**
 * A yes, and what it says it is for.
 * @param own as in `isPlainYes`
 * @returns null when it is no plain yes; else `named`, whether it says what to do ("delete it"), so that it answers no other
 *   kind of question, and `count`, how many questions it answers: 1, 2 for "both", Infinity for "all of them"
 */
export function readYes(reply, own = []) {
  if (isPlainYes(reply)) return { named: false, count: 1 };
  if (isPlainYes(reply, own)) return { named: true, count: 1 };
  for (const { count, words, to } of SEVERAL) {
    if (isPlainYes(reply, [...words, ...to])) return { named: false, count };
    const ofAll = [...own].filter((phrase) => IT.test(phrase)).flatMap((phrase) => words.map((word) => phrase.replace(IT, word)));
    if (isPlainYes(reply, [...own, ...words, ...to, ...ofAll])) return { named: true, count };
  }
  return null;
}

/** A no and nothing else: "no thanks", "nej, låt det vara", "ei, anna olla". "No, make it Sunday" is a change, and "not now" isn't an answer yet. */
export function isPlainNo(reply) {
  const phrases = phrasesIn(String(reply ?? "").replace(/👎|❌|🚫|🛑/gu, " no "), (phrase) => (NO.has(phrase) ? "no" : MUTTER.has(phrase) || FILLER.has(phrase) ? "filler" : null));
  return phrases.some(({ kind }) => kind === "no");
}

/**
 * The reply cut into the phrases `kindOf` knows, each as `{ phrase, kind }`;
 * empty when the reply isn't plain or a part of it is unknown. The longest
 * phrase comes first, and a shorter one when that leaves a rest nobody knows:
 * "yes | please | do it", not "yes | please do | it".
 * @param kindOf what a phrase is; "none" settles the reply
 */
function phrasesIn(reply, kindOf, longest = LONGEST) {
  const words = approvalReplyText(reply)?.split(" ") ?? [];
  const deadEnds = new Set();
  const cut = (at) => {
    if (at === words.length) return [];
    if (deadEnds.has(at)) return null;
    for (let length = Math.min(longest, words.length - at); length > 0; length -= 1) {
      const phrase = withoutDots(words.slice(at, at + length).join(" "));
      const kind = kindOf(phrase);
      const rest = kind === "none" ? [] : kind && cut(at + length);
      if (rest) return [{ phrase, kind }, ...rest];
    }
    deadEnds.add(at);
    return null;
  };
  return cut(0) ?? [];
}

/** Whether the reply approves what is waiting for an answer; without anything waiting, nothing does. */
export const isApprovalMessage = (message, { hasPendingApproval = false, own = [] } = {}) => hasPendingApproval && isPlainYes(message, own);

/** Lower case, apostrophes dropped, everything but letters and digits (in any script) as single spaces. */
export function normalizeApprovalText(message) {
  return String(message)
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’‘']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}
