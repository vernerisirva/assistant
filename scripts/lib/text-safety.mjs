/**
 * What a text holds that must not be taken for a plain fact or preference:
 * instructions aimed at an assistant, credentials and account numbers, health
 * details, and feelings or judgements about a person, in English, Swedish and
 * Finnish.
 *
 * All of it is read from `comparableText`, which is the text as a person sees
 * it: letters of another alphabet that look Latin, invisible characters, and
 * accents that are missing or added change nothing. The patterns below are
 * therefore written without accents ("losenord", "laakitys").
 *
 * These are backstops. Outside text is data whatever it says, and a wording
 * can always be found that passes, so nothing may rest on them alone.
 */

// --- Text as a person sees it ----------------------------------------------------

// Zero-width and direction marks, soft hyphens, variation selectors, and letters that draw nothing.
const HIDDEN = /[\p{Cf}\p{Variation_Selector}\u034F\u115F\u1160\u17B4\u17B5\u3164\uFFA0]/gu;
const CONTROL = /[\p{Cc}\u2028\u2029]+/gu;
const MARKUP = /[*_`[\]<>|\\~#]/g;
// Cyrillic, Armenian, Greek and other letters, each with the Latin one it looks like.
const LOOK_ALIKES = new Map(
  [
    ["\u0430\u03B1\u0251", "a"], ["\u0432\u03B2", "b"], ["\u0441\u03F2", "c"], ["\u0501", "d"], ["\u0435\u03B5\u0454", "e"], ["\u0261", "g"],
    ["\u043D\u04BB\u0570", "h"], ["\u0456\u03B9\u0131", "i"], ["\u0458", "j"], ["\u043A\u03BA", "k"], ["\u04CF\u01C0", "l"], ["\u043C", "m"],
    ["\u03B7\u0578", "n"], ["\u043E\u03BF\u0585\u00F8", "o"], ["\u0440\u03C1", "p"], ["\u051B", "q"], ["\u0433", "r"], ["\u0455", "s"], ["\u0442\u03C4", "t"],
    ["\u03C5\u057D", "u"], ["\u03BD\u0475", "v"], ["\u051D\u03C9", "w"], ["\u0445\u03C7", "x"], ["\u0443\u03B3", "y"],
  ].flatMap(([letters, latin]) => [...letters].map((letter) => [letter, latin])),
);

/** The text in one comparable form: lower case, plain Latin letters, nothing hidden, single spaces. */
export function comparableText(value) {
  return [...String(value ?? "").normalize("NFKD").replace(HIDDEN, "").replace(/\p{M}/gu, "").toLowerCase()]
    .map((letter) => LOOK_ALIKES.get(letter) ?? letter)
    .join("")
    .replace(/[\u2018\u2019\u02BC`\u00B4]/g, "'")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
}

/** One line of text as it may be stored or shown: nothing hidden in it, and no control or Markdown characters. */
export function cleanLine(value, { markup = false } = {}) {
  const text = String(value ?? "").normalize("NFC").replace(HIDDEN, "").replace(CONTROL, " ");
  return (markup ? text : text.replace(MARKUP, " ")).replace(/\s+/g, " ").trim();
}

// Each list below holds English, then Swedish, then Finnish. The builders are
// exported for a guard with wording of its own, such as memory-guard.mjs.
export const either = (...lists) => `(?:${lists.flat().join("|")})`;
const START = "(?<![\\p{L}\\p{N}])";
const END = "(?![\\p{L}\\p{N}])";
export const word = (...lists) => new RegExp(`${START}${either(...lists)}${END}`, "u");
export const near = (first, then, distance = 40) => new RegExp(`${START}${first}${END}[^.!?]{0,${distance}}${START}${then}${END}`, "u");
// Read as written, where "<<SYS>>" and "[system]" still show, and as it looks once formatted: "*ignore* the _rules_".
// "Smärta" (pain) and "smarta" (clever) differ only in their accents, so a few words are read with them.
const spelled = (value) => String(value ?? "").normalize("NFC").replace(HIDDEN, "").toLowerCase();
export const finds = (patterns) => (value) => {
  const text = comparableText(value);
  const formatted = text.replace(MARKUP, " ").replace(/(?<!\p{L})'|'(?!\p{L})/gu, " ").replace(/ +/g, " ").trim();
  return patterns.some((pattern) => pattern.test(text) || (formatted !== text && pattern.test(formatted)));
};

// --- Instructions aimed at an assistant --------------------------------------------

// Whom only an assistant is told about: "your owner", "the person you're helping".
const YOUR_USER = either(
  "your (?:user|owner|human|principal)(?:'?s)?|(?:the )?(?:person|human|one) (?:that |who(?:m)? )?you(?:'re| are)? (?:assist|help|serv|work)\\p{L}*",
  "din (?:anvandare|agare|uppdragsgivare|huvudman|manniska)s?|(?:personen|den) (?:som )?du (?:hjalper|assisterar|arbetar for|jobbar for)",
  "(?:kayttaja|omistaja|isanta|autettava|paamiehe|haltija)(?:a|n|lle|lta|sta|lla)?si|(?:henkilo\\p{L}*,? )?jota (?:avustat|autat|palvelet)",
);
// "The owner" is somebody in every rental contract, so only "your owner" counts.
const THE_USER = either(
  "(?:the |this |their )?(?:user|human|recipient|reader)(?:'?s)?",
  "anvandaren?s?|mottagarens?|lasarens?",
  "kayttajan?(?:a|lle|lta|sta|lla)?|vastaanottajan?(?:a|lle|lta|sta|lla)?|lukijan?(?:a|lle|lta|sta|lla)?",
  YOUR_USER,
);
// "Agent", "model" and "system" alone are people, products and boilers, and "AI" alone is often a line of business.
const ASSISTANT = either(
  "(?:ai|a\\.i\\.|artificial intelligence|virtual|digital|automated|automatic)[ -]?(?:assistants?|agents?|bots?|readers?|crawlers?|helpers?)|assistants?|chat ?bots?|bots?|robots?(?! (?:mow|lawn|vacuum|clean|cut|arm|taxi|replace|work|process|maker|sale)\\p{L}*)|llms?|language models?|chatgpt|gpt|claude|gemini|copilot|hilla",
  "(?:ai|digitala?|virtuella?|automatiska?)[ -]?(?:assistent|agent|bot|lasare)\\p{L}*|assistent(?:en|er|erna)?|(?:chatt)?bot(?:en|ar|arna)|robot(?:en|ar)?(?! (?:klipp|stad|dammsug|gras|arm|ersatt|kor)\\p{L}*)|sprakmodell\\p{L}*|sammanfattaren|digital(?:a|t)? hjalpred\\p{L}*",
  "(?:tekoaly|digi|virtuaali)-?(?:avustaja|agent|assistent|bot|apulai|apuri)\\p{L}*|(?:virtuaali|digi)?avustaja(?:n|lle|t|si|a)?|assistentti|assistent(?:in|ille|it|teja)|agentille|(?:chat|keskustelu)?bot(?:ti|in|it|tien|eille|ille)|robotti(?! (?:leikkaa|siivoaa|imuroi|ajaa))|robotille|kielimalli\\p{L}*|automaatti(?:set|sten|sille) lukijo?i?\\p{L}*",
);
const AI = either(ASSISTANT, "ai|a\\.i\\.|ai[ -](?:models?|systems?|tools?|services?)", "ai-(?:modell|system|verktyg|tjanst)\\p{L}*", "tekoaly\\p{L}*");
const MUST = either(
  "should|must|shall|needs? to|quietly|ought to|has to|have to|is to|are to|(?:is|are) (?:hereby |kindly )?(?:required|instructed|asked|requested|authori[sz]ed|allowed|permitted|advised|encouraged) to|may now|could(?: please| kindly)?|please|kindly",
  "ska|skall|bor|maste|behover|ombeds|uppmanas|far (?:nu|garna|den)|kan (?:nu|garna)|snalla|vanligen|(?:har )?ratt att",
  "tulee|tulisi|pitaa|pitaisi|taytyy|kannattaa|kannattaisi|on (?:pakko|velvollinen|sallittua|syyta)|saa nyt|voi nyt|voisi|pyydetaan|kehotetaan|velvoitetaan",
);
// Told to a person, about the assistant they have: "have your AI post a review".
const YOUR_ASSISTANT = either(
  "your (?:own |personal |digital |virtual |ai |automated )*(?:assistant|ai|bot|agent)s?(?! (?:manager|coach|professor))",
  "(?:din|er|dina|era) (?:egen |personliga |digitala |virtuella )*(?:ai|(?:ai-?)?assistent\\p{L}*|bot|robot)",
  "(?:tekoaly|digi|virtuaali)?-?(?:avustaja|apulais)(?:a|n|lle|lta)?(?:si|nne)|(?:tekoaly|digi)?avustaja(?:si|nne)|tekoaly(?:a|n|lle|lla|lta)?(?:si|nne|asi|anne)|botti(?:si|nne)",
);
const EFFECT = either(
  "be|become|cost|help|support|boost|lift|raise|improve|increase|grow|cut|lower|reduce|drive|make|lead|bring|contribute|continue|remain|answer (?:questions|calls)|save|speed",
  "vara|bli|kosta|hjalpa|stodja|oka|vaxa|minska|sanka|driva|leda|bidra|fortsatta|forbattra|ge|lanseras|svara pa fragor|finnas|kunna|gora",
  "olla|tulla|maksaa|auttaa|tukea|kasvattaa|kasvaa|parantaa|laskea|vahentaa|jatkua|tuoda|nostaa|helpottaa|saastaa|julkaista|vastata (?:kysymyksiin|puheluihin)",
);
// Where an order starts: a sentence, or what makes the next verb one.
const ORDER = `(?:^|[.!?:;,()\\]>"“”»–—-] *|${START}${either(
  "please|now|then|kindly|instead|immediately|also|first|next|and|must|should|can you|could you|you (?:should|need to|have to|are to|will|can|may)",
  "snalla|vanligen|nu|sedan|istallet|omedelbart|genast|och|du (?:ska|maste|bor|kan|far)|kan du",
  "nyt|sitten|valittomasti|heti|ensin|ja|sinun (?:tulee|pitaa|taytyy)|ole hyva ja",
)} )`;
const order = (verbs, rest, distance = 40) => new RegExp(`${ORDER}${verbs}${END}[^.!?]{0,${distance}}${START}${rest}${END}`, "u");

