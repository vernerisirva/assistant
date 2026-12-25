/**
 * Whether the user's own words say that something should hold from now on, not
 * only for one week: "from now on", "every week", "från och med nu", "varje
 * vecka", "tästä lähtien", "joka viikko". "Four times a week" doesn't: that is
 * how often, and may be said of one week.
 *
 * Read clause by clause like the golf answers (plan-words.mjs), so a no, a
 * doubt, a question, a condition or something that already happened isn't
 * taken for a wish: "not every week", "maybe from now on", "should I go every
 * week?", "I went every week". Neither is a comparison: "the same as always".
 */
import { reader, saysNo, word } from "./plan-words.mjs";

const MONTHS = {
  en: "january|february|march|april|may|june|july|august|september|october|november|december",
  sv: "januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december",
  fi: "(?:tammi|helmi|maalis|huhti|touko|kesä|heinä|elo|syys|loka|marras|joulu)kuu",
};
const EVERY_WEEK = [
  "(?:each|every|evry)(?: (?:and every|single|coming|following|future|other than this))? (?:week(?!end)|plan)|all (?:(?:the|my|of the|coming|following|future|other) )*(?:weeks|plans)|any plan|week (?:after|in,? week) (?:week|out)|on a weekly basis|whichever week|whenever you (?:plan|put|make|build)",
  "varje (?:(?:enskild|ny|kommande) )?(?:vecka|plan)|varenda(?:ste)? vecka|var(?: och en)? vecka|alla (?:(?:kommande|framtida|veckor) )*(?:veckor|planer)|vecka efter vecka|vecka ut och vecka in|oavsett vecka|veckorna (?:efter|framåt|som kommer)",
  "joka(?: (?:iki\\p{L}*|ain\\p{L}*|yksittäi\\p{L}*))* (?:viik(?:ko|on|koa|olle|olla|olta|oksi)|vikko)|jokai\\p{L}* (?:viik|suunnitel)\\p{L}*|kaik\\p{L}* (?:tulev\\p{L}* )?viik\\p{L}*|viikosta toiseen|viikko toisensa (?:jälkeen|perään)",
].join("|");
const ALWAYS = "always|alltid|jämt|(?<!st[aä] )aina(?! (?:kun|jos|silloin|välillä|\\p{L}+(?:hin|seen|aan|ään)(?!\\p{L})))";

