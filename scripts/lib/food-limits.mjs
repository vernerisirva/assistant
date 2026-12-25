/**
 * What the user asked to have left out of their food.
 *
 * A memory names the foods in `avoid`: a kind the planner knows ("gluten",
 * "nuts"), or one food by its names in recipes, in English, Swedish and
 * Finnish. The assistant fills it in when it saves the memory, because it
 * understands "shrimp and I don't get along" and knows what a nightshade is,
 * and the user's yes to a sensitive memory covers it. "other" stands for what
 * no list of ingredients shows, such as how spicy a dish is.
 *
 * Only the weekly planner uses it, and for this alone it goes through
 * sensitive memories too. What it gets to know is which dishes don't fit, and
 * whether something can't be checked: never what such a memory says, or which
 * food it names. So no plan, message or log can give that away.
 */
import { FOOD_KIND_NAMES, isFood, kindsOfFood, namesFoodKind, namesOfIngredient, namesOfMeal } from "./food-words.mjs";
import { word } from "./plan-words.mjs";
import { t } from "./wording.mjs";

const OTHER = "other";
const NONE = "none";
const LANGUAGES = Object.freeze(["en", "sv", "fi"]);
const MAX_FOODS = 20;
const MAX_NAMES = 8;
const MAX_NAME_LENGTH = 40;

/** How the assistant fills in `avoid`. */
export const AVOID_HELP = [
  `"avoid" is the list of what no dish in a meal plan may contain. A kind of food goes by its name (${FOOD_KIND_NAMES.join(", ")}; "nuts" are tree nuts, so add "peanuts" if they mean both).`,
  'Any other food goes by its names in recipes, such as {"en":["shrimp"],"sv":["räka","räkor"],"fi":["katkarapu","katkarapuja"]}, and any other kind food by food.',
  'Add "other" for what you can\'t name, or no list of ingredients shows. Use "none" when nothing has to be left out.',
].join(" ");

/**
 * The foods a writer named, checked and in a fixed order.
 * @returns undefined when they said nothing about it
 * @throws for a kind the planner doesn't know, and for a food without its names in every language
 */
export function readAvoid(avoid) {
  if (avoid === undefined) return undefined;
  if (avoid === null || avoid === NONE) return [];
  const foods = [avoid].flat().map((food) => {
    if (typeof food !== "string") return readNames(food);
    const kind = food.trim().toLowerCase();
    if (kind === OTHER || FOOD_KIND_NAMES.includes(kind)) return kind;
    throw new Error(`"${food}" is not a kind of food the planner knows. ${AVOID_HELP}`);
  });
  if (foods.length > MAX_FOODS) throw new Error(`avoid has room for ${MAX_FOODS} foods. ${AVOID_HELP}`);
  const byText = new Map(foods.map((food) => [JSON.stringify(food), food]));
  return [...byText.keys()].sort().map((text) => byText.get(text));
}

function readNames(food) {
  const isName = (name) => typeof name === "string" && /\p{L}{2}/u.test(name) && name.length <= MAX_NAME_LENGTH;
  const isComplete =
    Object.keys(food ?? {}).toSorted().join() === LANGUAGES.toSorted().join() &&
    LANGUAGES.every((language) => [food[language]].flat().length <= MAX_NAMES && [food[language]].flat().length > 0 && [food[language]].flat().every(isName));
  if (!isComplete) throw new Error(`A food in avoid needs its names in English, Swedish and Finnish. ${AVOID_HELP}`);
  return Object.fromEntries(LANGUAGES.map((language) => [language, [...new Set([food[language]].flat().map((name) => name.trim().toLowerCase()))]]));
}

const namesOf = (food) => (typeof food === "string" ? [food] : LANGUAGES.flatMap((language) => food[language]));
const namedIn = (avoid) => (avoid ?? []).filter((food) => food !== OTHER);

/** The foods in `avoid` for the user to read: "gluten, shrimp", or "" when it names none. */
export const describeAvoid = (avoid) => namedIn(avoid).map((food) => namesOf(food)[0]).join(", ");

/** The kinds that the foods in `avoid` are, or belong to. */
export const kindsAvoided = (avoid) => (Array.isArray(avoid) ? avoid : []).filter((food) => food !== OTHER && food).flatMap((food) => kindsOfFood(namesOf(food).flat().filter(Boolean)));

