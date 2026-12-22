/**
 * What a golf message says, in English, Swedish and Finnish.
 *
 * The agent maps the user's message to a golf change; these checks make sure
 * that what the change adds is in the user's words: a weekday that was never
 * mentioned can't become a playing day, and "not every day" isn't seven golf
 * days. They are loose about language and strict about substance. What the
 * words clearly say is never asked about again, however it is put.
 */
import { TIMES, isFinnish, isUnsure, reader, word } from "./plan-words.mjs";
import { addDays, weekDates, weekdayIndex } from "./weekly-plan-dates.mjs";

// Day names and abbreviations take only a short ending, so "sun" never
// matches "sunny". A Swedish day name also starts a compound through the
// genitive s: "onsdagskvällen", "lördagsmorgon". A Finnish day name takes its
// case endings ("keskiviikkona", "keskiviikosta", "lauantain"). The two-letter
// Finnish abbreviations count in a Finnish message, a list ("ti/to") or a range
// ("ma–pe"), because "to" and "la" are ordinary words elsewhere.
const DAY_WORDS = Object.freeze([
  { words: ["monday", "mon", "mån"], swedish: ["måndag", "mandag", "månda"], finnish: "maanantai" },
  { words: ["tuesday", "tue", "tues", "tis"], swedish: ["tisdag", "tisda"], finnish: "tiistai" },
  { words: ["wednesday", "wed", "weds", "ons"], swedish: ["onsdag", "onsda"], finnish: "keskiviik" },
  { words: ["thursday", "thu", "thur", "thurs", "tors", "tor"], swedish: ["torsdag", "torsda"], finnish: "torstai" },
  { words: ["friday", "fri", "fre"], swedish: ["fredag", "freda"], finnish: "perjantai" },
  { words: ["saturday", "sat", "lör"], swedish: ["lördag", "lordag", "lörda"], finnish: "lauantai" },
  { words: ["sunday", "sun", "sön"], swedish: ["söndag", "sondag", "sönda"], finnish: "sunnuntai" },
]);
const MONTH_WORDS = Object.freeze([
  ["jan", "january", "januari", "tammikuu", "tammikuuta", "tammikuun"],
  ["feb", "february", "februari", "helmikuu", "helmikuuta", "helmikuun"],
  ["mar", "march", "mars", "maaliskuu", "maaliskuuta", "maaliskuun"],
  ["apr", "april", "huhtikuu", "huhtikuuta", "huhtikuun"],
  ["may", "maj", "toukokuu", "toukokuuta", "toukokuun"],
  ["jun", "june", "juni", "kesäkuu", "kesäkuuta", "kesäkuun"],
  ["jul", "july", "juli", "heinäkuu", "heinäkuuta", "heinäkuun"],
  ["aug", "august", "augusti", "elokuu", "elokuuta", "elokuun"],
  ["sep", "sept", "september", "syyskuu", "syyskuuta", "syyskuun"],
  ["oct", "october", "okt", "oktober", "lokakuu", "lokakuuta", "lokakuun"],
  ["nov", "november", "marraskuu", "marraskuuta", "marraskuun"],
  ["dec", "december", "joulukuu", "joulukuuta", "joulukuun"],
]);
// Numbers as pattern bodies, with the case endings Finnish gives them ("neljänä päivänä") and "once", "twice", "a couple".
const NUMBER_WORDS = Object.freeze({
  1: "one|(?<!(?:every|each) )single|once|en (?:enda )?(?:gång|(?:golf)?dag)|yksi|yks|yhden|yhtä|yhtenä|kerran",
  2: "two|twice|couple|två|ett par|kaksi|kaks|kahden|kahta|kahtena|kahdesti|pari|paria|parina",
  3: "three|tre|kolme|kolmen|kolmea|kolmena|kolmesti",
  4: "four|fyra|neljän?|neljää|neljänä|neljästi",
  5: "five|fem|viisi|viis|viiden|viittä|viitenä|viidesti",
  6: "six|sex|kuusi|kuus|kuuden|kuutta|kuutena|kuudesti",
  7: "seven|sju|seitsemän|seittemän|seitsemää|seitsemänä|seitsemästi",
  10: "ten|tio|kymmenen",
  15: "fifteen|femton|viisitoista",
  20: "twenty|tjugo|kaksikymmentä",
  30: "thirty|trettio|kolmekymmentä",
  40: "forty|fyrtio|neljäkymmentä",
  45: "forty[- ]five|fyrtiofem|neljäkymmentäviisi",
  60: "sixty|sextio|kuusikymmentä",
  90: "ninety|nittio|yhdeksänkymmentä",
});
const HOLE_WORDS = Object.freeze({
  9: "nine|nio|nian?|niohål\\p{L}*|(?:9|nio)[- ]?håls\\p{L}*|half (?:a )?round|(?:a )?half round|halv(?:a)? rund\\p{L}*|yh(?:d)?eksän(?:reikäi\\p{L}*)?|ysi|ysin|puoli(?:kas|kkaan)? kierro\\p{L}*",
  18: "eighteen|(?:full|whole|complete|entire|proper) (?:18|rounds?)|arton|adertonhål\\p{L}*|artonhål\\p{L}*|(?:hel|hela|full|fulla) rund\\p{L}*|kah(?:d)?eksantoista(?:reikäi\\p{L}*)?|kasitoista|(?:täysi|täys|täyden|täyttä|täydet|täyspitkä\\p{L}*|kokonai\\p{L}*|koko) kierro\\p{L}*",
});
const HOUR = "(?:h|hrs?|hours?|t|tim(?:me|mar|mars)?|tunti\\p{L}*|tunt\\p{L}*|tunn\\p{L}*)(?!\\p{L})";
const MINUTE = "(?:m|min\\p{L}*)(?!\\p{L})";
// How long: the longest way of saying it first, so that "half an hour" isn't also "an hour". Each reads its match in minutes.
const LENGTHS = Object.freeze([
  [`(\\d{1,2})\\s*${HOUR}\\s*(?:(?:and|och|ja)\\s+)?(\\d{1,2})\\s*${MINUTE}|(\\d{1,2})h(\\d{2})(?!\\d)`, (hours, minutes, h, m) => Number(hours ?? h) * 60 + Number(minutes ?? m)],
  [`(\\d{1,2})[.,](\\d{1,2})\\s*${HOUR}`, (whole, part) => Math.round(Number(`${whole}.${part}`) * 60)],
  [`(?:an|one|en|yksi|yhden)?\\s*${HOUR}\\s+(?:and|och|ja)\\s+(\\d{1,2})\\s*${MINUTE}`, (minutes) => 60 + Number(minutes)],
  ["(?:an |one |1 )?hour and a half|(?:one|1) and a half hours?|(?:en|1) och en halv timme|halvannan timme|puolitoista tun\\p{L}*|puolentoista tunnin|tunti ja puoli", () => 90],
  ["(?:two|2) and a half hours|två och en halv timme|kaksi ja puoli tuntia", () => 150],
  ["three[- ]quarters? (?:of an )?hour|three quarters|tre ?kvart|kolme varttia|kolmen vartin", () => 45],
  ["half (?:an )?hour|halv ?timm\\p{L}*|puoli(?:sen)? ?tun\\p{L}*|puolen tunnin|puol ?tuntia", () => 30],
  ["(?:a )?quarter (?:of an )?hour|(?:en )?kvart|vartti\\p{L}*|vartin", () => 15],
  [`(\\d{1,2})\\s*${HOUR}`, (hours) => Number(hours) * 60],
  ...[1, 2, 3, 4].map((hours) => [`(?:${NUMBER_WORDS[hours]}${hours === 1 ? "|an|en" : ""})\\s+${HOUR}`, () => hours * 60]),
  ["tunti|tunnin|timme", () => 60],
]);