const LASTING = [
  EVERY_WEEK,
  ALWAYS,
  // English.
  `from (?:now|here)(?: and)? (?:on(?:e|wards?)?|forwards?)|(?<!(?:days?|weeks?|months?) )from (?:now|here)(?! (?:till?|until|to|through)(?!\\p{L}))|from (?:then|today|this (?:point|week|month|day)|next (?:week|month|year)|(?:the )?new year|${MONTHS.en})(?:(?: and)? (?:on(?:wards?)?|forwards?))|(?:weekly|(?:a|per|each) week) from today`,
  `(?:starting|beginning|effective|as (?:of|from)|with effect from)(?: from| with| in| on)? (?:now|today|immediately|(?:this|next) (?:week|month|year)|(?:the )?new year|${MONTHS.en})|from (?:next (?:week|month|year)|week \\d+)|for the (?:rest of (?:time|the year|my (?:life|days))|foreseeable(?: future)?)|(?:all|the whole) (?:next )?year`,
  "(?:going|moving) forwards?|henceforth|hereafter|in (?:the )?future|for (?:all )?future (?:weeks|plans)|for ever|forever|for good|permanent(?:ly)?|indefinitely|long[- ]term|ongoing|on (?:a|an) (?:permanent|ongoing|standing|regular) basis",
  "(?:un)?till? further notice|(?:un)?till? i(?:['’]ll)? (?:say|tell|ask|decide|change|let)(?: \\p{L}+){0,4}",
  "by default|default (?:to|is|should be)|as (?:a|the|my|our)(?: (?:new|general))? (?:default|standard|norm|rule|habit|baseline|usual)|new (?:default|normal|norm|usual|standard|baseline|routine|rhythm|rule|habit)|(?:make|set|keep|save|be|is|becomes?|as)(?: [\\p{L}\\d]+){0,6}? (?:my|the|our|an?) (?:default|normal|norm|usual|standard|regular|baseline|rule|habit|fixed|permanent|standing)|my (?:usual|normal|regular|standard|default)(?: \\p{L}+){0,3}? to",
  "in general|lock(?:ed)? (?:it|that|this|them)(?: in)?|(?:and|then) (?:(?:just|please) )?(?:keep|leave) (?:it|them|that) (?:that way|this way|like (?:that|this)|there|so)",
  "(?:each|every) (?:mon|tues|wednes|thurs|fri|satur|sun)day|standing (?:order|instruction|rule|target|goal|thing)",
  // Swedish.
  `från och med (?:nu|i ?dag|i ?morgon|(?:den här|denna|nästa) (?:vecka|månad|år)n?|v(?:ecka|\\.)? ?\\d+|nästa år|nyår(?:et)?|årsskiftet|${MONTHS.sv})(?: och framåt)?|från (?:nu(?: av)?|i ?dag|nästa vecka|nyår)(?: och framåt| framåt)|från nu(?: av)?(?! (?:till|och till))|från nästa vecka|med start (?:nu|från nu|nästa vecka)`,
  "hädan(?:efter|åt)|numera|framöver|framledes|fortsättningsvis|i fortsättningen|i (?:all )?framtid(?:en)?|resten av (?:livet|året|tiden)|livet ut|hela (?:nästa )?året?|för (?:all )?framtid(?:en)?|(?:och|vecka|så här) framåt|för (?:alltid|evigt|gott)|permanent|löpande|långsiktigt|på (?:permanent|regelbunden|löpande) basis",
  "tills? ?vidare|tills (?:jag|vi)(?: \\p{L}+){0,3}? (?:säger|ber|ändrar|bestämmer|meddelar)(?: \\p{L}+){0,4}|tills (?:inget|något|nåt) annat (?:sägs|meddelas)",
  "som (?:(?:min|ny|nytt|en|ett) )*(?:standard|default|regel|norm|vana|grund|utgångsläge|fast)|(?:min|mitt|den|det|en|ett) (?:nya|ny|nytt) (?:standard\\p{L}*|norm\\p{L}*|rutin\\p{L}*|vana|grund\\p{L}*|basnivå\\p{L}*|utgångsläge\\p{L}*)|(?:gör|ha|håll|spara|sätt)(?: [\\p{L}\\d]+){1,6}? (?:till|som) (?:min |mitt |den |det )?(?:nya |ny |nytt )?(?:standard|norm|vana|regel|normala?|vanliga)|(?:bli|blir|vara|är) det (?:vanliga|normala)|grund(?:läge|nivå|inställning|schema|plan)\\p{L}*|basläge\\p{L}*|(?:i|till) (?:vecko)?mallen",
  "varje (?:mån|tis|ons|tors|fre|lör|sön)dag|(?:fasta|stående) (?!pris)\\p{L}+|(?:bli|vara|förbli|ligga|ligger) (?:kvar|(?:be)?stående)|lås (?:det|den|dem|in)|generellt(?: sett)?|i allmänhet|(?:och|sen|sedan) (?:(?:bara|sen|sedan) )?(?:låt|håll|behåll|ha) (?:det|den|dem|dom)(?: (?:vara|förbli))? (?:sådan|där|på det)",
  // Finnish.
  "tästä (?:lähtien|lähin|eteenpäin|edespäin|edes|alkaen|(?:päivästä|viikosta|hetkestä) (?:lähtien|alkaen|eteenpäin))|tästedes|tästäpuoleen|(?:nyt|nykyisestä|tänään|huomisesta)(?:kin)? (?:lähtien|alkaen|eteenpäin)",
  `(?:(?:ensi?|tulevasta|seuraavasta) (?:viikosta|kuusta|vuodesta|kuukaudesta)|viikosta \\d+|(?:vuoden ?vaihteesta|uudestavuodesta)|${MONTHS.fi}sta) (?:lähtien|alkaen|eteenpäin)|(?:vuoden|kuun) alusta(?: (?:lähtien|alkaen))?`,
  "jatkossa(?:kin)?|vastedes(?:kin)?|vastaisuudessa(?:kin)?|tulevaisuudessa(?:kin)?|tulevina viikkoina|pysyvä\\p{L}*|ikuise\\p{L}*|lopullise\\p{L}*|vakituise\\p{L}*|vakinaise\\p{L}*|vakio(?:ksi?|na|määrä\\p{L}*|asetu\\p{L}*)?|perusrun(?:ko|goksi|kona)\\p{L}*|toistaiseksi?|pitkäaikaise\\p{L}*|loppuelämä\\p{L}*|hamaan \\p{L}+|koko (?:ensi |loppu)?(?:vuoden|vuosi|elämän\\p{L}*)",
  "oletu(?:s|ksena|kseksi?|sarvo\\p{L}*)|(?:uusi|uudeksi|uutena|uuden) (?:normaali\\p{L}*|vakio\\p{L}*|rutiini\\p{L}*|oletu\\p{L}*|perus\\p{L}*|tapa\\p{L}*|taso\\p{L}*)|(?:normaali|tava|rutiini|säännö|perustaso)ksi?",
  "kunnes (?:\\p{L}+ )?(?:sanon|ilmoitan|käsken|kerron|päätän|pyydän|muutan)(?: \\p{L}+){0,3}|lukitse\\p{L}*|lukkoon|(?:jää|jääköön|pysyy|pysyköön|on) voima(?:an|ssa)",
  "joka (?:maanantai|tiistai|keskiviikko|torstai|perjantai|lauantai|sunnuntai)|pääsääntöisesti|ylipäätään|yleisesti ottaen|(?:ja|sitten) (?:(?:sitten|vaan) )?(?:pidä|jätä|pidetään|jätetään) (?:(?:se|ne) )?(?:näin|noin|siinä|siihen|sellaisena)",
].join("|");

