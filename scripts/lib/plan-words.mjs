/**
 * How the user's own words are read when a weekly plan checks what they asked
 * for, in English, Swedish and Finnish: where one thing said ends and the next
 * begins, what they say no to, and what they are only thinking about.
 */

/** A pattern for whole words, in any language: `\b` only knows English letters. */
export const word = (body, flags = "iu") => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, flags);

// A clause ends at punctuation, and where the user goes on to something else: a "but", the "so", "because" or "if" that
// joins a request to its reason, or an "and" or a "please" with a request of its own ("… and I want you to", "… can you").
const NEXT_CLAUSE = new RegExp(
  [
    "[;!?\\n()]|[,.:](?!\\d)|\\s[–—-]\\s",
    "(?<!\\p{L})(?:but|so(?! that)|then|because|since|if|unless|while|men|så|därför|eftersom|om(?= (?:jag|du|vi|det|vädret|inte)(?!\\p{L}))|mutta|vaan|joten|niin|koska|jos|kun|ellei|kunhan)(?!\\p{L})",
    "(?<=(?<!\\p{L})(?:inte|ingen|inget|inga|ej)(?!\\p{L})[^,.!?]{0,60}\\s)utan(?!\\p{L})",
    "(?<!\\p{L})(?:and|och|ja)(?=\\s+(?:i|we|please|now|then|want|need|can|could|would|jag|vi|vill|behöver|kan|snälla|nu|haluan|haluaisin|haluamme|voisit\\p{L}*|voit\\p{L}*|nyt|sitten)(?!\\p{L}))",
    "(?<!\\p{L})(?=(?:please|(?:can|could|would|will) you|snälla|(?:kan|skulle) du|voi(?:si)?tko)(?!\\p{L}))",
  ].join("|"),
  "iu",
);

/** What a message says, one thing at a time: a "no" in one clause says nothing about the next. */
export function clausesOf(text) {
  return String(text ?? "").split(NEXT_CLAUSE).filter((clause) => clause?.trim());
}

const NO_WORDS = [
  "no|not|never|cannot|\\p{L}+n['’]t|(?:do|does|did|ca|wo|is|are|was|should|would|could|need|have|has)nt|nobody|no[- ]one|none|nothing|nope|nah",
  "without|instead of|rather than|avoid\\p{L}*|refrain\\p{L}*|stop|hardly|barely|unnecessary|needless|pointless",
  "nej|nä|nää|inte|int|ej|aldrig|ingen|inget|inga|ingenting|utan|i ?stället för|slipp\\p{L}*|undvik\\p{L}*|sluta|låt(?:er)? bli|onödigt|knappast",
  "ei|eikä|eipä|eivät|et|emmä|enpä|emme|ette|enkä|etkä|emmekä|älä|äläkä|älkää|ilman|väl(?:tä|ttä)\\p{L}*|lopeta|turha\\p{L}*|tuskin",
].join("|");
const NO = word(NO_WORDS);
// "En" is Finnish for "I don't", and Swedish for "a": "en ny plan", "en hel runda". Finnish shows in its small words, its
// case endings, and vowels written double or together as Swedish and English don't.
const FINNISH_NO = word("en");
const NOT_FINNISH = word("jag|vi|du|och|att|på|för|av|till|med|är|nästa|ny|nya|nytt|hel|hela|halv|halva|vill|ska|inte|veck\\p{L}*|\\p{L}*dag(?:en|ar|arna)?|gång\\p{L}*|rund\\p{L}*|\\p{L}*tim(?:me|mar)|i|the|and|want|with|my|to (?:the|play|practi[cs]e|golf)");
const FINNISH = word(
  [
    "ja|sekä|ei|klo|ole|sitä|niitä|vielä|enää|kuitenkaan|sittenkään|ensi|lepo\\p{L}*|treeni\\p{L}*|kierro\\p{L}*|\\p{L}*(?:päiv|viik|ilta|aamu)\\p{L}*|jos|kun|nyt|sitten|joka|vain|myös|silloin|halua\\p{L}*|tarvi(?:tse|i)?|ehdi|voi|jaksa|aio|tiedä|usko|mene|lähde|tule|tee|mee|kisat?|golffi\\p{L}*|turnaus|peli",
    "\\p{L}*(?:aa|ii|uu|yy|ää|öö|uo|yö|äy|öy|äi|iä|eä)\\p{L}*|\\p{L}{3,}(?:ssa|ssä|lla|llä|sta|stä|lta|ltä|lle|ksi|tta|ttä|na|nä|ni|ele|ile)",
  ].join("|"),
);
/** Whether a text is Finnish, as far as its words show. */
export const isFinnish = (text) => /^\P{L}*en\P{L}*$/iu.test(text) || (FINNISH.test(text) && !NOT_FINNISH.test(text));
// Asked as a "couldn't you", a request is no less of one, "no problem" or "no exceptions" is a yes, and "no actually" or
// "it doesn't matter" turns nothing down.
const POLITE = word(
  [
    "why (?:don|can|couldn)['’]?t (?:you|we)|why not|(?:can|couldn|won|wouldn)['’]?t (?:you|we)|(?:can['’]?t|cannot) wait",
    "no (?:problem|worries|doubt|matter|excuses)|(?:not|isn['’]?t) a problem|(?:no|without) (?:any )?exceptions?|no,? (?:actually|wait|sorry)|(?:doesn|don)['’]?t (?:matter|mind)",
    "(?:kan|kunde|skulle) (?:du|vi) inte|kan inte vänta|varför inte|(?:inga|inget) problem|(?:inga|utan) undantag|(?:nej|nä),? (?:förresten|vänta)|spelar ingen roll|gör inget",
    "miksi (?:et|emme|ei)|mikä ettei|e[ni] malta odottaa|ei (?:haittaa|ongelmaa|hätää)|(?:ei|ilman) poikkeuk\\p{L}*|eikun?|ei (?:ole |oo )?väliä",
  ].join("|"),
  "giu",
);

