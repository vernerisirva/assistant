/**
 * Which saved memories may be about what a new one is about.
 *
 * What has the same name is the same memory (memory-names.mjs). But the user
 * changes their mind in new words: "likes salmon" one autumn, "no more fish"
 * the next. So before a new memory is saved, the assistant is shown the ones
 * that share something with it, and says which of them no longer hold: a word,
 * a thing that goes by another name in English, Swedish or Finnish, or a food.
 * One shown for nothing costs the assistant a second look, and the user nothing.
 */
import { kindsAvoided } from "./food-limits.mjs";
import { FOOD_KIND_NAMES, foodKindsIn, kindsOfFood } from "./food-words.mjs";
import { COMMON_KEYS } from "./memory-guard.mjs";
import { comparableText } from "./text-safety.mjs";

// How something is meant, not what it is about.
const COMMON = new Set([
  ...COMMON_KEYS,
  ..."the and for with without but not nor any all that this these those than then from into his her him them they their our you your are was were has have had does did done doesn isn aren wasn don didn won can cannot could will would should may might must like likes liked dislike dislikes love loves hate hates prefer prefers preferred want wants need needs use uses used using get gets keep keeps please more most less least much many few some every each always never usually often sometimes only just also too very really about around over under after before during until while when where which who what why how because since still yet already again anymore longer now here there other another both either neither one two three four five six seven eight nine ten first last next new old good bad best better great fine yes let make makes made take takes user thing things something anything nothing everything".split(" "),
  ..."och eller men inte ingen inget inga utan med for till fran som att det den detta dessa denna han hon hans hennes deras vara vad vem vilken vilka nar hur dar har hade haft blir blev bli ska skulle kan kunde vill ville maste behover gillar gillade ogillar alskar hatar foredrar garna helst alltid aldrig ofta oftast ibland bara endast ocksa aven mycket mer mest mindre minst nagon nagot nagra varje alla allt andra annan annat under over efter fore innan medan tills sedan sen igen langre nu just tack anvander anvanda ett tva tre fyra fem sex sju atta nio tio nytt nya bra battre bast tar gor gora".split(" "),
  ..."tai mutta eivat ole olen oli olla ovat kun kuin jos etta joka jotka mika mita miten missa milloin koska niin nyt sitten viela enaa vain myos aina koskaan usein yleensa joskus hyvin paljon enemman vahemman eniten vahiten kaikki jokainen joku jotain mitaan muu muuta toinen ennen jalkeen aikana asti saakka kanssa ilman pitaa pidan tykkaa tykkaan inhoaa rakastaa vihaa haluaa haluan haluaisi mieluummin mieluiten kiitos kayttaa kaytan yksi kaksi kolme nelja viisi kuusi seitseman kahdeksan yhdeksan kymmenen uusi vanha hyva parempi paras voi saa tekee".split(" "),
]);
const CALENDAR = /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:man|tis|ons|tors|fre|lor|son)dag|maanantai|tiistai|keskiviikko|torstai|perjantai|lauantai|sunnuntai|january|february|march$|april|june|july|august|september|october|november|december|januari|februari|mars$|juni|juli|augusti|oktober|\p{L}{4,6}kuu|weeks?$|veck|viik|months?$|manad|kuukau|years?$|vuo[sd]|hours?$|timm|tunti|minut|clock|klock|kello)/u;

// What goes by several names, by how a word for it starts.
const TOPICS = Object.entries({
  breakfast: "breakfast|frukost|aamiai|aamupal",
  lunch: "lunch|lounas|lounaa",
  dinner: "dinner|supper|middag|paivalli|illalli",
  snack: "snack|mellanmal|valipal",
  coffee: "coffee|kaffe|kahvi|caffeine|koffein|kofeiini",
  training: "gym|workout|exercis|train|tran(?:a|ar|ing|ings\\p{L}*)$|treen|kuntosali|sali(?:n|a|lla|lle|lta|ssa|sta|paiv\\p{L}*)?$|strength|styrk|lifting",
  running: "runn?(?:s|ing)?$|jogg?|lop(?:a|er|ning|pass|runda)|spring(?:a|er)$|juoks|juost|lenk",
  sleep: "sleep|asleep|bed(?:time)?$|somn|sov(?:a|er|it)$|lagg(?:er|a)?dags?|sang(?:en|dags)?$|nuk[ku]|uni(?:n|en)?$|unta$",
  waking: "wak(?:e|es|ing)$|wakeup|alarm|vakn|vackn|hera(?:a|t)",
  meetings: "meeting|mote(?:n|t|na)?$|palaver|kokou|tapaami",
  calls: "call(?:s|ing)?$|phone|samtal|ring(?:er|a)$|telefon|puhel|soitt?",
  messages: "messag|repl(?:y|ies)|answer|notif|meddeland|svar|aviser|notis|viest|vasta(?:u|a)|ilmoitu",
  language: "languag|sprak|kiel|english|engelsk|englan|swedish|svensk|ruots|finnish|finsk|suom",
  office: "office|kontor|toimist|remote|distans|etat|hemifran",
}).map(([topic, starts]) => [`#${topic}`, new RegExp(`^(?:${starts})`, "u")]);