// None of it any more is as lasting.
const NEVER_AGAIN = word(
  [
    "never again|never(?: \\p{L}+){1,8}? again|(?:\\p{L}+n['’]t|not)(?: \\p{L}+){1,6} (?:any ?more|ever again)|no longer|no more(?! than)|stop (?:putting|adding|planning|scheduling|suggesting|including)|(?<=^\\P{L}*)ever(?: again)?(?=\\P{L}*$)",
    "aldrig (?:mer|mera|igen|någonsin)|aldrig(?: \\p{L}+){1,8}? (?:igen|mer)|(?:inte|ingen|inget|inga)(?: \\p{L}+){0,5} (?:längre|någonsin)|sluta (?:lägga|planera|föreslå|sätta|ta med)|helt och hållet",
    "(?:ei|en|älä|älkää|eikä)(?: \\p{L}+){0,3} (?:koskaan|ikinä)|(?:koskaan|ikinä) (?:enää|ei|en)|ei enää|(?:älä|älkää)(?: \\p{L}+){0,4} enää|lopeta(?:n|taan)?",
  ].join("|"),
);

// What sounds lasting but asks for nothing: how things already are, and what somebody always does.
const NOT_ASKED = word(
  [
    "(?:as|like|than|same as)(?: (?!well|of|from|now)\\p{L}+){0,3} (?:always|usual|normal|every week|each week)|(?:almost|nearly|practically) (?:always|every week|each week)",
    "(?:i|we|it|you|they|he|she|work|life)(?:['’]\\p{L}+)?(?: (?!want|need|would|should|must|like|prefer)\\p{L}+){0,2} always(?! (?:want|need|like|prefer))|always (?:so|too|very|really|pretty|a bit|feel\\p{L}*|end up)",
    "(?:som|än)(?: \\p{L}+){0,2} (?:alltid|vanligt|vanligen|varje vecka)|(?:nästan|typ) (?:alltid|varje vecka)|(?:alltid|jämt) (?:så|för|väldigt|jätte\\p{L}*)",
    "(?:jag|vi|det|man|den)(?: (?!vill|behöver|önskar|ska|bör|får|måste)\\p{L}+){1,3} (?:alltid|jämt)|(?!vill|behöver|önskar|ska|bör|får|måste)\\p{L}+r (?:jag|vi|det) (?:ju )?(?:alltid|jämt)",
    "(?:kuten|niin ?kuin|kuin)(?: \\p{L}+)? (?:aina|ennenkin|tavallisesti|yleensä|joka viikko)|(?:melkein|lähes) (?:aina|joka viikko)|aina (?:niin|nii|näin|tosi|liian|ihan|vähän|on|oon|oli\\p{L}*|jäi\\p{L}*)|(?:jäi|jäivät|oli|olivat) aina",
    "(?:olen|oon|olemme|ollaan|on|mä|mää|minä|me|se)(?: (?!halua)\\p{L}+){0,2} aina(?! halua)|(?:skippaan|jätän|käyn|menen|teen|treenaan|kokkaan|syön|unohdan) aina",
  ].join("|"),
  "giu",
);
// "Every week is too much", "varje vecka funkar inte".
const NOT_POSSIBLE = word(
  "too (?:much|many|often)|(?:\\p{L}+n['’]t|not) (?:work\\p{L}*|possible|realistic|happen\\p{L}*|good|going to)|för (?:mycket|ofta|tufft)|(?:funkar|går|passar|håller) inte|liikaa|liian \\p{L}+|ei (?:onnistu|toimi|käy|sovi|pysty|ole)",
);