/** Whether a clause says no to something, or with `end` to what stands there: "I don't think we should | re-plan the week". */
export function saysNo(clause, end = clause.length) {
  const before = clause.slice(0, end).replace(POLITE, " ");
  return NO.test(before) || (FINNISH_NO.test(before) && isFinnish(clause));
}

/** Whether a text says something, in a clause that doesn't turn it down or doubt it: a "normal week", but not "it's not a normal week". */
export function says(text, pattern) {
  const all = new RegExp(pattern.source, "giu");
  return clausesOf(text).some((clause) => !isUnsure(clause) && [...clause.matchAll(all)].some((match) => !saysNo(clause, match.index)));
}

const UNSURE = word(
  [
    "maybe|might|perhaps|possibl\\p{L}*|potentially|tentative\\p{L}*|not sure|unsure|(?:don['’]?t|do not) know|should (?:i|we)|what if|wish (?:i|we)|i wish|if only",
    "kanske|eventuell\\p{L}*|möjligen|möjligtvis|inte säker|osäker\\p{L}*|vet inte|borde (?:jag|vi)|tänk om|önskar (?:att )?(?:jag|vi)|om (?:jag|vi) bara",
    // "Ska jag spela?" wonders; "på lördag ska jag spela" doesn't.
    "(?<=^\\P{L}*)(?:ska|hade) (?:jag|vi)",
    "ehkä|ehkäpä|kenties|mahdollisesti|saatan|saattaa|en ole varma|epävarm\\p{L}*|en tiedä|pitäisikö|kannattaako|entä jos|kunpa|jospa|olisipa",
  ].join("|"),
);
/** Whether something is only thought about: "maybe", "I might", "should I", "I wish I could". */
export const isUnsure = (clause) => UNSURE.test(clause);

