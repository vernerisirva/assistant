/**
 * What the user answers about a decision that is open, or about something they wait for: "remind me next month", "jag har
 * redan fixat det", "älä ota tätä enää esille".
 *
 * An answer here makes nothing happen outside: it says whether Hilla comes back to the matter, and when. Still, one that is
 * read wrong makes Hilla silent about something that matters. So it counts only when the words say one thing. A question, a
 * doubt, a "no" in front of it, or two answers that don't go together is `null`, and then the assistant says which one it
 * is, or asks.
 */
import { isIronic, plainText } from "./approval-language.mjs";
import { clausesOf, isUnsure, saysNo, word } from "./plan-words.mjs";
import { plainWords, readWhen } from "./when-words.mjs";

/**
 * `postpone`: until a day, or just for now. `watch`: come back when something changes. `handled`: it is done. `mine`: the
 * user does it. `dismiss`: never again. `chosen` and `reopen` aren't read from words: which of the choices it is, and that
 * something closed is open again, only the assistant can tell.
 */
export const ANSWERS = Object.freeze(["postpone", "watch", "handled", "mine", "chosen", "dismiss", "reopen"]);

const IT = "(?:it|this|that|these|them|this one|that one)";
const DET = "(?:det|den|detta|dem|dom)";
const SEN = "(?:sen|sita|taman|tata|ne|niita|asian|asiaa)";
// What settles a matter. Having called or written to somebody doesn't: there may be an answer to wait for.
const DONE_EN =
  "handled|sorted(?: out)?|done|did|fixed|solved|settled|dealt with|taken care of|arranged|finished|completed|resolved|renewed|cancell?ed|booked|paid|signed(?: up)?|registered|rescheduled|ordered|bought|switched|submitted";
const DONE_SV = "fixat|ordnat|gjort|lost|hanterat|skott|tagit hand|klarat av|bokat(?: om)?|avbokat|sagt upp|fornyat|betalat|anmalt|flyttat|kopt|bestallt|bytt|lamnat in|avklarat";
const DONE_FI = "hoitanut|jarjestanyt|tehnyt|ratkaissut|varannut|perunut|maksanut|uusinut|ilmoittautunut|siirtanyt|tilannut|ostanut|vaihtanut|sopinut";
const DID_FI = "hoidin|jarjestin|tein|ratkaisin|varasin|peruin|maksoin|ilmoittauduin|siirsin|tilasin|ostin|vaihdoin|sovin";
const IS_DONE_FI = "hoidettu|jarjestetty|tehty|ratkaistu|varattu|peruttu|maksettu|uusittu|siirretty|sovittu|kunnossa|valmis";

