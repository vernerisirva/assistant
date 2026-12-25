/**
 * The names of months and weekdays in the user's languages: English, Swedish and Finnish.
 *
 * A Finnish month is in the form a date has, "12. tammikuuta". A word is read in any case, whole or short as calendars
 * write it, and one that only begins like a name ("decimeters", "junior") is none.
 */
export const MONTH_NAMES = Object.freeze({
  en: ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"],
  sv: ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"],
  fi: ["tammikuuta", "helmikuuta", "maaliskuuta", "huhtikuuta", "toukokuuta", "kesäkuuta", "heinäkuuta", "elokuuta", "syyskuuta", "lokakuuta", "marraskuuta", "joulukuuta"],
});
export const WEEKDAY_NAMES = Object.freeze({
  en: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
  sv: ["måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag"],
  fi: ["maanantai", "tiistai", "keskiviikko", "torstai", "perjantai", "lauantai", "sunnuntai"],
});

const oneOf = (...words) => new RegExp(`^(?:${words.join("|")})$`, "iu");
const MONTHS = MONTH_NAMES.en.map((en, index) => {
  const [sv, fi] = [MONTH_NAMES.sv[index], MONTH_NAMES.fi[index].slice(0, -2)];
  return { whole: oneOf(en, sv, `${fi}\\p{L}*`), short: oneOf(en.slice(0, 3), sv.slice(0, 3), fi.slice(0, -3), ...(index === 8 ? ["sept"] : [])) };
});
const WEEKDAYS = WEEKDAY_NAMES.en.map((en, index) => {
  const [sv, fi] = [WEEKDAY_NAMES.sv[index], WEEKDAY_NAMES.fi[index]];
  return oneOf(en, en.slice(0, 3), ...(index === 1 ? ["tues"] : index === 3 ? ["thurs?", "tors"] : []), sv, sv.slice(0, 3), `${fi}(?:na)?`, fi.slice(0, 2));
});

/** The number of the month a word names, 1 to 12, or `null`; with `isWhole` never from a short form. */
export function monthOf(word, { isWhole = false } = {}) {
  const index = MONTHS.findIndex(({ whole, short }) => whole.test(word) || (!isWhole && short.test(word)));
  return index < 0 ? null : index + 1;
}

/** The weekday a word names, 0 for Monday to 6 for Sunday, or `null`. */
export function weekdayOf(word) {
  const index = WEEKDAYS.findIndex((name) => name.test(word));
  return index < 0 ? null : index;
}