// Foods in English by their kind; recipes, and so the planner's own list, name them in Swedish and Finnish.
const ENGLISH_FOODS = Object.entries({
  shellfish: "shrimp|prawn|crab|mussel|lobster|oyster",
  fish: "tuna|cod$|herring|trout|sushi",
  pork: "bacon|ham$|sausage",
  beef: "steak|burger",
  "red meat": "lamb|venison",
  dairy: "milk|cheese|butter|cream|yogh?urt",
  gluten: "bread|pasta|pizza|noodle|pancake|toast",
  nuts: "almond|cashew|walnut|hazelnut|pistachio",
  legumes: "beans?$|lentil|chickpea|peas$",
  alcohol: "wines?$|beers?$|cocktail|whisk[ey]",
}).map(([kind, starts]) => [kind, new RegExp(`^(?:${starts})`, "u")]);

/** Whether a word in plain letters says what a text is about: it isn't a common one, a day or a time. */
export const saysWhat = (plain) => plain.length >= 3 && !COMMON.has(plain) && !CALENDAR.test(plain);

/** What a word is about, in plain letters: itself, the topic it stands for, or null when it is a common one. */
function subjectOf(word) {
  const plain = comparableText(word);
  if (!saysWhat(plain)) return null;
  return TOPICS.find(([, called]) => called.test(plain))?.[0] ?? plain;
}

const wordsIn = (text) => text.normalize("NFC").toLowerCase().match(/\p{L}+/gu) ?? [];
const subjectsOf = (words) => new Set(words.map(subjectOf).filter(Boolean));

/** The kinds that foods in a text belong to. Read loosely: only against what another memory rules out. */
function kindsEaten(words) {
  const foods = words.filter((word) => subjectOf(word) && !subjectOf(word).startsWith("#"));
  return new Set(foods.flatMap((word) => [...kindsOfFood([word]), ...ENGLISH_FOODS.filter(([, called]) => called.test(word)).flatMap(([kind]) => kindsOfFood([kind]))]));
}

/** Whether two words are one in another form: "meeting" and "meetings", "jazz" and "jazzmusik". A short one may only get a letter or two. */
function isAlike(left, right) {
  if (left === right) return true;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (short.length === 3) return long.startsWith(short) && long.length <= 5;
  let shared = 0;
  while (shared < short.length && short[shared] === long[shared]) shared += 1;
  return !short.startsWith("#") && shared >= Math.max(4, short.length - 3);
}

/** What a memory can be compared by: the subjects of its key and of all of it, and the foods it names, rules out or is about. */
function traitsOf({ category, key, value, avoid }) {
  const name = String(key).replace(/[-_/.]+/g, " ");
  const words = wordsIn(`${name} ${value}`);
  const avoided = new Set(kindsAvoided(avoid));
  return { category, name: subjectsOf(wordsIn(name)), all: subjectsOf(words), foods: new Set([...foodKindsIn(words.join(" ")), ...avoided]), avoided, eaten: kindsEaten(words) };
}

/**
 * How much two memories have in common; 0 when nothing says that they are about the same thing. In one category any
 * subject counts, in two of them only one that stands in a key.
 */
export function kinship(left, right) {
  const [one, other] = [traitsOf(left), traitsOf(right)];
  const shared = (from, to) => [...from].filter((subject) => [...to].some((candidate) => isAlike(subject, candidate))).length;
  const subjects = one.category === other.category ? shared(one.all, other.all) : Math.max(shared(one.name, other.all), shared(other.name, one.all));
  const foods = [...FOOD_KIND_NAMES].filter((kind) => (one.foods.has(kind) && other.foods.has(kind)) || (one.eaten.has(kind) && other.avoided.has(kind)) || (one.avoided.has(kind) && other.eaten.has(kind)));
  return subjects + foods.length;
}
