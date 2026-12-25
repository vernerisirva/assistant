// Words that neither Swedish nor Finnish has, or hardly ever.
const ENGLISH = "the|your?|yours|it|its|is|are|was|were|has|have|had|and|or|of|from|with|without|until|before|after|ends?|ended|renews?|price|about|not|if|when|then|say|reply|tell|today|tomorrow|days?|weeks?|months?|years?|offers?|current|only|at|this|that|there|they|them|what|which|who|will|would|could|so|as|asked|been|more|less|than|nothing|any|some|first|last|made|for a|to be|to the|\\p{L}+n['’]t|\\p{L}+['’](?:ll|ve|re|m)";
const LEFT = new RegExp(`(?<![\\p{L}\\d'’/.@-])(?:${ENGLISH})(?![\\p{L}\\d/@-])`, "giu");

/** The English words in a text that is to be Swedish or Finnish. What stands in a link or in backticks is no text. */
export const englishIn = (text) => text.replace(/\]\([^)]*\)|https?:\/\/\S+|`[^`]*`/g, " ").match(LEFT) ?? [];
