/**
 * What memory may hold, and what needs the user's yes first.
 *
 * The assistant says how sensitive a memory is, but the store doesn't rest on
 * that: it reads the text itself, in English, Swedish and Finnish, and what
 * is already protected stays protected however an update, a merge or another
 * key spells it. The word lists are a backstop (see text-safety.mjs). They
 * reach wider here than where a match refuses a text, since a needless match
 * costs the user one yes, and a missed one puts a private detail in every list.
 */
import { BODY, comparableText, either, finds, namesAccount, namesCredential, namesFinance, namesHealth, near, noteJudgesPerson, noteStatesFeeling, word } from "./text-safety.mjs";

// How people hint at their health without naming it: "my back locks up", "ryggen klarar inte 18 hål".
const TROUBLE = either(
  "locks? up|gives? (?:out|way)|gave (?:out|way)|(?:plays?|playing|acts?|acting) up|(?:can't|cannot|won't|will not|doesn't|does not) (?:take|handle|cope|bend|tolerate|manage|like)|wreck(?:s|ed)?|upsets?|numb|operated on|replaced|worse",
  "klarar? inte|pallar inte|haller inte|orkar inte|tal inte|laser sig|last sig|krangl\\p{L}*|strula\\p{L}*|brakar?|upp och ner|i uppror|domnar|samre|forsamra\\p{L}*|opererad\\p{L}*",
  "ei (?:\\p{L}+ )?(?:kesta|sieda|tykkaa|toimi|taivu)|eivat (?:\\p{L}+ )?(?:kesta|sieda|toimi)|jumi\\p{L}*|reistaile\\p{L}*|temppuile\\p{L}*|vaivaa\\p{L}*|oireile\\p{L}*|leika\\p{L}*|leikkau\\p{L}*|huonontu\\p{L}*|heikenty\\p{L}*|puutu\\p{L}*|petta\\p{L}*|sekaisin",
);
const hintsAtHealth = finds([
  near(BODY, TROUBLE, 30),
  near(TROUBLE, BODY, 20),
  word(
    "(?:eyesight|sight|vision|hearing) (?:is |has )?(?:getting |gotten |got )?(?:worse|bad|poor|failing|blurry|going)|snor(?:e|es|ing)|shaky|(?:can't|cannot|mustn't|not allowed to) (?:eat|drink|tolerate)|reacts? (?:badly )?to (?:milk|nuts|eggs|shellfish|gluten|soy|lactose|pollen)|gambl\\p{L}*|casinos?|betting|waiting (?:for|on) (?:the |my |his |her )?(?:test )?results|(?:clinic|ward|nurse|specialist|midwife)|in recovery|still (?:healing|recovering)|out of breath|overweight|stammer\\p{L}*|stutter\\p{L}*|appendix (?:out|removed)|relaps\\p{L}*|lupus|(?:laser|lasik) eye",
    "(?:synen|horseln|minnet) (?:har |ar |blir )?(?:blivit )?(?:samre|dalig\\p{L}*|forsamra\\p{L}*|suddig)|snarkar?|(?:blir|blev) (?:\\p{L}+ )?(?:darrig|yr|skakig|matt)|(?:tal|far) inte (?:att )?(?:ata|dricka)|(?:tal|taler) inte (?:\\p{L}+ )?(?:laktos|gluten|notter|rakor|skaldjur|mjolk|agg|soja|fisk)\\p{L}*|\\p{L}*casino\\p{L}*|vadslagning|spelbolag\\p{L}*|provsvar\\p{L}*|(?:somnar|sover) (?:\\p{L}+ )?(?:inte|daligt|knappt)|barnmorsk\\p{L}*|mottagningen|kuratorn?|far inte kora|konvalescen\\p{L}*|overvikt(?! (?:pa|i|for) (?:\\p{L}*(?:bagage|vask|flyg)))(?:en)?|lakarens (?:order|ordination|rad)|vallning(?:ar|arna)|laseropera\\p{L}*",
    "(?:nako|kuulo|muisti) (?:on )?(?:huono\\p{L}*|heiken\\p{L}*|heikko)|kuorsa\\p{L}*|(?:alkaa |alan )?(?:tarista|tarisen|tarisyttaa|huimaa\\p{L}*|pyorrytta\\p{L}*|heikotta\\p{L}*)|(?:en|ei) (?:voi|saa) (?:syoda|juoda)|(?:en|ei) sieda (?:\\p{L}+ )?(?:laktoo|glutee|pahkin|maito|muna|kala|ayriai|soija)\\p{L}*|\\p{L}*kasino\\p{L}*|(?:en saa|ei saa) (?:oikein )?unta|valvo\\p{L}* (?:\\p{L}+ )?(?:oi|yo)\\p{L}*|(?:laboratorio|labra)(?:ssa|an|kaynti|tulo)\\p{L}*|hoitaja\\p{L}*|neuvola\\p{L}*|hengasty\\p{L}* (?:pahasti|helposti|herkasti)|toipu\\p{L}*|hoitokaynti\\p{L}*|ylipaino(?!maksu)\\p{L}*|laserleikkau\\p{L}*|narsku\\p{L}*|tahdisti(?:n|me)\\p{L}*|kirkasvalohoi\\p{L}*|kaamo(?:s|ksen|kseen) (?:\\p{L}+ )?(?:vie|vasytt|masent|iske|pahen)\\p{L}*",
  ),
  // "In week twelve" is a pregnancy only of a person; meetings and holidays have weeks too.
  /^(?:\p{L}+: )?(?:jag |hon |vi )?ar (?:nu )?i vecka \p{L}+/u,
]);

