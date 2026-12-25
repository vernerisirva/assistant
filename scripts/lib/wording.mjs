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

const textFor = (key) => TEXTS[key]?.[COLUMN[currentLanguage()]] ?? key;

function worded(key, values) {
  // A Finnish date ends in a period, and so may the sentence.
  return textFor(key).replace(/\{(\d+)\}(\.(?!\.))?/g, (_, index, period = "") => `${values[index]}${period && String(values[index]).endsWith(".") ? "" : period}`);
}

const AND = Object.freeze({ en: " and ", sv: " och ", fi: " ja " });

/** "Mon, Tue and Wed", in the language of now. */
export const listed = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")}${AND[currentLanguage()]}${words.at(-1)}`);

/** A sentence that begins with what was filled in: "veckogenomgången blev inte av" gets its capital. */
export const capital = (text) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
const small = (text) => `${text.slice(0, 1).toLowerCase()}${text.slice(1)}`;

/** "It ends {0}." for t`It ends ${date}.` */
export const keyOf = (parts) => parts.reduce((key, part, index) => `${key}{${index - 1}}${part}`);

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ownLength = (key) => key.replace(/\{\d+\}/g, "").length;
/** What a text becomes when it is filled in. Of two values with only a space between, the first has the words and the second the last one: "long putts Tue". */
const patternOf = (key) => {
  const own = key.split(/\{\d+\}/);
  return new RegExp(`^${own.map((part, index) => `${index === 0 ? "" : part === " " && index < own.length - 1 ? "([^\\n]+)" : "([^\\n]+?)"}${escaped(part)}`).join("")}$`);
};
/** Each text with its pattern, the ones with the most words of their own first; "{0}bn" is too little to tell by. */
const patterns = () =>
  Object.keys(TEXTS)
    .filter((key) => ownLength(key) > 2)
    .sort((left, right) => ownLength(right) - ownLength(left))
    .map((key) => ({ key, pattern: patternOf(key) }));
let known;

/**
 * A text that was made in English and stored, in the language of now, as are the texts within it. One that no tag has
 * made, such as the user's own words, stays as it is.
 */
export function retell(text, { strict = false } = {}) {
  if (currentLanguage() === "en" || typeof text !== "string") return text;
  if (text.includes("\n")) return tell(text, { isStart: true, strict }) ?? text.split("\n").map((line) => retell(line, { strict })).join("\n");
  const [mark] = /^(?:[-•] |\d+\. )?/.exec(text);
  return `${mark}${tell(text.slice(mark.length), { isStart: true, strict }) ?? text.slice(mark.length)}`;
}

/** As `retell`, for what may be a person's or a model's own words: told only when it is ours all through, so theirs are never half told. */
export const retellIfOurs = (text) => retell(text, { strict: true });

/**
 * A text of ours, or several of them in one line; else null. Best is one that is ours all through, whole or by its parts.
 * @param first whether it is what a text of ours begins with, which is never a "Golf: …": in "Golf: Sat competition" it is Saturday that has one
 * @param strict whether nothing but one that is ours all through will do
 * @param seen what the pieces of the text became: a line with many commas comes apart in very many ways, into the same few pieces
 */
function tell(text, { isStart = false, first = false, strict = false, seen = new Map() } = {}) {
  if (!/\p{L}/u.test(text)) return text;
  const piece = `${first} ${text}`;
  if (!seen.has(piece)) seen.set(piece, tellPiece(text, { isStart, first, strict, seen }));
  return seen.get(piece);
}

function tellPiece(text, { isStart, first, strict, seen }) {
  if (text.startsWith("+ ")) {
    const added = tell(text.slice(2), { strict, seen });
    return added && `+ ${added}`;
  }
  const { words, isOurs } = told(text, { isStart, strict, seen });
  if (isOurs) return words;
  return (first && text.includes(": ") ? null : toldByParts(text, { strict, seen })) ?? (strict ? null : words);
}

/**
 * A text of ours, also one that begins small within another, or with a capital where it comes first; else null. Of those that
 * could have made it, it is the one whose values are ours too, or else the one with the most words of its own: but then only
 * just as it is written, since the user's "no three-putts" isn't our "No salmon".
 */
function told(text, { isStart, strict, seen }) {
  known ??= patterns();
  const forms = [[text, String], [small(text), capital], [capital(text), small]].filter(([form], index) => index === 0 || form !== text);
  let best = null;
  for (const { key, pattern } of known) {
    for (const [form, back] of forms) {
      const values = pattern.exec(form)?.slice(1);
      if (!values) continue;
      const inside = values.map((value, index) => tell(value, { first: index === 0 && key.startsWith("{"), strict, seen }));
      const isOurs = !inside.includes(null);
      if (!isOurs && (best !== null || form !== text)) continue;
      const words = back(worded(key, inside.map((value, index) => value ?? values[index])));
      // "Monday has passed" begins with a name that is written small elsewhere, in one language or the other.
      const beginsWithValue = key.startsWith("{") || textFor(key).startsWith("{");
      best = isStart && beginsWithValue && capital(text) === text ? capital(words) : words;
      if (isOurs) return { words: best, isOurs };
    }
  }
  return { words: best, isOurs: false };
}

// What stands between the parts of a short line, the widest first: "Golf: 18 holes Wed, maybe 9 holes Fri", "Meal prep 2 → 3", "Mon–Fri".
const JOINTS = [": ", " · ", ", ", " and ", " → ", "–", / (?=\d|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?!\p{L}))/u];

/** A short line made of several of ours, and of numbers. With anything else in it, it may be the user's own: null. */
function toldByParts(text, { strict, seen }) {
  for (const joint of JOINTS) {
    const parts = text.split(joint);
    if (parts.length === 1) continue;
    const words = parts.map((part) => tell(part, { strict, seen }));
    if (!words.includes(null)) return words.join(joint === " and " ? AND[currentLanguage()] : typeof joint === "string" ? joint : " ");
  }
  return null;
}