export const BALANCE = word("(?<!(?:my|min) )balance\\p{L}*|balanced|(?:leave|leaving) (?:\\p{L}+ ){0,3}(?:up )?to you|(?:lämnar|överlåter) (?:\\p{L}+ ){0,3}(?:åt|till) dig|jät\\p{L}+ (?:\\p{L}+ ){0,3}(?:sinulle|sulle)|choose|you (?:can |could |may |should )?(?:choose|pick|decide)|pick for me|up to you|your call|whatever|(?:doesn|don)['’]?t (?:matter|mind|care)|spelar ingen roll|no specific|no particular|nothing specific|nothing in particular|anything|(?:a (?:bit|little) of|some of) everything|decide for me|mixed|a mix|välj\\p{L}*|du (?:får |kan )?(?:själv )?(?:väljer?|välja|bestämmer|bestämma)|bestäm du|lite av (?:varje|allt)|blandat|valfritt|valitse\\p{L}*|sinä (?:valitset|päätät)|päätä (?:sinä|itse|puolestani)|saat (?:itse |ite |sinä |sä )?(?:valita|päättää)|vähän kaikkea|kaikkea (?:vähän|mahdollista)|(?<!(?:mun|minun|oma) )tasapain(?!oni)\\p{L}*|tasapuoli\\p{L}*|tasaisesti|monipuoli\\p{L}*|sekalai\\p{L}*|ei mitään erityis\\p{L}*|ei erityis\\p{L}*|mitä tahansa|ihan sama");
export const SAME = word("same(?! time)|samma(?! tid)|(?<!same time )(?:like|as) last week|as before|(?<!samma tid )som förra veckan|unchanged|oförändrat|sama\\p{L}*(?! aika\\p{L}*)|(?<!sama\\p{L}* aika\\p{L}* )(?:kuin|kuten) viime viikolla|ennallaan");
// "A normal work week" is about work.
export const NORMAL = word(
  "(?:normal|usual|regular|typical|standard)(?! (?:work|office|job|school)\\p{L}*)|as always|som alltid|vanlig\\p{L}*(?! (?:arbets|jobb|skol)\\p{L}*)|(?:niin ?)?ku(?:in|n|ten)? (?:aina|yleensä|ennen|tavallisesti)\\p{L}*|perus(?=(?: \\p{L}+)? ?(?:golf|viik))\\p{L}*|(?:normi|normaal|tavalli|tavanomai)\\p{L}*(?! (?:työ|duuni|koulu)\\p{L}*)(?<!(?:työ|duuni|koulu)\\p{L}*)",
);

const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WEEK = Object.freeze([0, 1, 2, 3, 4, 5, 6]);
const WEEKEND = "weekends?|helg(?:en|er|erna)?|viikonlop\\p{L}*";
const SHORT_DAYS = Object.freeze(["ma", "ti", "ke", "to", "pe", "la", "su"]);
const SHORT_DAY = `(?:${SHORT_DAYS.join("|")})(?!\\p{L})`;
const MONTHS = MONTH_WORDS.flat().join("|");