// A question and a condition ask for nothing yet: "is golf every day too much?", "no golf if it rains". A request put as a
// question does ("can you …?", "golf every day, ok?"), and so does one with a polite condition ("if that's fine").
const REQUEST = word(
  [
    "(?:can|could|would) (?:you|i|we)|will you|may i|mind \\p{L}+ing|please|how about|why (?:not|don['’]?t)|possible|ok(?:ay)?|right|is that (?:fine|alright)",
    "snälla|(?:kan|kunde|skulle) (?:du|jag|vi|man)|vill du|vad sägs om|varför inte|går det|möjligt|okej|passar det|funkar det|är det bra",
    "voi(?:si?)?(?:tko|nko|ko|mmeko)|pysty(?:t|isit)kö|sa(?:a|isi?)(?:nko|ko)|miten ois(?:i)?|miks(?:i)? ei|miksei|mahdollista|onnistu(?:u|isi)ko|käykö|kävisi?k[oö]|sopiiko|passaako",
  ].join("|"),
);
const CONDITION = word(
  "(?<!even )(?:if|unless|as long as|provided|assuming|depend(?:s|ing))|(?<!även )(?:om(?= (?:jag|du|vi|det|vädret|inte)(?!\\p{L}))|ifall|såvida|förutsatt|beroende)|(?<=^\\s*)(?!när|där|här|för|eller)\\p{L}+r (?:det|jag|vi)(?=\\s.*\\sså\\s)|jos|ellei|mikäli|kunhan|riippu\\p{L}*|voi(?:pa)? kun",
);
const IF_FINE = word(
  [
    "if (?:at all )?possible|as (?:much|many|often) as possible|if (?:that|it|this)(?:['’]?s| is| works| would be)(?: at all| still)?(?: (?:all right|alright|ok(?:ay)?|fine|possible|good|doable|not too much))?|if you (?:can|could|would|don['’]?t mind)",
    "om möjligt|om det (?:går|funkar|passar|är (?:möjligt|ok(?:ej)?|bra|lugnt))|om du (?:kan|hinner|vill)",
    "jos (?:(?:se|vain|vaan|mitenkään|suinkin|millään) )*(?:mahdollista|sopii|käy|passaa|onnistuu|voit|pystyt|viitsit|saa)",
  ].join("|"),
  "giu",
);
const isOpen = (sentence, end) => (end.includes("?") && !REQUEST.test(sentence)) || CONDITION.test(sentence.replace(IF_FINE, " "));
// A little of something, less of it or a part of the week is neither all nor nothing, and what happened last week isn't asked for now.
const VAGUE = word(
  [
    "(?:start|beginning|end|middle|first (?:half|part)|second (?:half|part)|rest) of (?:the|this|next) week|(?:early|later?) (?:in the|this|next) week",
    "(?:början|slutet|mitten|resten) (?:av|på) (?:\\p{L}+ )?veckan|alkuvii\\p{L}+|loppuvii\\p{L}+|viikon (?:alussa|lopussa|puolivälissä)",
    "hardly|barely|almost no|less|fewer|cut(?:ting)? (?:down|back)|not (?:too|so|that|as) (?:much|many|often)|which days?|how (?:many|much)|(?<!(?:like|as|than) )last week",
    "knappt|knappast|nästan ing\\p{L}+|mindre|färre|inte (?:så|för|lika) (?:mycket|många|ofta)|(?<!(?:som|än) )förra veckan",
    "tuskin|juuri (?:lainkaan|ollenkaan)|vähemmän|harvem\\p{L}+|ei (?:liikaa|liian|niin) ?\\p{L}*|(?<!(?:kuin|kuten) )viime viikolla",
  ].join("|"),
);

// "Every day": a word for every or all, whatever makes it stronger, and the day; or a whole week. In between stands only
// what stresses it, so "every other day", "varannan dag", "joka toinen päivä" and "every seven days" are something else.
const STRESS_EN = "and|each|every|single|last|(?:one )?of (?:the|these|those)(?: seven| 7)?|(?:god)?damn(?:ed)?|darn(?:ed)?|bloody|blessed|f\\p{L}*ing|freaking|friggin[g'’]?";
const STRESS_SV = "enda(?:ste)?|(?:och )?en av(?: (?:de|dom))?(?: (?:sju|7))?|evig\\p{L}*|jäkla|jävla|himla|förbannad\\p{L}*|enskild\\p{L}*";
const STRESS_FI = "iki(?:nen|se\\p{L}*)|aino(?:a|ana|an)|ainut|yksittäi\\p{L}*|viikon|jumalan|helvetin|hemmetin|hiton|pahuksen|perkeleen|pirun|saatanan|siunaa\\p{L}*|vitun";
const every = (en, sv, fi) => [
  `(?:each|every)(?:\\s+(?:${STRESS_EN}))*\\s*${en}s?|all(?: (?:of|the|these|those|seven|7))* ${en}s`,
  `(?:varje|varenda(?:ste)?)(?:\\s+(?:${STRESS_SV}))*\\s+${sv}(?:arna)?|var(?: (?:och en av|eviga|enda))? ${sv}(?:arna)?|(?:alla|samtliga)(?: (?:de|dom|veckans|sju|7))* ${sv}ar(?:na)?`,
  `(?:joka|jokainen|jokaise\\p{L}*|jokaista|jok['’´a]?a?iki(?:nen|se\\p{L}*))(?:[\\s-]*(?:${STRESS_FI}))*[\\s-]*${fi}(?:ä|änä|ää|än|ät|älle|ältä|ään|inä|iä|ien|ille|iltä|äi\\p{L}*)`,
  `kaik(?:ki|kina|kia|kien|ille)(?: (?:viikon|seitsemän\\p{L}*|7))* ${fi}(?:ät|inä|iä|änä|ien|ille)`,
];
const WHOLE_WEEK = [
  "(?:(?<!at )all|whole|entire|full)(?: (?:of|the|my|this|next|coming|following|whole))* week(?! off)|through(?:out)?(?: (?:the|my|this|next|coming|whole))* week",
  "hela(?: (?:den|här|denna|nästa|kommande|min))* veckan?",
  "(?:koko|läpi)(?: (?:koko|ensi|tämän?|tuleva\\p{L}*|seuraava\\p{L}*))* viik(?:ko|on|koa|olle|oksi|koon|kona)",
].join("|");
const EVERY_DAY = [
  ...every("(?:day|evening|night|morning)", "(?:dag|kväll|morgon)", "(?:viikon)?päiv"),
  "joka (?:ikinen |ainoa )?(?:ilta|aamu)|jokaisena (?:iltana|aamuna)|7/7|daily|dagligen|daglig\\p{L}*|päivittäi\\p{L}*",
].join("|");
const WEEKDAYS = [
  ...every("(?:(?:week|work|business|working) ?day|week ?night)", "(?:var|arbets)dag(?:skväll)?", "(?:arki|työ)päiv"),
  "weekdays|work(?:ing)? ?days|week ?nights|(?:during|in) the week(?! (?:of|after|before))|(?:var|arbets)dagar\\p{L}*|arkipäivi\\p{L}*|arkisin|arkena|arki-?ilto\\p{L}*",
].join("|");

