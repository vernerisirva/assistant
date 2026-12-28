/**
 * Which matter a sentence is about. What a scheduled review found is a sentence, and a decision, a contract or a task goes by a
 * short name.
 *
 * Two invoices that are due in the same week read almost alike. So it isn't enough that most of the words agree: every word
 * that says what the matter is has to be there, and the days have to fit. When in doubt they are two: a matter that is told
 * twice costs the user a glance, and one that is taken for another is lost.
 */
import { addDays, daysBetween } from "./contract-dates.mjs";
import { isAnswerOnly, lastDayOf, statusOf, wordsOf } from "./decision-record.mjs";
import { saysWhat } from "./memory-related.mjs";
import { isFormOf } from "./word-forms.mjs";

/** That a thing ends and what people do about it, in plain letters. "Passport renewal" is about the passport. */
const HANDLING = new RegExp(
  `^(?:${[
    "deadlines?$|due$|clos(?:e|es|ed|ing)$|end(?:s|ed|ing)?$|expir|runs?$|out$|laps(?:e|es|ed)$|valid|remain|left$|open(?:s|ed)?$|starts?$|final$|unless$",
    "regist|sign(?:s|ed|ing|up)?$|enrol|join(?:s|ed|ing)?$|appl(?:y|ies|ied|ications?)$|book(?:s|ed|ings?)?$|reserv|order(?:s|ed)?$|confirm|ask(?:s|ed)?$|answer|repl(?:y|ies|ied)$|respon|choos|choice|chosen$|decid|decision|pay(?:s|ment|ments|able)?$|paid$|renew|switch|chang(?:e|es|ed|ing)$|cancel|compar",
    "stang(?:er|s|t|d|as)$|slut(?:a|ar|at|datum)?$|upphor|lop(?:er|te)$|(?:ut)?gar$|upp$|forfall|giltig|sista$|senast|kvar$|oppe[nt]$|oppna|om$",
    "anmal|boka|bokning|bestall|bekraft|svar(?:a|ar|at|et)?$|valj|val(?:et)?$|beslut|bestam|betal|forny|byt(?:a|er|e|t|s)$|andra(?:s|r|d|t)$|andring|avbok|sag(?:a|s|er)$|uppsag|jamfor|behall|forlang",
    "paatty|sulke|sulje|umpeutu|loppu|erapaiv|eraanty|voimassa|viimei|auki$|avoin|jaljella|maara(?:aik|paiv)|ellei$",
    "ilmoittau|vara(?:a|t|u)|tila(?:a|ta|taan)$|vahvist|vasta(?:a|at|ta|us)|vali(?:t|nt|nn)|paat[ao]|maks[au]|uusi(?:a|n|mi)|vaiht|irtisano|peru(?:u|t|a$|mi)|vertail|jatk[au]",
  ].join("|")})`,
  "u",
);

const WEEK_DAYS = 7;
/** The words that say what a text is about, in plain letters. */
const subjectsOf = (text) => wordsOf(text).filter((word) => /\p{L}/u.test(word) && saysWhat(word) && !HANDLING.test(word));

/** Whether two words are one, also when both have an ending: "mestaruuskilpailun" and "mestaruuskilpailuun". */
function isOneWord(one, other) {
  if (isFormOf(one, other) || isFormOf(other, one)) return true;
  const length = Math.min(one.length, other.length);
  let shared = 0;
  while (shared < length && one[shared] === other[shared]) shared += 1;
  return shared >= Math.max(5, length - 2);
}

/**
 * @param matter `{ names, days }`: what it goes by, and its last day or other days of its own, as far as they are known
 * @param said `{ text, day }`: a sentence and the last day in it, if there is one
 * @returns whether the sentence has all that one of the names is about, and a day within a week of one of the matter's. A
 *   single word says less than two do ("Passport", "Klubbmästerskapet"), so then both have to have a day.
 */
export function isNamedIn({ names, days }, { text, day }) {
  const own = days.filter(Boolean);
  const isDated = Boolean(day) && own.length > 0;
  if (isDated && !own.some((each) => Math.abs(daysBetween(each, day)) <= WEEK_DAYS)) return false;
  const said = subjectsOf(text);
  return names.map(subjectsOf).some((words) => words.length > (isDated ? 0 : 1) && words.every((word) => said.some((other) => isOneWord(word, other))));
}

/**
 * Whether the user has settled what a finding of a scheduled review is about, or put it off: then no message asks it again.
 * The same thing a year later is another matter, and one that is open is theirs to be reminded of.
 * @param finding `{ whatChanged, decision, deadline }` (routine-notice.mjs)
 * @param reminds whether Hilla comes back to it by itself on the day they said. While it doesn't, what they have put off is
 *   told in its last week all the same, because the next review comes too late
 */
export const isSettled = ({ whatChanged, decision, deadline }, records, { today, reminds }) =>
  records.some((record) => {
    if (isAnswerOnly(record) || !isNamedIn({ names: [record.subject], days: [lastDayOf(record)] }, { text: `${whatChanged} ${decision}`, day: deadline })) return false;
    if (["decided", "completed", "dismissed"].includes(statusOf(record, { today }))) return true;
    const [last] = [deadline, lastDayOf(record)].filter(Boolean).sort();
    return record.restsUntil > today && (reminds || !last || last > addDays(today, WEEK_DAYS));
  });