/** The foods in the first lists that nothing in the second ones rules out any more, for the user to read, or "". */
export function describeFreed(before, after) {
  const still = new Set(after.flat().map((food) => JSON.stringify(food)));
  const isStill = (food) => still.has(JSON.stringify(food)) || kindsAvoided([food]).some((kind) => still.has(JSON.stringify(kind)));
  return describeAvoid([...new Map(before.flat().map((food) => [JSON.stringify(food), food])).values()].filter((food) => !isStill(food)));
}

/** Whether `avoid` has something no recipe can be checked for. */
export const hasOther = (avoid) => (avoid ?? []).includes(OTHER);

// An allergy or a way of eating, which rules foods out wherever it is saved.
const DIET = word(
  "\\p{L}*allerg\\p{L}*|ana(?:ph|f)yla\\p{L}*|\\p{L}*intoleran\\p{L}*|överkänslig\\p{L}*|yliherk\\p{L}*|c(?:o)?eliac\\p{L}*|celiaki\\p{L}*|kelia\\p{L}*|gluten\\p{L}*|gluteeni\\p{L}*|la[ck]tos\\p{L}*|laktoos\\p{L}*|ibs|fodmap|" +
    "vegetari\\p{L}*|vegan\\p{L}*|vegaani\\p{L}*|pes[ck]etari\\p{L}*|kasvissyö\\p{L}*|halal|kosher|keto(?:genic|gen)?|diets?|dieten?|\\p{L}*kost(?:en)?|\\p{L}*ruokavalio\\p{L}*",
);
// Other words for food and eating, next to the names of its kinds: enough to ask the assistant, which is who can tell what it means.
const FOOD = word(
  "eats?|eating|ate|eaten|foods?|meals?|dish(?:es)?|breakfast|lunch(?:es)?|dinners?|snacks?|cook(?:s|ing)?|recipes?|drinks?|drinking|heartburn|carbs?|sugar|salt|spic\\p{L}*|bread|flour|oats?|pasta|rice|noodles?|milk|cheese|butter|cream|yogh?urt|" +
    "potato(?:es)?|tomato(?:es)?|onions?|garlic|peppers?|paprika|chill?i|mushrooms?|spinach|broccoli|cabbage|carrots?|cucumbers?|aubergines?|eggplants?|nightshades?|beans?|lentils?|chickpeas?|peas|almonds?|avocados?|lemons?|limes?|oranges?|apples?|bananas?|berries|coconut|cumin|cilantro|coriander|" +
    "oil|olives?|wine|beer|coffee|caffeine|chocolate|sweets|candy|shrimps?|prawns?|crab|mussels?|tuna|cod|herring|bacon|ham|lamb|steak|" +
    "ät(?:a|er|it)?|(?<!yoga |gym )mat(?:en)?|måltid\\p{L}*|maträtt\\p{L}*|frukost\\p{L}*|lunch\\p{L}*|middag\\p{L}*|mellanmål\\p{L}*|recept(?:en?)?|drick(?:a|er)|halsbränna|kolhydrat\\p{L}*|socker\\p{L}*|krydd\\p{L}*|bröd(?:et)?|mjölk\\p{L}*|ost(?:en|ar)?|smör(?:et)?|grädde(?:n)?|ris(?:et)?|\\p{L}*lök(?:en|ar)?|" +
    "\\p{L}*tomat(?:er|en)?|\\p{L}*potatis(?:en|ar)?|svamp(?:ar|en)?|champinjon\\p{L}*|spenat(?:en)?|(?:blom|vit|röd|grön|brys\\p{L}*)?kål(?:en)?|morot|morötter|gurka|\\p{L}*bön(?:a|or)|lins(?:er)|\\p{L}*ärt(?:er|or)|spiskummin|kummin|koriander|\\p{L}*olja|oliver|vin(?:et)?|öl(?:en)?|kaffe(?:t)?|koffein|choklad(?:en)?|godis|räk(?:a|or)|\\p{L}*färs|" +
    "syö(?![pk])\\p{L}*|söin|söi|ruo(?:ka|an|kaa|at|kia|ista|asta)|ateri\\p{L}*|aamupal\\p{L}*|aamiai\\p{L}*|lounas\\p{L}*|lounaa\\p{L}*|päivälli\\p{L}*|illalli\\p{L}*|välipal\\p{L}*|kokka\\p{L}*|resept(?:i|it|in|ejä)|juo(?:n|da)?|närästy\\p{L}*|hiilihydraat\\p{L}*|hiilar\\p{L}*|soker\\p{L}*|suola\\p{L}*|maust\\p{L}*|" +
    "leipä|leipää|leivän|maito\\p{L}*|maido\\p{L}*|juusto\\p{L}*|kerma\\p{L}*|riisi\\p{L}*|\\p{L}*sipuli\\p{L}*|\\p{L}*tomaat\\p{L}*|\\p{L}*peruna\\p{L}*|\\p{L}*perunoi\\p{L}*|chili\\p{L}*|sien(?:i|et|iä)|herkkusien\\p{L}*|\\p{L}*pinaat\\p{L}*|(?:kukka|parsa|valko|puna)?kaali\\p{L}*|porkkan\\p{L}*|\\p{L}*papu(?:ja)?|\\p{L}*pavut|linss\\p{L}*|herne\\p{L}*|juustokumin\\p{L}*|" +
    "korianter\\p{L}*|\\p{L}*öljy\\p{L}*|oliiv\\p{L}*|viini|viiniä|olu(?:t|tta)|kahvi\\p{L}*|kofeiini\\p{L}*|suklaa\\p{L}*|karkki\\p{L}*|katkara\\p{L}*|\\p{L}*jauheliha\\p{L}*|lintua",
);
const textOf = ({ key, value }) => `${String(key ?? "").replace(/[-_/.]+/g, " ")}: ${value}`.normalize("NFC");
const isAboutFood = (entry) => [DIET, FOOD].some((words) => words.test(textOf(entry))) || namesFoodKind(textOf(entry));
const isSetting = ({ category, key, playbook }) => Boolean(playbook) || (category === "food" && key === "recipe-language");