/**
 * What a sentence says of the things it names. A sign is about what comes
 * after it, up to the next sign ("no rest day", "skip golf on Friday"), else
 * about what stands before it ("Friday isn't possible", "golf jää väliin").
 * Two of them take each other back: "don't skip", "not only", "not away".
 */
const SIGNS = Object.freeze({
  // "Hoppa inte över", "skippa inte": the no stands inside.
  keep: "(?:hoppar?|skippar?|slopar?|stryker?|ställer?|tar?) inte(?: (?:över|in|bort))?",
  only: "only|just|nothing but|solely|bara|endast|enbart|vain|pelk(?:kä|kää|kiä|än|ästään)|ainoastaan",
  except: "except(?:ing)?(?: for)?|excluding|apart from|aside from|other than|besides|minus|utom|förutom|exklusive|bortsett från|undantaget|med undantag (?:av|för)|paitsi|lukuun ottamatta|pois ?lukien",
  almost: "almost|nearly|practically|virtually|basically|pretty much|more or less|just about|nästan|i princip|i stort sett|så gott som|typ|ungefär|melkein|lähes|miltei|jokseenkin|suunnilleen|käytännössä",
  out: [
    "skip(?:ping)?|drop(?:ping)?|leav(?:e|ing)(?=(?: \\p{L}+){0,5} out(?!\\p{L}))|left out|cut(?:ting)?|cancel\\p{L}*|forget|remove|ditch|zero|0|breaks?|paus(?:e|ing)|(?:week|time) off(?= (?:from )?golf)|(?:is|are|['’]s) off(?! the(?! (?:table|cards|menu|agenda)(?!\\p{L})))|scrap(?:ping)?|can (?:rest|wait)",
    "hoppar? över|står? över|skippa\\p{L}*|slopa\\p{L}*|stryk(?:a|er)?|ställ(?:a|er)? in|tar? bort|noll|paus\\p{L}*|uppehåll|vilar? från|(?:får|kan) (?:vila|vänta)",
    "(?:jät|jää)\\p{L}*(?=[^,.!?]*?\\s(?:pois|väliin)(?!\\p{L}))|saa(?:vat)? (?:jäädä|levätä|huilata|odottaa)|(?<!(?:jät|jää)\\p{L}*[^,.!?]*?\\s)(?:pois|väliin)|skippa\\p{L}*|peru(?!s)\\p{L}*|poista\\p{L}*|unohda\\p{L}*|nolla|tau(?:ko|on|olla|koa|olle|koja)",
  ].join("|"),
  // Not there at all, as opposed to busy or ill. A golf trip is golf.
  away: [
    "(?<!(?:right|straight|far|put|throw|give|take|walk) )away|travel\\p{L}*|abroad|out of town|on the road(?! course)|(?:not|won['’]?t)(?: be)?(?: at)? home|on (?:a|my|our) (?!golf)(?:\\p{L}+ )?trip",
    "bortrest\\p{L}*|iväg|borta|utomlands|inte hemma|på (?!golf)\\p{L}*resa|reser|ska resa|resdag\\p{L}*|åker bort",
    "reissu\\p{L}*|(?:työ|loma)?mat(?:koilla|kalla|kalle)|matkapäiv\\p{L}*|matkusta\\p{L}*|ulkomailla|poissa|(?:olen|oon|olemme|ollaan) pois|(?:en|ei|emme) (?:ole|oo|olla) kotona",
  ].join("|"),
  busy: "busy|sick|ill|injured|upptagen|sjuk|skadad|kiire\\p{L}*|kipeä\\p{L}*|sairaana",
  no: `${NO_WORDS}|en|too (?:much|many|often)|för (?:mycket|ofta)|liikaa|liian (?:paljon|usein)`,
});
const CANNOT = word(
  [
    "work\\p{L}*|possible|good|great|ok(?:ay)?|an option|available|suit\\p{L}*|fit\\p{L}*|happen\\p{L}*|do|make|free",
    "kan|går|funkar|passar|hinner|möjlig\\p{L}*|bra",
    "pääs\\p{L}*|ehdi\\p{L}*|käy|onnistu\\p{L}*|sovi|passaa|voi|pysty\\p{L}*|toimi|mahdu",
  ].join("|"),
);
const TAKEN_BACK = new Set(["out", "only", "away", "busy"]);
const WITHOUT = /^(?:without|utan|ilman)$/iu;
// "No golf", "not any golf", "inte en enda runda".
const ANY = /^(?:any|an?|single|en|ett|enda|någon|nån|något|nåt|mitään|yhtään|[^\p{L}])*$/iu;
// "Not at all" ends with its no.
const AT_ALL = word("at all|whatsoever|alls|överhuvudtaget|ollenkaan|lainkaan|yhtään|kiitos|thanks|thank you|tack", "giu");
const AMOUNT = /^\s*(?:\d|(?:an?|one|half|some|en|ett|halv|lite|puoli|puolen|yksi|yhden|pari|vähän)(?!\p{L}))/iu;
const ONLY_THEN = /^\s*(?:(?:on|for|at|during|in|the|på|om|under|de|den)\s+)*$/iu;
export const TIMES = Object.freeze({ week: WHOLE_WEEK, everyDay: EVERY_DAY, weekdays: WEEKDAYS });
const isTime = (mark) => mark.kind in TIMES || mark.kind === "day";