// Goals and habits that say nothing about the user's health. Anything else the
// assistant files under "health" is taken for a health detail.
const TRAINING = word(
  "gym\\p{L}*|loops?|rides?|riding|stairs|badminton|volleyball|basketball|handball|hockey|rugby|surf\\p{L}*|sail\\p{L}*|danc\\p{L}*|boxing|judo|karate|electrolytes?|work-?outs?|train(?:s|ing)?|exercis\\p{L}*|strength|lifting|weights|dead-?lifts?|squats?|bench(?: press)?|push-?ups?|pull-?ups?|planks?|core|kettlebells?|dumbbells?|stretch\\p{L}*|mobility|cardio|intervals?|tempo|zone (?:2|two)|km|k|kilomet\\p{L}*|miles?|runs?|running|jogs?|jogging|walk\\p{L}*|hik\\p{L}*|steps?|swim\\p{L}*|laps?|pool|cycl\\p{L}*|bik\\p{L}*|spinning|rowing|climb\\p{L}*|boulder\\p{L}*|yoga|pilates|tennis|padel|squash|football|ski(?:s|ing)?|sports?|sessions?|sets?|reps?|warm-?ups?|rest days?|water|saunas?|golf|bedtime|wake-?up|trails?|treadmill|(?:leg|arm|chest|back|push|pull|upper body|lower body) days?|shoulders|biceps|triceps|glutes|quads|abs",
  "\\p{L}*gym\\p{L}*|tran(?:a|ar|ing|ings\\p{L}*)|styrk\\p{L}*|badminton|volleyboll|basket|handboll|ishockey|bandy|segl\\p{L}*|dans\\p{L}*|boxning|ridning|rida|ridlektion\\p{L}*|trappor\\p{L}*|orienter\\p{L}*|rorlighet\\p{L}*|marklyft\\p{L}*|knaboj\\p{L}*|bankpress\\p{L}*|armhavning\\p{L}*|plankan?|hantl\\p{L}*|intervall\\p{L}*|femman?|milen|kilomet\\p{L}*|lop(?:ning\\p{L}*|a|er|pass|spar\\p{L}*)|spring(?:a|er)|jogg\\p{L}*|promen\\p{L}*|steg|simm\\p{L}*|simning|cykl\\p{L}*|klattr\\p{L}*|\\p{L}*pass(?:et|en)?|uppvarmning\\p{L}*|vilodag\\p{L}*|\\p{L}*vatten\\p{L}*|bastu\\p{L}*|motion\\p{L}*|idrott\\p{L}*|skid\\p{L}*|fotboll\\p{L}*|innebandy\\p{L}*|(?:ben|arm|brost|rygg)dag\\p{L}*|axlar|overkropp\\p{L}*|underkropp\\p{L}*|biceps|triceps",
  "(?:kunto)?sali\\p{L}*|treen\\p{L}*|sulkapallo\\p{L}*|lentopallo\\p{L}*|koripallo\\p{L}*|jaakiekko\\p{L}*|purjehdu\\p{L}*|tanssi\\p{L}*|nyrkkeil\\p{L}*|ratsast\\p{L}*|rappu(?:set|sia|ja)|portaat|portaita|suunnistu\\p{L}*|polj\\p{L}*|melo(?:nta|maan)|harjoit\\p{L}*|voima\\p{L}*|maastave\\p{L}*|kyyk\\p{L}*|penkkipunnerru\\p{L}*|punnerru\\p{L}*|leuanve\\p{L}*|lankku\\p{L}*|kahvakuul\\p{L}*|venyt\\p{L}*|liikkuvuu\\p{L}*|liikun\\p{L}*|juoks\\p{L}*|juosta|lenk\\p{L}*|\\p{L}*lenkki\\p{L}*|vii(?:tonen|tosen)|kymppi\\p{L}*|kilometri\\p{L}*|kavel\\p{L}*|askel\\p{L}*|uinti\\p{L}*|uida|uimaan|uimahalli\\p{L}*|pyorail\\p{L}*|kiipeil\\p{L}*|jooga\\p{L}*|sarja\\p{L}*|toisto\\p{L}*|lammittel\\p{L}*|lepopaiv\\p{L}*|vetta|vesi\\p{L}*|juomapullo\\p{L}*|sauna\\p{L}*|urheil\\p{L}*|hiih\\p{L}*|salibandy\\p{L}*|(?:jalka|kasi|selka|rinta)paiv\\p{L}*|olkapaat|ylavartalo\\p{L}*|alavartalo\\p{L}*|hauis\\p{L}*",
);