// Any day by name, or the weekend; a list or a range of them; and one open at an end: "until Friday", "from Wednesday on".
const DAY = `(?:${DAY_WORDS.map((day) => `(?:${day.words.join("|")})s?|(?:${day.swedish.join("|")})(?:s\\p{L}*|en|ens|ar|arna)?|${day.finnish}\\p{L}*`).join("|")}|${WEEKEND})(?!\\p{L})`;
const ON = "(?:(?:for|on|the|next|this|at|på|den|nästa|ensi)\\s+)*";
const TO = "(?:(?:right|all the way|straight) )?(?:(?:through|thru|up) )?(?:to|until|till)|through|thru|(?:(?:ända|fram|hela vägen) )?till(?: och med)?|tom|asti";
const DAYS = `${DAY}(?:\\s*(?:[,&/+–-]|and|or|${TO}|och|eller|ja|tai|sekä|(?<=st[aä]\\s+)(?:aina(?!\\p{L}))?)\\s*${ON}${DAY})*`;
const UNTIL = "until|till(?=\\s+(?:next\\s+)?\\p{L}+day)|up to|through|thru|till och med|t\\.?o\\.?m\\.?|fram till";
const FROM = "from|starting|från(?: och med)?|fr\\.?o\\.?m\\.?";
const DAY_MARK = [
  `(?:(?:${UNTIL}|${FROM})\\s+${ON})?${DAYS}(?:\\s+(?:asti|saakka|alkaen|lähtien|eteenpäin|onwards?|forward|(?:och )?framåt|on(?!\\s+\\p{L})))?`,
  `${SHORT_DAY}(?:\\s*(?:[,&/+–-]|ja|tai|sekä)\\s*${SHORT_DAY})*`,
  `(?:the )?\\d{1,2}(?:st|nd|rd|th|:e)|\\d{1,2}[./]\\d{1,2}\\.?|\\d{1,2}\\.? (?:${MONTHS})|(?:${MONTHS}) \\d{1,2}`,
  "today|tonight|tomorrow|i ?dag|i ?kväll|i ?morgon|tänään|huomenna",
].join("|");

// What a golf message is about, besides days. The order matters: a "golf-free day" is a rest day and "golf practice" is
// practice, before either is golf; and strength training isn't golf practice.
const THINGS = Object.freeze({
  day: DAY_MARK,
  golfFree:
    "golf[- ]?free(?![- ]?days?)|free (?:from|of) golf|golf ban|banned from golf\\p{L}*|golffri(?:a|tt)?(?! dag)|golfledig\\p{L}*|golfförbud\\p{L}*|fri(?:tt)? från golf\\p{L}*|golfvapaa\\p{L}*(?! päiv)|golfkiel\\p{L}*|vapaa(?!päiv)\\p{L}* golff?ista",
  rest: "(?:golf )?rest[- ]?days?|days? of rest|(?<!the )rest(?:ing)?(?! of)|recovery(?: days?)?|(?:golf[- ]?)?free[- ]?days?|days? off|off[- ]?days?|off(?= (?:from )?work(?!\\p{L}))|breaks? days?|days? without (?:any )?golf|dag(?:ar)? utan golf|ledig\\p{L}*(?= från (?:jobb|arbet))|vila|pausdag\\p{L}*|vilodag\\p{L}*|vildag\\p{L}*|återhämtning\\p{L}*|(?:ledig|golffri|fri)\\p{L}* dag\\p{L}*|lepo\\p{L}*|levätä|lepäi\\p{L}*|huili\\p{L}*|palautu\\p{L}*|(?:vapaa|väli|tauko)päiv\\p{L}*|(?:golfvapaa|golfiton|golfitt)\\p{L}* päiv\\p{L}*|päiv\\p{L}* ilman golf\\p{L}*",
  // The user has to name a competition or a lesson: an "important round" is an ordinary round, a coach's advice is not a
  // booked lesson, and a Finnish "tunti" is only an hour, unless something says what kind.
  competition:
    "competition\\p{L}*|comps?|tournament\\p{L}*|\\p{L}*tävling\\p{L}*|(?:serie|lag|klubb)?match\\p{L}*|qualif\\p{L}*|championship\\p{L}*|\\p{L}*mästerskap\\p{L}*|club champs|cup|medal|stableford|scramble|\\p{L}*kilpailu\\p{L}*|kilpaile\\p{L}*|\\p{L}*kis[ao]\\p{L}*|turnau\\p{L}*|\\p{L}*mestaruu\\p{L}*|karsin\\p{L}*|reikäpel\\p{L}*",
  lesson:
    "(?:golf[- ]?)?lesson\\p{L}*|(?:golf|privat|grupp|tränar)?lektion\\p{L}*|coaching session|session with (?:my|the) (?:coach|pro|instructor|trainer|tränare)|tränarpass|(?:pass|träning) med (?:min |en )?(?:pron?|tränaren?|coachen)|(?:golf|oppi|yksityis|ryhmä|valmennus|opetus|pro)-?tun(?:ti\\p{L}*|n[ie]\\p{L}*)|(?:pron|valmentajan) tun\\p{L}*|tun(?:ti|nin|nilla|nille) (?:pro|valmentaja)(?:n|lla|lle)|valmennu\\p{L}*|valmentaja(?:n|ni)? kanssa",
  other: `(?<!(?<!\\p{L})(?:after|before|between|efter|före|innan|ennen) (?:the |my )?)(?:${[
    "strength\\p{L}*(?: training)?|gym\\p{L}*|weights|workouts?|working|(?<=(?<!\\p{L})(?:i|we|have|has|at|to|for|from|off|my|got|with|of|the|much|more|some) )work|stretch\\p{L}*|yoga|cook\\p{L}*|meals?|runs?|running|swim\\p{L}*|cycl\\p{L}*|school|driv\\p{L}*|commut\\p{L}*|meetings?",
    "styrk\\p{L}*|rörlighet\\p{L}*|jobb\\p{L}*|laga\\p{L}*|spring(?:a|er)|löp\\p{L}*|skola\\p{L}*|möte\\p{L}*|bilresa\\p{L}*|pendl\\p{L}*",
    "(?:kunto)?sali\\p{L}*|voima\\p{L}*|punt\\p{L}*|venyt\\p{L}*|jooga\\p{L}*|töi\\p{L}*|työ\\p{L}*|kokka\\p{L}*|ruoan?laito\\p{L}*|juoks\\p{L}*|lenk\\p{L}*|koulu\\p{L}*|aja(?:n|a|mme)|ajomatka\\p{L}*|kokou\\p{L}*|palaveri\\p{L}*",
  ].join("|")})(?!\\p{L})(?! (?:jälkeen|välissä))`,
  // How long a round is, which a no may be about: "no time for 18 on Friday, 9 is fine".
  holes: `(?:\\d+|nine|eighteen|nio|arton|yhdeksän|kahdeksantoista)?[- ]?(?:holes?|hål\\p{L}*|reikä(?:ä|n)?|reiän|reikiä|reikäi\\p{L}*)|${HOLE_WORDS[9]}|${HOLE_WORDS[18]}|(?:9|18)(?![.:]?\\d)`,
  round: "(?:golf ?)?rounds?|(?:golf)?rund\\p{L}*|rond\\p{L}*|(?:golf)?kierro\\p{L}*|tee times?|games?",
  practice: "(?:simulator|sim|indoor|mini)[- ]?golf|(?:golf[- ]?)?(?:practi[cs]\\p{L}*|train(?:ing)?|drills?)|(?:the )?range|putt\\p{L}*|chip\\p{L}*|wedg\\p{L}*|(?:golf)?trän\\p{L}*|rangen?|\\p{L}*harjoit\\p{L}*|(?:golf)?treen\\p{L}*|reen\\p{L}*",
  play: "play(?:s|ing|ed)?|spela\\p{L}*|spel|pelaa\\p{L}*|pela(?:ta|n)\\p{L}*|pelai\\p{L}*|pelejä|peliä|peli",
  golf: "golf\\p{L}*|clubs|klubb(?:a|an|or|orna)|mailoihin|mailaan",
});
const GOLF_KINDS = Object.freeze(["golf", "play", "practice", "round", "competition", "holes", "lesson"]);
const ACTIVITIES = new Set([...GOLF_KINDS, "other", "rest", "golfFree"]);
const ONLY_SHORT = new RegExp(`^${SHORT_DAY}$`, "iu");
const readMarks = reader(THINGS, ["golf", "play", "practice", "round", "competition"], (mark, message) => !ONLY_SHORT.test(mark.text) || isFinnish(message));

