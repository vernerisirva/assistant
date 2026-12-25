/**
 * Words as Swedish and Finnish write them in a sentence.
 *
 * "Försäkringen" and "försäkringar" are "försäkring"; "vakuutukseni" and
 * "vakuutuksesta" are "vakuutus"; "Elisan" is "Elisa" and "Fortumin" is
 * "Fortum". This compares what the user says with a name that is on file, so
 * it only has to tell whether one word can be a form of another. It is no
 * dictionary, and a caller that acts on a match shows the user what it found.
 */
const SWEDISH_ENDINGS = /^(?:s|n|t|r|a|en|et|ens|ets|ns|ts|ar|er|or|ars|ers|ors|are|arna|erna|orna|na|arnas|ernas|ornas|nas)$/;
// Case, then whose it is: "vakuutukse-sta-ni".
const FINNISH_ENDINGS =
  /^(?:n|t|a|ä|ta|tä|tta|ttä|ssa|ssä|sta|stä|lla|llä|lta|ltä|lle|ksi|na|nä|en|an|än|in|on|un|yn|ön|ien|ia|iä|ja|jä|den|iden|ita|itä|issa|issä|ista|istä|illa|illä|ilta|iltä|ille|iin|hin|seen|tten)?(?:ni|si|nsa|nsä|mme|nne)?$/;
const VOWEL_END = /[aeiouyåäö]$/;
// Where the last consonant weakens before an ending: "netti" is "netin", "koti" is "kodin", "kortti" is "kortin".
const WEAKER = [
  ["kk", "k"], ["pp", "p"], ["tt", "t"], ["nt", "nn"], ["nk", "ng"], ["lt", "ll"], ["rt", "rr"], ["mp", "mm"], ["t", "d"], ["p", "v"], ["k", ""],
];

/** What a word looks like before a Swedish ending: "gym-met", "klock-or". */
function swedishStems(base) {
  const stems = [base];
  if (/[ae]$/.test(base)) stems.push(base.slice(0, -1));
  if (/[mn]$/.test(base) && !/(?:mm|nn)$/.test(base)) stems.push(base + base.at(-1));
  return stems;
}

/** And before a Finnish one: "vakuutukse-n", "puhelime-n", "Suomise-n", "Fortumi-n", "neti-n". */
function finnishStems(base) {
  const stems = [base];
  const change = (from, ...to) => {
    if (base.endsWith(from)) stems.push(...to.map((ending) => base.slice(0, -from.length) + ending));
  };
  for (const vowel of ["u", "y"]) change(`${vowel}${vowel}s`, `${vowel}${vowel}de`, `${vowel}${vowel}ksi`);
  for (const ending of ["us", "ys", "os", "ös", "es", "is"]) change(ending, `${ending[0]}kse`, `${ending[0]}ksi`);
  change("nen", "se", "si");
  change("in", "ime");
  change("e", "ee");
  if (!VOWEL_END.test(base)) stems.push(`${base}i`);
  else {
    for (const [strong, weak] of WEAKER) {
      if (!base.slice(0, -1).endsWith(strong)) continue;
      stems.push(base.slice(0, -1 - strong.length) + weak + base.at(-1));
      break;
    }
  }
  return stems;
}

/** Whether `word` is `base` or a form of it, in lower case: "försäkringen" of "försäkring", "elisan" of "elisa". */
export function isFormOf(word, base) {
  if (word === base) return true;
  if (base.length < 2) return false;
  const endsWith = (stems, endings) => stems.some((stem) => stem.length >= 2 && word.startsWith(stem) && endings.test(word.slice(stem.length)));
  return endsWith(swedishStems(base), SWEDISH_ENDINGS) || endsWith(finnishStems(base), FINNISH_ENDINGS);
}
