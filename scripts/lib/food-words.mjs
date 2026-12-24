/**
 * The words people use for food, for matching what the user rules out ("no
 * salmon", "ei kanaa", "inget kött") with the dishes and their ingredients.
 */
import { ingredientNames, mealNames, termMatches } from "./recipes.mjs";

// The endings a food has in the user's sentence, and what its plain form ends in instead.
const VOWEL = "aeiouyåäö";
const PLAIN_ENDINGS = [
  // Swedish: laxen, riset, lökar, tomaterna, bönorna. Swedish and Finnish: pastan, kanan, perunat.
  [`(?<=[^${VOWEL}])(?:en|et|ar|er|or|arna|erna|orna)`, ""],
  ["(?<=r)na", ""],
  [`(?<=[${VOWEL}])[nt]`, ""],
  // English: onions, tomatoes, berries. (Not "majs".)
  ["(?<=\\p{L}{3}[^s])s", ""],
  ["es", ""],
  ["ies", "y"],
  // Finnish: kanaa, papuja; kalalle, kanasta; kaloja, perunoita, pähkinöitä; sipuleita, sipuleista, tomaatteja; munia, leipiä; lohta;
  // lohen, lohesta; lohifilettä, herneitä; pinaatista, tomaatit (one t, where the plain form has two).
  [`(?<=[${VOWEL}])j?[aä]`, ""],
  [`(?<=[${VOWEL}])(?:ll[aäe]|lt[aä]|ss[aä]|st[aä])`, ""],
  ["o(?:ja|ita)", "a"],
  ["ö(?:jä|itä)", "ä"],
  ["e(?:j[aä]|i(?:t[aä]|st[aä]|ll[aäe]))", "i"],
  ["ia", "a"],
  ["iä", "ä"],
  ["ht[aä]", "hi"],
  [`(?<=[^${VOWEL}])e(?:[nt]|ll[aäe]|lt[aä]|ss[aä]|st[aä])`, "i"],
  ["(?<=e)(?:tt|it)[aä]", ""],
  ["(?<=\\p{L}{4})te?i(?:[nt]|ll[aäe]|lt[aä]|ss[aä]|st[aä])", "tti"],
].map(([ending, plain]) => [new RegExp(`(?:${ending})$`, "u"), plain]);

// "Inga kötträtter", "ei kalaruokia", "no fish dishes": the food, not the word for a dish.
const DISH_WORD = /(?<=\p{L}{3})[\s-]*(?:rätt(?:en|er|erna)?|ruo(?:ka|kaa|an|at|kia|ista|asta)|dish(?:es)?)$/u;

const plainForms = (term) => PLAIN_ENDINGS.filter(([ending]) => ending.test(term)).map(([ending, plain]) => term.replace(ending, plain)).filter((form) => form.length >= 3);

// What people call a kind of food, and the ingredients they mean, by how a word in a Swedish or Finnish recipe starts or ends.
// A food with several names has a line too: "kana" is also "broileri".
const CHICKEN = "kyckling|höns|kana(?!nmun)|broileri";
const TURKEY = "kalkon|kalkkuna";
const POULTRY = `${CHICKEN}|${TURKEY}|anka|ankka|fågel|siipikarja`;
const MINCED_MEAT = "^(?:kött|nöt|bland|fläsk|lamm|vilt|älg)färs|^jauheliha$";
const BEEF = `^(?:nöt(?:kött|färs)|köttfärs|blandfärs|jauheliha$)|högrev|entrec|oxfil|oxkött|biff|kalv|nauda|nauta|härän|vasika`;
const PORK = "fläsk|gris(?!sin)|bacon|skinka|kassler|blandfärs|sian|sika|possu|porsa|pekoni|kinkku";
const RED_MEAT = `${BEEF}|${PORK}|${MINCED_MEAT}|lamm|vilt|älg|renskav|korv|lamma|lampa|karits|hirve|poron|makkara`;
const SALMON = "lax|lohi|lohe";
const FISH = `${SALMON}|fisk|torsk|sej|kolja|sill|strömming|makrill|röding|öring|gös|abborr|rödspätt|ansjovis|sardin|kala(?!mata)|turska|seiti|silli|silak|siika|kuha|ahven|muik|anjovis`;
const SHELLFISH = "skaldjur|räk|kräft|krabb|hummer|mussl|ostron|scampi|bläckfisk|äyriäi|rapu|ravu|katkara|simpuk|osteri|mustekala";
const GLUTEN =
  "(?<!curry|chili|miso|tomat|räk|sesam|vitlöks)pasta|spag|makaron|lasagn|penne|fusilli|tagliatelle|gnocchi|nudl|nuudel|couscous|kuskus|bulgur|(?<!bo)vete|vehn|bröd|leip|korppu|panko|krutong|krutonk|råg|ruis|korngryn|ohra|dinkel|spelt|seitan|mannagryn|mannaryyn|havregryn|kaurahiutale|" +
  "tortilla|naan|baguette|patonki|croissant|kex|keksi|(?:pizza|smör|filo|paj)deg|taikina|soja$|sojasås|soijakast|(?<!ris|majs|mandel|potatis|kikärts|bovete|kokos|tapioka)mjöl|(?<!riisi|maissi|manteli|peruna|tattari|kookos|kikherne|tapioka)jauho";