const SHORT_LIST = new RegExp(`(?<!\\p{L})${SHORT_DAY}\\s*(?:[,&/+–-]|ja|sekä)\\s*${SHORT_DAY}`, "iu");
const DAY_NAMES = DAY_WORDS.map((day) => new RegExp(`^(?:(?:${day.words.join("|")})s?|(?:${day.swedish.join("|")})(?:s\\p{L}*|en|ens|ar|arna)?|${day.finnish}\\p{L}*)$`, "iu"));

/** The weekday (0 = Monday) one word names, or -1; a two-letter Finnish abbreviation only with `short`. */
function dayOfWord(text, { short = false } = {}) {
  const index = DAY_NAMES.findIndex((pattern) => pattern.test(text));
  return index >= 0 || !short ? index : SHORT_DAYS.indexOf(text.toLowerCase());
}

const RANGE = new RegExp(`^\\s*(?:[-–—]|${TO})\\s*$`, "iu");
const MOVING = word("mov\\p{L}*|shift\\p{L}*|swap\\p{L}*|switch\\p{L}*|reschedul\\p{L}*|flytt\\p{L}*|byt(?:a|er)?|siir\\p{L}*|vaih\\p{L}*");

/** The weekdays one mark names, and whether it covers them without naming each: "Mon–Fri", "until Friday". */
function daysOfMark(mark, clause) {
  if (mark.kind !== "day") return { days: mark.kind === "weekdays" ? WEEK.slice(0, 5) : [...WEEK], covers: true };
  const short = new RegExp(`^${SHORT_DAY}`, "iu").test(mark.text);
  const names = [...mark.text.matchAll(/\p{L}+/gu)].map((match) => ({ index: dayOfWord(match[0], { short }), text: match[0], at: match.index })).filter((name) => name.index >= 0);
  const named = names.map((name) => name.index).concat(word(WEEKEND).test(mark.text) ? [5, 6] : []);
  if (named.length === 0) return { days: [], covers: false };
  const covered = [];
  // "Move it from Monday to Thursday" names two days; "golf from Monday to Thursday" four.
  if (!MOVING.test(clause.text)) {
    names.slice(1).forEach((to, position) => {
      const from = names[position];
      const between = mark.text.slice(from.at + from.text.length, to.at);
      if (!RANGE.test(between) && !(/^\s+(?:aina\s+)?$/iu.test(between) && /st[aä]$/iu.test(from.text))) return;
      for (let step = 0, index = from.index; step < 7; step += 1, index = (index + 1) % 7) {
        covered.push(index);
        if (index === to.index) break;
      }
    });
    if (covered.length === 0 && new RegExp(`^(?:${UNTIL})\\s|\\s(?:asti|saakka)$`, "iu").test(mark.text)) covered.push(...WEEK.filter((index) => index <= Math.max(...named)));
    // "Every day from Wednesday" runs to Sunday; "the round from Saturday" doesn't.
    const open = /^(?:från och med|fr\.?o\.?m)|\s(?:alkaen|lähtien|eteenpäin|onwards?|forward|framåt|on)$/iu.test(mark.text);
    if (covered.length === 0 && (open || (new RegExp(`^(?:${FROM})\\s`, "iu").test(mark.text) && clause.marks.some((other) => other.kind === "everyDay")))) covered.push(...WEEK.filter((index) => index >= Math.min(...named)));
  }
  return { days: [...new Set([...named, ...covered])], covers: covered.length > 0 };
}