/** Each is looked for in one clause at a time, and a "no" before it takes it back: "don't forget it", "sluta inte påminna mig". */
const SAID = Object.entries({
  handled: [
    `(?:i|we)(?:'ve| have)?(?: already| just| now)? (?:${DONE_EN})|already (?:did|handled|done|sorted)`,
    `(?:it|this|that|everything)(?:'s| is| has been| was| got)(?: already| all| now| been)* (?:${DONE_EN})`,
    "(?:i|we) took care of",
    `(?:(?:jag|vi)(?: har)?|^\\s*har) (?:redan |precis |nu |just )*(?:${DONE_SV})`,
    `(?:det|den|allt|detta|det har) (?:ar|blev) (?:redan |nu )*(?:${DONE_SV}|klart|klar|betalt|fixad|lost|ordnad|bokad)`,
    "(?:jag|vi) tog hand|det loste sig",
    `(?:olen|ollaan|olemme) (?:jo |nyt )?(?:${DONE_FI})`,
    `(?:ma |mina |me )?(?:jo )?(?:${DID_FI}) (?:jo|${SEN}|itse)|(?:${SEN}|jo) (?:${DID_FI})|uusin (?:jo|sen|sopimuksen|vakuutuksen)`,
    `(?:se|tama|asia|homma|kaikki|toi|tuo) (?:on |tuli )?(?:jo |nyt )?(?:${IS_DONE_FI})`,
  ],
  mine: [
    `(?:i|we)(?:'ll| will) (?:just )?(?:handle|take care of|do|deal with|sort(?: out)?|fix|manage|book|call|arrange) ${IT}`,
    "leave (?:it|this|that) to me|i(?:'ve)? got (?:this|it)",
    `(?:jag|vi) (?:fixar|ordnar|skoter|gor|tar|loser|hanterar|bokar) ${DET}|(?:jag|vi) (?:tar hand|(?:ringer|ordnar|fixar|bokar) sjalv)|det (?:fixar|ordnar|skoter|gor|loser) jag`,
    `(?:ma |mina |me )?(?:hoidan|teen|jarjestan|ratkaisen|varaan|soitan|perun|uusin) (?:${SEN} )?itse|(?:hoidan|jarjestan|ratkaisen) ${SEN}`,
  ],
  watch: [
    `keep (?:monitoring|watching|following|tracking|checking|an eye on|your eye on|tabs on|me (?:posted|updated))|(?:monitor|watch|track|follow) ${IT}`,
    `fortsatt (?:att )?(?:bevaka|folja|halla koll|halla ett oga|overvaka|kolla)|hall (?:ett )?(?:koll|oga|ogonen)|(?:bevaka|folj|overvaka) ${DET}`,
    "jatka (?:sen |sita |taman |tilanteen )?(?:seuraamista|seurantaa|seurata)|seuraa (?:sita|tata|tilannetta|asiaa)|pida (?:sita |tata |tilannetta |asiaa )?silmalla|pida silma",
  ],
  postpone: [
    "(?:remind|ping|nudge) me|(?:ask|tell) me (?:again|later)|(?:bring|take) (?:it|this|that)(?: back| up)+|(?:come|get|circle) back to (?:it|this|that|me)",
    `(?:let's|let us|we(?:'ll| will| can| should)?|i(?:'ll| will|'d rather| want to| can)?|just|please) (?:just )?wait|^wait|wait (?:until|till|for|with|a)|hold off|(?:postpone|delay|snooze|defer|park) ${IT}|put ${IT} off`,
    "paminna? (?:mig|oss)(?! inte)|(?:ta|tar) upp (?:det|den|detta)|ta (?:det|den) (?:har )?(?:igen|senare|sen)|fraga (?:mig )?(?:igen|senare)|aterkom|kom tillbaka",
    "(?:vi|jag|lat oss) (?:vantar|vanta|avvaktar|avvakta)|vanta (?:till|tills|med|en|ett|lite)|^vanta|skjut (?:pa|upp)",
    "(?:muistuta|muistuttaa) (?:minua |mua |meita )?(?:tasta|siita|asiasta|taas|uudestaan|uudelleen|myohemmin|minua|mua)|(?:palataan|palaa) (?:tahan|siihen|asiaan)",
    "odotetaan|odota(?! innolla)|kysy (?:uudestaan|uudelleen|myohemmin|taas)|mietitaan|siirretaan|lykataan",
  ],
  dismiss: [
    "(?:do not|don't|dont|never|stop|quit|no need to|you needn't|enough) (?:ever |please |keep |with )*(?:bring(?:ing)?|mention(?:ing)?|remind(?:ing|ers)?|ask(?:ing)?|tell(?:ing)?|nag(?:ging)?|rais(?:e|ing)|want to hear|notify(?:ing)?|bother(?:ing)?|messag(?:e|ing)|follow(?:ing)?|track(?:ing)?|watch(?:ing)?|monitor(?:ing)?)",
    `(?:forget|drop|ignore) (?:about )?${IT}|let (?:it|this|that) go|never ?mind|not (?:interested|relevant)|no longer (?:relevant|interested|matters)|(?:don't|do not|dont) care`,
    "ta (?:det |den |detta )?(?:har )?inte upp|vill inte hora|(?:paminn|fraga|tjata|namn|folj|bevaka) (?:mig |oss |det |den )*inte|sluta (?:att )?(?:paminn|tjata|fraga|ta upp|bevaka|folja|tala|namna)\\p{L}*",
    `glom (?:bort )?${DET}|slapp ${DET}|(?:strunta|skit) i ${DET}|lat (?:det|den) vara|inte (?:langre )?(?:intresserad|aktuellt|relevant|intressant)|bryr mig inte`,
    "ala (?:enaa |ikina |koskaan )?(?:ota|nosta|muistuta|muistuttele|mainitse|kysy|kysele|puhu|tuo|seuraa|palaa)|ei tarvitse (?:enaa )?muistuttaa|en halua (?:enaa )?kuulla|lopeta (?:se |tama |sen |taman )?(?:muistut|seuraa|seuran|kysel|jankut)\\p{L}*",
    "unohda (?:se|tama|asia|koko juttu)|anna (?:sen |asian )?olla|antaa olla|ei (?:enaa )?(?:kiinnosta|ajankohtai\\p{L}*)|en ole (?:enaa )?kiinnostunut|ei ole (?:enaa )?(?:ajankohtai|tarkea|relevant)\\p{L}*",
  ],
}).map(([answer, bodies]) => ({ answer, pattern: word(bodies.join("|"), "gu") }));