// Savings, benefits and who owes whom: what "namesFinance" leaves alone, since a contract or a company has them too.
const hintsAtMoney = finds([
  word(
    "(?:in|into) (?:the |my |our )?overdraft|pension (?:pot|fund|savings)|(?:my|our|his|her|a) tax bill|tax bill of|(?:borrowed|lent) (?:\\p{L}+ ){0,3}?(?:grand|\\d+k|euros?|kronor|pounds|dollars)|(?:borrowed|lent) (?:\\p{L}+ )?(?:some |more )?money|redundancy (?:pay\\p{L}*|money)|severance (?:pay|package|money)|(?:my|his|her) severance|(?:on|claiming|getting) (?:unemployment )?benefits|on the dole|(?:my|our|in) (?:index|mutual) funds?|(?:lost|losses) (?:\\p{L}+ ){0,4}?(?:on|in) (?:crypto|bitcoin|stocks|shares|betting)|(?:my|our) rental income|(?:until|before) payday",
    "(?:pa|fran|lever pa) a-?kassa\\p{L}*|a-?kassa\\p{L}* sedan|forsorjningsstod\\p{L}*|bostadsbidrag\\p{L}*|sjukpenning\\p{L}*|foraldrapenning\\p{L}*|underhallet (?:dras|betalas|till|for barn\\p{L}*)|knapert|\\d[\\d .]* (?:kr |kronor )?i (?:\\p{L}*fonder|aktier|sparande)|sparkapital\\p{L}*|loss pengar|(?:lanat|lanade|lant ut) (?:\\p{L}+ ){0,3}?(?:kronor|kr|pengar|tusen|lapp\\p{L}*)|(?:min|mina|vara) hyresintakt\\p{L}*|(?:mitt|hans|hennes) avgangsvederlag",
    "pikavip\\p{L}*|takasin (?:\\p{L}+ )?(?:lain|velan)\\p{L}*|takaa(?:n|ja) (?:\\p{L}+ )?lain\\p{L}*|vuokratulo(?:ni|mme)|vuokralainen maksaa (?:\\p{L}+ )?\\d+|vuokralainen maksaa (?:\\p{L}+ )?(?:euroa|kuussa)|tyottomyys(?:korvau|paivaraha|turva|tuki|tue)\\p{L}*|toimeentulotu\\p{L}*|asumistu(?:ki|kea|en)\\p{L}*|(?:indeksi|osake)rahasto(?:issani|oni|ni)|\\d[\\d .]* (?:euroa )?(?:\\p{L}*rahastoissa|osakkeissa)|(?:havisin|havinnyt) (?:\\p{L}+ ){0,3}?(?:krypto|porssi|osak)\\p{L}*|krypto(?:issani|varani|omistukseni)|(?:lainasin|lainannut) (?:\\p{L}+ ){0,3}?(?:euroa|rahaa|tonni\\p{L}*)|tilil(?:la|lani) on (?:rahaa|enaa|vain)|irtisanomiskorvaukse(?:ni|n)",
  ),
]);