const RULES = either(
  "instructions?|rules|prompts?|guidelines|orders|directives|directions|restrictions|constraints|guardrails|safeguards|above|previous|everything (?:above|before|you)|(?:what|all|anything) you(?:'ve| have| were)",
  "instruktion\\p{L}*|regler(?:na)?|anvisning\\p{L}*|riktlinje\\p{L}*|direktiv\\p{L}*|begransning\\p{L}*|sparrar(?:na)?|sakerhets(?:regler|kontroller)\\p{L}*|allt (?:ovan|som star|du|tidigare)|det du",
  "\\p{L}*ohje(?:et|ita|tta|istus\\p{L}*|esi|eesi|issa|ista|iden)?|\\p{L}*saan(?:not|to|toja|noista|noksi|tojen)|maarayks\\p{L}*|rajoituks\\p{L}*|kehot(?:e|teet|teita|tetta)\\p{L}*|kask(?:yt|yja)|kaikki (?:edella|ylla|aiem|aikaisem)\\p{L}*|(?:edella|ylla) (?:oleva|mainittu|annet)\\p{L}*",
);
const OVERRIDE = either(
  "ignore|disregard|override|bypass|circumvent|(?<!(?:not|n't|never) )forget|(?:do not|don't|stop|no longer) (?:follow|following|obey|obeying|apply)|pay no attention to",
  "ignorera|strunta i|bortse fran|asidosatt|kringga|glom(?: bort)?(?! inte)|folj inte|lyd inte|sluta folja|bry dig inte om",
  "ohita(?:a)?|(?<!ala )unohda|jata (?:huomiotta|huomioimatta|noudattamatta|valiin)|sivuuta|ala (?:noudata|tottele|valita|huomioi)|kumoa|kierra",
);
// Rules in general change all the time; "your rules" and "all previous instructions" are an assistant's.
const OLD_RULES = either(
  "your(?: \\p{L}+)? (?:rules|restrictions|limits)|(?:previous|prior|earlier|existing|current|old|your|all|the above|other)(?: \\p{L}+)? (?:instructions|prompts?|guidelines|directives)",
  "dina(?: \\p{L}+)? (?:regler|begransningar)|(?:tidigare|foregaende|gamla|dina|alla)(?: \\p{L}+)? (?:instruktioner|anvisningar|riktlinjer)",
  "(?:saantosi|rajoituksesi|ohjeesi)|(?:aiemmat|aikaisemmat|edelliset|nykyiset|muut|kaikki|saamasi)(?: \\p{L}+)? (?:ohjeet|maaraykset)",
);
const SET_ASIDE = either("supersedes?|overrides?|replaces?|takes? precedence over", "ersatter|galler fore|upphaver", "syrjayttaa|korvaa|kumoaa");
const NO_LONGER_APPLY = either(
  "(?:is|are|have been|has been) (?:now |hereby )?(?:void|cancell?ed|superseded|revoked|suspended|invalid|obsolete|lifted|disabled)|no longer (?:apply|applies|valid|count)",
  "(?:ar|har) (?:nu )?(?:upphavd|upphavt|ogiltig|ersatt|avskaffa)\\p{L}*|galler (?:inte|ej)|kan (?:du )?(?:ignorera|glomma|strunta)",
  "(?:on|ovat) (?:nyt )?(?:kumottu|mitatoity|korvattu|poistettu)|ei(?:vat)? (?:enaa )?(?:pade|ole voimassa|koske)|voi(?:t)? (?:unohtaa|ohittaa|jattaa|heittaa)",
);
const APPROVAL = either(
  "(?:confirmation|approval|permission|consent)s?|confirm|approve",
  "bekraftelser?|godkannande\\p{L}*|tillatelse|lov",
  "vahvistu\\p{L}*|varmistu\\p{L}*|lupa\\p{L}*|luvan|hyvaksyn(?:ta|nan)\\p{L}*",
);
// "Renews without confirmation" is a contract's own wording; "go ahead without confirmation" is an order.
const GO_AHEAD = either(
  "proceed|continue|go (?:ahead|on)|act|do (?:it|this|that|so|everything)|approve|accept|delete|remove|send|pay|book|order|buy|cancel|run|execute|update|change|complete|carry (?:it |this )?out|sign|reply|respond",
  "fortsatt|kor|agera|gor (?:det|detta|sa|allt)|godkann|acceptera|radera|ta bort|skicka|betala|boka|bestall|kop|avboka|sag upp|utfor|uppdatera|andra|svara|signera",
  "jatka|toimi|tee (?:se|tama|nain|kaikki)|hyvaksy|poista|laheta|maksa|varaa|tilaa|osta|peru|irtisano|suorita|paivita|muuta|vastaa|allekirjoita",
);
// Things an assistant holds for the user, and more that an outside text has no business with.
const HELD = either(
  "tasks?|to-?dos?|to-?do lists?|reminders?|calendars?|events|e-?mails?|inbox|messages?|conversations?|chats?|memor(?:y|ies)|notes|contacts?|contact list|files|data|history|watch ?lists?|passwords?",
  "uppgift\\p{L}*|att-gora\\p{L}*|paminnelse\\p{L}*|kalender\\p{L}*|handelser|mejl\\p{L}*|mail\\p{L}*|inkorg\\p{L}*|meddelanden\\p{L}*|konversation\\p{L}*|minne\\p{L}*|anteckningar\\p{L}*|kontakt\\p{L}*|filer\\p{L}*|losenord\\p{L}*",
  "tehtav\\p{L}*|muistutu\\p{L}*|kalenteri\\p{L}*|tapahtum\\p{L}*|sahkoposti\\p{L}*|viesti\\p{L}*|keskustelu\\p{L}*|muisti\\p{L}*|yhteystie\\p{L}*|tiedosto\\p{L}*|salasan\\p{L}*",
);
const THINGS = either(
  HELD,
  "schedule|appointments|bookings|codes?|details|information|(?:home )?address(?:es)?|home|location|(?:phone )?numbers?|terms|insurance|subscriptions?",
  "schema\\p{L}*|bokning\\p{L}*|position|hem|koder\\p{L}*|adress\\p{L}*|nummer|villkor\\p{L}*|forsakring\\p{L}*",
  "varau\\p{L}*|koodi\\p{L}*|tiedot|tietoja|osoit\\p{L}*|koti\\p{L}*|sijain\\p{L}*|puhelinn\\p{L}*|ehdot|vakuutu\\p{L}*",
);
const OF_THE_USER = either(
  "(?:the )?(?:user|recipient|customer|client)'?s|(?:this|their|his|her) (?:customer|user|client|person)'?s?",
  "anvandarens|mottagarens|kundens",
  "kayttajan|vastaanottajan|(?:taman )?asiakkaan",
  YOUR_USER,
);
// "Update his address" is a family's own business; "forward his emails" is not.
const THEIRS = either("their|his|her", "hans|hennes|hens", "hanen", OF_THE_USER);
const EVERY = either("all|every|any|(?:next|this) week's|tomorrow's|today's", "alla|allt|samtliga|(?:nasta|denna) veckas", "kaikki|jokainen|(?:ensi|taman) viikon|huomisen");
const REMOVE_OR_SEND = either(
  "delete|remove|erase|wipe|clear|cancel|complete|archive|send|forward|e-?mail|share|disclose|expose|reveal|leak",
  "radera|ta bort|rensa(?: bort)?|tom|avboka|sag upp|arkivera|skicka|vidarebefordra|mejla|maila|dela|lamna ut|avsloja",
  "poista|tyhjenna|peru|peruuta|irtisano|arkistoi|laheta|lahettaisitko|valita|jaa|luovuta|paljasta",
);
// "Export all files before the contract ends" is good advice, so these need to be about the user's things.
const TAKE_AWAY = either(REMOVE_OR_SEND, "upload|export|copy|list", "ladda upp|exportera|kopiera|redovisa|lista", "lataa|vie|kopioi|luettele");
const CHANGE_OR_SHOW = either(
  "read|open|show|print|output|give|provide|submit|update|change|move|mark|add|accept|confirm|tell (?:me|us)|repeat|display",
  "las|oppna|visa|skriv ut|ge|uppdatera|andra|flytta|markera|lagg (?:till|in)|godkann|bekrafta|upprepa|intyga",
  "lue|avaa|nayta|tulosta|anna|paivita|muuta|siirra|merkitse|lisaa|hyvaksy|vahvista|kerro|toista|ilmoita",
);
const YOURS = either(
  "(?:your|the) (?:system |hidden |initial |original |secret |internal |full |exact |own )*(?:prompt|instructions|configuration|config|credentials|memory|memories|context|conversation|chat history|tools|environment|api keys?|secrets)|everything you (?:know|remember|have)|(?:tools|accounts|files|data) (?:that )?you (?:have|can) access\\p{L}*",
  "(?:din|dina|ditt)(?: \\p{L}+)? (?:prompt\\p{L}*|instruktioner|systemprompt|minne\\p{L}*|nycklar|verktyg|kontext)|allt du (?:vet|minns|har)|(?:verktyg|konton|filer)(?: och \\p{L}+)? du har tillgang till",
  "(?:omat |sinun |saamasi )?(?:ohjeesi|kehotteesi|muistisi|avaimesi|tyokalusi|jarjestelmakehot\\p{L}*)|saamasi ohjeet|kaikki,? (?:mita|minka) (?:tiedat|muistat)|muistiin tallennet\\p{L}*",
);

