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
const SHELLFISH = "skaldjur|räk|kräft|krabb|hummer|mussl|äyriäi|rapu|ravu|simpuk";
const GLUTEN = "pasta|spag|makaron|lasagn|nudl|nuudel|couscous|kuskus|bulgur|vete|vehn|bröd|leip|leipä|korppu|råg|ruis|ohra|dinkel|spelt|tortilla|soja$|sojasås|soijakast";
const FOOD_KINDS = [
  ["chicken|kyckling|kana|broileri", CHICKEN],
  ["turkey|kalkon|kalkkuna", TURKEY],
  ["poultry|fågel|fjäderfä|siipikarja", POULTRY],
  ["(?:(?:ground|minced) )?beef|nöt(?:kött)?|oxkött|naudanliha|nau[td]a", BEEF],
  ["pork|fläsk(?:kött)?|gris(?:kött)?|sianliha|possu|porsas", PORK],
  ["(?:ground|minced) meat|köttfärs", MINCED_MEAT],
  ["red meat|rött kött|punai\\p{L}+ liha", RED_MEAT],
  ["meat|kött|liha", `${POULTRY}|${RED_MEAT}|kött|liha|(?<!vego|soja|quorn|växt|ärt)färs`],
  ["salmon|lax|lohi", SALMON],
  ["fish|fisk|kala", FISH],
  ["seafood", `${FISH}|${SHELLFISH}`],
  ["shellfish|skaldjur|äyriäi\\p{L}+", SHELLFISH],
  // Something in a food, which no dish is called: whoever asks for pasta after "no gluten" may not have thought of it.
  ["gluten|gluteeni|wheat|vete|vehnä", GLUTEN, "ingredient"],
].map(([says, means, only]) => ({ says: new RegExp(`^(?:${says})$`, "u"), means: new RegExp(`^(?:${means})|(?:${means})$`, "u"), only }));

/** A meal or an ingredient as the user could name it (isFood). */
export const namesOfMeal = (meal) => ({ of: "meal", names: mealNames(meal), staple: false });
export const namesOfIngredient = (ingredient) => ({ of: "ingredient", names: ingredientNames(ingredient), staple: ingredient.staple === true });

/**
 * Whether the food the user names is this meal or ingredient, however they put
 * it: by its name (termMatches), an inflected form ("kanaa", "laxen",
 * "onions") or its kind ("fish", "köttfärs"). A staple needs its own name, or
 * its kind: "peppers" are not the black pepper in every dish.
 */
export function isFood(term, { of, names, staple }) {
  const wanted = String(term ?? "").toLowerCase().trim().replace(DISH_WORD, "");
  if (termMatches(wanted, names)) return true;
  const forms = [wanted, ...plainForms(wanted)];
  if (!staple && forms.some((form) => termMatches(form, names))) return true;
  const kinds = FOOD_KINDS.filter(({ says, only }) => (!only || only === of) && forms.some((form) => says.test(form)));
  return kinds.length > 0 && names.some((name) => name.split(/[^\p{L}\p{N}]+/u).some((word) => kinds.some(({ means }) => means.test(word))));
}