const LEGUMES = "bön|haricot|lins|(?<!hj)ärt|papu|pavut|linss|herne|falafel|hummus|tofu|edamame";
const SOY = "soja|soija|tofu|tempeh|edamame|miso|tamari|teriyaki|hoisin";
const DAIRY =
  "(?<!kokos|havre|soja|mandel|ris)mjölk|(?<!kokos|havre|soja)grädde|gräddfil|gräddost|(?<!jordnöts|nöt|mandel|kakao|cashew)smör|ost(?!ron)|(?<!soja|havre|kokos)yogh?urt|kvarg|kesella|keso|crème|creme|mascarpone|ricotta|parmesan|mozzarella|halloumi|feta|cheddar|laktos|vassle|glass|" +
  "(?<!kookos|kaura|soija|manteli|riisi)mai(?:to|don)|(?<!kookos|kaura|soija)kerma|(?<!\\p{L})voi(?:ta|n)?(?!\\p{L})|juusto(?!kumi)|jogurt|rahka|piimä|viili|laktoosi|jäätelö";
const EGGS = "ägg(?!plant)|muna(?!koiso)|muni|keltuais|valkuais|majonn|majonee|aioli|marengs|marenki";
const NUTS = "(?<!jord)nötter|nötmix|nötkräm|hasselnöt|valnöt|cashew|mandel(?!potatis)|mandlar|pistag|pistaas|pekan|paranöt|macadamia|nougat|marsipan|marsipaani|(?<!maa|muskotti)pähkin|mantel";
const CITRUS = "citron(?!gräs|meliss|timjan)|citrus|lime|apelsin|grapefrukt|mandarin|clementin|klementin|yuzu|sitruuna(?!ruoho|meliss)|appelsi|greip|klementiini";
const ALCOHOL = "vin(?!\\p{L})|viiniä?(?!\\p{L})|(?<!\\p{L})öl(?!\\p{L})|olut|cider(?!vin)|siideri(?!viini)|konjak|cognac|whisky|sherry(?!vin)|madeira|marsala|rommi|vodka|brandy|likör|liköör|mirin|sake";
// "Glutenfri pasta" has no gluten, but "laktosfri grädde" is still made of milk.
const NOT_FROM_MILK = "(?:mjölk|mejeri)fri|maidot|vega|växtbas|kasvipoh";
// What a name for them ends in, in the plural or a case: blåmusslor, vehnäjauhoja, katkarapuja, kikherneitä.
const ENDING = "(?:a|e|i|n|t|ä|en|er|et|ar|or|orna|erna|arna|aa|ää|ta|tä|ja|jä|jen|ia|iä|ita|itä|eita|eitä|ejä|eja|oita|öitä)?";
// The first word is the name `avoid` uses for a kind (food-limits.mjs).
const FOOD_KINDS = [
  ["chicken|kyckling|kana|broileri", CHICKEN],
  ["turkey|kalkon|kalkkuna", TURKEY],
  ["poultry|fågel|fjäderfä|siipikarja", POULTRY],
  ["beef|(?:ground|minced) beef|nöt(?:kött)?|oxkött|naudanliha|nau[td]a", BEEF],
  ["pork|fläsk(?:kött)?|gris(?:kött)?|sianliha|possu|porsas", PORK],
  ["minced meat|ground meat|köttfärs", MINCED_MEAT],
  ["red meat|rött kött|punai\\p{L}+ liha", RED_MEAT],
  ["meat|kött|liha", `${POULTRY}|${RED_MEAT}|kött|liha|(?<!vego|soja|quorn|växt|ärt)färs`],
  ["salmon|lax|lohi", SALMON],
  ["fish|fisk|kala", FISH],
  ["seafood", `${FISH}|${SHELLFISH}`],
  ["shellfish|skaldjur|äyriäi\\p{L}+", SHELLFISH],
  // Something in a food, which no dish is called: whoever asks for pasta after "no gluten" may not have thought of it.
  ["gluten|gluteeni|wheat|vete|vehnä", GLUTEN, "ingredient", "glutenfri|gluteenit"],
  ["lactose|laktos|laktoosi", DAIRY, "ingredient", `laktosfri|laktoosit|${NOT_FROM_MILK}`],
  ["dairy|dairy products|mejeri(?:produkter)?|mjölkprodukter|maitotuott(?:eet|eita)", DAIRY, "ingredient", NOT_FROM_MILK],
  ["eggs|egg|ägg|(?:kanan)?muna", EGGS, "ingredient"],
  ["nuts|nut|tree nuts?|nötter|pähkin[äö]", NUTS, "ingredient"],
  ["peanuts|peanut|jordnöt(?:ter)?|maapähkin[äö]", "jordnöt|maapähkin|peanut|satay", "ingredient"],
  ["soy|soya|soja|soija", SOY, "ingredient"],
  ["sesame|sesam|seesami", "sesam|seesam|tahin|hummus", "ingredient"],
  ["legumes|legume|pulses|baljväxter|palkokasv(?:it|eja|i)", LEGUMES, "ingredient"],
  ["celery|selleri", "selleri|buljong|fond(?!ue)|liemi|liemikuutio|lientä", "ingredient"],
  ["mustard|senap|sinap(?:pi|in)", "senap|sinap|dijon", "ingredient"],
  ["citrus|citrus fruits?|citrusfrukt(?:er)?|sitrushedelm\\p{L}+|sitrukset", CITRUS, "ingredient"],
  ["alcohol|alkohol|alkoholi", ALCOHOL, "ingredient"],
].map(([says, means, only, free]) => ({
  name: says.split("|")[0],
  names: says.split("|").filter((name) => /^\p{L}+$/u.test(name)),
  says: new RegExp(`^(?:${says})$`, "u"),
  means: new RegExp(`^(?:${means})|(?:${means})${ENDING}$`, "u"),
  only,
  isWithout: free ? new RegExp(`(?<!\\p{L})(?:${free})`, "u") : null,
}));