/**
 * A reader for messages about `things`: `{ kind: pattern body }`, in the order
 * they are tried, after the signs and the times. `alike` names the kinds that
 * a no covers together: "I can't play golf on Friday"; `isReal` drops a mark
 * that only looks like one in this message. Reading gives each sentence as a
 * list of clauses, each with its marks in order:
 * `{ kind, text, no, by, only, almost, direct }`, where `no` says the user
 * turns it down, `by` is the thing the no is about, and `direct` that nothing
 * stands between them: "no golf all week", not "I don't want golf all week".
 * A time with `only` is the only one meant ("only on weekdays"), and one that
 * is `excepted` is left out of the others ("every day but Sunday"). A thing
 * that is an `exception` stays when the rest goes ("skip Friday except golf").
 */
export function reader(things, alike, isReal = () => true) {
  const kinds = { ...SIGNS, ...TIMES, ...things };
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${Object.entries(kinds).map(([kind, body]) => `(?<${kind}>${body})`).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const isAlike = (mark) => alike.includes(mark.kind);

  function readClause(clause, message) {
    const finnish = isFinnish(clause);
    const marks = [...clause.replace(POLITE, (polite) => " ".repeat(polite.length)).matchAll(pattern)]
      .map((match) => ({ kind: Object.keys(match.groups).find((kind) => match.groups[kind] !== undefined), text: match[0], index: match.index, end: match.index + match[0].length }))
      .filter((mark) => (finnish || mark.kind !== "no" || !/^en$/iu.test(mark.text)) && isReal(mark, message));
    const isSign = (mark) => mark.kind in SIGNS;
    const nearestBefore = (at, wanted) => marks.slice(0, at).findLast((mark) => !isSign(mark) && !mark.no && wanted(mark));
    // The time a no is about, unless it is ruled out already: "every day except Wednesday, when I rest from golf".
    const lastTime = (at) => [marks.slice(0, at).findLast(isTime)].find((mark) => mark && !mark.no);
    marks.forEach((sign, at) => {
      if (!isSign(sign) || sign.undone) return;
      const next = marks[at + 1];
      if (sign.kind === "no" && next && TAKEN_BACK.has(next.kind)) {
        next.undone = true;
        return;
      }
      // "I can't do a week without a rest day" wants one.
      if (WITHOUT.test(sign.text) && marks.slice(0, at).some((mark) => mark.kind === "no" && !mark.undone)) return;
      const rest = marks.slice(at + 1);
      const following = rest.slice(0, rest.findIndex(isSign) < 0 ? undefined : rest.findIndex(isSign));
      const refuse = (mark, by) => Object.assign(mark, { no: true, by });
      if (sign.kind === "almost") {
        if (following[0] && isTime(following[0]) && !clause.slice(sign.end, following[0].index).trim()) following[0].almost = true;
      } else if (sign.kind === "only") {
        // "Friday only 30 minutes" is about the minutes.
        if (AMOUNT.test(clause.slice(sign.end))) return;
        const target = following.find((mark) => !isTime(mark)) ?? nearestBefore(at, (mark) => !isTime(mark));
        if (target) target.only = true;
        // "Only on weekdays", "Monday and Wednesday only".
        const isLast = !/\p{L}/u.test(clause.slice(sign.end));
        const time = isLast ? marks[at - 1] : next;
        if (time && isTime(time) && ONLY_THEN.test(isLast ? clause.slice(time.end, sign.index) : clause.slice(sign.end, time.index))) time.only = true;
      } else if (["away", "busy", "except"].includes(sign.kind)) {
        const wanted = sign.kind === "except" ? (mark) => mark.kind === "day" : isTime;
        const target = following.find(wanted) ?? nearestBefore(at, wanted);
        if (!target) {
          // "Nothing on Friday except golf".
          if (sign.kind === "except" && following[0]) following[0].exception = true;
          return;
        }
        // "Practise every day but Sunday" leaves Sunday free for a round; being away doesn't.
        const isActivity = (mark) => !isTime(mark);
        const about = sign.kind === "except" ? nearestBefore(at, isActivity) ?? following.find(isActivity) : null;
        refuse(target, about?.kind ?? sign.kind);
        target.excepted = sign.kind === "except";
      } else if (sign.kind === "no" || sign.kind === "out") {
        const [first] = following;
        const previous = marks[at - 1];
        const isOut = sign.kind === "out";
        if (!first) {
          const target = nearestBefore(at, () => true);
          // "Friday isn't possible" rules the day out; "Friday isn't a competition" doesn't.
          const isMeant = target?.kind !== "day" || !/\p{L}/u.test(clause.slice(sign.end).replace(AT_ALL, "")) || CANNOT.test(clause.slice(target.end));
          if (target && isMeant) Object.assign(refuse(target, target.kind), { direct: isOut });
          // "Thursday's practice is off".
          const when = target && isAlike(target) ? lastTime(marks.indexOf(target)) : null;
          if (when) refuse(when, target.kind);
        } else if (!isAlike(first)) {
          refuse(first, first.kind);
          // "Golf isn't possible on Friday", "golf tauolle koko viikoksi".
          if (isTime(first) && previous && isAlike(previous)) {
            Object.assign(refuse(previous, previous.kind), { direct: isOut });
            first.by = previous.kind;
          }
        } else {
          // "I can't play golf on Friday", "on Friday no golf".
          const end = following.findIndex((mark) => !isAlike(mark) && !isTime(mark));
          const covered = following.slice(0, end < 0 ? undefined : end);
          covered.forEach((mark) => refuse(mark, first.kind));
          const when = covered.some(isTime) ? null : lastTime(at);
          if (when) refuse(when, first.kind);
          first.direct = isOut || ANY.test(clause.slice(sign.end, first.index));
        }
      }
    });
    return { text: clause, marks: marks.filter((mark) => !isSign(mark)), unsure: isUnsure(clause.replace(IF_FINE, " ")), vague: VAGUE.test(clause) };
  }

  return (text) => {
    // Each sentence, and what it ends with.
    const parts = String(text ?? "").split(/([.!?;\n]+)(?!\d)/u);
    const sentences = parts.filter((_, at) => at % 2 === 0).map((sentence, at) => {
      const open = isOpen(sentence, parts[at * 2 + 1] ?? "");
      return clausesOf(sentence).map((clause) => readClause(clause, String(text))).map((clause) => (open ? { ...clause, unsure: true } : clause));
    });
    return sentences.filter((clauses) => clauses.length > 0);
  };
}