/** A postponement only with a day: "let's look at it in January" and "let's look at it" are two things. */
const WITH_A_DAY = word(
  "(?:look at|think about|decide|deal with|revisit|return to|talk about|(?:push|leave|move) (?:it|this|that)|give me|ask me|tell me)|(?:titta|kolla) pa|(?:ta|tar|lagg|lamna|flytta) (?:det|den)|hor av dig|(?:bestammer|tanker|funderar)|katsotaan|paatetaan|paatan|mietin|muistuta|jatetaan|kysy",
  "u",
);
// These reach over an "if", where a clause ends.
const IF_IT_CHANGES = word(
  [
    "(?:let me know|tell me|say so|remind me|ping me|only)(?: again)? (?:if|when|once) (?:something|anything|it|that|this|there|the)|unless (?:something|anything|it|there|the)",
    "(?:sag till|hor av dig|bara) (?:om|nar) (?:nagot|nat|det|den|laget|situationen|priset)|paminn mig (?:nar|om) (?:nagot|nat|laget|situationen|priset)|om inte (?:nagot|nat|det|laget|priset)",
    "(?:kerro|ilmoita|muistuta|vain) (?:jos|kun|mikali) (?:jokin|joku|jotain|se|tama|tilanne|hinta|asia)|ellei (?:jokin|joku|mikaan|se|tilanne|hinta)",
  ].join("|"),
  "u",
);
const NOT_NOW = word(
  [
    "not (?:now|yet|today|tonight|right now|this (?:week|month|year))|some other time|another time|later|too early|too soon",
    "inte (?:nu|an|just nu|idag|i dag|den har (?:veckan|manaden))|senare|for tidigt|en annan gang|framover",
    "ei (?:nyt|viela|tanaan|talla viikolla|tassa kuussa)|myohemmin|liian aikaista|toiste",
  ].join("|"),
  "u",
);
// A time that is said and not read as a day, as in "until I'm back": then it isn't for good.
const ONLY_FOR_NOW = word(
  "until|till?|before|for now|for a while|this (?:week|month|year)|today|forran|innan|tills|fore|tillfalligt|den har (?:veckan|manaden)|i ?dag|pa ett tag|ennen|ennenkuin|kunnes|toistaiseksi|vahaan aikaan|talla viikolla|tassa kuussa|tanaan",
  "u",
);
// Nothing else in the clause: "Done", "klart", "hoidettu".
const ALONE = [
  ["handled", /^(?:already |all |redan |jo )?(?:handled|done|sorted|fixed|solved|taken care of|klart?|fixat|gjort|ordnat|lost|avklarat|hoidettu|tehty|hoidin|kunnossa)(?: already| now| redan| jo| nyt)?$/u],
  ["dismiss", /^(?:skip it|ignore it|hoppa over(?: det)?|unohda)$/u],
];
// "I've booked it, now I'm waiting for them to confirm": done, and still not settled.
const NOT_OVER = word(
  "waiting (?:for|on)|(?:they|he|she|it)(?:'ll| will)|(?:has|have|is|did)(?:n't| not)|still|not yet|vantar pa|aterkommer|hor av sig|ska hora av|inte an|annu inte|fortfarande|odotan|odotetaan|odottaa|palaavat|palaa asiaan|ei viela|viela",
  "u",
);
const DOUBT = word("i (?:think|believe|guess|suppose)|probably|jag tror|tror jag|nog|formodligen|luulen|luulisin|varmaan|kai", "u");
// "Can you remind me …?" asks for something, and "did you remind me?" asks about it. "Can we wait?" puts it off.
const REQUEST = word("(?:can|could|will|would) you|please|(?:kan|kunde|skulle) (?:du|ni)|snalla|voi(?:si)?tko|voiks?|viitsi(?:si)?tko", "u");
const CAN_WE = word("(?:can|could) we|(?:kan|kunde) vi|voidaanko|voimmeko|voitaisiinko", "u");
/** "Nej ta inte upp det igen": the first word turns down what was offered, not what follows it. */
const withoutNo = (clause) => clause.replace(/^(\s*)(?:no(?! longer| need)|nope|nah|nej|nä)(?=\s+\S)/iu, (_, space) => space);

