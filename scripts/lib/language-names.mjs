/** Languages as the user names them, in English, Swedish or Finnish: "Finnish.", "på finska", "suomeksi kiitos". */
import { clausesOf, saysNo, word } from "./plan-words.mjs";

const NAMES = Object.entries({
  en: "en[-_](?:us|gb)|(?:english|engelsk|englan(?:ti|ni))\\p{L}*",
  fi: "fi|fi[-_]fi|finnish|finska|finsk(?:språkig\\p{L}*)?|suom(?:i|en|ea|eksi)|suomenkieli\\p{L}*",
  sv: "sv|sv[-_]se|swe|swedish|svenska|svensk(?:språkig\\p{L}*)?|ruots(?:i|in|ia|iksi)|ruotsinkieli\\p{L}*",
  other: "(?:norwegian|norsk|norja|danish|dansk|tanska|german|tysk|saksa|french|fransk|ranska|spanish|spansk|espanja|italian|italiensk|italia|estonian|estnisk|viro)\\p{L}*",
}).map(([language, names]) => [language, word(names)]);
// Words of their own in a longer text: "en fin gammal hylla".
const ALONE = { en: "en", fin: "fi" };

/** The languages a text names: "en", "sv", "fi", and "other" for any that Hilla doesn't write by itself. */
export const languagesNamed = (text) => NAMES.filter(([, names]) => names.test(text)).map(([language]) => language);

/** The one of `languages` that a text names. Another language, more than one or a "not": null. */
export function parseLanguage(value, languages) {
  const text = String(value ?? "").normalize("NFC").trim();
  const alone = ALONE[text.toLowerCase().replace(/\.$/, "")];
  const [named, ...others] = alone ? [alone] : languagesNamed(text);
  return others.length === 0 && languages.includes(named) && !clausesOf(text).some((clause) => saysNo(clause)) ? named : null;
}