// "Once during the week" and "two weekdays" don't say which.
const SOME = word("once|twice|some|a few|en gång|några|kerran|kahdesti|muutam\\p{L}+|jonain|jonakin|(?:\\d|two|three|a couple of|två|tre|ett par|kaksi|kolme|pari) (?:times|gånger|kertaa)");
const SOME_OF = /(?:\d|two|three|four|couple of|två|tre|fyra|ett par|kaksi|kahtena|kolme|kolmena|neljä|neljänä|pari|parina)\s*$/iu;
const namesNoDay = (clause, mark) => (mark.kind === "weekdays" || mark.kind === "week") && (SOME.test(clause.text) || SOME_OF.test(clause.text.slice(0, mark.index)));

const PART_AFTER = /^[\s-]*(?:på )?(?:morning|forenoon|afternoon|evening|night|before|after|until|förmiddag|eftermiddag|kväll|morgon|aamu|ilta|päivällä)/iu;
const PART_WITHIN = /(?:morgon|kväll|middag|natt|aamu|ilta)\p{L}*$/iu;
/**
 * Whether a mark names only a part of its day: "Friday morning",
 * "fredagskväll", "perjantai-iltana". "Not until Wednesday" leaves Wednesday
 * open; "away until Wednesday" is every day up to it.
 */
const isPartOfDay = (clause, mark) =>
  PART_AFTER.test(clause.text.slice(mark.end)) || PART_WITHIN.test(mark.text) || (/^until/iu.test(mark.text) && !["away", "busy"].includes(mark.by));

// "Last Saturday" and "i lördags" aren't days of the week that is planned.
const PAST_DAY = word(`(?:last|past|förra|senaste|viime) ${DAY}|i \\p{L}+dags`, "giu");
const withoutPast = (text) => String(text).replace(PAST_DAY, (day) => " ".repeat(day.length));