const NOTHING = Object.freeze({ answer: null, until: null });
/** What may be said together, and what it then comes to. What is over is over, whichever way it is said. */
const TOGETHER = [
  ["handled", ["dismiss"]],
  ["dismiss", ["mine"]],
  ["watch", ["postpone"]],
  ["mine", ["postpone"]],
  ["postpone", []],
];

/**
 * @param reply the user's own words
 * @param today YYYY-MM-DD, in the user's time zone
 * @returns `{ answer, until }`: `until` is the day to come back when the words name one, else null; `answer` is null when they
 *   don't say one thing
 */
export function readAnswer(reply, { today }) {
  const text = plainText(reply);
  const plain = plainWords(text);
  const isQuestion = /[?？]/.test(text) && !REQUEST.test(plain);
  if (!text || isIronic(text) || (isQuestion && !CAN_WE.test(plain))) return NOTHING;

  const until = readWhen(text, today);
  const found = new Set();
  for (const whole of clausesOf(text)) {
    const clause = withoutNo(whole);
    const words = plainWords(clause);
    if (isUnsure(clause) || DOUBT.test(words)) continue;
    for (const { answer, pattern } of SAID) if ([...words.matchAll(pattern)].some(({ index }) => !saysNo(clause, index))) found.add(answer);
    for (const [answer, pattern] of ALONE) if (pattern.test(words.replace(/^[\s.!]+|[\s.!]+$/g, ""))) found.add(answer);
  }
  if (IF_IT_CHANGES.test(plain)) {
    // "Don't remind me unless something changes" is no farewell.
    for (const answer of ["dismiss", "postpone"]) found.delete(answer);
    found.add("watch");
  } else if (!found.has("dismiss") && (NOT_NOW.test(plain) || (until && WITH_A_DAY.test(plain)))) found.add("postpone");
  if (found.has("handled") && NOT_OVER.test(plain)) return NOTHING;
  // "Don't bring it up before Friday", "inte förrän i mars", "not this month": not for good.
  if (found.has("dismiss") && !found.has("handled") && (until || ONLY_FOR_NOW.test(plain))) return { answer: until ? "postpone" : null, until };

  for (const [answer, others] of TOGETHER) {
    if (!found.delete(answer)) continue;
    if (![...found].every((other) => others.includes(other)) || (isQuestion && answer !== "postpone")) return NOTHING;
    return { answer, until: ["handled", "dismiss"].includes(answer) ? null : until };
  }
  return NOTHING;
}