/** Whether whoever saves this has to say what no dish may contain, even if that is nothing. */
export const mustNameFoods = (entry) => !isSetting(entry) && (["food", "health"].includes(entry.category) || isAboutFood(entry));

/** Whether this was saved before memories named foods, and may say what not to eat. */
const mayHideFood = (entry) => entry.avoid === undefined && !isSetting(entry) && (entry.category === "food" || (entry.category === "health" ? isAboutFood(entry) : DIET.test(textOf(entry))));

// The notes go into the plan, in English like all it stores (wording.mjs).
const UNREADABLE = t`I couldn't read what you've asked me to remember, so this plan doesn't go by it, nor by the foods you've asked me to leave out: look at the ingredients before you cook.`;

/**
 * What the user's memories mean for the dishes of a week.
 * @param entries the memories that hold then, sensitive ones too; null when they couldn't be read
 * @returns `avoided`: every name of the foods that ordinary memories rule out, for the plan to go by and to say;
 *   `unfitAmong(meals)`: the ids of the dishes with a food a sensitive one names;
 *   `note`: what the user should know about how far that goes, or null
 */
export function foodLimits(entries) {
  if (entries === null) return { avoided: [], unfitAmong: () => [], note: UNREADABLE };
  const known = entries.map((entry) => ({ entry, avoid: readStored(entry.avoid) }));
  const names = (isWanted) => [...new Set(known.filter(({ entry }) => isWanted(entry)).flatMap(({ avoid }) => namedIn(avoid).flatMap(namesOf)))];
  const isOrdinary = (entry) => entry.sensitivity === "low";
  const unsaid = names((entry) => !isOrdinary(entry));
  const has = (meal, name) => isFood(name, namesOfMeal(meal)) || (meal.ingredients ?? []).some((ingredient) => isFood(name, namesOfIngredient(ingredient)));
  const isUnchecked = known.some(({ entry, avoid }) => hasOther(avoid) || mayHideFood(entry));
  return {
    avoided: names(isOrdinary),
    unfitAmong: (meals) => meals.filter((meal) => unsaid.some((name) => has(meal, name))).map((meal) => meal.id),
    note: isUnchecked
      ? t`I can't check everything you've saved about food against the recipes, so look at the ingredients before you cook.`
      : unsaid.length > 0
        ? t`To leave out what you've asked me to avoid, I go by the ingredients. Check the labels too.`
        : null,
  };
}

/** `avoid` as stored; what isn't as it should be can't be checked. */
function readStored(avoid) {
  try {
    return readAvoid(avoid);
  } catch {
    return [OTHER];
  }
}