/** A message as clauses: "every day but Sunday" is an exception, and a list of days stays together. */
function sentencesOf(text) {
  return readMarks(
    withoutPast(text)
      .replace(/['’]s (?=off(?!\p{L}))/giu, " is ")
      .replace(BUT_DAY, "except")
      .replace(SPACED_RANGE, "–")
      .replace(LONG_LIST, (list) => list.replaceAll(",", " &")),
  );
}
const BUT_DAY = new RegExp(
  `(?<=(?<!\\p{L})(?:${TIMES.everyDay}|${TIMES.week}|${TIMES.weekdays}) (?:next week |this week |nästa vecka |ensi viikolla )?)but(?= ${ON}${DAYS}\\s*(?:$|[.,;:!?)]|(?:next|this|of|and|when)(?!\\p{L})))`,
  "giu",
);
const SPACED_RANGE = new RegExp(`(?<=${DAY})\\s+[–—-]\\s+(?=${DAY})`, "giu");
const LONG_LIST = new RegExp(`${DAY}(?:\\s*,\\s*${ON}${DAY})+,?\\s+(?:and|or|och|eller|ja|tai|sekä)\\s+${ON}${DAY}`, "giu");

const JOINED = /^\s*(?:[,&+/]|and|or|och|eller|ja|sekä|tai|plus)\s*$/iu;
/** Whether a time in a clause is for golf: the activity nearest to it, with the ones joined to that, or none at all. */
function isForGolf({ text, marks }, time) {
  const isActivity = (mark) => ACTIVITIES.has(mark.kind) && !mark.no;
  const at = marks.indexOf(time);
  const before = marks.slice(0, at).filter(isActivity);
  const after = marks.slice(at + 1).filter(isActivity);
  const joined = (first, second) => JOINED.test(text.slice(first.end, second.index));
  const group = [];
  // "On Monday golf, on Tuesday gym" names the day first.
  const dayFirst = !isActivity(marks.find((mark) => isActivity(mark) || isTime(mark)));
  if (before.length > 0 && !(dayFirst && after.length > 0)) {
    group.push(before.pop());
    while (before.length > 0 && joined(before.at(-1), group[0])) group.unshift(before.pop());
  } else if (after.length > 0) {
    group.push(after.shift());
    // "Monday to Friday gym and golf on Saturday": the golf has its own day.
    const next = (mark) => marks[marks.indexOf(mark) + 1];
    while (after.length > 0 && joined(group.at(-1), after[0]) && next(after[0])?.kind !== "day") group.push(after.shift());
  }
  return group.length === 0 || group.some((mark) => GOLF_KINDS.includes(mark.kind));
}

const isDay = (mark) => mark.kind === "day";
const isTime = (mark) => isDay(mark) || mark.kind in TIMES;
const isRest = (mark) => mark.kind === "rest" || mark.kind === "golfFree";
const isCertain = (clause) => !clause.unsure && !clause.vague;
/** Whether a clause is about some days of the week, not all of it: "Friday", but not "Monday to Sunday". */
function namesDays(clause) {
  const times = clause.marks.filter((mark) => isDay(mark) || mark.kind === "weekdays");
  return times.length > 0 && new Set(times.flatMap((mark) => daysOfMark(mark, clause).days)).size < WEEK.length;
}
/** Whether marks are about other things than golf, and don't turn them down: "I work every day, no days off". */
const isAboutOthers = (marks) => marks.some((mark) => mark.kind === "other" && !mark.no) && !marks.some((mark) => GOLF_KINDS.includes(mark.kind) || mark.kind === "golfFree");

/**
 * Whether what a clause says holds for the whole week: "no golf next week",
 * but not "no golf on Friday" or "Friday, no golf". The days of something else
 * don't limit it: "no rounds, only range on Monday".
 */
function isAllWeek(clause, sentence) {
  if (!isCertain(clause) || namesDays(clause)) return false;
  if (/week|veck|viik/iu.test(clause.text)) return true;
  const at = sentence.indexOf(clause);
  return ![sentence[at - 1], sentence[at + 1]].some((next) => next && namesDays(next) && !next.marks.some((mark) => ACTIVITIES.has(mark.kind)));
}
/** Whether a refused thing is refused altogether: "not every day" and "not all week" leave some, "no golf all week" doesn't. */
const isAltogether = (clause, mark) => !clause.marks.some((time) => time.no && (time.kind === "everyDay" || (time.kind === "week" && !mark.direct)));

// Golf or practice as a whole, not one part of it: "putting only on Monday" leaves the other golf where it is.
const isGolfAtAll = (mark) => mark.kind === "golf" || (mark.kind === "practice" && /^(?:golf|practi|train|trän|harjoit|treen|reen)/iu.test(mark.text));
// "I can only practise on Monday" limits the days; "only practice on Monday" says what Monday is for.
const CAN_ONLY = word("(?:i|we|can|could|jag|vi|kan|hinner|voin|ehdin|pääsen|pystyn) (?:only|bara|endast|vain)");

// "I'm away on Friday, but I play there", "skip Friday, but keep the golf".
const THAT_DAY = word("there|then|that day|still|keep\\p{L}*|stays?|remains?|där|då|den dagen|ändå|behåll\\p{L}*|(?:står|ligger|är) kvar|siellä|silloin|sinä päivänä|silti|pysyy|säily\\p{L}*|pidä\\p{L}*|pidetään");
/** Whether golf stays on a day that a clause takes off as a whole: as its exception, or in what the sentence goes on to say about that day. */
function isGolfKept(clause, sentence) {
  const isGolf = (mark) => GOLF_KINDS.includes(mark.kind) && !mark.no;
  const isExcepted = ({ marks }) => marks.some((mark) => mark.exception && isGolf(mark));
  const later = sentence.slice(sentence.indexOf(clause) + 1).filter((next) => isCertain(next) && !next.marks.some(isTime));
  return isExcepted(clause) || later.some((next) => isExcepted(next) || (THAT_DAY.test(next.text) && next.marks.some(isGolf)));
}

/**
 * What a golf message says about the week, from the user's words alone:
 *
 * - `noGolf`, `noRounds` and `noRest`: they want none of it in the whole week.
 * - `asked`: the weekdays they ask for golf on, by name or by covering them
 *   ("every day except Sunday"); `covers` when that says how many golf days
 *   there are, which "I play on Saturday" doesn't.
 * - `limitedTo`: the only weekdays they want golf on: "golf only on weekdays".
 * - `out`: the weekdays that can't have golf.
 * - `isRefused(day, kinds)`: golf of these kinds is turned down on a day, and
 *   the day isn't asked for by its name as well.
 * - `isAway(day)`: they aren't there that day, so the whole day is off. Not
 *   when golf is what they rule out, or what is away ("my clubs are away").
 * - `isOtherRest(day)`: a rest day from something else, like the gym.
 * - `hasCompetition` and `hasLesson`: one is named.
 */
export function readGolf(text) {
  const sentences = sentencesOf(text);
  const clauses = sentences.flat();
  const allWeek = sentences.flatMap((sentence) => sentence.filter((clause) => isAllWeek(clause, sentence)));
  // "Onsdagstävlingen" names a day and a competition in one word.
  const names = (kind, inDay) => clauses.some((clause) => clause.marks.some((mark) => !mark.no && (mark.kind === kind || (isDay(mark) && inDay.test(mark.text)))));
  const refuses = (...kinds) => allWeek.some((clause) => clause.marks.some((mark) => mark.no && kinds.includes(mark.kind) && isAltogether(clause, mark)));
  const golfFree = allWeek.some((clause) => clause.marks.some((mark) => mark.kind === "golfFree" && !mark.no));
  const onlyPractice = clauses.some(
    (clause) =>
      isCertain(clause) &&
      !namesDays(clause) &&
      clause.marks.some((mark) => mark.kind === "practice" && mark.only && !mark.no) &&
      !clause.marks.some((mark) => (mark.kind === "play" || mark.kind === "round") && !mark.no),
  );

  const asked = new Set();
  const named = new Set();
  const limitedTo = new Set();
  const out = new Set();
  const refusals = [];
  let covers = false;
  for (const clause of clauses) {
    const times = clause.marks.filter(isTime);
    // "Rest day on Sunday", "the weekend is golf-free".
    if (clause.marks.some((mark) => isRest(mark) && !mark.no) && times.every(isDay)) {
      for (const mark of times) if (!isForGolf(clause, mark)) daysOfMark(mark, clause).days.forEach((day) => out.add(day));
    }
    const isOnlyThen = clause.marks.some((mark) => !mark.no && isGolfAtAll(mark) && (times.some((time) => time.only) || (mark.only && CAN_ONLY.test(clause.text))));
    // "Every day until Friday", "daily Monday to Friday".
    const limits = times.filter((mark) => isDay(mark) && !mark.no && isForGolf(clause, mark)).map((mark) => daysOfMark(mark, clause)).filter((limit) => limit.covers);
    for (const mark of times) {
      const { days, covers: isCover } = daysOfMark(mark, clause);
      if (mark.no) {
        // "Not every day" takes out no day in particular, and "not on Friday morning" leaves the afternoon.
        if (mark.kind === "everyDay" || mark.kind === "week" || isPartOfDay(clause, mark)) continue;
        if (["day", "away", "busy"].includes(mark.by) && isCertain(clause) && isGolfKept(clause, sentences.find((sentence) => sentence.includes(clause)))) {
          for (const day of days) [asked, named].forEach((set) => set.add(day));
          continue;
        }
        // "I play every day but Sunday" is about golf of any kind, unlike "I'm not playing on Sunday".
        const isAway = mark.by === "away" && !clause.marks.some((other) => GOLF_KINDS.includes(other.kind));
        if (isCertain(clause)) days.forEach((day) => refusals.push({ day, by: mark.excepted && mark.by === "play" ? "golf" : mark.by, isAway }));
        if (["golf", "play", "practice", "day", "weekdays", "away", "busy", "except"].includes(mark.by)) days.forEach((day) => out.add(day));
      } else if (isCertain(clause) && !mark.almost && !namesNoDay(clause, mark) && isForGolf(clause, mark)) {
        const wanted = isDay(mark) || limits.length === 0 ? days : days.filter((day) => limits.some((limit) => limit.days.includes(day)));
        wanted.forEach((day) => asked.add(day));
        if (!isCover) wanted.forEach((day) => named.add(day));
        if (isOnlyThen) wanted.forEach((day) => limitedTo.add(day));
        if (isCover || isOnlyThen || clause.marks.some((other) => other.kind === "golf" && other.only)) covers = true;
      }
    }
  }
  return {
    noGolf: golfFree || (refuses("golf") && !onlyPractice),
    noRounds: golfFree || onlyPractice || refuses("golf", "play", "round"),
    noRest: !isAboutOthers(clauses.flatMap((clause) => clause.marks)) && clauses.some((clause) => isCertain(clause) && !namesDays(clause) && clause.marks.some((mark) => mark.kind === "rest" && mark.no)),
    asked: new Set([...asked].filter((day) => !out.has(day))),
    covers,
    limitedTo,
    out,
    isRefused: (day, kinds) => !named.has(day) && refusals.some((refusal) => refusal.day === day && kinds.includes(refusal.by)),
    isAway: (day) => refusals.some((refusal) => refusal.day === day && refusal.isAway) && !clauses.some((clause) => clause.marks.some((mark) => mark.no && GOLF_KINDS.includes(mark.kind))),
    isOtherRest: (day) => clauses.some(({ marks, ...clause }) => isAboutOthers(marks) && marks.some(isRest) && marks.some((mark) => isDay(mark) && daysOfMark(mark, { marks, ...clause }).days.includes(day))),
    hasCompetition: names("competition", /tävling|match|mästerskap|kilpailu|kis[ao]|turnau/iu),
    hasLesson: names("lesson", /lektion|tun(?:ti|n[ie])/iu),
  };
}

/** The weekdays a text covers without naming each: a range, weekdays, or every day, whatever it says about them. */
function coveredDays(text) {
  return new Set(
    sentencesOf(text)
      .flat()
      .flatMap((clause) => clause.marks.filter((mark) => isTime(mark) && !namesNoDay(clause, mark)).map((mark) => daysOfMark(mark, clause)))
      .filter((named) => named.covers)
      .flatMap((named) => named.days),
  );
}

/** Weekdays named by their two-letter Finnish abbreviation: "ke ja la", "su 18". */
function shortDays(text) {
  if (!isFinnish(text) && !SHORT_LIST.test(text)) return new Set();
  return new Set([...text.matchAll(word(SHORT_DAY, "giu"))].map(([name]) => SHORT_DAYS.indexOf(name.toLowerCase())));
}

export function dayMentioned(date, sources, { today = null } = {}) {
  const index = weekdayIndex(date);
  const dayOfMonth = Number(date.slice(8, 10));
  const month = Number(date.slice(5, 7));
  const months = MONTH_WORDS[month - 1].join("|");
  const patterns = [
    word(`(?:${DAY_WORDS[index].words.join("|")})(?:s|en|ens|ar|arna)?`),
    word(`(?:${DAY_WORDS[index].swedish.join("|")})(?:s\\p{L}*|en|ens|ar|arna)?`),
    word(`${DAY_WORDS[index].finnish}\\p{L}*`),
    new RegExp(escapeRegExp(date)),
    new RegExp(`(?<!\\d)${dayOfMonth}(?:st|nd|rd|th|:e)(?![\\p{L}\\p{N}])`, "iu"),
    new RegExp(`(?<![\\d.])${dayOfMonth}\\s*[./]\\s*${month}(?![\\d])`, "u"),
    new RegExp(`(?<![\\d.])${dayOfMonth}\\.?\\s+(?:${months})(?![\\p{L}])`, "iu"),
    new RegExp(`(?<![\\p{L}])(?:${months})\\.?\\s+${dayOfMonth}(?!\\d)`, "iu"),
  ];
  if (index >= 5) patterns.push(word(WEEKEND));
  if (today && date === today) patterns.push(word("today|tonight|idag|i dag|ikväll|i kväll|tänään|tänä iltana"));
  if (today && date === addDays(today, 1)) patterns.push(word("tomorrow|imorgon|i morgon|imorrn|huomenna"));
  return sources.map(withoutPast).some((source) => patterns.some((pattern) => pattern.test(source)) || shortDays(source).has(index) || coveredDays(source).has(index));
}

/** Days named in a clause that also hedges ("Maybe 9 holes on Friday, 18 on Saturday" hedges only Friday). */
export function hedgedDates(weekStart, text, { today = null } = {}) {
  const hedged = new Set();
  for (const clause of String(text ?? "").split(/[.!?;\n]+|,|\s(?:but|men|mutta)\s/iu)) {
    if (!isUnsure(clause)) continue;
    for (const date of weekDates(weekStart)) {
      if (dayMentioned(date, [clause], { today })) hedged.add(date);
    }
  }
  return hedged;
}

// A club, a time or a date is no number of anything ("7 iron", "klo 18", "the 18th"), nor is one the user turns down ("18, not 9").
const numbers = (value, words) =>
  new RegExp(
    `(?<!(?<!\\p{L})(?:no|not|inte|ej|ei|inga|ingen|klo|kl|klockan|kello|at)\\.?\\s)(?:(?<![\\p{L}\\d.,:/])${value}(?!\\d|[.:/]\\d|(?:st|nd|rd|th|:e)(?!\\p{L})|\\.? (?:${MONTHS})(?!\\p{L})|[- ]?(?:iron|wood|hybrid|järn|trä|rauta|puu|am|pm)(?!\\p{L}))${words[value] ? `|(?<![\\p{L}\\p{N}])(?:${words[value]})(?![\\p{L}\\p{N}])` : ""})`,
    "giu",
  );
const numberMentioned = (value, sources, words) => sources.some((source) => numbers(value, words).test(source));
export const holesMentioned = (holes, sources) => numberMentioned(holes, sources, HOLE_WORDS);

const OTHER_UNIT = /^[- ]?(?:min\p{L}*|h|hrs?|hours?|t|tim\p{L}*|tun(?:ti|n|t)\p{L}*|holes?|hål\p{L}*|reik\p{L}*|reiä\p{L}*|rounds?|rund\p{L}*|rond\p{L}*|kierro\p{L}*|weeks?|veck\p{L}*|viik\p{L}*|k?m|%)(?!\p{L})/iu;
const OF_DAYS = /(?<!\p{L})(?:(?:golf)?days?|times|x|(?:golf)?dagar|gånger|(?:golf)?päiv\p{L}*|kertaa|min\p{L}*|h|hours?|tim\p{L}*|tun(?:ti|n|t)\p{L}*)(?!\p{L})/iu;
/** Whether the number or length at this place in a clause is golf's: "3 gym sessions" counts the gym, and in "golf 3 days, gym 2" the 3 is golf's. */
function isOfGolf(clause, start, end) {
  const activities = clause.marks.filter((mark) => ACTIVITIES.has(mark.kind));
  const next = activities.find((mark) => mark.index >= end);
  const previous = activities.findLast((mark) => mark.index < start);
  const about = next && !OF_DAYS.test(clause.text.slice(start, next.index)) ? next : previous ?? next;
  return !about || GOLF_KINDS.includes(about.kind);
}

/**
 * Whether a number of golf days is said: "four days", "golf twice", but not
 * "3 gym sessions", "2 hours" or "every 7 days"; with `certain`, not "maybe
 * seven" either.
 */
export function countMentioned(count, sources, { certain = false } = {}) {
  return sources.some((source) =>
    sentencesOf(source)
      .flat()
      .filter((clause) => !certain || isCertain(clause))
      .some((clause) =>
        [...clause.text.matchAll(numbers(count, NUMBER_WORDS))].some((match) => {
          const end = match.index + match[0].length;
          return !OTHER_UNIT.test(clause.text.slice(end)) && !/(?:every|each|varje|joka)\s*$/iu.test(clause.text.slice(0, match.index)) && isOfGolf(clause, match.index, end);
        }),
      ),
  );
}

const NOT_MINUTES = /^\s*(?:balls?|boll\p{L}*|pallo\p{L}*|putt\p{L}*|shots?|slag|lyön\p{L}*|holes?|hål|reik\p{L}*|m|met(?:er|re)s?|metri\p{L}*|y(?:ar)?ds?|kr|€|%)(?!\p{L})/iu;
/** Whether a length of time for golf is said, in any way: "1,5 tuntia", "en halvtimme". A bare number counts as minutes. */
export function minutesMentioned(minutes, sources) {
  return sources.some((source) =>
    sentencesOf(source)
      .flat()
      .some((clause) => {
        const found = [];
        let rest = clause.text;
        for (const [pattern, read] of LENGTHS) {
          rest = rest.replace(new RegExp(`(?<![\\p{L}\\d.,])(?:${pattern})(?!\\p{L})`, "giu"), (match, ...groups) => {
            found.push({ minutes: read(...groups.slice(0, -2)), start: groups.at(-2), end: groups.at(-2) + match.length });
            return " ".repeat(match.length);
          });
        }
        for (const match of rest.matchAll(numbers(minutes, NUMBER_WORDS))) {
          const end = match.index + match[0].length;
          if (!NOT_MINUTES.test(rest.slice(end))) found.push({ minutes, start: match.index, end });
        }
        return found.some((length) => length.minutes === minutes && isOfGolf(clause, length.start, length.end));
      }),
  );
}

const STOPWORDS = new Set(
  (
    "a an the and or but for with from into in on at to of by as is are was were be been am i me my mine you your we our it its this that " +
    "these those next last week weeks day days some more less much very really just also want wants would like get getting bit lot lots " +
    "inside under within over around about between " +
    "focus focusing work working practice practise practicing practising improve improving better main second primary secondary " +
    "thing things area areas game games shot shots play playing golf m meter meters metre metres yard yards yds " +
    "och att på med för vill jobba träna träning fokus mer min mitt mina nästa vecka veckan spel spelet slag golfen " +
    "ja tai että haluan haluaisin keskity keskityn keskittyä keskitytään harjoitella harjoittelen harjoittelu harjoitus harjoituksia " +
    "treenata treeni enemmän vähemmän ensi viikko viikolla viikon viikkoa pelata pelaan golfia golffia lyönti lyönnit parantaa"
  ).split(" "),
);

/** Meaningful words, cut to four letters so "putting" and "putts", or "wedge" and "wedges", match. */
function stemsOf(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token && !STOPWORDS.has(token) && (/^\d+$/.test(token) || token.length >= 3))
    .map((token) => (/^\d+$/.test(token) ? token : token.slice(0, 4)));
}

export function sharesWords(value, sources) {
  const wanted = stemsOf(value);
  if (wanted.length === 0) return false;
  const available = new Set(sources.flatMap(stemsOf));
  return wanted.some((stem) => available.has(stem));
}