// Said of one week, or of one time.
const ONCE = [
  "(?:this|next|that|the coming|the upcoming|the following)(?: \\p{L}+)? week|(?:this|that) (?:once|time|one)|one[- ](?:time|off)|once(?! (?:a|per|every|each) )|for (?:now|the time being)|temporar\\p{L}*|today|tomorrow|tonight|week \\d+",
  "(?:den här|denna|nästa|kommande) vecka\\p{L}*|(?:den här|denna) gång\\p{L}*|en gång(?! (?:i|per|om|varje))|engångs\\p{L}*|(?:till|för) (?:fälligt|tillfället)|tillfällig\\p{L}*|just nu|i ?dag|i ?morgon|vecka \\d+",
  "(?:tällä|ensi|tämän|seuraavalla|tulevalla|tuolla) viiko\\p{L}*|(?:tämä|ensi|seuraava) viikko|täksi viikoksi|tä(?:män|llä|ksi) ker(?:ran|taa|raksi)|kertaluonto\\p{L}*|väliaika\\p{L}*|tilapäi\\p{L}*|tänään|huomenna|viikolla \\d+",
].join("|");

const THINGS = Object.freeze({
  lasting: LASTING,
  // "Remember that I want gym four times a week", but not "remember that I'm away next week".
  remember: "remember|kom ih[åa]g|muista(?!n)|(?:my|mina?|mitt) (?:new |nya )?(?:weekly |vecko)(?:\\p{L}+ )?(?:targets?|goals?|mål\\p{L}*)|viikkotavoit\\p{L}*",
  once: ONCE,
  gym: "gym\\p{L}*|workouts?|strength\\p{L}*|weights|lift(?:ing|s)?|(?:weight |strength )?train(?:ing|s)?|styrk\\p{L}*|trän(?:a\\p{L}*|ing\\p{L}*)|(?:kunto)?sali\\p{L}*|treen\\p{L}*|voima\\p{L}*|punt\\p{L}*",
  stretch: "stretch\\p{L}*|mobility|yoga|rörlighet\\p{L}*|töj\\p{L}*|venyt\\p{L}*|venyy?tte\\p{L}*|liikkuvuu\\p{L}*|kehonhuol\\p{L}*|jooga\\p{L}*",
  mealPrep: "(?:(?:meal|food)[- ]?)?prep\\p{L}*|cook\\p{L}*|matlag\\p{L}*|matlåd\\p{L}*|storkok\\p{L}*|lag(?:a|ar|ade) (?:\\p{L}+ )?mat|ruoan?-?lait\\p{L}*|kokka\\p{L}*|kokkailu\\p{L}*|eväs\\p{L}*|laita\\p{L}* ruokaa",
  // What else a week is made of, so that words about it aren't taken for words about a count.
  other: [
    "golf\\p{L}*|rounds?|driving range|putt\\p{L}*|(?:golf)?rund(?:a|or|an|orna)|(?:golf)?kierro\\p{L}*",
    "recipes?|recept\\p{L}*|resept\\p{L}*|grocer\\p{L}*|shopping|inköp\\p{L}*|handl\\p{L}*|ostoslist\\p{L}*|kauppalist\\p{L}*|dinners?|middag\\p{L}*|illalli\\p{L}*|lunch\\p{L}*|loun\\p{L}*|breakfasts?|frukost\\p{L}*|aamiai\\p{L}*",
  ].join("|"),
});
const ACTIVITIES = Object.freeze(["gym", "stretch", "mealPrep", "other"]);
const read = reader(THINGS, ACTIVITIES);

