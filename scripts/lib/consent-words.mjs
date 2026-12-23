/**
 * Whether the user's own words ask for something of theirs, such as a routine,
 * to be saved or changed, in English, Swedish and Finnish.
 *
 * A request says so itself: "save that as my reset", "kan du lägga till ett
 * andetag?", "tallenna tämä". Words that only happen to be in a message ask
 * for nothing: "please don't save that", "I keep changing it", "my coach said
 * save it". Whatever isn't clearly a request is something to ask about: a
 * condition, a "maybe", a "later", a question, or a "but". Asking once more
 * costs little; writing what the user turned down is what must not happen.
 *
 * What the user wants saved can hold a "don't" or a "stop" of its own ("save
 * this as my reset: stop, breathe, don't rush"), so quoted words and what
 * follows a colon or stands on the next line aren't read as an answer.
 */
import { approvalReplyText, isApprovalMessage } from "./approval-language.mjs";
import { isUnsure, saysNo } from "./plan-words.mjs";

// Phones drop the dots ("lagg till", "lisaa"), but "andra" is another word than "ändra".
const loose = (body) => body.replace(/ä(?!ndra)/g, "[äa]").replace(/ö/g, "[öo]").replace(/å/g, "[åa]");
const word = (body) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${loose(body)})(?![\\p{L}\\p{N}])`, "iu");
const start = (body) => new RegExp(`^(?:${loose(body)})(?![\\p{L}\\p{N}])`, "iu");

// --- A plain yes ---------------------------------------------------------------

const fold = (text) => text.replace(/[äå]/g, "a").replace(/ö/g, "o");
const setOf = (phrases) => new Set(phrases.split("|").map(fold));
const YES = setOf(
  "yep|yeah|yup|absolutely|definitely|of course|go for it|please do|do so|do that|jajamän|jajamensan|javisst|gärna|gärna det|gör så|jo|jep|jees|kyllä|tee niin|anna mennä|hoida|todellakin|ehdottomasti|totta kai|tottakai",
);
const FILLER = setOf("please|pls|perfect|great|nice|good|snälla|toppen|perfekt|bra|fint|kiva|hienoa|hyvä|ole hyvä|vaan");
// "Yes thanks" is a yes, but "all good thanks" and "det går bra tack" turn something down.
const THANKS = setOf("thanks|thank you|tack|kiitos|kiitti");
const THANKED = setOf("yes|yeah|yep|sure|yes please|please|please do|go ahead|do it|ja|japp|jo|gärna|ja gärna|gör det|joo|juu|jep|jees|kyllä|tee se|ja kör|kör");
const LONGEST = 4;

/**
 * A yes and nothing else, whichever way it is put together: "yes", "ja tack",
 * "jep tee se", "ok kör, do it". It doesn't say what it is for: see
 * `checkConsent` in shown-proposal.mjs.
 */
export function isPlainYes(reply) {
  const words = approvalReplyText(reply)?.split(" ") ?? [];
  const isYes = (phrase) => YES.has(fold(phrase)) || isApprovalMessage(phrase, { hasPendingApproval: true });
  const said = new Set();
  let last = "";
  for (let at = 0; at < words.length; ) {
    let length = Math.min(LONGEST, words.length - at);
    for (; length > 0; length -= 1) {
      const phrase = words.slice(at, at + length).join(" ");
      if (isYes(phrase)) {
        // "Joo joo" and "ja ja" brush something off.
        if (said.has(phrase)) return false;
        said.add(phrase);
      } else if (!FILLER.has(fold(phrase)) && !(THANKS.has(fold(phrase)) && THANKED.has(fold(last)))) continue;
      last = phrase;
      break;
    }
    if (length === 0) return false;
    at += length;
  }
  return said.size > 0;
}

// --- Requests ------------------------------------------------------------------

const OPENING = [
  "yes|yeah|yep|ok|okay|sure|please|pls|hi|hey|hello|hilla|great|good|perfect|nice|cool|thanks|thank you|so|and|then|now|also|just|alright|right|well|go ahead(?: and)?|do",
  "ja|japp|jo|okej|visst|absolut|snälla|gärna|bra|toppen|perfekt|tack|så|och|då|nu|bara|hej|också",
  "joo|juu|jep|kyllä|okei|selvä|hyvä|kiva|hei|moi|sitten|nyt|vielä|kiitos|ole (?:hyvä|kiltti)(?: ja)?",
].join("|");
const IT = [
  "that|this|it|these|those|them|the|my|our|what|everything|all|both|as|one|a|an",
  "det|den|dem|dom|detta|denna|dessa|min|mitt|mina|allt|alla|båda|som|rutin\\p{L}*",
  "tämä|tämän|tätä|tää|tän|toi|ton|tuo|tuon|se|sen|sitä|nämä|nää|noi|nuo|ne|mun|minun|mulle|kaikki|molemmat|rutiini\\p{L}*|uusi|uuden",
].join("|");
const ROUTINE = [
  "routines?|resets?|playbooks?|checklists?|set-?ups?|preps?|warm-?ups?|rituals?|shutdowns?|wind-?downs?|steps?|cues?|triggers?",
  "\\p{L}*rutin(?:en|er|erna)?|steg(?:et|en)?|\\p{L}*uppvärmning(?:en)?|\\p{L}*checklista(?:n)?|ritual(?:en)?|reset(?:en)?|nyckelord(?:et)?|ramsan?",
  "\\p{L}*rutiini\\p{L}*|vaihe\\p{L}*|vaihei\\p{L}*|aske(?:l|le)\\p{L}*|kohdan?|kohta|lämmittely\\p{L}*|lämp(?:pä|ä)\\p{L}*|rituaali\\p{L}*|resetti\\p{L}*|resetiksi|avainsana\\p{L}*|tarkistuslista\\p{L}*",
].join("|");
// A verb that needs what it is about: "save that", or "save" on its own.
const it = (verbs) => `(?:${verbs})(?: (?:${IT})(?!\\p{L})| (?:gärna|vaan|vain|nyt|tack|please|pls)(?!\\p{L})|(?= *$))`;
const some = (verbs) => `(?:${verbs})(?= \\S)`;
const SAVE = "save|store|record|log|note(?: down)?|write down|spara|lagra|anteckna|notera|skriv (?:upp|ner|in)|tallenn?a|talleta|säilytä|kirjaa|merkitse|merkkaa|kirjoita(?: (?:ylös|muistiin))?";
const COMMANDS = [
  it(SAVE),
  // A memory ("remember that round in June?") asks for nothing, and "remember to breathe" is advice.
  `${it("remember|kom ihåg|muista")}(?! (?:time|day|round|shot|hole|game|one time)(?!\\p{L}))(?!(?<= that) \\S+ \\S+)`,
  `(?:save|store|record|log|note|write down|spara|lagra|anteckna|notera|tallenn?a|talleta|kirjaa|merkkaa|kirjoita) (?:\\p{L}+ ){0,3}(?:${ROUTINE})`,
  "lock (?:that|this|it) in|lägg (?:det|den|detta)(?: här)? på minnet|paina (?:se |tämä |tää |toi )?mieleen|pidä(?= .*(?<!\\p{L})tallessa)|(?:laita|pistä|pane|ota)(?= .*(?<!\\p{L})(?:talteen|muistiin|ylös|käyttöön))",
  `keep (?:that|this|it|these|those|them)(?=.* (?:as|in) )|make (?:that|this|it) (?:my|a|an|the)|use (?:that|this|it|these)(?=.* (?:as|from now on)(?!\\p{L}))|turn (?:that|this|it) into`,
  `${some("add|remove|delete|erase|take out|cut out|get rid of|change|update|replace|swap|switch|rename|edit|modify|adjust|tweak|overwrite|insert|include|shorten|extend|expand")}(?! (?:that|this|it) to the (?:list|pile))`,
  "set (?:the|my|that|this|it|cue|trigger)(?=.* (?:to|as) )",
  some("lägg (?:till|in)|byt(?: ut)?|ändra|uppdatera|ersätt|döp om|justera|ta bort|radera|stryk|flytta|skriv över|korta|utöka|bygg ut|förläng"),
  "lägg (?:det|den|dem|ett|en)(?=.* (?:till|in))|sätt (?:min|mitt|det|den|cue\\p{L}*)(?=.* till )|gör (?:det|den|detta)(?: här| där)? till|använd (?:det|den|detta|denna)(?=.* som )",
  some("lisää(?! (?:tällai|tämmöi|samanlai|näit|noit))|vaihda|muuta|päivitä|korvaa|poista|siirrä|nimeä|säädä|lyhennä|aseta|jatka|pidennä|laajenna"),
  "tee (?:siitä|tästä|tosta|tuosta)|käytä (?:tätä|sitä|tota|tuota)",
  some("tallennetaan|talletetaan|kirjataan|lisätään|vaihdetaan|muutetaan|poistetaan|korvataan|päivitetään|vi (?:sparar|lägger till|byter|ändrar|tar bort|ersätter)"),
].join("|");
// Verbs with other uses ("take it easy", "cut it out", "remember that the range closes at eight"): only with the routine named.
const LOOSE_COMMANDS = [
  "(?:drop|move|put|cut|take|leave) \\S+|make (?:the|my) \\S+|remember that|ta \\S+(?=.* bort)|bort med|kom ihåg att|muista,? että",
  "(?:laita|pistä|pane|ota)(?= .*(?<!\\p{L})(?:pois|tilalle|ennen|jälkeen|ekaks\\p{L}*|ensimmäise\\p{L}*|viimeise\\p{L}*|mukaan|väliin))",
].join("|");
// The same verbs as they stand after "can you", "I want you to" and the like.
const ASKED_FOR = [
  some("add|remove|delete|erase|take out|change|update|replace|swap|switch|rename|edit|modify|adjust|tweak|overwrite|insert|include|shorten|extend|expand|drop|move|put|cut|set|make|use"),
  it("save|store|record|log|note(?: down)?|write down|keep|remember"),
  it("sparar?|lagrar?|antecknar?|noterar?|skriva?r? (?:upp|ner|in)|komm(?:a|er) ihåg|minnas"),
  some("lägga?r? (?:till|in)|byta?r?(?: ut)?|ändrar?|uppdaterar?|ersätta?r?|döpa?r? om|justerar?|tar? bort|raderar?|stryka?r?|flyttar?|sätta?r?|göra?|använda?r?"),
  it("tallentaa|tallentaisit|tallennat|tallettaa|säilyttää|kirjata|kirjaat|merkitä|merkata|muistaa|muistat"),
  some("lisätä|lisäät|vaihtaa|vaihdat|muuttaa|muutat|päivittää|päivität|korvata|korvaat|poistaa|poistat|siirtää|siirrät|nimetä|säätää|lyhentää|asettaa|laittaa|laitat|pistää|ottaa|otat|tehdä|teet|käyttää"),
].join("|");
const ASKING = [
  "(?:can|could|would|will) (?:you|u)(?: (?:please|pls|also|just|maybe|perhaps|kindly))*|i(?:'d| would)? ?(?:want|like|love) you to|let'?s|i(?:'d| would)? ?(?:want|like|love) to",
  "(?:kan|kunde|skulle) du(?: (?:snälla|kunna|vilja|också|bara|gärna|då|nu))*|jag (?:vill|skulle vilja|önskar)(?: gärna)?(?: att du)?|låt oss|kan vi",
  "(?:voi(?:si)?tko|voi(?:si)?t ?sä|viitsi(?:si)?tkö|pysty(?:isi)?tkö|saatko)(?: (?:sä|sinä|vielä|nyt|kans|myös|vaikka))*|halua(?:n|isin)(?: että(?: (?:sä|sinä))?)?",
].join("|");
const COMMAND = start(`(?:(?:${OPENING}) )*(?:${COMMANDS})`);
const LOOSE_COMMAND = start(`(?:(?:${OPENING}) )*(?:${LOOSE_COMMANDS})`);
// "Save" and "ok tallenna vaan" are about what was just shown.
const BARE = start(`(?:(?:${OPENING}) )*(?:${SAVE}|remember|kom ihåg|muista)(?: (?:gärna|vaan|vain|nyt|tack|please|pls|thanks|kiitos))* *$`);
const POLITE = start(`(?:(?:${OPENING}) )*(?:(?:${ASKING}) (?:${ASKED_FOR})|would you mind (?:saving|storing|adding|removing|changing|updating|replacing|swapping))`);
// "Can you save playbooks?" asks what Hilla can do, and "I want to remember that feeling" is a thought.
const NOT_ASKED = word(
  "(?:save|store|remember|add|change|update|remove|edit|spara|ändra|lägga till|tallentaa|muuttaa|lisätä) (?:routines|playbooks|things|stuff|habits|anything|steps|rutiner|saker|vanor|steg|rutiineja|asioita|tapoja|vaiheita)(?= *$)|(?:want|like|love) to (?:remember|keep)|vill (?:gärna )?(?:komma ihåg|minnas)|haluan muistaa",
);

// --- What takes a request back, or leaves it open --------------------------------

const VERB = [
  "(?:sav|stor|chang|updat|replac|remov|delet|us|writ|not)(?:e|es|ing|ed)|(?:remember|record|keep|add|swap|edit|log)(?:s|ing|ed)?|kept|wrote",
  "spar\\p{L}*|lagra\\p{L}*|anteckna\\p{L}*|notera\\p{L}*|lägg\\p{L}*|byt\\p{L}*|ändra\\p{L}*|uppdatera\\p{L}*|ersätt\\p{L}*|radera\\p{L}*|skriv\\p{L}*|kom\\p{L}* ihåg|ta bort|göra?|använd\\p{L}*",
  "tallen\\p{L}*|tallet\\p{L}*|säilyt\\p{L}*|muista\\p{L}*|kirja(?:a|ta|taan)|merki\\p{L}*|merkk\\p{L}*|lisä\\p{L}*|vaih\\p{L}*|muut\\p{L}*|päivit\\p{L}*|korva\\p{L}*|poist\\p{L}*|lait\\p{L}*|tee|tehdä|ota|ottaa",
].join("|");
// Phrases that are a no, or a wait, and nothing else.
const NO_EN =
  "no|nope|nah|naw|no way|no thanks?|no thank you|no wait|never|never ?mind|maybe not|or not|not (?:now|yet|today|this time|this one|that|that one|really|at all)|don'?t|do not|cancel(?: (?:it|that|this))?|stop(?: (?:it|that))?|skip (?:it|that|this)|forget (?:it|that|this|about it)|leave (?:it|that)(?: (?:be|out|as is))?|drop (?:it|that)|scrap (?:it|that)|scratch that|wait(?: (?:a (?:sec|second|minute|moment|bit)|up))?|hold (?:on|off)|hang on|one (?:sec|moment)|pass|i'?ll pass|let me think(?: about it)?|i'?ll think about it";
const NO_SV =
  "nej|nä|nää|nix|nja|icke|inte|inte (?:nu|än|idag|den|det|alls|direkt|just nu)|låt bli|låt det vara|strunta? i (?:det|den)|glöm (?:det|den|bort det)|skit i det|skippa (?:det|den)|hoppa över(?: det)?|avbryt|stopp?|sluta|vänta(?: (?:lite|nu|en stund))?|jag avstår|avstår|jag ska (?:fundera|tänka)(?: på (?:det|saken))?|får fundera|kanske inte";
const NO_FI =
  "ei|en|ei kii?tos|ei (?:nyt|vielä|tänään|tätä|sitä|kuitenkaan|sittenkään|tällä kertaa)|älä|älkää|unohda(?: (?:se|koko juttu))?|anna olla|antaa olla|jätä (?:väliin|se|sikseen)|jätetään(?: (?:väliin|se))?|peru|peruuta|seis|odota(?: (?:vähän|hetki))?|hetki(?:nen)?|oota|mietin(?: (?:sitä|vielä))?|täytyy miettiä|ehkä ei";
const BEFORE_NO = "oh|ok|okay|well|actually|hmm+|sorry|but|and|or|yeah|yes|thanks|thank you|please|just|then|on second thoughts?|men|fast|eller|tack|snälla|förresten|egentligen|mutta|mut|tai|kiitos|no|nyt|sittenkin|itse asiassa|eikun?|siis|hei|ja|joo|jo";
const ONLY_NO = new RegExp(`^(?:(?:${loose(BEFORE_NO)}) )*(?:${loose(`${NO_EN}|${NO_SV}|${NO_FI}`)})(?: (?:please|thanks|thank you|now|then|anymore|tack|snälla|nu|då|kiitos|nyt|sitten|enää))*$`, "iu");
const REFUSALS = [
  ONLY_NO,
  word("no wait|wait,? no|actually,? no|or (?:no|not|leave it)|no,? (?:keep|leave) (?:it|that)|scratch that|on second thoughts?|not (?:this|that) (?:one|routine|step)"),
  word("(?:eller|men|nej|nä) (?:nej|nä+|inte|vänta)|vänta,? (?:nej|nä+)|inte (?:den|det) (?:här|där)|behåll (?:den|det)(?= *$)|behåll(?= *$)"),
  word("tai (?:ei|siis|sittenkin)|eiku(?:n)?|ei(?:pä)? sitten(?:kään)?|ei (?:tätä|tota|tuota|sitä|tämä|toi)|jätä(?= *$)|jätä (?:se|toi)(?= *$)"),
  // Everything at once is no small change, and often no wish at all.
  word("(?:delete|remove|erase|wipe) (?:it all|all|everything|my (?:whole|entire))|(?:radera|ta bort|släng) (?:allt|alltihop|hela (?:mitt|min))|poista (?:vaan |vain |sitten )?(?:kaikki|koko)"),
  // The no stands before the verb, or in Swedish after it.
  word(`(?:don'?t|do not|didn'?t|doesn'?t|never|not|no need|needn'?t|without|instead of|stop|avoid|refrain from|hold off(?: on)?)(?: \\p{L}+){0,3} (?:${VERB})`),
  word(`(?:inte|aldrig|låt(?:er)? bli att|slipper?|undvik\\p{L}*(?: att)?|onödigt att|sluta)(?: \\p{L}+){0,3} (?:${VERB})`),
  word(`(?:älä|älkää|ei|en|et|emme|eikä|enkä|turha|ilman(?: että)?|lopeta)(?: \\p{L}+){0,3} (?:${VERB})`),
  word(`(?:${VERB})(?: (?:det|den|dem|dom|detta|denna|här|där|något|nåt|till|bort|ihåg|ut|om|in|upp|ner))* (?:inte|ej|aldrig|ingenting|inget|inga|ingen)`),
  word(`(?:${VERB}) (?:nothing|none|no(?! (?:matter|doubt)))|(?:save|keep|spare) (?:your breath|yourself)`),
  word("rather (?:you )?(?:not|didn'?t|don'?t)|no need|not (?:needed|necessary|worth|interested)|(?:i )?(?:don'?t|do not) (?:want|think|need|like)|no way|not a chance"),
  word("behövs (?:nog |verkligen )?inte|inte nödvändigt|helst inte|hellre inte|vill inte|tycker inte|aldrig i livet|absolut inte"),
  word("ei (?:oo |ole )?tar(?:vitse|peen|peellista|tte|vii)|mieluummin (?:ei|en|et)|en (?:mä )?halu\\p{L}*|ei todellakaan|ei missään nimessä|ehdottomasti ei"),
];
const LEFT_OPEN = [
  // On a condition.
  word("if(?! not already)|unless|until|as long as|provided|assuming|once (?:i|you|we|that|it)|only (?:if|when|after|once)|after (?:i|you|we)|when (?:i|you|we|it|that)(?:'(?:ve|s)| have| has| is| get| say| tell| feel)"),
  word("om (?:jag|du|vi|det|den|inte|möjligt)|ifall|såvida|förutsatt|så länge|först (?:när|efter|om|måste)|när (?:jag|du|vi) (?:har|är|säger|kommer|får)|efter att"),
  word("jos|mikäli|ellei|kunhan|vasta|sitten kun|kun (?:olen|oon|olet|oot|sanon|ehdin|pääsen)|ensin (?:pitää|täytyy|mun|minun)"),
  // Later, or half meant.
  word("later|tomorrow|some ?day|sometime|another (?:time|day)|eventually|i guess|i suppose|kind of|kinda|sort of|or something|whatever|probably|dunno"),
  word("senare|i ?morgon|en annan (?:gång|dag)|(?:nån|någon) gång|antar jag|väl|typ|eller nåt|troligen|antagligen|förmodligen|nog|vet inte"),
  word("myöhemmin|huomenna|joskus|toiste|toinen kerta|kai|varmaan|luultavasti|luulisin|en tiiä|tai jotain|ihan sama"),
  // It changes what was shown, or means another one.
  word("but(?! (?:keep|leave) (?:the rest|everything else|all else))|except|without|although|though|men(?! behåll resten)|fast(?= (?:inte|jag|du|vi|bara|utan|först|det|den))|förutom|utan|mut(?:ta)?(?! (?:pidä|jätä) (?:loput|muut))|paitsi|ilman"),
  word("the one (?:about|for|with|from)|den (?:om|för|med|från) \\p{L}+|se joka|sen jossa"),
  word("(?<!(?:overwrite|replace|remove|delete|drop) )the (?:other|previous|first|second|third|last|old|earlier) (?:one|routine|version)|den (?:andra|förra|första|gamla|tidigare)(?= *$| (?:rutinen|versionen|istället))|(?:sen|se|ton|tuon) (?:toisen|toinen|edellisen|edellinen|vanhan|vanha|ensimmäisen|ekan)"),
];
// Said the other way round from what it means.
const IRONIC = new RegExp(
  `(?<!\\p{L})(?:${loose(
    [
      "yeah,? right|as if|oh,? (?:great|sure|wonderful|joy|perfect|yeah|fantastic|brilliant)|sure,? (?:because|cause|why not)|because (?:that|it) (?:worked|went|helped)|what could (?:possibly )?go wrong|just what i need(?:ed)?|like that(?:'ll| will| would)? (?:help|work)",
      "jo,? (?:visst|tjena|säkert|tack så mycket)|jaja|ja,? ja|visst,? (?:för|eftersom)|eller hur|som om|precis vad jag behöv\\p{L}*",
      "joo,? ?joo|joopa joo|juu,? ?juu|just joo|just niin varmaan|joo varmaan|varmaan joo|no niinpä(?: niin)?|kyllä varmaan|vai niin|ihan kuin|juuri mitä tarvits\\p{L}*",
    ].join("|"),
  )})(?!\\p{L})|🙄|😒|🤨|🤡|👎|❌|🚫|🛑|(?<!\\S)/s(?!\\S)`,
  "iu",
);
// Someone else's words, or a page's: "my coach said save it".
const REPORTED = word(
  "(?<!(?<!\\p{L})i )(?:said|says|saying|told|asked|wrote|writes|suggested|thinks|quote)|(?:goes|went|(?:was|is|be) like)(?= *$)|(?<!(?<!\\p{L})jag )(?:sa|sade|säger|skrev|skriver|bad (?:mig|dig|om)|tyckte|tycker|föreslog|citat)|sanoi|sanoo|käski|pyysi|kirjoitti|ehdotti|neuvoi|(?<!(?:ota|otetaan|laita|lisää) )(?<!(?:ota|otetaan|laita|lisää) \\p{L}+ )\\p{L}+n mukaan|lukee|luki",
);

const plain = (reply) => String(reply ?? "").normalize("NFC").replace(/[‘’`´]/g, "'").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim();
const ABOUT_SAVING = word("sav(?:e|ing)|stor(?:e|ing)|remember|record|spara|lagra|anteckna|tallen\\p{L}*|tallet\\p{L}*|muista");
const clausesIn = (text) => text.split(/[.!?;,\n()]+(?!\d)|\s[–—-]+\s/u).map((clause) => clause.replace(/\s+/g, " ").trim()).filter(Boolean);
// Quoted words are someone's, or a text to be saved; the apostrophe of "don't" is no quotation mark.
const unquoted = (text) => text.replace(/["“”«»][^"“”«»]*["“”«»]|(?<![\p{L}\p{N}])'[^']*(?:'(?=\p{L})[^']*)*'(?!\p{L})/gu, " … ");
const isRefusal = (clause) => REFUSALS.some((pattern) => pattern.test(clause));

/**
 * What a stretch of text asks for: `clear`, `loose` (a verb with other uses),
 * null when it asks for nothing, or `no` when something in it turns the
 * request down, leaves it open, or is somebody else's.
 */
function readAsk(text) {
  if (REPORTED.test(text)) return "no";
  let found = null;
  for (const sentence of unquoted(text).match(/[^.!?;\n]+[.!?;]*/gu) ?? []) {
    if (LEFT_OPEN.some((pattern) => pattern.test(sentence)) || isUnsure(sentence)) return "no";
    const clauses = clausesIn(sentence);
    if (clauses.some((clause) => isRefusal(clause) || NOT_ASKED.test(clause))) return "no";
    const isPolite = clauses.some((clause) => POLITE.test(clause));
    // Any other question comes before the request: "save it? or change it first?"
    if (sentence.includes("?") && !isPolite) return "no";
    if (isPolite || clauses.some((clause) => COMMAND.test(clause))) found = "clear";
    else if (clauses.some((clause) => LOOSE_COMMAND.test(clause))) found ??= "loose";
  }
  return found;
}

function readRequest(reply) {
  const text = plain(reply);
  if (!text || text.length > 2000 || IRONIC.test(text)) return null;
  // What is to be saved starts at the first colon or line break; "22:30" has a colon of its own.
  const at = text.search(/(?<!\d):|:(?!\d)|\n/u);
  const [first, content] = at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
  let ask = readAsk(first);
  if (ask && isTakenBack(content)) return null;
  // "My reset: walk away, breathe. Save that."
  const sentences = content.match(/[^.!?\n]+[.!?]*/gu) ?? [];
  if (sentences.length > 1) ask ??= readAsk(sentences.at(-1));
  return ask === "no" ? null : ask;
}

/** Whether the reply asks for something to be saved, changed or removed, with nothing in it that takes that back or leaves it open. */
export const isRequest = (reply) => readRequest(reply) !== null;

// "Save this: walk away, breathe. No wait, don't save it." A step such as "don't change your grip" takes nothing back.
function isTakenBack(content) {
  const clauses = clausesIn(content);
  const last = clauses.at(-1) ?? "";
  return clauses.length > 1 && !/^stopp?$|^seis$/iu.test(last) && (ONLY_NO.test(last) || (isRefusal(last) && ABOUT_SAVING.test(last)));
}

// "Yes, add milk to the shopping list" is a request too, for something else.
const POINTS = word("that|this|it|these|those|them|det|den|dem|dom|detta|denna|dessa|tämä|tämän|tätä|tää|tän|toi|ton|tuo|tuon|se|sen|sitä|siitä|tästä|nämä|nää|noi|ne");
const OTHER_THING = word(
  [
    "(?:shopping|grocery|to-?do) list|todos?|tasks?|calendar|reminders?|meetings?|appointments?|events?|e?-?mails?|drafts?|alarms?|photos?|contacts?|notes?",
    "(?:handlings|inköps|att-?göra-?)list\\p{L}*|uppgift\\p{L}*|kalender\\p{L}*|påminnelse\\p{L}*|möte\\p{L}*|mejl\\p{L}*|mail\\p{L}*|utkast\\p{L}*|larm\\p{L}*",
    "(?:kauppa|ostos|tehtävä)list\\p{L}*|tehtäv\\p{L}*|kalenteri\\p{L}*|muistutu\\p{L}*|palaver\\p{L}*|kokou\\p{L}*|sähköpost\\p{L}*|meili\\p{L}*|luonno\\p{L}*|hälyty\\p{L}*",
  ].join("|"),
);
const NAMES_ROUTINE = word(ROUTINE);
const COMMON = new Set("the|and|that|this|with|for|from|into|then|have|your|you|are|was|och|att|det|den|som|med|for|fran|till|sen|min|mitt|mina|ett|han|hon|kun|jos|tai|etta|mun|sun".split("|"));
// What a text is about, in whichever form its words stand: "visualize" and "visualization" start alike.
const contentOf = (value) => (String(value ?? "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).map((entry) => fold(entry).slice(0, 5)).filter((entry) => !COMMON.has(entry));

/**
 * Whether the reply asks for this routine to be written: a request that names
 * a routine or its content, or points at what was just shown ("save that").
 * @param texts what would be written: the routine's name, steps, cue
 */
export function asksForRoutine(reply, texts = []) {
  const ask = readRequest(reply);
  if (!ask) return tellsRoutine(reply, texts);
  const text = plain(reply);
  const content = new Set(texts.flatMap(contentOf));
  if (NAMES_ROUTINE.test(text) || contentOf(text).some((entry) => content.has(entry))) return true;
  return ask === "clear" && !OTHER_THING.test(text) && (POINTS.test(text) || clausesIn(text).some((clause) => BARE.test(clause)));
}

const REPLACES = word(
  "replace|overwrite|instead|swap it|new version|start over|redo|ersätt|byt ut|skriv över|i ?stället|ny version|börja om|gör om|korvaa|korvata|vaihda se|tilalle|sen sijaan|uusi versio|uusiksi|aloita alusta",
);
/** Whether a request asks to replace what is saved, and not just to save. */
export const asksToReplace = (reply) => isRequest(reply) && REPLACES.test(plain(reply));

// --- A routine told as it is -----------------------------------------------------

const STANDING = word(
  [
    "my [\\p{L}' -]{0,40}(?:routine|reset|playbook|checklist|setup|set-up|prep|warm-?up|ritual|cue(?: word)?)(?!\\p{L})[\\p{L}' -]{0,30} (?:is|are|goes)|from now on|going forward",
    "min(?:a)? [\\p{L}' -]{0,40}(?:rutin|checklista|uppvärmning|ritual|reset|cue|nyckelord|ramsa)\\p{L}*(?!\\p{L})[\\p{L}' -]{0,30} (?:är|går|består)|från och med (?:nu|idag)|hädanefter|framöver",
    "(?:(?:mun|minun) [\\p{L}' -]{0,40})?(?:rutiini|tarkistuslista|lämmittely|rituaali|resetti|avainsana|cue)\\p{L}*(?!\\p{L})[\\p{L}' -]{0,30} (?:on|menee)|tästä (?:lähtien|eteenpäin)|jatkossa",
  ].join("|"),
);

/**
 * Whether the message tells the routine that is to be saved as the user's
 * standing one: "my pre-round routine is target, breath, commit". Most of what
 * would be saved has to be in the message, so "my routine is a mess" saves
 * nothing.
 * @param texts what would be saved: the steps, or a changed step or cue
 */
export function tellsRoutine(reply, texts = []) {
  const text = plain(reply).toLowerCase();
  if (!STANDING.test(text) || text.includes("?") || IRONIC.test(text) || REPORTED.test(text)) return false;
  const [told] = text.split(/[:,\n]/u);
  if (saysNo(told) || isUnsure(told)) return false;
  const said = new Set(contentOf(text.replace(STANDING, " ")));
  const toSave = texts.map(contentOf).filter((words) => words.length > 0);
  return toSave.length > 0 && toSave.filter((words) => words.some((entry) => said.has(entry))).length * 2 >= toSave.length;
}
