/**
 * What Hilla says without a model, in the user's language.
 *
 * The code writes its texts in English, with a tag: t`Your discount ends ${date}.`
 * The Swedish and the Finnish of each stand in texts/, under the same English with {0}, {1} for what is filled in, and
 * tests/wording.test.mjs sees to it that none is missing.
 *
 * Only what is about to be shown is worded in another language (`inLanguage`). What the code stores, compares or logs stays
 * English, so nothing depends on the language it was made in, and `retell` words such a text when it is shown.
 *
 * What the assistant reads has no tag, such as a command's guidance or an error about its input: it tells that in the
 * user's language itself.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { TEXTS } from "./texts/index.mjs";

/** The languages Hilla writes in. The texts in the code are the English ones. */
export const LANGUAGES = Object.freeze({ en: "English", sv: "Swedish", fi: "Finnish" });
const COLUMN = Object.freeze({ sv: 0, fi: 1 });

const current = new AsyncLocalStorage();

/** Runs `work`, and everything it words comes out in `language`; in English when that is none of ours. */
export const inLanguage = (language, work) => current.run(Object.hasOwn(LANGUAGES, language ?? "") ? language : "en", work);
export const currentLanguage = () => current.getStore() ?? "en";

/** A text for the user: t`It ends ${date}.` A text without a translation stays English: better that than nothing. */
export function t(parts, ...values) {
  return worded(keyOf(parts), values);
}

function worded(key, values) {
  const text = TEXTS[key]?.[COLUMN[currentLanguage()]] ?? key;
  // A Finnish date ends in a period, and so may the sentence.
  return text.replace(/\{(\d+)\}(\.(?!\.))?/g, (_, index, period = "") => `${values[index]}${period && String(values[index]).endsWith(".") ? "" : period}`);
}

/** A sentence that begins with what was filled in: "veckogenomgången blev inte av" gets its capital. */
export const capital = (text) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

/** "It ends {0}." for t`It ends ${date}.` */
export const keyOf = (parts) => parts.reduce((key, part, index) => `${key}{${index - 1}}${part}`);

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ownLength = (key) => key.replace(/\{\d+\}/g, "").length;
/** Each text as a pattern for what it becomes, the ones with the most words of their own first; "{0}bn" is too little to tell by. */
const patterns = () =>
  Object.keys(TEXTS)
    .filter((key) => ownLength(key) > 2)
    .sort((left, right) => ownLength(right) - ownLength(left))
    .map((key) => ({ key, pattern: new RegExp(`^${key.split(/\{\d+\}/).map(escaped).join("([^]+?)")}$`) }));
let known;

/**
 * A text that was made in English and stored, in the language of now, as are the texts within it. One that no tag has
 * made, such as the user's own words, stays as it is.
 */
export function retell(text) {
  if (currentLanguage() === "en" || typeof text !== "string") return text;
  known ??= patterns();
  for (const { key, pattern } of known) {
    const values = pattern.exec(text)?.slice(1);
    if (values) return worded(key, values.map(retell));
  }
  return text;
}