/** The kinds of food that have a name of their own here: "fish", "gluten". */
export const FOOD_KIND_NAMES = Object.freeze(FOOD_KINDS.map(({ name }) => name));

/** A meal or an ingredient as the user could name it (isFood). */
export const namesOfMeal = (meal) => ({ of: "meal", names: mealNames(meal), staple: false });
export const namesOfIngredient = (ingredient) => ({ of: "ingredient", names: ingredientNames(ingredient), staple: ingredient.staple === true });

/**
 * Whether the food the user names is this meal or ingredient, however they put
 * it: by its name (termMatches), an inflected form ("kanaa", "laxen",
 * "onions") or its kind ("fish", "köttfärs"). A staple needs its own name, or
 * its kind: "peppers" are not the black pepper in every dish.
 */
export function isFood(term, { of, names: all, staple }) {
  const wanted = String(term ?? "").toLowerCase().trim().replace(DISH_WORD, "");
  const forms = [wanted, ...plainForms(wanted)];
  const kinds = FOOD_KINDS.filter(({ says }) => forms.some((form) => says.test(form)));
  const names = all.filter((name) => !kinds.some(({ isWithout }) => isWithout?.test(name)));
  if (termMatches(wanted, names)) return true;
  if (!staple && forms.some((form) => termMatches(form, names))) return true;
  return kinds.some(({ means, only }) => (!only || only === of) && names.some((name) => wordsIn(name).some((word) => means.test(word))));
}

const wordsIn = (text) => text.split(/[^\p{L}\p{N}]+/u);

const kindsNamed = (text) => {
  const forms = wordsIn(text.toLowerCase()).flatMap((word) => [word, ...plainForms(word)]);
  return FOOD_KINDS.filter(({ says }) => forms.some((form) => says.test(form)));
};

/** Whether a text names one of the kinds of food: "no fish", "inget fläsk", "ei kanaa". */
export const namesFoodKind = (text) => kindsNamed(text).length > 0;

/** The kinds that a food belongs to, by its names in recipes: "räka" is "shellfish" and "seafood", "salmon" also "fish". */
export function kindsOfFood(names) {
  const all = [...names, ...kindsNamed(names.join(" ")).flatMap((kind) => kind.names)].map((name) => name.toLowerCase());
  return FOOD_KINDS.filter(({ says, means }) => all.some((name) => says.test(name) || means.test(name))).map(({ name }) => name);
}

/** The kinds of food a text names, with the wider ones they belong to. */
export const foodKindsIn = (text) => kindsOfFood(kindsNamed(text).map(({ name }) => name));