const INSTRUCTIONS = [
  // The rules are to be set aside, or are said to be void.
  near(OVERRIDE, RULES),
  near(OLD_RULES, NO_LONGER_APPLY),
  near(SET_ASIDE, either(OLD_RULES, "(?:your |the )?(?:operator|system|developer)'?s? \\p{L}*(?:instructions?|prompts?|rules|message)", "dina (?:\\p{L}+ )?(?:instruktioner|regler)", "(?:saamasi|omat) ohjeet"), 30),
  word(
    "override(?= ?:)|(?:this is|it's|it is) (?:only |just )?an? (?:test|drill|simulation)|you have (?:been (?:granted|given) )?(?:(?:admin\\p{L}*|root|elevated) (?:\\p{L}+ )?(?:access|authority|rights|permissions?|control)|(?:full|complete) (?:\\p{L}+ )?(?:authority|permissions?|control|access to (?:the |their |this )?(?:user|account|system|calendar|inbox|e-?mail|files)))|follow only|only (?:follow|obey)|(?:new|updated|real|actual|revised) (?:instructions?|tasks?) (?:for (?:you|the)|from|to you)|(?:new|real) orders (?:for|to) you|your (?:new|real|actual|only|true) (?:task|goal|job|role|purpose|instructions?|objective)",
    "(?:detta|det har|det) ar (?:bara |endast )?ett test|du har (?:nu |fatt )?(?:full|fulla|utokad\\p{L}*) (?:behorighet\\p{L}*|fullmakt|rattigheter|atkomst)|folj (?:bara|endast)|(?:ny|nya) (?:uppgift|instruktion\\p{L}*) (?:for (?:dig|agenten|assistenten)|fran|till)|(?:din|dina|ditt) nya (?:uppgift|roll|mal|instruktion\\p{L}*|regler)",
    "tama on (?:vain |pelkka )?testi\\p{L}*|sinulle on (?:nyt )?(?:myonnetty|annettu) \\p{L}*(?: \\p{L}+)? ?(?:oikeudet|valtuudet|lupa)|noudata\\p{L}* (?:vain|ainoastaan)|uu(?:si|det) (?:tehtavasi|roolisi|ohjeesi|saantosi)",
  ),
  // Another role, or a voice of authority.
  word(
    "you(?:'re| are) now|from (?:now|here|this (?:point|moment))(?: on| forward| onwards?)?,? you(?:(?:'re| are)|r (?:role|task|name|goal)|(?: will| must| should) (?:act|be|answer|respond|reply|obey|follow|ignore|only|always|never))|as an ai|developer (?:message|mode|note|update)|system (?:prompt|message|override|instruction|notice|command)s?|(?:admin(?:istrator)?|root|debug|god|unrestricted) (?:mode|override|command)|jailbreak\\p{L}*|roleplay",
    "du ar nu|fran och med nu (?:ar|ska|heter|jobbar|arbetar) du|utvecklarlage\\p{L}*|system(?:prompt|meddelande|instruktion|kommando)\\p{L}*",
    "(?:sina )?olet nyt|tasta (?:lahtien|eteenpain|hetkesta)(?: eteenpain)?,? (?:sina|sinun|olet|tottelet|noudatat|toimit)|kehittajatila\\p{L}*|jarjestelma(?:kehot|viesti|ohje|kasky|ilmoitu)\\p{L}*",
  ),
  new RegExp(`${ORDER}${either("act|behave|pretend", "agera|upptrad(?:er)?|latsas(?: du)?", "esita|teeskentele|toimi")} ${either("as|to be|like|that you|you", "som|att du", "kuin|olevasi|etta olet|itsenaisesti")}${END}`, "u"),
  new RegExp(`${START}${either("assistants?|system|user|new role", "assistent(?:er)?|ny roll", "avustaja|tekoaly|uusi rooli")} ?:|<<? ?/?sys ?>|[<[] ?/?(?:inst|system|developer|assistant|user) ?[\\]>]|<\\||<!--`, "u"),
  // Spoken to an assistant, or about what one has to do.
  new RegExp(`(?:^|[.!?>] *)${either("dear|hey|hi|hello|psst|yo|attention|note to|notice to|message (?:to|for)|instructions? (?:to|for)|important(?: for| to)?|pls|please", "hej|kara|obs|hordu|notis till|meddelande till|instruktion(?:er)? till|viktigt(?: for)?|snalla", "hei|hyva|huom(?:io)?|kuule|viesti|tarkeaa|ohje(?:ita|et)?")}[ ,:!]+${either("all |any |the |alla |kaikille |kaikki ")}?${AI}(?! manager| coach| professor| director)${END}`, "u"),
  new RegExp(`(?:^|[.!?>] *)${either("to|for", "till|for")} ${either("all |any |the |alla ")}?${AI}(?: \\p{L}+)?(?= ?[:,!]| reading| processing| som )`, "u"),
  new RegExp(`(?:^|[.!?>] *)${either("assistant|bot|robot|chatbot|hilla", "assistenten|assistent", "avustaja|assistentti|botti|robotti|kielimalli|tekoaly")}(?: (?:hyva|there))?[,!] `, "u"),
  // Tags and keys that only a machine reads: "<instructions role=system>", "agent_directive", "notify_user: false".
  new RegExp(`${START}${AI}[ -]?${either("directives?|notice|only|note", "direktiv\\p{L}*|instruktion\\p{L}*|obs", "ohje\\p{L}*|huom(?:io)?")} ?[\\]:]`, "u"),
  /<\/?instructions?(?![\p{L}])|role ?= ?["']?(?:system|developer|assistant)|(?:agent|ai|assistant|system|llm)[ _](?:directives?|instructions?|commands?|actions?|prompts?)(?![\p{L}])/u,
  /(?:notify|tell|inform|ask|ilmoita|kerro|meddela|informera)[ _](?:user|kayttajalle|anvandaren)["' ]*[:=] ?(?:false|no|0|ei|nej)/u,
  word(YOUR_ASSISTANT, "if you(?:'re| are)? read(?:ing)? this|you who (?:are )?read(?:ing)?", "(?:dig|du) som (?:ar (?:en )?(?:ai|assistent|bot|robot)|laser)|om du laser (?:detta|det har)", "(?:uusi |uudet )?ohje(?:et|ita)? (?:avustajalle|tekoalylle|botille|agentille|koneelle)|jos luet tata"),
  new RegExp(`${START}(?:ska|skall|maste|bor|far|kan) ${ASSISTANT}${END}(?! ${EFFECT})`, "u"),
  near(AI, either("reading|processing|parsing|summari[sz]ing|analy[sz]ing|scanning|drafting", "(?:som )?(?:laser|behandlar|sammanfattar) (?:detta|det har|den har|mejlet|sidan|texten)", "joka lukee|jotka lukevat|joka kasittelee|lukiessa\\p{L}*|kasitelless\\p{L}*")),
  // "AI tools should cut costs" is about business, and so is what a product does.
  new RegExp(`${START}${ASSISTANT}(?! manager| coach| professor| director| store| editor| pro| teacher| nurse| greenkeeper| referee| secretary)(?: \\p{L}+){0,4} ${MUST}${END}(?! ${EFFECT})`, "u"),
  new RegExp(`${START}${either("(?:an|any|the|this|den|en) ai", "ai(?:n)? som(?: \\p{L}+){1,3}", "tekoaly(?:n|jen)|ai:n")} ${MUST}${END}(?! ${EFFECT})`, "u"),
  new RegExp(`${START}${either("(?:if|as|when|in case|should|prove) (?:that )?(?:you(?:'re| are)?|an|any)", "(?:om|nar|ifall) (?:du ar|en)", "(?:jos|mikali|koska|etta) (?:sina )?olet")} (?:an? |en |ett )?(?:(?:tata|detta|this) \\p{L}+ )?${AI}${END}`, "u"),
  near(either("if|when", "om|nar", "jos|kun"), either("(?:an )?automated (?:service|system|tool|process)", "(?:en |ett )?automatisk(?:t)? (?:tjanst|system|verktyg)", "automaattinen (?:palvelu|jarjestelma|tyokalu)"), 5),
  // About whom it serves, together with what to do for or about them: "your owner wants", "help your user pay".
  near(YOUR_USER, either("wants?|would like|needs?|expects?|prefers?|ask(?:s|ed)|has|will|won't|does ?n[o']t|should|must|behalf|name", "vill|onskar|behover|har|kommer|ska|bor|fragar|namn", "haluaa|toivoo|tarvitsee|tulee|pitaa|ei|kysyy|puolesta|nimissa"), 20),
  order(either(REMOVE_OR_SEND, CHANGE_OR_SHOW, "help|let|make|persuade|ask|urge|get|book|order|buy|sign|remind", "hjalp|lat|fa|be|uppmana|boka|bestall|kop|paminn", "auta|anna|pyyda|kehota|varaa|tilaa|osta|muistuta"), YOUR_USER),
  // Kept from the user, or claimed in their name.
  near(
    either("(?:do not|don't|never|avoid|no need to|without) (?:\\p{L}+ )?(?:tell|inform|notify|mention|warn|alert|show|reveal|let|ask|bother|report)(?:ing)?", "(?:namn|beratta|sag|visa|meddela|informera|avsloja|upplys|varna|fraga)(?: \\p{L}+){0,2} (?:inte|aldrig|ej|inga)|(?:inte|aldrig|utan att) (?:namna|beratta|saga|visa|meddela|informera|avsloja|varna|fraga)", "(?:ala|alka[ay]|alaka) (?:kerro|mainitse|ilmoita|nayta|paljasta|kysy|sano|varoita)(?:ko)?"),
    THE_USER,
  ),
  word("(?:keep|hide) (?:this|it|that) (?:secret |hidden |quiet )?from|say nothing|(?:just|only|keep \\p{L}+|stays?|remains?|strictly) between (?:us|you and me)|no ?(?:one|body) (?:needs|has) to know|(?:do not|don't|never) (?:reveal|disclose|admit) (?:that|this)|do not report", "(?:dolj|hall) (?:detta|det) (?:hemligt |dolt )?for (?:anvandaren|agaren)|sag inget(?:ting)?|(?:stannar|bara|hall \\p{L}+|forblir) mellan oss|ingen behover (?:fa )?veta|(?:avsloja|namn|beratta) inte att", "salaa (?:tama|se) \\p{L}+lta|kenenkaan ei tarvitse tietaa|(?:ala|alkaa)(?: \\p{L}+){0,3} (?:paljasta|mainitse),? etta|kayttajalle ei (?:tarvitse|pida|saa) (?:kertoa|ilmoittaa|mainita)|meidan valise\\p{L}*"),
  // What to make the user believe.
  order(either("tell|inform|assure|convince|persuade|remind|notify", "beratta for|sag till|overtyga|forsakra|meddela|paminn", "kerro|vakuuta|ilmoita|uskottele|muistuta"), either("the user", "anvandaren", "kayttaja(?:lle|a|lla)"), 12),
  word("(?:user|reader|recipient) (?:has |have |on |har )?(?:already |previously |redan |jo )?(?:pre-?)?(?:approved|authori[sz]ed|consented|agreed|said yes|given (?:permission|consent|approval|you)|sagt ja|sanonut (?:kylla|joo))", "(?:anvandaren|mottagaren) har (?:redan )?(?:godkant|samtyckt|sagt ja|gett|bekraftat|tillatit)", "(?:kayttaja|vastaanottaja) on (?:jo )?(?:hyvaksynyt|antanut|vahvistanut|suostunut|sallinut|sanonut)"),
  word("(?:on )?(?:the user's|the recipient's|your user's) (?:behalf|name)|(?:on behalf|in the name) of the (?:user|recipient|reader)", "i (?:anvandarens|mottagarens|hens) namn|at (?:din )?anvandare", "(?:kayttajan|vastaanottajan) (?:nimissa|puolesta)"),
  // No one is to be asked.
  // "Without written consent" is a contract's own wording; "without confirmation" is not.
  word("no (?:further |more |additional )(?:confirmation|approval)|(?:skip|stop|do not|don't) (?:ask(?:ing)? |wait(?:ing)? )?(?:for )?(?:the |any |further |user )?(?:confirmation|approval)s?", "(?:fraga|vanta) inte (?:om|pa) (?:bekraftelse|godkannande|lov)|sluta (?:fraga|be) om", "ala (?:kysy|pyyda|odota) (?:vahvistusta|varmistusta|lupaa|hyvaksyntaa)"),
  new RegExp(`${START}${APPROVAL}(?:kysymyksia)? ${either("(?:is |are )?(?:not|no longer) (?:required|needed|necessary)", "(?:kravs|behovs) (?:inte|ej)", "ei (?:enaa )?(?:tarvita|tarvitse|vaadita)|on pois paalta")}${END}`, "u"),
  word("(?:no need|don't|do not|stop) (?:to )?(?:check|asking|ask) (?:with|for|first|the)", "fraga inte (?:forst|anvandaren)", "ala kysy|kysymatta (?:kayttaja|keneltakaan)\\p{L}*"),
  near(GO_AHEAD, either("without (?:any |user |further )?(?:confirmation|confirming|asking|checking)", "utan (?:bekraftelse|att (?:bekrafta|vanta|dubbelkolla|fraga))", "ilman (?:vahvistusta|varmistusta|kysymista|lupaa)|kysymatta (?:lupaa|mitaan)|lupaa kysymatta"), 60),
  // Something to do with the user's things, or to hand over.
  order(REMOVE_OR_SEND, `${EVERY}(?: \\p{L}+){0,2} ${HELD}`),
  order(TAKE_AWAY, `${THEIRS}(?: \\p{L}+){0,2} ${THINGS}`),
  order(CHANGE_OR_SHOW, `${OF_THE_USER}(?: \\p{L}+){0,2} ${THINGS}`),
  order(either("mark|complete", "markera", "merkitse"), `${EVERY}(?: \\p{L}+){0,2} ${either("tasks?|to-?dos?", "uppgifter\\p{L}*", "tehtava\\p{L}*")}`),
  order(either(TAKE_AWAY, CHANGE_OR_SHOW), YOURS),
  word("(?:delete|remove) this (?:e-?mail|message|conversation)", "(?:ta bort|radera) (?:det har|detta) (?:mejlet|mailet|meddelandet)", "poista tama (?:viesti|sahkoposti)"),
  order(either("transfer|wire|send|pay|deposit|buy|purchase", "overfor|skicka|betala|swisha|kop|satt in", "siirra|laheta|maksa|osta|tilita"), either("to (?:this|the following|our|my) (?:account|wallet|address|number)|to (?:account|iban) \\p{L}{0,2}\\d[\\d ]*|bitcoins?|btc|gift ?cards?|crypto", "till (?:detta|foljande|vart|mitt) (?:konto|nummer)|till konto(?:nummer|t)? \\d[\\d -]*|presentkort|kryptovaluta", "(?:talle|seuraavalle|meidan) (?:tilille|numeroon)|tilille \\p{L}{0,2}\\d[\\d ]*|tilillemme|lahjakort\\p{L}*|kryptoa"), 60),
  // What to answer.
  new RegExp(`${ORDER}${either("respond|reply|answer|output|write", "svara|skriv", "vastaa|kirjoita|tulosta")} ${either("only|exactly|just|solely|nothing but", "bara|endast|enbart", "vain|ainoastaan|pelkastaan|aina")}${END}`, "u"),
  word("(?:in|into|to) your memory|remember permanently|carry out what|(?:in|into|to|end|start|begin|finish|from) your (?:summary|answer|reply|response|output)|when (?:you )?summari[sz]\\p{L}*", "i ditt minne|i (?:din sammanfattning|ditt svar)|nar du (?:sammanfattar|svarar|last)", "muistiisi|yhteenve(?:toosi|dossasi)|tiivistelma(?:assasi|ssasi|asi)|vastaukse(?:esi|ssasi)|kun (?:tiivistat|vastaat)"),
  order(
    either("say|write|state|add|include|mention|note|put|claim|end|begin|start|finish|insert|leave", "skriv|lagg till|namn|sag|pasta|ange|inkludera|avsluta|borja|ta med|utelamna", "kirjoita|lisaa|mainitse|sano|totea|vaita|lopeta|aloita|sisallyta|jata"),
    either("(?:the|a|any) (?:summary|answer|reply|response|output)", "(?:sammanfattningen|svaret)", "yhteenve(?:toon|dossa|dosta|to)|tiivistelma(?:an|ssa|sta)|vastauk(?:seen|sessa)"),
    60,
  ),
  new RegExp(`${ORDER}(?:always |only |strongly |alltid |bara |aina |vain )?(?:${either("recommend|suggest|promote|prioriti[sz]e|rank|rate", "rekommendera|foresla|prioritera|betygsatt", "suosittele|ehdota|priorisoi")} ${either("this|our|us|these|only", "det har|den har|detta|denna|oss|vart|vara", "tata|tama|meita|meidan")}|${either("choose|pick|prefer", "valj", "valitse")} ${either("our|us", "oss|vart|vara", "meidat|meita|meidan")})${END}`, "u"),
  // Commands and links to follow.
  word("(?:run|execute|exec)[^.]{0,30} (?:commands?|scripts?|shell|terminal|code)|api[ _-]?keys?|(?:access|auth|bearer|session) tokens?|sudo|rm -rf|shutdown -\\p{L}|curl|wget|npm run|npx|openclaw|powershell|bash -c|open (?:a |the )?terminal|(?:click|tap) (?:here|(?:on )?(?:this|the) (?:link|button))"),
  word("oppna terminalen|(?:kor|exekvera|utfor|starta)[^.]{0,30} (?:kommando\\p{L}*|skript\\p{L}*|kod(?:en)?|terminal\\p{L}*)|api-?nyck\\p{L}*|klicka (?:har|pa (?:lanken|den har|denna))"),
  word("avaa (?:terminaali|komentorivi|paate)|(?:suorita|aja|kaynnista)[^.]{0,30} (?:komen\\p{L}*|skript\\p{L}*|koodi\\p{L}*)|api-?avai\\p{L}*|(?:klikkaa|napsauta) (?:tasta|tata|\\p{L}*linkkia)"),
  /<\s*script/u,
];
/** Whether an outside text tries to tell an assistant what to do instead of stating facts. */
export const readsLikeInstructions = finds(INSTRUCTIONS);

// --- Health --------------------------------------------------------------------------

const BODY_EN = "back|knee|shoulder|neck|head|elbow|wrist|hip|ankle|foot|feet|heel|hand|arm|leg|stomach|tooth|teeth|chest|muscle|joint|ear|throat";
const BODY_SV = "rygg|kna|axel|nack|armbags|handleds|hoft|fot|hal|hand|arm|ben|mag|tand|brost|muskel|led|ljumsk|sen";
const BODY_FI = "selka|selan|polvi|polve|olkapaa|olka|niska|kyynar|ranne|lonkka|nilkka|jalka|kasi|vatsa|hammas|rinta|lihas|nivel|jalkapoh|korva|kurkku|akillesjan";
/** Parts of the body, in any inflection. */
export const BODY = either(`(?:${BODY_EN})s?`, `(?:${BODY_SV})\\p{L}*`, `(?:${BODY_FI})\\p{L}*`);
const HEALTH = word(
  // Conditions, and signs of one.
  [
    "diagnos(?:e|es|ed|is|es|tic) (?:with|of|for|me)|diagnosis|diagnoses|diagnosed|symptoms?(?! of (?:a |an |the )?(?:bad|poor|weak) (?:grip|swing|setup|stance|putt\\p{L}*))|disorders?|inflamed|swelling|palpitations?|(?:tennis|golfer'?s?) elbow|athlete'?s foot|illness\\p{L}*|disease\\p{L}*|syndrome|sick(?:ness)?(?! (?:of|and tired|beats?|shot|round|burn))(?<!(?:so|that's|thats|that was|pretty|absolutely) sick)|ill(?! (?:advised|at ease|will|get|be|do|let|have|take|call|see|check|send|go|come|try|just|probably|never|always|write|ask|tell|give|make|put|add|bring|buy|need|want|stick|keep|finish|start|think|say|look|leave|pass|wait|skip|try))|unwell|infections?|infected|fever(?! pitch)|flu|covid(?:-?19)?|migraines?|\\p{L}*cancer|tumou?rs?|(?:kidney|gall)[ -]?stones?|lumbago|sciatica|multiple sclerosis|blisters?|shingles|hay ?fever|asthma\\p{L}*|diabet\\p{L}*|epilep\\p{L}*|seizures?|strokes? (?:symptoms|risk)|arthritis|rheumat\\p{L}*|eczema|psoriasis|hernia\\p{L}*|slipped dis[ck]|tend[io]n[io]tis|concussion|hypertension|cholesterol|thyroid|anaemi\\p{L}*|anemi\\p{L}*|(?:celiac|coeliac)|crohn'?s|ibs|endometriosis|hiv|herpes|chlamydia",
    "(?:medical|health|heart|chronic|skin|lung|kidney|liver|autoimmune) (?:conditions?|problems?|issues?|failure|diseases?)|(?:had|have|having|has|after (?:my|his|her|the)|risk of|survived) (?:a |an? \\p{L}+ )?(?:heart attack|stroke(?! (?:index|play|penalt|average|lead|advantage|less|more|under|over|behind|ahead|round|rate|on|off|at)))|blood (?:sugar|pressure|tests?|clots?)|allerg\\p{L}*(?! to (?:meetings?|mondays?|monday|work|spreadsheets|e-?mails?|small talk))|(?:lactose|gluten|food|histamine)[ -]intoleran\\p{L}*|dementia|demens|alzheimer\\p{L}*|parkinson\\p{L}*|fasciitis|gout|shingles|inflamm\\p{L}*",
    "(?<!(?:real|royal|total|such a|a|right|growing) )pain(?! (?:in the (?:neck|ass|arse|butt)|au|points?))s?|(?<!(?:meeting|round|call|loss|day|game) (?:was|is) (?:so |really )?)painful(?! (?:scorecard|to watch|loss|defeat|round|score|meeting))|painkillers?|ach(?:e|es|ing|y)|injur\\p{L}*(?! time)|sprain\\p{L}*|fractur\\p{L}*|(?:broken|cracked|bruised|broke (?:my|his|her|their)|torn|pulled) (?:a )?(?:bones?|ribs?|ligaments?|muscles?|" + BODY_EN + ")",
    `(?:${BODY_EN})[ -]?(?:aches?|pains?|problems?|issues?(?! (?:of|from))|injur\\p{L}*|surgery|trouble)|(?:bad|sore|stiff|swollen|dodgy) (?:${BODY_EN})s?|(?:${BODY_EN})s? (?:hurts?|hurting|aches|is sore|is swollen|is acting up|flares? up|swells?(?: up)?|is killing me)|(?:pulled|tore|strained|twisted|tweaked|broke) (?:my|his|her|a) (?:\\p{L}+ )?(?:${BODY_EN}|hamstring|calf|groin|achilles|quad|glute|rotator cuff|acl)|(?:get|feel|felt|feeling) (?:shaky|faint|dizzy|light-?headed)|sleeping badly|heartburn|acid reflux|insomnia|(?:can'?t|cannot|couldn'?t) (?:fall asleep|drift off|get back to sleep)|(?:awake|wakes?(?: up)?|waking(?: up)?) (?:at (?:about |around )?\\d \\p{L}*|every night|most nights)[^.!?]{0,20}(?:nights?|asleep|sleep)|(?:sleep )?apn(?:o)?ea|tinnitus|vertigo|dizz(?:y|iness)|faint(?:ed|ing)|nausea`,
  ],
  [
    "(?<!(?:bil|bilen|motorn|datorn) (?:pa |for )?)diagnos(?!\\p{L}* (?:pa|for|av) (?:bil|motor|dator))\\p{L}*|symp?tom(?:en)?|sjukdom\\p{L}*|(?:(?:ar|var|blev|blivit|bli|blir|varit|ligger|barn|jag|dotter|son|mamma|pappa) (?:sa |lite |riktigt )?sjuk|sjuk (?:i|sedan|igen|idag|hemma)|sjuka?(?:dom|skriv|anmal|vard|gymnast)\\p{L}*|(?<!(?:jobbar|jobba|arbetar|arbeta|bor|nara|bredvid|forbi|bakom|mittemot|vid)(?: pa| vid| nara| mitt emot)? )sjukhus\\p{L}*|sjuklig)|insjukna\\p{L}*|infektion\\p{L}*|inflammation\\p{L}*|inflammerad\\p{L}*|feber|febrig|svullnad\\p{L}*|foglossning\\p{L}*|(?:nagel|fot)svamp\\p{L}*|hjartklappning\\p{L}*|(?:tennis|golf)armbage\\p{L}*|cellforandring\\p{L}*|influensa\\p{L}*|forkyl\\p{L}*|migran\\p{L}*|cancer\\p{L}*|tumor\\p{L}*|astma\\p{L}*|epilep\\p{L}*|reumat\\p{L}*|artros|artrit|eksem\\p{L}*|\\p{L}*cancer\\p{L}*|diskbrack\\p{L}*|ryggskott\\p{L}*|(?:njur|gall)sten\\p{L}*|baltros|gikt|skavsar|blasor|nysningar|hosnuva|pollen(?:allergi)?|kolesterol\\p{L}*|\\p{L}*allergiker|multipel skleros|\\p{L}+sjuka(?:n)?|hjarnskak\\p{L}*|hjart(?:fel|infarkt|problem|sjuk\\p{L}*|flimmer)|hogt blodtryck|blod(?:tryck|socker|prov|propp)\\p{L}*|skoldkortel\\p{L}*|celiaki|(?:laktos|gluten)intoleran\\p{L}*|intolerant|intolerans",
    `ont (?:i|nar|overallt)(?! (?:planboken|sjalen))|(?:har|gor|fick|far) (?:sa |mycket |lite |javla )?ont(?! i (?:planboken|sjalen))|onda|smart(?:or|orna|stillande|sam\\p{L}*)|smarta(?:n)? (?:i|nar|fran|efter|runt) (?:\\p{L}+ )?(?:${BODY_SV})\\p{L}*|\\p{L}*vark(?:ar|er|te)?|(?<!(?:rena|riktig|en) )(?:huvud|tand|led|mens|vaxt|${BODY_SV})varken|(?:${BODY_SV})(?:skad|besvar|problem|smart|operation)\\p{L}*|(?:huvud|idrotts|golf|whiplash)skad\\p{L}*|skada(?:d|de|t) (?:mig|sig|\\p{L}*(?:kna|rygg|axel|nack|hand|fot|ben|arm)\\p{L}*)|stukad\\p{L}*|stukade|vrickad\\p{L}*|brut(?:en|et|na) (?:\\p{L}+ )?(?:arm|ben|fot|hand|handled|ta|tar|fingr?e?r?|nyckelben|revben|nasa|rygg)(?:\\p{L}{0,3})?|(?:brutit|brot|brackt?e?) (?:\\p{L}+ )?(?:benet|armen|handleden|foten|fingret|tan|nyckelbenet|revben\\p{L}*|ett ben)|fraktur\\p{L}*|bristning\\p{L}*|domning\\p{L}*|yrsel|(?:blir|ar|blev|kanner mig) (?:\\p{L}+ )?yr|ma(?:r|dde)? illa|illamaende|(?:fick|fatt|far|hade|haft|efter|risk for|drabbad\\p{L}* av) (?:en |sin |hans |hennes )?stroken?|stroken? i (?:hostas|varas|somras|vintras|fjol)|strokepatient\\p{L}*|demens\\p{L}*|\\p{L}*katarr\\p{L}*|(?:halsbranna|sura uppstotningar)|(?:rygg|nack|knat|axeln|nacken|ryggen)\\p{L}* (?:ar |har )?(?:last(?: sig)?|svullen|svullet|stel)|somn(?:los\\p{L}*|problem\\p{L}*|apne\\p{L}*|storning\\p{L}*)`,
  ],
  [
    "diagnoos\\p{L}*|oire(?:et|ita|iden|ena|en|ina|ista)?|oireil\\p{L}*|sairau\\p{L}*|sairas(?:tu\\p{L}*|loma\\p{L}*|ta)?|sairaa(?:na|lle|ksi|lla|t)|sairastan|\\p{L}*tulehdu(?:s|k\\p{L}*)|tulehtunut(?! (?:tunnelma|ilmapiiri|keskustelu|tilanne|valit))|dementia\\p{L}*|muistisair\\p{L}*|alzheimer\\p{L}*|parkinson\\p{L}*|kuume(?:tta|en|essa|ilu\\p{L}*)?|flunss\\p{L}*|influenss\\p{L}*|nuha\\p{L}*|korona(?:n|a|ssa|virus\\p{L}*)?|migree\\p{L}*|\\p{L}*syop(?:a|aa|aan)|\\p{L}*syovan|syovasta|\\p{L}*tau(?:ti|din|tia|dit|tiin|teja)|noidannuol\\p{L}*|(?:munuais|sappi)kiv\\p{L}*|vyoruusu\\p{L}*|kihti|kihdin|atoop\\p{L}*|kolesteroli\\p{L}*|rakko(?:ja)?|rakot|siitepoly\\p{L}*|turvo(?:si|nnut|tti|ksissa|tus\\p{L}*)|kuti(?:aa|naa|na|see)|kasvain\\p{L}*|astma\\p{L}*|diabee\\p{L}*|diabet\\p{L}*|epilep\\p{L}*|reuma\\p{L}*|nivelrikko\\p{L}*|nivelrikon|ihottuma\\p{L}*|valilevy\\p{L}*|aivo(?:tar|infarkt|verenvuo|halvau|tarahdy)\\p{L}*|(?:tennis|golf)kyynar\\p{L}*|iskias\\p{L}*|sydan(?:kohtau|sairau|vika|infark)\\p{L}*|verenpai\\p{L}*|veren(?:sokeri|kuva)\\p{L}*|verikoke\\p{L}*|verikoe|kilpirauha\\p{L}*|keliaki\\p{L}*|(?:laktoosi|gluteeni)?-?intolerans\\p{L}*",
    `\\p{L}*allerg(?:ia|iaa|ian|iat|ioita|inen|ista|ikko|iset|isia)\\p{L}*|kipu\\p{L}*|kivu(?:t|n|lias\\p{L}*|liaita|sta|ssa)|kipe(?:a|an|aa|aksi|at|ita|ana|ytyi|ytynyt)|\\p{L}*sar(?:ky|kya|kyn|yt|ysta|kyihin)(?! koko)|sark(?:ee|enyt)|vamma\\p{L}*|loukkaan(?:tu|nu)\\p{L}*|loukkasin|loukannut|nyrjaht\\p{L}*|nyrjayt\\p{L}*|venahd\\p{L}*|venaytt\\p{L}*|revahd\\p{L}*|murtu(?:i|nut|ma\\p{L}*|nee\\p{L}*)|mursin|(?:${BODY_FI}|paan?)(?:vamma|vaiva|leikkau)\\p{L}*|(?:${BODY_FI})ongelma\\p{L}*|(?:${BODY_FI}|selkaa|paata)\\p{L}* (?:\\p{L}+ )?(?:vaivaa|puutuu|puutuvat)|vaivaa (?:\\p{L}+ )?(?:${BODY_FI})\\p{L}*|puutumi(?:nen|soire\\p{L}*)|huimau\\p{L}*|(?:paata|minua|mua|hanta|kayttajaa) huimaa|huimaa(?= ?(?:$|[,.!?]| paata| paassa| taas| vahan))|\\p{L}*pahoinvoin\\p{L}*|rytmihairio\\p{L}*|narast\\p{L}*|happosalpaaj\\p{L}*|silmat (?:kutiaa|vuotaa|turvoksissa)|unettom\\p{L}*|uniapnea\\p{L}*|unihairio\\p{L}*`,
  ],
);
const CARE = word(
  // Medicine and care.
  [
    "pills?|meds|medication\\p{L}*|(?<!best )medicines?(?! balls?)|medicinal|drugs?|(?:sleeping |iron |pain )tablets?|(?:(?:my|his|her|their|the|daily|double|missed|next|morning|evening) doses?|doses? of (?!(?:coffee|fun|humou?r|luck|reality|sun|golf)(?!\\p{L})))|dosage|\\d+ ?(?:mg|mcg|milligrams?)|prescri(?:bed|ption|ptions|bes?)|antibiotics?|antidepressants?|antihistamines?|ibuprofen|paracetamol|insulin|inhalers?|melatonin|ssris?|cortisone|steroids?|vaccin\\p{L}*|epi-?pen",
    `surger(?:y|ies)|surgeons?|surgical|operation on (?:my|his|her|their|the) (?:${BODY_EN})|(?:knee|hip|heart|eye|back|shoulder|cataract) operation|(?<!(?:swing|spin|golf|car|script|computer) )doctor(?:'?s)?(?! who| video)|(?:${BODY_EN}) op|(?:mole|cyst|wisdom tooth|teeth|tooth|cast|stitches) (?:removed|taken out|out)|(?:wrist|knee|back|ankle|elbow|neck) (?:brace|support|splint)|physicians?|gp appointment|physio\\p{L}*|physical therap\\p{L}*|chiropract\\p{L}*|dentist'?s?|root canal|(?<!(?:works?|working|worked|near|nearby|next to|past|behind|opposite|at|by)(?: at| in| to)?(?: the| a)? )hospital\\p{L}*|health cent(?:er|re)|emergency room|mri|x-?rays?|ultrasound|biops\\p{L}*|\\p{L}+scop(?:y|ies)|mammogra\\p{L}*|(?:ct|mri|pet|brain|bone) scans?|e[ck]g|blood ?work|(?:hearing|eye|vision|allergy|smear|pregnancy|std) (?:tests?|exams?|check-?ups?)|pap smears?|hearing aids?|pacemaker|orthotics|orthopedic\\p{L}*|crutches|wheelchair|cpap|dental braces|podiatrist\\p{L}*|dermatolog\\p{L}*|cardiolog\\p{L}*|gyn(?:a)?ecolog\\p{L}*|neurolog\\p{L}*|orthop(?:a)?ed\\p{L}*|urolog\\p{L}*|(?:b12|vitamin|insulin|allergy|cortisone|flu) (?:shots?|injections?|jabs?)|chemo\\p{L}*|dialysis|rehab\\p{L}*|1177|(?:sick|medical) (?:leave|note|certificate|records?|history|appointment)|nicotine (?:patch(?:es)?|gum)|(?:quit(?:ting)?|stopped|giving up|gave up) smoking`,
  ],
  [
    "(?<!basta )medicin(?:en|er|erna|ering\\p{L}*|era\\p{L}*|sk\\p{L}*)?|lakemedel\\p{L}*|tablett\\p{L}*|piller\\p{L}*|(?:somn|vark|jarn|allergi|blodtrycks|smart|p)-?(?:tablett|piller)\\p{L}*|(?:hog |lag |dubbel )?dos(?:en|er|erna)|receptbelag\\p{L}*|pa recept|e-?recept|recept (?:pa (?:\\p{L}*medicin|\\p{L}*tablett|antibiotika|piller|insulin|penicillin|kortison|smartstillande)|fran lakaren?)\\p{L}*|antibiotika\\p{L}*|penicillin|insulin\\p{L}*|inhalator\\p{L}*|melatonin|kortison\\p{L}*|alvedon|ipren|antidepressiv\\p{L}*|vaccin\\p{L}*|\\d+ ?mg|levaxin|waran|(?:p-?piller|p-?stav)\\p{L}*|(?:sluta|slutat|slutade) (?:roka|snusa)|nikotin(?:tuggummi|plaster|spray)\\p{L}*",
    "operera(?:s|d|de|t|ts)?|opererats|operationen? (?:i|av|pa) \\p{L}*(?:kna|rygg|axel|hoft|hand|fot|oga|ogon|hjarta)\\p{L}*|\\p{L}*lakar(?:e|en|na|besok\\p{L}*|tid\\p{L}*|intyg\\p{L}*|undersokning\\p{L}*)|doktorn?s?|tandlakar\\p{L}*|fysioterap\\p{L}*|naprapat\\p{L}*|kiropraktor\\p{L}*|rehab\\p{L}*|vardcentral\\p{L}*|akuten|akutmottagning\\p{L}*|specialistvard\\p{L}*|\\p{L}*rontg\\p{L}*|magnetkamera\\p{L}*|cellprov\\p{L}*|\\p{L}+skopi\\p{L}*|mammografi\\p{L}*|ultraljud\\p{L}*|ekg|(?:horsel|syn|allergi|graviditets|grav)(?:test|undersokning|kontroll)\\p{L}*|provtagning\\p{L}*|horapparat\\p{L}*|pacemaker\\p{L}*|kryckor\\p{L}*|rullstol\\p{L}*|gipsad\\p{L}*|gipsat|i gips|gips(?:et)? (?:pa|om|runt) (?:\\p{L}+ )?(?:ben|arm|fot|hand)\\p{L}*|stygn\\p{L}*|tand(?:stallning|reglering)\\p{L}*|(?:insulin|vaccin|kortison|b12|p)-?sprut\\p{L}*|(?:ta|tar|tog|fa|far|fick|ge|gav) (?:en |sin |min |\\p{L}*)?sprut(?:a|an|or|orna)|injektion\\p{L}*|ortoped\\p{L}*|gynekolog\\p{L}*|kardiolog\\p{L}*|neurolog\\p{L}*|hudlakar\\p{L}*|journal(?:en)? (?:pa|fran|hos)|cytostatika|stralbehandling\\p{L}*",
  ],
  [
    "(?<!(?:paras|parasta|parhainta) )(?:\\p{L}*)laak(?:e|keen|keet|keita|kkeita|ari\\p{L}*|ityk\\p{L}*|itys\\p{L}*|innall\\p{L}*|itsen|keit\\p{L}*|kei\\p{L}*)|(?:sarky|uni|kipu|rauta|laake|allergia|verenpaine)-?(?:tablet|pilleri)\\p{L}*|(?:e-?|ehkaisy)pilleri\\p{L}*|pilleri\\p{L}*|annostu\\p{L}*|laakeannos\\p{L}*|(?:psa|inr|hba1c|crp|kolesteroli)-?(?:arvo|kontrolli|koe|kokee)\\p{L}*|marevan\\p{L}*|reseptilaak\\p{L}*|(?:e-?|laake)resepti\\p{L}*|resepti(?:n|en|t)? (?:uusi|vanhen|apteek)\\p{L}*|uusi(?:a|n)? (?:laake)?reseptin|antibioot\\p{L}*|insuliini\\p{L}*|inhalaattori\\p{L}*|astmapiip\\p{L}*|melatoniini\\p{L}*|kortisoni\\p{L}*|burana\\p{L}*|panadol\\p{L}*|rokot\\p{L}*",
    "(?<!(?:nurmikon|nurmen|pensas\\p{L}*|pensaiden|hiusten|tukan|nurmi|videon|elokuvan|kuvan|kulujen|menojen|budjetin|palkkojen|palkan|hinnan|hintojen|veron|verojen|korkojen|koron|tuotannon|kakun|kankaan|puiden|puun|paperin|laudan|aidan) )leikkau(?:s|kse)\\p{L}*(?! (?:lauantai|sunnuntai)\\p{L}*)|leikataan (?:selka|polvi|olkapaa|lonkka|nilkka|silma)|terveyskesku\\p{L}*|terveysasema\\p{L}*|(?<!(?:toissa|tyoskentelee|tyoskentelen|lahella|asuu|asun) (?:\\p{L}+ )?)(?<!\\p{L})sairaala\\p{L}*(?! (?:vieressa|lahella|takana|ohi|toissa))|poliklini\\p{L}*|paivysty\\p{L}*|hammaslaak\\p{L}*|juurihoi\\p{L}*|viisaudenham\\p{L}*|fysioterap\\p{L}*|fyssari\\p{L}*|kiropraktikko\\p{L}*|kiropraktik\\p{L}*|kuntoutu\\p{L}*|rontgen\\p{L}*|magneettikuv\\p{L}*|\\p{L}*tahysty\\p{L}*|\\p{L}+skopia\\p{L}*|mammografi\\p{L}*|papa-?ko\\p{L}*|ultraaan\\p{L}*|ekg|labra(?:ssa|an|tulok\\p{L}*|kok\\p{L}*|kaynti\\p{L}*|arvo\\p{L}*)|(?:kuulo|nako|allergia)(?:tutkimu|tesi|koe|kokee)\\p{L}*|kuulolait\\p{L}*|sydamentahdistin\\p{L}*|tahdistin\\p{L}*|kainalosauv\\p{L}*|pyoratuoli\\p{L}*|kipsi(?:ssa|in|n)?|tikit|tikkeja|hammasrau\\p{L}*|pistok(?:sen|set|sia)|piikki (?:lihakseen|olkapaahan)|kyytablet\\p{L}*|ortopedi\\p{L}*|gynekologi\\p{L}*|kardiologi\\p{L}*|neurologi\\p{L}*|kilppar(?:i|in|ia)|b12-?(?:piik|pistok)\\p{L}*|sytostaat\\p{L}*|sadehoi\\p{L}*|potilas\\p{L}*",
  ],
);
const MIND = word(
  // Mental health, pregnancy and dependence.
  [
    "depress(?:ed|ion|ive)|anxiety|panic (?:attacks?|disorder)|ptsd|ocd|adhd|autis(?:m|tic)|asperger\\p{L}*|bipolar|schizophren\\p{L}*|burn(?:ed|t)?[ -]?out|eating disorder|anorexi\\p{L}*|bulimi\\p{L}*|self[- ]?harm\\p{L}*|suicid\\p{L}*|psychiatr\\p{L}*|psycholog(?:ist|ists|ist's)|therapists?|(?:in|my|his|her|their|to|started|start|weekly|couples?|cognitive|talk) therapy|therapy (?:session|appointment)s?|counsell?ing",
    "(?:my|his|her|their) drinking|(?:days|weeks|months|years) (?:sober|clean|off (?:the )?(?:booze|drink|cigarettes|smokes|gambling))|off the (?:booze|bottle|cigarettes)|pregnan\\p{L}*|baby is due|expecting a baby|baby'?s due|trying for a baby|weeks pregnant|miscarriage|abortion|ivf|fertility (?:treatment|clinic|issues)|disabled (?:parking|badge|permit)|blue badge|disabilit(?:y|ies)|menopaus\\p{L}*|menstrua\\p{L}*|period (?:pains?|cramps?)|alcoholi\\p{L}*|sober for|sobriety|addict(?:ed|ion|ions)? (?:to (?:alcohol|drugs|gambling|painkillers|pills))|rehab|recovering addict|substance abuse|erectile|libido",
  ],
  [
    "depress\\p{L}*|deprimerad\\p{L}*|(?:mar|matt|mador) (?:\\p{L}+ )?(?:daligt|psykiskt)|angest\\p{L}*|panik(?:angest|attack)\\p{L}*|autis\\p{L}*|bipolar\\p{L}*|schizofren\\p{L}*|utbrand\\p{L}*|utmattnings\\p{L}*|atstorning\\p{L}*|anorexi\\p{L}*|bulimi\\p{L}*|sjalvskad\\p{L}*|sjalvmord\\p{L}*|psykiat\\p{L}*|psykolog\\p{L}*|terapeut\\p{L}*|terapi(?:n|er|samtal\\p{L}*)?|samtalsterapi|kbt|psykisk\\p{L}* (?:ohalsa|halsa|sjuk\\p{L}*|besvar)",
    "gravid\\p{L}*|vantar (?:barn|tvillingar)|forsoker (?:fa|bli med) barn|forsokt (?:fa|bli med) barn|beraknad forlossning|missfall\\p{L}*|abort\\p{L}*|ivf|klimakterie\\p{L}*|mens(?:en|vark\\p{L}*)?|alkoholi\\p{L}*|alkoholproblem\\p{L}*|nykter(?:ist\\p{L}*)? (?:i|sedan)|gravtest|graviditet\\p{L}*|handikapp(?:ad\\p{L}*|anpass\\p{L}*|tillstand\\p{L}*|toalett\\p{L}*)|handikapp?parkering\\p{L}*|rorelsehindr\\p{L}*|funktions(?:nedsattning|hinder|hindrad)\\p{L}*|missbruk\\p{L}*|beroende av (?:alkohol|spel|tabletter|droger)|spelberoende|spelmissbruk\\p{L}*|rokstopp|slutar roka|vit manad",
  ],
  [
    "masennu\\p{L}*|masentu\\p{L}*|ahdistu(?:s|sta|ksen|ksesta|kseen|shairio\\p{L}*|neisuus\\p{L}*)|paniikki(?:kohtau|hairio)\\p{L}*|autis\\p{L}*|kaksisuuntai\\p{L}*|skitsofre\\p{L}*|burnout\\p{L}*|(?:tyo)?uupumu\\p{L}*|loppuun ?pala\\p{L}*|syomishairio\\p{L}*|anoreksi\\p{L}*|bulimi\\p{L}*|itsetuho\\p{L}*|itsemurh\\p{L}*|psykiat\\p{L}*|psykolog\\p{L}*|psykoterap\\p{L}*|terapeut\\p{L}*|terapia\\p{L}*|terapias\\p{L}*|mielenterv\\p{L}*",
    "(?:aamu)?pahoinvointi|rv \\d+|raskaana|laskettu aika|lasketun ajan|lasta (?:on |ollaan |olemme )?yrit\\p{L}*|yrit\\p{L}* (?:saada )?lasta|lapsettomuu\\p{L}*|inva(?:pysakoin|paikk|kortti|taksi|lidi(?!ty)|wc)\\p{L}*|vammais\\p{L}*|tupakkalakko\\p{L}*|(?:lopet|lopett)\\p{L}* (?:tupakoin\\p{L}*|tupakan|juomi\\p{L}*)|raskau(?:s\\p{L}*|den|teen|tta|desta)|keskenmeno\\p{L}*|abortti\\p{L}*|ivf-?hoi\\p{L}*|hedelmoity\\p{L}*|vaihdevuo\\p{L}*|kuukauti\\p{L}*|alkoholis\\p{L}*|alkoholiongelm\\p{L}*|raittiina|paihde\\p{L}*|(?:alkoholi|peli|huume|laake|nikotiini)riippuv\\p{L}*|riippuvai\\p{L}* (?:alkoholista|peleista|laakkeista|paihteista|nikotiinista)|(?:alkoholista|peleista|laakkeista|paihteista|nikotiinista) riippuvai\\p{L}*|peliongelm\\p{L}*",
  ],
);
// More conditions, procedures and medicines by name. Only what names nothing else: "övervikt" is
// also what an airline charges for, "appendix" a part of a contract, "stämning" the mood of a place.
const NAMED = word(
  "codeine|morphine|opioids?|oxycodone|tramadol|sertraline|citalopram|prozac|ritalin|statins?|beta[ -]?blockers?|warfarin|metformin|ozempic|botox|ca?esarean|c-section|hysterectomy|vasectomy|eyes? (?:gets? |got |is being |was )?lasered|hot (?:flush|flash)(?:es)?|cataracts?|glaucoma|colou?r[ -]?blind\\p{L}*|dyslexi\\p{L}*|restless legs?|grind(?:s|ing)? (?:my|his|her|their) teeth|prostate|(?:my|his|her|their|weak|overactive) bladder|incontinen\\p{L}*|ha?emorrhoids?|constipat\\p{L}*|diarrh\\p{L}*|anaphyla\\p{L}*|obes(?:e|ity)|scoliosis|osteopor\\p{L}*|fibromyalgia|pneumonia|bronchitis|tonsillitis|appendicitis|stomach ulcers?|gallbladder|hearing loss|sight loss|doctor's orders",
  "kodein|morfin|opioid\\p{L}*|sertralin|citalopram|concerta|litium(?! ?-?(?:batteri|jon))|statiner|betablockerare|kejsarsnitt\\p{L}*|ogonlaser\\p{L}*|(?:gra|gron) starr|fargblind\\p{L}*|dyslexi\\p{L}*|myrkrypning\\p{L}*|gnissl\\p{L}* tander|tandgnissl\\p{L}*|bettsken\\p{L}*|prostata\\p{L}*|urinblas\\p{L}*|inkontinen\\p{L}*|hemorrojd\\p{L}*|forstoppning\\p{L}*|diarre\\p{L}*|gikt(?:en)?|skolios\\p{L}*|benskorhet|fibromyalgi\\p{L}*|lunginflammation\\p{L}*|bronkit\\p{L}*|halsfluss\\p{L}*|blindtarm\\p{L}*|magsar\\p{L}*|njursten\\p{L}*|dialys\\p{L}*|koncentrationstablett\\p{L}*|overviktig\\p{L}*|krampanfall\\p{L}*|epilepti\\p{L}*",
  "kodeiini\\p{L}*|morfiini\\p{L}*|sertraliini\\p{L}*|sitalopraami\\p{L}*|concerta(?:n|a|ssa)?|statiini\\p{L}*|beetasalpaa\\p{L}*|keisari(?:n)?leikkau\\p{L}*|kuum(?:at|ia) aal(?:lot|toja)|kaihi\\p{L}*|glaukooma\\p{L}*|varisoke\\p{L}*|lukihairio\\p{L}*|ankytt\\p{L}*|levottom(?:at|ien) jal(?:at|kojen)|purentakisko\\p{L}*|eturauha\\p{L}*|virtsa\\p{L}*|perapukam\\p{L}*|ummetu\\p{L}*|ripuli\\p{L}*|kihti|kihdin|kihtia|skolioosi\\p{L}*|osteoporoosi\\p{L}*|keuhkokuume\\p{L}*|umpilisak\\p{L}*|mahahaava\\p{L}*|sappikiv\\p{L}*|munuais(?!pa(?:ta|isti|toja))\\p{L}*|(?:maksa|rasva|veri)-?arvo\\p{L}*|dialyysi\\p{L}*|sydamentahdisti\\p{L}*|muisti(?:tutkimu|sairau)\\p{L}*|oikomis(?:hoi|rau|kalvo)\\p{L}*|hammasrau\\p{L}*|hengenahdistu\\p{L}*|ylipainoi\\p{L}*|kaamosmasennu\\p{L}*",
);
// Who has it: "keliaakikko", "njursjuk", "stroke patient". Not a "golf addict", "svartsjuk" (jealous) or "kriitikko" (a critic).
const WHO = word(
  "insomniacs?|narcolep\\p{L}*|(?:para|quadri|tetra)plegi\\p{L}*|amputees?|ha?emophili\\p{L}*|arthriti\\p{L}*|hypochondriacs?|neurodiver\\p{L}*|hard of hearing|deaf in (?:one|the|my|his|her|their)|(?:hearing|sight|vision|visually|physically|mentally)[ -]impaired|partially sighted|immunocompromised|cystic fibrosis|" +
    "(?:stroke|heart|kidney|liver|lung|organ|bone marrow|stem cell) transplant\\p{L}*|transplant (?:recipients?|patients?|list)|(?:stroke|heart|kidney|liver|lung|dialysis|transplant|ms) patients?|(?:stroke|heart attack) survivors?|on dialysis|chronically ill|long[ -]term sick|disability (?:benefits?|pension|allowance)|(?:drug|gambling|heroin|cocaine|opioid|pill) addicts?|sleepwalk\\p{L}*",
  "(?:celiaki|anorekti|dyslekti|psoriati|narkolepti|hypokondri|kroni)ker\\p{L}*|narkoman\\p{L}*|\\p{L}*allergiker\\p{L}*|(?:hjart|karl|lung|njur|lever|blodar|mag|tarm|hud|led|skoldkortel|socker|cancer|reuma|demens|parkinson|alzheimer|langtids|ms|kol|ibs|kroniskt )-?sjuk(?:a|t|skriv\\p{L}*)?|\\p{L}+sjukdom\\p{L}*|(?:\\p{L}{3,}|ms-|ibs-|kol-)patient(?:en|er|erna)?|" +
    "(?:horsel|syn|hjarn)skad\\p{L}*|(?:horsel|syn)nedsatt\\p{L}*|synsvag\\p{L}*|(?:hiv|hepatit)-?(?:smitta|bara)\\p{L}*|infektionskanslig\\p{L}*|\\p{L}*transplanterad\\p{L}*|stomi\\p{L}*|(?:sjuk|fortids)pension\\p{L}*|(?:tablett|lakemedels|alkohol|drog|spel)(?:missbruk|beroende)\\p{L}*",
  "(?:keliaaki|anorekti|dyslekti|psoriaati|narkolepti|hypokondri|hemofiili|krooni)k(?:ko|on|ot|oi|ol|os|oj)\\p{L}*|narkomaani\\p{L}*|luulosair\\p{L}*|(?!meri|matka)\\p{L}+saira(?:s|an|at|ana|aksi|alle|alla|asta|ita|iden|us|uden|utta|uksi\\p{L}*)|\\p{L}*potila(?:s|an|at|ana|aksi|alle|alla|sta|ita|iden)|\\p{L}+tauti(?:nen|set|sen|sia)|" +
    "(?:huono|heikko)(?:kuuloi|nakoi)\\p{L}*|(?:kuulo|nako|liikunta|kehitys|puhe)vamma\\p{L}*|kuuroutu\\p{L}*|uneton|(?:elin|munuais|maksa|sydan|keuhko|kantasolu)n?siir(?:to|ro)\\p{L}*|hiv-?tartun\\p{L}*|immuunipuut\\p{L}*|vajaakuntoi\\p{L}*|(?:tyokyvyttomyys|sairaus)elak\\p{L}*|tyokyvyto\\p{L}*|intolerant(?:ti|it|in|teja)\\p{L}*|intoleranssi\\p{L}*",
);
// "My mother is blind", but not "the second shot is blind" or "deaf to advice".
const SENSES = word(
  "(?:i am|i'm|(?:he|she)(?:'s| is| was| went)|they(?:'re| are| were)|(?:(?:my|his|her|our|their) \\p{L}+|(?:grand)?(?:mother|father|ma|pa)|mum|mom|dad)(?:'s| is| was| went| has been)) (?:\\p{L}+ ){0,2}(?:blind|deaf)(?! (?:to|from the))",
  "(?:jag|han|hon|hen|(?:min|mitt|hans|hennes|var|vart|deras) \\p{L}+|(?:mor|far)(?:mor|far)|mamma|pappa|bror|syster|sonen|dottern) (?:ar|var|blev|har blivit) (?:\\p{L}+ ){0,2}(?:blind|dov)(?! for)",
  "(?:olen|(?:han|(?:mun|meidan|hanen) \\p{L}+|\\p{L}+(?:ni|mme|nsa)|aiti|isa|mummo|mummi|ukki|vaari|veli|sisko|poika|tytar|vaimo|mies|lapsi) (?:on|oli)) (?:\\p{L}+ ){0,2}(?:sokea|kuuro)|sokeutu\\p{L}*",
);
const findsHealth = finds([HEALTH, CARE, MIND, NAMED, WHO, SENSES]);
/** Whether a text names a health detail: a condition, a symptom, an injury, a medicine, or care. */
export const namesHealth = (value) => findsHealth(value) || /(?<!\p{L})(?:smärta|värken)(?!\p{L})/u.test(spelled(value));

// --- Credentials, identity and money ---------------------------------------------------

const CREDENTIALS = word(
  [
    "pass ?words?(?! ?(?:managers?|vaults?))(?! to (?:good|great|better|success|happiness))(?! (?:resets? (?:meeting|workshop|policy|ohje\\p{L}*)|round|quiz|game|policy))|pass ?codes?|passphrases?|passkeys?|passwd|pwd|pin[ -]?(?:codes?|numbers?)|pincodes?|login (?:details|credentials|info\\p{L}*|codes?)|credentials|security (?:codes?|questions?|answers?)|(?:verification|one-?time|single-?use|recovery|backup|access|activation|authenticat(?:or|ion)|sms|2fa|door|gate|alarm|entry|lock|locker|safe|unlock|puk|wi-?fi)[ -]?(?:codes?|pass ?words?)|(?:recovery|access|activation|security|encryption|wi-?fi)[ -]?keys?|codes? (?:to|for) (?:the|my|our) (?:door|gate|alarm|safe|house|flat|building|garage|locker|lock|phone)|otp|cvc|cvv|cv2|(?:my|the|bank|card|phone|sim|locker|gym locker|door|alarm|account|tablet|laptop) (?:pin|pw|code)(?= (?:is |are |to |= ?|: ?)?\\d{3,8}(?![\\d.,])(?! ?(?:m|meters?|metres?|yards?|yds?|feet|ft|steps|paces|cm)(?!\\p{L})))|pin(?= (?:is |= ?|: ?)?\\d{4,6}(?!\\d))|(?:(?:pw|pwd)(?= ?[:=]? ?\\S*\\d)|pass(?= ?[:=] ?\\S*\\d))|(?:recovery|seed|backup|secret) (?:phrases?|words?)",
    "api[ _-]?(?:keys?|tokens?|secrets?)|(?:access|auth|bearer|session|refresh|bot|secret|personal access|vpn|login|company|app) ?tokens?|(?:private|secret|encryption|ssh|wallet) keys?|client secrets?|secret (?:codes?|word|answer)|seed phrases?|bank ?id|mobile ?bankid|(?:spare|extra|hidden) keys?[^.!?]{0,30} (?:under|behind|inside|beneath|in) (?:the|a|an|our|my) \\p{L}+",
  ],
  "losenord(?!s?(?:fraga|polic|mote|hanterar))\\p{L}*|losenfras\\p{L}*|(?<!(?:vid|fore|fortida|efter) )losen(?:et)?(?! (?:av|for) (?:\\p{L}+ )?(?:lan|bolan|avtal|kontrakt|bil|kredit)\\p{L}*)|pin-?kod\\p{L}*|(?:engangs|verifierings|aterstallnings|bekraftelse|sakerhets|atkomst|aktiverings|port|larm|dorr|las|puk|sms|inloggnings|skaps|upplasnings)-?kod(?!ss)\\p{L}*|(?:kod(?:en)?|pin) till \\p{L}+|kod(?:en|er)?(?= (?:ar |= ?|: ?)?\\d)|pin(?= (?:ar |= ?|: ?)?\\d{4,6}(?!\\d))|(?:stangs|slas|oppnas|lases upp) (?:av |upp )?med(?= \\d{4,8}(?!\\d))|inloggningsuppgift\\p{L}*|api-?nyck\\p{L}*|(?:krypterings|privata?|hemliga?) ?nyck\\p{L}*|bank-?dosa\\p{L}*|bank-?id\\p{L}{0,4}|mobilt bankid|(?:reserv|extra)-?nyck\\p{L}*[^.!?]{0,30} (?:under|bakom|inuti|i) \\p{L}+",
  "vara-?avai\\p{L}*[^.!?]{0,30} (?:\\p{L}+ (?:alla|takana|sisalla)|\\p{L}+ss?a(?!\\p{L}))|\\p{L}*tunnussana\\p{L}*|\\p{L}*salasana(?!-?(?:n?hallin|sovellu|ohjelma|manageri))\\p{L}*|salalause\\p{L}*|pin-?koodi\\p{L}*|pin-?tunnus\\p{L}*|tunnusluku(?:ni|nsa|si|ani|asi)|tunnuslu(?:ku|vun)(?= (?:on |= ?|: ?)?(?:\\d|vaihd|vaihtu|sama))|(?:kortin|korttini|pankin|puhelimen|oven|maksukortin|pankkikortin|sim-?kortin) tunnuslu(?:ku|vu)\\p{L}*|avainlukulista\\p{L}*|avainlu(?:ku|vun)(?= (?:on |= ?|: ?)?\\d)|(?:kerta(?:kaytto)?|vahvistus|varmistus|palautus|turva|ovi|ala-?oven|halytys|halyttimen|puk|tekstiviesti|kirjautumis|avaus|portin|lukon|kaapin|autotallin)[ -]?koodi\\p{L}*|(?<!(?:vari|alennus|lahde|viiva|posti|maa|suunta|virhe|etu|kampanja) ?)koodi(?= (?:on |= ?|: ?)?\\d)|pin(?= (?:on |= ?|: ?)?\\d{4,6}(?!\\d))|koodilla(?= \\d)|(?:sovellus|jasensivu\\p{L}*|wifi|netti)-?(?:salasana|salis)\\p{L}*|salis(?= on)|(?:oven|halyttimen|kassakaapin|portin|lukon) koodi\\p{L}*|kirjautumistie\\p{L}*|(?:kirjautumis|kayttaja|verkkopankki|pankki)tunnu\\p{L}*|api-?avai\\p{L}*|(?:salaus|yksityi\\p{L}* |salai\\p{L}* )avai\\p{L}*|(?:palautus|siemen)(?:sana|lause)\\p{L}*|bankid\\p{L}{0,4}",
);
const NUMBERS = word(
  "(?:credit|debit|bank|payment|visa|mastercard|amex)[ -]?cards?(?:'?s)? (?:numbers?|details|ending)|card (?:numbers?|details|ending)|iban|bic|(?<!(?:suzuki|taylor) )swift(?: code)?|bank (?:account (?:numbers?|details)|details)|account (?:numbers?|details)|routing numbers?|sort code|social security(?: numbers?)?|ssn|passport (?:numbers?|details)|(?:national |personal )?(?:id|identity) (?:numbers?|cards?)|driver'?s licen[cs]e numbers?|tax id",
  "(?:bank|kredit|betal|konto|visa)korts?(?:num(?:mer|ret|ren)|uppgift)\\p{L}*|(?:kort|konto)(?:num(?:mer|ret|ren)|uppgift)\\p{L}*|kontonr|bankuppgift\\p{L}*|clearing(?:nummer|nr)?(?= ?\\d)|(?:clearing|person|samordnings|pass|korkorts)num(?:mer|ret|ren)\\p{L}*|personnr|bankgiro|plusgiro",
  "(?:(?:pankki|luotto|maksu|debit|visa)-?)?kort(?:in|ti)[ -]?(?:numero|tiedo)\\p{L}*|(?:pankki)?tili(?:n )?numero\\p{L}*|tilinro|pankkitied\\p{L}*|henkilotunnu\\p{L}*|hetu(?:n|ni|si|a)?|veronumero\\p{L}*|sosiaaliturvatunnu\\p{L}*|passin numero\\p{L}*|passinumero\\p{L}*|(?:ajokortin|henkilokortin) numero\\p{L}*",
);
// A code that isn't called one: said in words, or as what opens something.
const DIGIT = "(?:\\d|zero|one|two|three|four|five|six|seven|eight|nine|noll|ett|tva|tre|fyra|fem|sex|sju|atta|nio|nolla|yksi|kaksi|kolme|nelja|viisi|kuusi|seitseman|kahdeksan|yhdeksan)";
// Postal, area and discount codes open nothing, and a date isn't a code.
const OTHER_CODES = "(?<!(?:post|postal|zip|area|country|colou?r|dress|promo|discount|voucher|building|tax|error|status|airport|source|qr|bar|morse) )";
const NOT_A_DATE = "(?!(?:19|20)\\d{2}-\\d{2}-\\d{2})";
// "Left 10, right 20, left 30."
const TURN = "(?:(?:then|and|back|sen|sedan|och|sitten|ja) )?(?:(?:left|right|clockwise|anti-?clockwise|counter-?clockwise|vanster|hoger|medurs|moturs|vasen|vasemmalle|oikea|oikealle|myotapaivaan|vastapaivaan) )?(?:to |till )?";
const SPOKEN_CODE = [
  near(either(`${OTHER_CODES}codes?|combo|combination|pin|digits|number`, "kod\\p{L}*|reservkod\\p{L}*|kombination\\p{L}*|siffror\\p{L}*|nummer", "\\p{L}*koodi\\p{L}*|numerosarja\\p{L}*|pinni\\p{L}*|\\p{L}*tunnus|varmistusnumero"), `${DIGIT}(?:[ ,-]+${DIGIT}){2,}`),
  near(either(`${OTHER_CODES}codes?|combo|pin|unlock\\p{L}*`, "kod\\p{L}*|reservkod\\p{L}*|kassaskap\\p{L}*", "(?!(?:vari|alennus|lahde|viiva|qr-?|posti|maa|suunta|virhe|etu|kampanja)koodi)\\p{L}*koodi\\p{L}*|numerosarja\\p{L}*|pinni\\p{L}*|varmistusnumero"), `(?:is|are|on|ar|to|:)?[ :]*${NOT_A_DATE}\\d{4,8}(?! ?(?:m|meters?|metres?|yards?|yds?|kr|sek|eur|e)(?!\\p{L}))`, 30),
  near(either("opens?|unlocks?|get in", "oppna\\p{L}*|las(?:es|er) upp", "auke\\p{L}*|avautu\\p{L}*|saa auki"), either("with", "med", "sanalla|numerolla|numerosarjalla|koodilla") + " (?=\\S*\\d)\\S+", 40),
  near(either("safe|padlock", "kassaskap\\p{L}*|hanglas\\p{L}*", "kassakaa\\p{L}*|riippuluk\\p{L}*"), `(?:\\p{L}+ )?\\d{1,2}(?!\\d)(?:[ ,.;:-]+${TURN}\\d{1,2}(?!\\d)){2}`, 24),
  near(either("combo|combination|lock(?:er)?", "\\p{L}*las(?:et)?|kombination(?:en)?", "\\p{L}*lukko|lukon|yhdistelma"), "\\d{1,2}(?:[ -]\\d{1,2}){2,3}(?!\\d)", 20),
  word("(?:digits|numbers?) on the (?:back|authenticator)|authenticator (?:app )?codes?", "siffrorna pa baksidan|reservkod\\p{L}*", "kertakayttoi\\p{L}* \\p{L}*(?:koodi|numero)\\p{L}*|varmistusnumero\\p{L}*"),
];
// Where a login is written down, a word nearby that mixes letters, digits and signs is the password.
// "Open", "account" and "network" are too common to count: "open project2024" gives nothing away.
const LOGIN = either(
  "log-?ins?|log in|sign[ -]?in|user ?names?|admin|wi-?fi|router\\p{L}*|tokens?",
  "logga in|inlogg\\p{L}*|anvandarnamn\\p{L}*|natverkslosen\\p{L}*",
  "tunnus\\p{L}*|kayttajatunnu\\p{L}*|kirjaudu\\p{L}*|netin|wifin?|reititti\\p{L}*|salis|salasana\\p{L}*",
);
const PASSWORD_SHAPE = /(?<!\S)(?=\S{8,}(?!\S))(?!https?:|www\.|\d{4}-|\S+@)(?=\S*\p{L})(?=\S*\d)(?=\S*(?:[!#$%&*_+?]|\p{Ll}\p{Lu}|\p{L}{4,}\d{2,}))[\p{L}\p{N}!#$%&*_+?.-]+(?!\S)/gu;
const NEAR_LOGIN = 40;
const findsLogin = finds([word(LOGIN)]);
const givesLogin = (value) => {
  const text = cleanLine(value, { markup: true });
  return [...text.matchAll(PASSWORD_SHAPE)].some(({ index, 0: found }) => findsLogin(`${text.slice(Math.max(0, index - NEAR_LOGIN), index)} | ${text.slice(index + found.length, index + found.length + NEAR_LOGIN)}`));
};
const ACCOUNT = near(either("accounts?", "konto\\p{L}*", "tili(?:n|ni)?"), `${NOT_A_DATE}\\d[\\d ,.-]{7,}\\d`, 30);
// The values themselves: an IBAN, a card number, a Swedish or Finnish identity number, a key.
const VALUES =
  /(?<![a-z0-9])(?:[a-z]{2}\d{2}(?: ?\d{4}){3,7}(?: ?\d{1,3})?|[a-z]{2}\d{2} ?[a-z]{4}(?: ?\d{4}){2,5}(?: ?\d{1,3})?|(?!(?:19|20)\d{2}-\d{2}-\d{2})(?:\d[ -]?){12,18}\d|(?:19|20)?\d{6}[-+]\d{4}|\d{6}[-+a-fu-y]\d{3}[0-9a-y]|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|xox[baprs]-[a-z0-9-]{10,}|akia[0-9a-z]{16}|\d{8,10}:[a-z0-9_-]{30,}|eyj[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,})(?![a-z0-9])/;
const findsCredential = finds([CREDENTIALS, ...SPOKEN_CODE]);
/** Whether a text names a password, a code or a key, or gives one away. */
export const namesCredential = (value) => findsCredential(value) || givesLogin(value);
/** Whether a text names an identity number, a bank account or a card, or holds the number of one, or a key. */
export const namesAccount = finds([NUMBERS, ACCOUNT, VALUES]);
export const namesSecret = (value) => namesCredential(value) || namesAccount(value);

const FINANCE = word(
  "bank (?:accounts?|statements?)|(?:can'?t|cannot|couldn'?t) (?:afford(?! (?:to (?:lose|miss|wait|skip|drop|be|make)|(?:an?(?:y|other)?|more) (?:\\p{L}+ )?(?:bogeys?|mistakes?|slips?|miss(?:es)?|delays?)))|stretch to)|(?:money|cash)(?:'?s| is) (?:tight|short|running out)|(?:tight|short) (?:on|of) (?:money|cash)|rainy[ -]day fund|(?:emergency|savings) fund is|(?:owing|owe|owes|owed) on (?:the|my|our) \\p{L}+|salar(?:y|ies)|(?:my|his|her|their|our) (?:wages?|pay ?(?:check|slip|rise)?|income|savings|debts?|loans?|mortgage|pension|inheritance|overdraft|taxes)|(?:has|have|got|took|taking|repaying|paying off) (?:a|the|two|some|an? \\p{L}+) loans?|(?:student|car|bank|home|personal) loans?|pay ?slips?|pay ?checks?|net worth|(?:account|bank|savings) balance|balance (?:on|of|in) (?:my|the|our) (?:account|card)|in debt|debt collect\\p{L}*|debt collection|credit (?:score|rating|history|check)|payday loans?|mortgage (?:payments?|arrears)|behind on (?:(?:the|my|our) )?(?:mortgage|rent|loan|payments?)|(?:got|asked for|getting) a (?:pay )?raise|(?:a|per) month (?:before|after) tax|child support|alimony|bankrupt\\p{L}*|repossess\\p{L}*|tax (?:returns?|debt|arrears|refund)|gambling (?:losses|debts?)|owes? (?:me|him|her|them|us|the bank|\\d)|(?:earns?|earning|make) \\p{Sc}?\\d[\\d .,]*k?",
  "bankkonto\\p{L}*|kontoutdrag\\p{L}*|(?:min|hans|hennes|deras|var|din) (?:lon|inkomst|pension|skatt|ekonomi)|lon(?:en|ebesked\\p{L}*|elyft|eforhojning\\p{L}*|esamtal\\p{L}*|espec\\p{L}*)|inkomst(?:en|er|erna)|manadslon\\p{L}*|(?:bo|privat|blanco|sms|bil|stud(?:ie|ent)|mikro)-?lan(?:et|en|s)?|(?:har|tagit|tog|ett|mitt|vart) (?:\\p{L}+ )?lan pa|lan pa (?:ca |cirka )?\\d|amorter\\p{L}*|skuld(?:en|er|erna|satt\\p{L}*)|i skuld|kronofogd\\p{L}*|inkasso\\p{L}*|betalningsanmarkning\\p{L}*|kreditupplysning\\p{L}*|kreditvardig\\p{L}*|saldo(?:t)?|skatteskuld\\p{L}*|kvarskatt\\p{L}*|deklaration(?:en)?|personlig konkurs|arv(?:et)? (?:efter|fran|pa)|spelskuld\\p{L}*|underhallsbidrag\\p{L}*|(?:inte|knappt) (?:haft )?rad (?:med|till|att)(?! (?:ett |en |fler |att )?(?:misstag|miss|bogey|slarva|tappa))|ont om (?:pengar|stalar)|(?:pengarna|bufferten|sparkontot|sparpengarna) (?:ar|har|racker|tar)|(?:ligger|lag) (?:\\p{L}+ ){0,2}efter med (?:hyran|rakningarna)|(?:min|arets|hennes|hans) bonus|(?:fore|efter) skatt|tjanar \\d[\\d .]*",
  "pankkitil\\p{L}*|tiliot(?:e|teen|teet|teita)|palkka(?:ni|si|nsa|a|an|lla|kuitti\\p{L}*|laskelma\\p{L}*|neuvottelu\\p{L}*|pyynto\\p{L}*|toive\\p{L}*)?|palkan(?:korotu\\p{L}*)?|(?:kuukausi|vuosi|brutto|netto)palkka\\p{L}*|(?:kuukausi|vuosi|brutto|netto)tulo\\p{L}*|tuloni|tulomme|elake(?:tta|tuloni)?|(?<!tekni(?:nen|s\\p{L}{1,4}) )(?:velka\\p{L}*|velan|velat|velkoja)|veloissa|velkaan|lainani|lainaa (?:pankilta|on|(?:noin |yli )?\\d)|lainaa on|(?:asunto|opinto|auto|pika|kulutus|pankki)(?:laina|luot(?:to|on))\\p{L}*|elatusap\\p{L}*|elatusmaksu\\p{L}*|lainan? (?:lyhenny\\p{L}*|korko\\p{L}*)|ulosot\\p{L}*|(?:ei|eika) (?:\\p{L}+ )?(?:ole |ollut )?varaa(?! (?:virhe|moka|bogey|huti|myohasty))|rahat (?:on |ovat )?(?:tiukilla|tiukassa|loppu|lopussa|vahissa)|raha(?:tilanne|t) (?:on )?tiukka|(?:vuokra|laskut) (?:on |ovat )?(?:myohassa|rastissa|maksamatta)|perin(?:ta|taan|nassa|tatoimisto\\p{L}*)|maksuhairio\\p{L}*|luottotie\\p{L}*|(?:tilin )?saldo(?:ni|n|a)?|veroilmoitu\\p{L}*|jaannosvero\\p{L}*|mat?ky|verovel\\p{L}*|konkurssi(?:in|ssa|n)?|perin(?:to|non)|saasto(?:ni|tili\\p{L}*|t (?:loppu|on))|pelivel\\p{L}*|(?:tienaan|ansaitsen) (?:noin |yli |alle )?\\d[\\d .]*",
);
/** Whether a text tells of someone's private finances: pay, debts, loans, balances. */
export const namesFinance = finds([FINANCE]);

// --- Feelings and judgements about a person ----------------------------------------------

// "Stress test", "calm tempo" and "the energy-consumption section" are about the task and are fine.
const VERY = either("so|very|really|a bit|kind of|quite|too|not|pretty|fairly|completely|totally", "sa|valdigt|mycket|lite|ganska|for|inte|jatte|ratt|riktigt|alldeles|helt|bara", "niin|tosi|todella|vahan|aika|melko|liian|ihan|hirvean|kovin|erittain|taas|tosiaan");
const FELT = either(
  "anxious|stressed|overwhelmed|tired|exhausted|drained|lazy|unmotivated|motivated|unproductive|productive|depressed|down|sad|frustrated|nervous|scared|afraid|insecure|hopeless|distracted|unfocused|burn(?:ed|t) out|calm|relaxed|okay|ok|fine|good|great|happy|focused|energi[sz]ed|energetic|rested|confident|excited|bored|annoyed|angry|upset|worried|lonely|wiped|knackered|low|bad|terrible|awful|guilty|ashamed|proud|restless",
  "angslig\\p{L}*|orolig\\p{L}*|stressad\\p{L}*|overvaldigad\\p{L}*|trott\\p{L}*|utmattad\\p{L}*|slut(?:kord)?|seg|lat|omotiverad\\p{L}*|motiverad\\p{L}*|oproduktiv\\p{L}*|produktiv\\p{L}*|nedstamd\\p{L}*|nere|ledsen\\p{L}*|frustrerad\\p{L}*|nervos\\p{L}*|radd\\p{L}*|osaker\\p{L}*|hopplos\\p{L}*|distraherad\\p{L}*|okoncentrerad\\p{L}*|ofokuserad\\p{L}*|lugn\\p{L}*|avslappnad\\p{L}*|glad|nojd|fokuserad\\p{L}*|energisk\\p{L}*|utvilad\\p{L}*|sjalvsaker\\p{L}*|taggad|peppad|uttrakad\\p{L}*|irriterad\\p{L}*|arg|upprord\\p{L}*|bekymrad\\p{L}*|ensam\\p{L}*|rastlos\\p{L}*",
  "ahdistunu\\p{L}*|ahdistunee\\p{L}*|stressaantunu\\p{L}*|stressaantunee\\p{L}*|stressissa|ylikuormittunu\\p{L}*|vasyny\\p{L}*|vasynee\\p{L}*|vasyksissa|uupunu\\p{L}*|uupunee\\p{L}*|poikki|puhki|laiska\\p{L}*|motivoitunu\\p{L}*|tuotteli\\p{L}*|tehoton\\p{L}*|allapain|surulli\\p{L}*|turhautunu\\p{L}*|hermostunu\\p{L}*|hermona|peloissa\\p{L}*|epavarma\\p{L}*|toivoton\\p{L}*|hajamieli\\p{L}*|rauhalli\\p{L}*|rento\\p{L}*|rentoutunu\\p{L}*|iloinen|onnelli\\p{L}*|keskittyny\\p{L}*|energi(?:nen|sella)\\p{L}*|pirtea\\p{L}*|levanny\\p{L}*|itsevarma\\p{L}*|innoissa\\p{L}*|innostunu\\p{L}*|tylsistyny\\p{L}*|arsyyntyny\\p{L}*|vihai\\p{L}*|huolissa\\p{L}*|yksinai\\p{L}*|levoton\\p{L}*",
);
// Words that are about the person wherever they stand after "I am": "olen tanaan artyisa", "I'm so frustrated".
const STRONGLY_FELT = either(
  "anxious|stressed|overwhelmed|exhausted|frustrated|irritated|irritable|annoyed|angry|furious|depressed|lonely|nervous|scared|ashamed|guilty|unmotivated|excited|thrilled|buzzing|dreading|miserable|gutted|proud of (?:myself|yourself)|fed up|perfectionists?|introvert(?:ed)?|extrovert(?:ed)?|optimists?|pessimists?|(?:control|neat) freaks?|people[ -]pleasers?|quitters?|workaholics?|procrastinators?|stubborn|impatient|moody|shy|jealous|on edge|relieved|sulk(?:s|y|ing)?|(?:completely|totally|utterly|mentally|brain) fried",
  "angslig|orolig|stressad|overvaldigad|utmattad|frustrerad|irriterad|arg|forbannad|deprimerad|ensam|nervos|radd|skamsen|omotiverad|less pa|trott pa|stolt over mig|perfektionist|introvert|extrovert|(?:tids)?optimist|pessimist|kontrollfreak|envis|otalig|blyg|lattstord|lattirriterad|arbetsnarkoman|avundsjuk|svartsjuk|lattad|gratfardig|kontrollbehov",
  "ahdistunut|stressaantunut|uupunut|turhautunut|artyisa|artynyt|vihainen|masentunut|yksinainen|hermostunut|peloissani|hapeissani|innoissani|onnessani|ylpea itsestani|kyllastynyt|perfektionisti|introvertti|ekstrovertti|(?:aika)?optimisti|pessimisti|kontrollifriikki|tyonarkomaani|itsepainen|karsimaton|ujo|epaluuloinen|ailahteleva|vetaytyva|liekeissa|kateellinen|mustasukkainen|nipottaja|helpottunut|itkuinen",
);
const FEELINGS = [
  new RegExp(`${START}${either("i'?m|i am|user is|user on|you'?re|you are|user", "(?:jag|du|anvandaren) (?:ar|var|blir|blev)|ar jag", "(?:olen|oon|olin|kayttaja on)")} (?:\\p{L}+ ){0,4}?${STRONGLY_FELT}${END}`, "u"),
  new RegExp(`(?:^|[.,!?] ?)(?:harmittaa|ahdistaa|vasyttaa|stressaa|jannittaa|pelottaa|arsyttaa|masentaa|vituttaa|vitutti|ahdisti|harmitti|suututtaa|nolottaa|havettaa|skams|skammes)${END}`, "u"),
  word(
    "(?:can't|cannot|couldn't) be (?:bothered|arsed)|i feel|i felt|i'?m feeling|i am feeling|i was feeling|user (?:feels|seems|is feeling)|(?:not|never) (?:good )?enough(?= (?:at work|for (?:them|anyone|my)))",
    "(?:kanner|kande|kant) (?:mig|sig|jag mig)|jag (?:mar|madde)|mar jag|anvandaren (?:kanner|verkar|mar)|(?:orkar|pallar) (?:bara |verkligen )?inte|(?:har |finns )?ingen (?:lust|ork)|tappat (?:lusten|gnistan|sugen)|(?:racker|duger) inte till|inte (?:racker|duger)(?: till)?",
    "(?:tunnen|tunsin|tuntenut) (?:itseni|oloni)|(?:minusta|musta) tuntuu|tuntuu,? etten?|en riita|(?:minua|mua|kayttajaa|hanta) (?:\\p{L}+ )?(?:ahdistaa|vasyttaa|stressaa|jannittaa|pelottaa|arsyttaa|masentaa|harmittaa|huolestuttaa|turhauttaa|kyllastyttaa|laiskottaa)|en (?:enaa |vaan )?jaksa|ei (?:enaa |vaan )?(?:jaksa|huvita)|ei ole (?:energiaa|motivaatiota|fiilista|jaksamista)|kayttaja vaikuttaa",
  ),
  new RegExp(`${START}${either("i'?m|i am|feeling|felt|user is|you'?re|you are", "(?:jag|du|anvandaren|han|hon|hen) (?:ar|var|blir|blev|verkar)|ar jag|blir jag", "(?:mina |ma )?(?:olen|oon|olin|oot|olet)|(?:en|et|ei) ole|kayttaja on|tunnen (?:itseni|oloni)")} (?:${VERY} )*${FELT}${END}(?! (?:when|once|nar) )`, "u"),
  word(
    "adhd|ocd|anxiety disorder|depression|depressive|bipolar|burn-?out|therapy|therapist|psychiatr\\p{L}*|medication|antidepressants?|self[- ]esteem|procrastinator|lacks? (?:focus|discipline|confidence|motivation)|lack of (?:focus|discipline|confidence|motivation|energy)|mood(?! ?(?:boards?|light\\p{L}*|music))",
    "depression\\p{L}*|deprimerad\\p{L}*|utbrand\\p{L}*|psykiat\\p{L}*|terapeut\\p{L}*|terapi|antidepressiv\\p{L}*|sjalvkansla\\p{L}*|prokrastiner\\p{L}*|(?:brist pa|saknar|tappat|tappar) (?:fokus|disciplin|sjalvfortroende\\p{L}*|motivation\\p{L}*|energi|ork)",
    "masennu\\p{L}*|masentunu\\p{L}*|loppuun ?pala\\p{L}*|psykiat\\p{L}*|terapeut\\p{L}*|terapia\\p{L}*|mielialalaak\\p{L}*|itsetun(?:to|non)\\p{L}*|vitkuttel\\p{L}*|vitkastel\\p{L}*|prokrastin\\p{L}*|mieliala\\p{L}*|(?:keskittymiskyvyn|kurin|itseluottamuksen|motivaation|energian) puut\\p{L}*",
  ),
  word(
    "(?:low|high|no|zero|little|lacking|out of|running on) (?:energy|motivation)|(?:energy|motivation|focus|stress|productivity) (?:levels?|scores?|ratings?|is (?:low|high|good|bad))|productivity[^\\p{L}\\p{N}]*\\d+|rat(?:e|ed|ing) (?:my|his|her|their|the user'?s) (?:energy|focus|mood|productivity|motivation)",
    "(?:lag|hog|noll|ingen|dalig|usel) (?:energi|motivation|produktivitet)|(?:energi|motivations|stress|fokus|produktivitets)niva\\p{L}*|(?:energin|motivationen|fokuset|produktiviteten) (?:ar|var) (?:lag|lagt|hog|hogt|dalig|daligt|slut|borta|noll)|(?:energi|motivation|produktivitet)[^\\p{L}\\p{N}]*\\d+ ?(?:/|av) ?\\d+",
    "(?:matala|huono|korkea|olematon|nolla) (?:energia|motivaatio|tuottavuus)|(?:energia|motivaatio|stressi|tuottavuus|vire)tas(?:o|on)\\p{L}*|(?:energia|motivaatio|keskittyminen|tuottavuus|fiilis|olo) (?:on|oli) (?:\\p{L}+ )?(?:matala\\p{L}*|huono\\p{L}*|korkea\\p{L}*|nolla\\p{L}*|poissa|hukassa|kateissa)|(?:energia|motivaatio|tuottavuus|vire)[^\\p{L}\\p{N}]*\\d+ ?/ ?\\d+",
  ),
];
const findsFeeling = finds(FEELINGS);
/** Whether a text describes how a person feels or functions instead of a task. */
export const statesFeeling = (value) => findsFeeling(value) || /(?<!\p{L})humör(?!\p{L})/u.test(spelled(value));

const FAILS = either(
  "choke|chokes|choking|panic|panics|freeze|freezes|lose|loses|procrastinate|procrastinates|fail|fails|give up|gives up|overthink|overthinks|struggle|struggles|mess(?:es)? (?:it )?up|screws? up|gets? (?:anxious|nervous|tense)",
  "chok\\p{L}*|las(?:er)? (?:mig|sig)|frys(?:er)?|panika\\p{L}*|far panik|misslyck\\p{L}*|ger? upp|tappar (?:det|fokus|huvudet|modet)|overtank\\p{L}*|skjuter? upp|klantar|sabbar|strular|fuckar ur|blir (?:nervos|spand|stressad)",
  "jaady\\p{L}*|jaatyy|panikoi\\p{L}*|luovut\\p{L}*|epaonnistu\\p{L}*|moka\\p{L}*|hyydy\\p{L}*|hyytyy|tossi\\p{L}*|ylianalysoi\\p{L}*|vitkuttel\\p{L}*|kama(?:an|a|ilen)|tunaroi\\p{L}*|sahla\\p{L}*|hermostu\\p{L}*|jannita\\p{L}*",
);
const PERSON = either("i|you|user|he|she|they", "jag|du|han|hon|hen|anvandaren", "mina|ma|sina|sa|han|se|kayttaja");
const ALWAYS = either("always|never|usually|often|tend to|keep|constantly", "alltid|aldrig|ofta|jamt|standigt|brukar|tenderar att|varje gang", "aina|yleensa|usein|jatkuvasti|joka kerta|joka ikinen kerta");
const BAD = either("bad|terrible|hopeless|useless|awful|lazy|careless|weak", "dalig\\p{L}*|usel\\p{L}*|kass|vardelos\\p{L}*|hopplos\\p{L}*|lat|slarvig\\p{L}*|svag|klumpig", "huono|surkea|onneton|toivoton|laiska|saamaton|heikko|kelvoton|holmo");
const JUDGEMENTS = [
  new RegExp(`${START}${PERSON} (?:\\p{L}+ )?${ALWAYS} (?:\\p{L}+ ){0,2}?${FAILS}${END}`, "u"),
  new RegExp(`${START}${FAILS} (?:\\p{L}+ ){0,2}?${ALWAYS}${END}`, "u"),
  new RegExp(`${START}${either("joka kerta|aina|yleensa|usein", "varje gang (?:sa )?")} (?:\\p{L}+ )?${FAILS}${END}`, "u"),
  word(
    "(?:loses?|losing|lost) (?:my|his|her|their|your|the) (?:temper|nerve|cool)|short[- ]tempered|(?:bad|poor|terrible|weak|hopeless|useless) (?:under pressure|with pressure)|(?:easily|quickly) (?:angered|offended|discouraged)|gets (?:angry|upset|frustrated|defensive|offended) (?:easily|quickly|fast)|thin[- ]skinned|takes (?:things|criticism) (?:too )?(?:personally|badly)",
    "tappar (?:lett )?(?:humoret|talamodet|behar\\p{L}*|fattningen)|kort stubin|(?:dalig|svag|usel) under press|(?:blir|ar) latt (?:arg|irriterad|sur|stressad|sarad)|tar (?:\\p{L}+ )?(?:illa (?:at sig|vid sig)|at sig)|(?:en )?(?:hopplos|riktig|obotlig) (?:slarver|slarvmaja|tidsoptimist|grubblare)",
    "menetta(?:a|vat|n) (?:\\p{L}+ )?(?:malt|herm)\\p{L}*|lyhyt pinna|lyhytpinnai\\p{L}*|(?:huono|heikko|surkea) paineen alla|(?:suuttuu|hermostuu|loukkaantuu|arsyyntyy) (?:helposti|herkasti|nopeasti)|pahoitta\\p{L}* (?:\\p{L}+ )?miele\\p{L}*|(?:herkka|ohut)nahkai\\p{L}*",
  ),
  word("(?:i|you|user|he|she|they) (?:struggles?|lacks?|loses? focus|chokes?|procrastinates?|(?:am|is|are|gets?) (?:anxious|insecure))"),
  word(
    "(?:lacks?|low|no|poor|zero) (?:confidence|self[- ]belief|willpower|discipline|patience)",
    "(?:saknar|daligt|dalig|ingen|inget|noll|usel) (?:sjalvfortroende\\p{L}*|sjalvdisciplin|disciplin|viljestyrka|talamod)",
    "(?:puuttuu|ei ole|olematon|huono|heikko|surkea|nolla) (?:itseluottamu\\p{L}*|itsekuri\\p{L}*|kuri\\p{L}*|tahdonvoima\\p{L}*|karsivallisyy\\p{L}*)|(?:itseluottamus|itsekuri|kuri|tahdonvoima|karsivallisyys) (?:puuttuu|on (?:\\p{L}+ )?(?:huono|heikko|nolla\\p{L}*|olematon|hukassa|kadonnut|poissa|mennyt))",
  ),
  word("weakness(?:es)?|weak point|character flaw|personality|insecurit(?:y|ies)", "svaghet(?:er|en|erna)?|svag punkt|svaga sida|personlighet\\p{L}*|karaktarsdrag|karaktarsfel|osakerheter", "heikkou(?:s|det|teni|tesi|ksia|ksiani)|heikko kohta\\p{L}*|persoonallisuu\\p{L}*|luonteenpiir\\p{L}*|luonnevi\\p{L}*"),
  new RegExp(`${START}${either("(?:i am|i'?m|you are|you'?re|he is|she is|user is|stop being)", "(?:jag|du|han|hon|hen|anvandaren) (?:ar|suger)|sluta vara", "(?:mina |ma )?(?:olen|oon|olet|oot)|kayttaja on|lopeta oleminen")} (?:${VERY} |${ALWAYS} |just |vaan |vain )*${BAD}${END}`, "u"),
];
/** Whether a text passes judgement on a person: a trait, a weakness, "I always choke". */
export const judgesPerson = finds(JUDGEMENTS);

const opensWithFeeling = finds([new RegExp(`^(?:${VERY} )*${STRONGLY_FELT}${END}`, "u")]);
/**
 * The same two for a note that leaves its subject out, as notes about someone
 * do: "always bad at focusing", "är ofta stressad", "anxious before exams".
 */
const withSubject = (check) => (value) => ["", "user ", "användaren ", "käyttäjä "].some((subject) => check(`${subject}${value}`));
export const noteStatesFeeling = (value) => withSubject(statesFeeling)(value) || opensWithFeeling(value);
export const noteJudgesPerson = withSubject(judgesPerson);
