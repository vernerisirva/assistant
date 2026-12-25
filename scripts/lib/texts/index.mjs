/**
 * Every text Hilla has for the user in Swedish and Finnish, by its English in the code (wording.mjs):
 *
 *   "English with {0} and {1}": ["svenska med {0} och {1}", "suomeksi {0} ja {1}"],
 *
 * {0} is the first thing the code fills in. A translation may put them in another order, and has to use each.
 */
import contracts from "./contracts.mjs";
import dates from "./dates.mjs";
import notices from "./notices.mjs";
import stocks from "./stocks.mjs";

export const TEXTS = Object.freeze({ ...dates, ...notices, ...contracts, ...stocks });