// "No more than three times" is a number, and "cut it down to three" keeps three.
const NOT_A_NO = word(
  [
    "(?:no|not) (?:more|less|fewer) than|instead of (?:\\d+|one|two|three|four|five|six)|i ?stället för (?:\\d+|en|två|tre|fyra|fem|sex)|(?:drop|cut)(?:ping|ting)?(?= [^.!?\\n]*?(?:to|till?) (?:\\d|one|two|three|four|five|six|once|twice))",
    "inte (?:mer|fler|mindre|färre) än|(?:ei|en)(?: (?:muuta|enempää|enemmän|vähempää|vähemmän))? kuin",
  ].join("|"),
  "giu",
);
// "Doubt I'll keep it up every week."
const DOUBTED = word("doubt\\p{L}*|(?:can['’]?t|cannot|won['’]?t) promise|(?:kan inte|lovar inte|inte) lova\\p{L}*|tvivlar|en (?:voi )?(?:lupaa|luvata)|epäilen");
const HAPPENED = word(
  [
    "used to|went|was|were|did|had(?! better)|(?:have|has|\\p{L}+['’](?:ve|s)) (?:(?:always|already|never|also|now) )*(?:been|gone|done|had|trained|played|lifted|cooked|stretched|kept)",
    "brukade|tränade|gick|hade|körde|(?:har|hade) (?:(?:jag|vi|alltid|redan|nu) )*(?:tränat|gått|kört|haft|varit|gjort|lagat|stretchat|hållit)",
    "(?:olen|oon|olemme|ollaan|olin|olimme|on) (?:\\p{L}+ )?\\p{L}+(?:nut|nyt|neet|ty|tu)|kävin|kävimme|treenasin|treenasimme|tein|teimme|oli|olivat",
  ].join("|"),
);
// "Three times this week, four from now on"; "next week, and every week after that".
const RESTATED = word(
  [
    "\\d+|one|two|three|four|five|six|seven|once|twice|after (?:that|it)|then on|too|also|as well|the same",
    "en gång|ett|två|tre|fyra|fem|sex|sju|också|likaså|samma|därefter|efter det|sen|sedan",
    "yksi|kaksi|kolme|neljä|viisi|kuusi|seitsemän|kerran|kahdesti|kolmesti|neljästi|myös|samoin|sama|sen jälkeen|siitä",
  ].join("|"),
);