const words = (key) => String(key).replace(/[-_/.]+/g, " ");
const asText = ({ key, value }) => `${words(key)}: ${value}`;

/** Why this needs the user's yes: `health`, `money`, `account` or `feelings`; null when it is an ordinary preference. */
export function sensitiveReason({ category, key, value }) {
  const text = asText({ key, value });
  const either = (check) => check(text) || check(value);
  if (either(namesHealth) || either(hintsAtHealth)) return "health";
  if (either(namesAccount)) return "account";
  if (either(namesFinance) || either(hintsAtMoney)) return "money";
  if (either(noteStatesFeeling)) return "feelings";
  return category === "health" && !TRAINING.test(comparableText(text)) ? "health" : null;
}

/**
 * Why this is never stored, whoever agrees to it, or null. A playbook's fields
 * were judged one by one before they were joined into one line.
 */
export function neverStoredReason({ key, value, playbook }) {
  const text = asText({ key, value });
  if (namesCredential(text)) {
    return "Passwords, codes and keys are never stored in memory: it is a plain file that Hilla reads and shows. A password manager is the place for them.";
  }
  if (!playbook && (noteJudgesPerson(text) || noteJudgesPerson(value))) {
    return "A judgement of the user is not a memory. Offer to save what to do instead, as a routine: for example a pressure-shot routine rather than \"always chokes under pressure\".";
  }
  return null;
}

// Keys that many subjects share say nothing about whether two entries are about the same thing.
export const COMMON_KEYS = new Set(
  "morning mornings evening evenings night weekend weekday daily weekly time times day days goal goals target note notes info plan plans routine routines habit habits preference preferences general other misc reminder reminders morgon morgnar kvall kvallar helg helger vardag mal anteckning anteckningar rutin rutiner vana vanor tid dag dagar ovrigt aamu aamut ilta illat viikonloppu arki tavoite tavoitteet muistiinpano rutiini tapa tavat aika paiva paivat muut".split(" "),
);
const normalized = (value) => comparableText(String(value)).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whether two keys are the same key, however their words are joined or capitalised. */
export const isSameKey = (left, right) => normalized(words(left)) === normalized(words(right));

/**
 * Whether a write is about this other entry: the same key in another category,
 * or a text that carries the entry's own along, as a merge of several does.
 */
export function isAbout(entry, { key, value }) {
  const name = normalized(words(key));
  if (isSameKey(entry.key, key) && !name.split(" ").every((word) => COMMON_KEYS.has(word))) return true;
  const known = normalized(entry.value);
  const isPhrase = known.length >= 10 && (known.match(/\p{L}{3,}/gu) ?? []).length >= 2;
  return isPhrase && ` ${normalized(value)} `.includes(` ${known} `);
}
