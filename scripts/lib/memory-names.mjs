/**
 * What a memory is called.
 *
 * The assistant makes the names up as it goes, so one thing can come back as
 * "Recipe Language", "recipe_language" or "receptspråk". A key is its words,
 * however they are joined, capitalised or typed, and each preference that code
 * reads has one name, whatever it is called on the way in. Nothing stored is
 * rewritten for that: an entry with an older name gets this one when it is read.
 */
import { isSameKey } from "./memory-guard.mjs";
import { cleanLine, comparableText } from "./text-safety.mjs";

const NORMAL = "(?:normal|usual|regular|typical|vanliga?|ordinarie|normala?|normaali|tavallinen)";
// What Hilla writes to the user.
const MESSAGES = {
  en: "messages?|repl(?:y|ies)|responses?|answers?|conversations?|chats?|communications?",
  sv: "meddelande|svar|chatt?|konversation|kommunikation",
  fi: "viesti(?:en|nnan)?|vastau(?:s|sten)|keskustelu(?:n|jen)?|chatin",
};
// The preferences that code reads, and what else they are called: "<category> <key>" in plain letters. One filed in another
// category counts only when its key says enough by itself.
const SETTINGS = [
  ["food", "recipe-language", "\\w+ (?:(?:food )?recipes? lang(?:uage)?s?|languages? (?:of|for|in) (?:all )?recipes?|(?:mat ?)?recept(?:s|en|ens)? ?sprak(?:et)?|sprak(?:et)? (?:pa|for|i) (?:mat)?recept(?:en)?|(?:resep|ruokaohje)\\w+ kieli|reseptikieli)|food (?:language|sprak|kieli)"],
  ["golf", "normal-week", `(?:golf (?:golf )?${NORMAL}|\\w+ ${NORMAL} golf) ?(?:golf ?)?(?:week|vecka|viikko)`],
  ["golf", "cue-word", "(?:golf|\\w+ golf) (?:swing )?(?:cue(?: ?word)?|cue ?ord|nyckelord|avainsana)"],
  ["work", "deep-work-block", "work (?:deep ?work blocks?|djupt? ?arbet(?:e|s)? ?(?:block|pass)|syvan? ?tyon? ?(?:jakso|blokki))"],
  ["sleep", "target-wake-time", "sleep (?:(?:target|goal|mal|tavoite) ?)?(?:wake ?(?:up )?time|(?:upp)?vac?kningstid|heraamisaika|heratysaika)"],
  ["tone", "message-language", `tone (?:(?:preferred|default|standard) ?)?(?:language|sprak|kieli)|\\w+ (?:${MESSAGES.en}) languages?|\\w+ languages? (?:of|for|in) (?:all )?(?:${MESSAGES.en})|\\w+ (?:${MESSAGES.sv})s? ?sprak(?:et)?|\\w+ sprak(?:et)? (?:i|for|pa) (?:alla )?(?:${MESSAGES.sv})(?:en|et|n|na)?|\\w+ (?:${MESSAGES.fi}) ?kieli`],
].map(([category, key, called]) => ({ name: { category, key }, called: new RegExp(`^(?:${called})$`) }));
// "My normal golf week" is the normal golf week.
const MINE = new Set(["my", "the", "min", "mitt", "mina", "minun", "oma", "omat"]);

/** A memory's category and key as they are stored, shown and compared; the key is empty when it has no letter or digit. */
export function nameOf({ category, key }) {
  const text = cleanLine(key, { markup: true }).toLowerCase().replace(/['’]/g, "");
  const words = (text.startsWith(`${category}/`) ? text.slice(category.length + 1) : text).match(/[\p{L}\p{N}]+/gu) ?? [];
  const called = comparableText([category, ...words.filter((word) => !MINE.has(word))].join(" "));
  return SETTINGS.find((setting) => setting.called.test(called))?.name ?? { category, key: words.join("-") };
}

/** Whether two entries are called the same, with or without the accents: "äter-inte-lax" and "ater_inte_lax". Two old ones without a letter in their keys aren't. */
export const isSameName = (left, right) => left.category === right.category && Boolean(left.key) && isSameKey(left.key, right.key);