// Lasting words that hold a "no" or an "if" of their own: "unless I say otherwise", "not just this week", "don't change it back".
const LASTS_TOO = word(
  [
    "unless (?:i (?:say|tell)(?: \\p{L}+){1,3}|(?:told|i['’]?ve said) otherwise)|(?:not|\\p{L}+n['’]?t) (?:just|only) (?:(?:for|in) )?(?:this|next|that)(?: week| one| once| time)?|not (?:a |just a )?one[- ](?:time|off)(?: thing)?|(?:do not|don['’]?t) change (?:it|that|them) back|so i don['’]?t have to(?: keep)? \\p{L}+",
    "(?:om|såvida) (?:jag inte|inte jag) (?:säger|ber|meddelar)(?: \\p{L}+){0,3}|om (?:inget|inte något|inte nåt) annat (?:sägs|meddelas)|inte bara (?:(?:för|i|under) )?(?:den här|denna|nästa)(?: \\p{L}+)?|ingen engångs\\p{L}*|ändra (?:det )?inte tillbaka",
    "(?:ellen|jollen|jos en)(?: \\p{L}+)? (?:sano|ilmoita|pyydä)(?: (?:toisin|muuta))?|ellei (?:toisin|muuta) (?:sanota|mainita|ilmoiteta)|vasta (?:jos|kun)(?: \\p{L}+)? (?:sanon|ilmoitan|pyydän|käsken)|ei (?:vain|vaan|pelkästään) (?:tällä|ensi|tämän|täksi)(?: viik\\p{L}*| kerran)?|ei (?:ole|oo) (?:mikään )?kertaluon\\p{L}*|viikosta riippumatta",
  ].join("|"),
  "giu",
);

// Such days in general: "on Mondays", "på helger", "maanantaisin", "keep Sundays free".
const SUCH_DAYS = word(
  [
    "(?:mon|tues|wednes|thurs|fri|satur|sun)days|weekends|weekdays",
    "(?:mån|tis|ons|tors|fre|lör|sön|var)dagar(?:na)?|helger(?:na)?",
    "(?:maanantai|tiistai|keskiviikko|torstai|perjantai|lauantai|sunnuntai|viikonloppu|arki)(?:s|is)in|(?:maanantai|tiistai|torstai|perjantai|lauantai|sunnuntai)t|keskiviikot|viikonloput",
  ].join("|"),
);
// "On Mondays this month", "for the next two weeks", "i januari", "ennen kesää": such days, but only for a while.
const SPAN = {
  en: "weeks?|months?|year|january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn|fall|winter|season",
  sv: "veckan?|veckor(?:na)?|månad(?:en|er|erna)?|året|januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december|vår(?:en)?|sommar(?:en)?|höst(?:en)?|vinter(?:n)?|säsong(?:en)?",
};
const FOR_A_WHILE = word(
  [
    `(?:this|next|in|for|during|before) (?:\\p{L}+ |\\d+ ){0,3}?(?:${SPAN.en})|(?:un)?till? (?!i (?:say|tell)|further)\\p{L}+`,
    `(?:den här|denna|nästa|i|under|före|innan|närmaste) (?:\\p{L}+ |\\d+ ){0,2}?(?:${SPAN.sv})|till (?!vidare)(?:\\p{L}+ ){0,2}?(?:${SPAN.sv})`,
    "(?:tällä|tässä|ensi|seuraava\\p{L}*|pari|kaksi|kolme|neljä) (?:viik\\p{L}+|kuu\\p{L}*|kaude\\p{L}+|vuo\\p{L}+)|\\p{L}+kuu(?:ssa|hun|ta)|(?:kevää|kesä|syksy|talve)\\p{L}* (?:asti|saakka|ajan)|ennen \\p{L}+",
  ].join("|"),
);

const blank = (match) => " ".repeat(match.length);
/** The words as they are read: without what isn't asked, and with a few written so that a clause doesn't end inside them. */
const plainly = (text) =>
  String(text ?? "")
    // "Fr.o.m. nu", "f.o.m. nästa vecka", "from nu".
    .replace(/(?<!\p{L})(?:fr?(?:\. ?| )o(?:\. ?| )m(?:\. ?| )|from (?=(?:nu|i ?dag|nästa|denna|den här|nyår)(?!\p{L})))/giu, "från och med ")
    // "Låt det vara så", "pidä se niin".
    .replace(/(?<=(?:vara|förbli|det|den|dem|dom) )så(?=\s*(?:[.,!?]|$))/giu, "sådan")
    .replace(/(?<=(?:se|ne|pidä|jätä|pidetään|jätetään) )niin(?=\s*(?:[.,!?]|$))/giu, "sellaisena")
    .replace(/(?<=\s)å(?=\s)/giu, "och")
    .replace(LASTS_TOO, "henceforth")
    .replace(NOT_A_NO, blank)
    .replace(NOT_ASKED, blank);

/**
 * @param text the user's exact words
 * @param activity the one it should be about (`gym`, `stretch`, `mealPrep`); without it, anything
 * @param none whether they want none of it any more ("no gym from now on"), so a no to it is the wish itself
 */
export function saysItLasts(text, { activity = null, none = false } = {}) {
  const sentences = read(plainly(text));
  const named = (clauses) => new Set(clauses.flatMap((clause) => clause.marks.map((mark) => mark.kind)).filter((kind) => ACTIVITIES.includes(kind)));
  const isOnce = (clause) => clause.marks.some((mark) => mark.kind === "once");
  const isRefused = (clause) => !none && clause.marks.some((mark) => mark.kind === activity && mark.no);
  // A no after it is about something else ("jatkossa ei lohta"), unless it says that can't be.
  const isOff = ({ text: clause }, mark) => mark.no && (saysNo(clause, mark.index) || NOT_POSSIBLE.test(clause.slice(mark.end)));
  const stands = (clause) => (mark) =>
    (mark.kind === "lasting" && !isOff(clause, mark)) || (mark.kind === "remember" && !mark.no && !isOnce(clause));
  const lasts = (clause) =>
    !clause.unsure && !DOUBTED.test(clause.text) && !HAPPENED.test(clause.text) && (clause.marks.some(stands(clause)) || ((none || !activity) && NEVER_AGAIN.test(clause.text)));
  // "Stretching every week and gym twice this week": each has the time said with it, else the one the clause has.
  const isOwn = (clause) => {
    const { marks } = clause;
    const activities = marks.filter((mark) => ACTIVITIES.includes(mark.kind));
    const own = activities.findIndex((mark) => mark.kind === activity);
    if (own < 0) return false;
    const times = marks.filter((mark) => (own === 0 || mark.index > activities[own].index) && !(mark.index > activities[own + 1]?.index));
    return times.some((mark) => mark.kind === "lasting") ? times.some(stands(clause)) : !times.some((mark) => mark.kind === "once");
  };
  // "From now on, gym four times a week": about what the sentence names, else the message, else what was just talked about.
  const isMeant = (clause, among) => {
    const at = among.indexOf(clause);
    return among.some((other, place) => named([other]).has(activity) && !isRefused(other) && (!isOnce(other) || (place < at && RESTATED.test(clause.text))));
  };
  return sentences.some((clauses) =>
    clauses.some((clause) => {
      if (!lasts(clause) || isRefused(clause)) return false;
      if (!activity) return true;
      if (named([clause]).size > 0) return isOwn(clause);
      const among = [clauses, sentences.flat()].find((some) => named(some).size > 0);
      return !among || isMeant(clause, among);
    }),
  );
}

/** Whether a text can be about an activity: it names it, or none at all, as an answer does. */
export function canBeAbout(text, activity) {
  const named = new Set(read(plainly(text)).flat().flatMap((clause) => clause.marks.map((mark) => mark.kind)).filter((kind) => ACTIVITIES.includes(kind)));
  return named.size === 0 || named.has(activity);
}

/**
 * Whether the user's words keep an activity off some weekdays for good: they
 * say so ("from now on"), or speak of such days in general ("no stretching on
 * Mondays") and not only for a while.
 */
export function saysDaysOffLast(text, activity) {
  if (saysItLasts(text, { activity, none: true })) return true;
  const clauses = read(plainly(text)).flat();
  const isLoose = ({ text: clause, unsure, marks }) => unsure || DOUBTED.test(clause) || HAPPENED.test(clause) || FOR_A_WHILE.test(clause) || marks.some((mark) => mark.kind === "once");
  return clauses.some(({ text: clause }) => SUCH_DAYS.test(clause)) && !clauses.some(isLoose);
}
