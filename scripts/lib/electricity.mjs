/**
 * What electricity costs, from the parts its price is made of. Pure: no texts, files or clock.
 *
 * It has a price per kWh, which the yearly use makes into money, and a fixed fee every month, and either can change without
 * the other. So a contract keeps them apart, in `terms`. What a year costs is worked out each time:
 *
 *   price per kWh × yearly use + 12 × monthly fee, with VAT
 *
 * With a market price only what the supplier adds to it is known: its markup and its fee. A part that isn't known is named,
 * and nothing is worked out without it. Grid fees and energy tax go to the grid operator, and are never among the parts.
 *
 * What is known to change later stands in `nextTerms`, under the name of the date it changes on, and only the parts that do:
 * `{ discountEndDate: { monthlyFeeSek: 69 } }`. From that day on it holds, without anybody saving anything.
 *
 * The prices per kWh are in hundredths of the contract's currency: öre or cents.
 */
import { isIsoDate, monthsBetween } from "./contract-dates.mjs";

/** What the price is made of. */
export const PRICE_PARTS = Object.freeze(["priceModel", "fixedPriceOrePerKwh", "markupOrePerKwh", "monthlyFeeSek"]);
const AMOUNTS = PRICE_PARTS.slice(1);
/** The dates a price can change on. */
export const PRICE_DAYS = Object.freeze(["discountEndDate", "priceGuaranteeEndDate", "renewalDate"]);
/** VAT on electricity where it is paid in this currency: Sweden and Finland. */
export const VAT_PERCENT = Object.freeze({ SEK: 25, EUR: 25.5 });
/** Less than this for a kWh, in the currency's hundredths, isn't what electricity costs. */
export const LEAST_PER_KWH = Object.freeze({ SEK: 10, EUR: 3 });

/** "fixed" or "market", or null when it isn't known. */
export function priceKind({ priceModel, fixedPriceOrePerKwh, markupOrePerKwh } = {}) {
  if (priceModel) return priceModel === "fixed" ? "fixed" : "market";
  if (fixedPriceOrePerKwh !== undefined) return "fixed";
  return markupOrePerKwh === undefined ? null : "market";
}

/** The price of a kWh, or with a market price what the supplier adds to it; undefined when it isn't known. */
export const pricePerKwh = (terms = {}) => (priceKind(terms) === "market" ? terms.markupOrePerKwh : terms.fixedPriceOrePerKwh);

export const withVat = (amount, currency) => amount * (1 + (VAT_PERCENT[currency] ?? VAT_PERCENT.SEK) / 100);

/** The terms with VAT in their prices. Prices that don't say are taken to have it, as those that consumers are given do. */
export function termsWithVat(terms, currency) {
  if (terms.pricesIncludeVat !== false) return terms;
  const parts = AMOUNTS.filter((part) => terms[part] !== undefined).map((part) => [part, withVat(terms[part], currency)]);
  return { ...terms, ...Object.fromEntries(parts), pricesIncludeVat: true };
}

/**
 * What a year costs, with VAT: `{ kind, amount, missing }`. With a market price it is what the supplier adds. While a part is
 * missing the amount is null, and `missing` names what is: "perKwh", "monthlyFee" or "yearlyUse".
 */
export function yearOf(terms = {}, { currency = "SEK", kwh = terms.annualConsumptionKwh } = {}) {
  const paid = termsWithVat(terms, currency);
  const parts = { perKwh: pricePerKwh(paid), monthlyFee: paid.monthlyFeeSek, yearlyUse: kwh ?? undefined };
  const missing = Object.keys(parts).filter((name) => parts[name] === undefined);
  return { kind: priceKind(terms), amount: missing.length > 0 ? null : (parts.perKwh * kwh) / 100 + 12 * parts.monthlyFee, missing };
}

/** Terms with some of them changed, and the rest as they were. A price per kWh goes when the price becomes one of the other kind. */
export function withTerms(terms, changes) {
  const next = { ...terms, ...changes };
  if (changes.priceModel && priceKind(terms) !== priceKind({ priceModel: changes.priceModel })) {
    for (const part of ["fixedPriceOrePerKwh", "markupOrePerKwh"]) if (!(part in changes)) delete next[part];
  }
  return next;
}

/**
 * The terms of a contract one after another, from those it has: `[{ field, date, terms }]`, where the first has no field and
 * no date. One whose day isn't known yet comes last, with null for it.
 */
export function termSteps({ terms = {}, nextTerms, ...contract }) {
  const changes = PRICE_DAYS.filter((field) => nextTerms?.[field]).map((field) => ({ field, date: isIsoDate(contract[field]) ? contract[field] : null }));
  const steps = [{ field: null, date: null, terms }];
  for (const { field, date } of changes.sort((left, right) => (left.date ?? "9999").localeCompare(right.date ?? "9999"))) {
    steps.push({ field, date, terms: withTerms(steps.at(-1).terms, nextTerms[field]) });
  }
  return steps;
}

const holdsOn = (day) => ({ field, date }) => field === null || (date !== null && date <= day);

/** The terms in force on a day. */
export const termsOn = (contract, day) => termSteps(contract).findLast(holdsOn(day)).terms;

/** The contract as it stands on a day: what holds by then is in its terms, and only what is still to come in `nextTerms`. */
export function settledOn(contract, day) {
  const ahead = termSteps(contract).filter((step) => !holdsOn(day)(step)).map(({ field }) => [field, contract.nextTerms[field]]);
  return { ...contract, terms: termsOn(contract, day), nextTerms: ahead.length > 0 ? Object.fromEntries(ahead) : null };
}

/**
 * The days from `day` on that the price ends with no word on what comes after it, the earliest first: `[{ field, date }]`.
 * A renewal ends a fixed price, but not what a supplier adds to the market price.
 */
export function openPriceDays(contract, day) {
  const steps = termSteps(contract);
  const isAnswered = (field) => Boolean(contract.nextTerms?.[field]) || steps.some(({ date, field: changesOn }) => date === contract[field] && pricePerKwh(contract.nextTerms?.[changesOn]) !== undefined);
  return PRICE_DAYS.filter((field) => isIsoDate(contract[field]) && contract[field] >= day && !isAnswered(field))
    .filter((field) => field !== "renewalDate" || priceKind(termsOn(contract, contract.renewalDate)) !== "market")
    .map((field) => ({ field, date: contract[field] }))
    .sort((left, right) => left.date.localeCompare(right.date));
}

/**
 * What the twelve months from `start` cost, each at the price that holds in it: `{ kind, amount, later, missing }`, where
 * `later` is a year at the last of these prices. One that has no day counts from the start. If the price becomes one of the
 * other kind, every month is counted at that one. After a day in `openPriceDays` they go on at the last price that is known.
 */
export function twelveMonthsFrom(start, contract, { currency, kwh = contract.terms?.annualConsumptionKwh }) {
  const changes = termSteps(contract).filter(({ field }) => field !== null);
  const months = Array.from({ length: 12 }, (_, month) =>
    changes.filter(({ date }) => date === null || monthsBetween(start, date) <= month).reduce((terms, { field }) => withTerms(terms, contract.nextTerms[field]), contract.terms ?? {}),
  );
  const kind = priceKind(months.at(-1));
  const first = months.find((terms) => priceKind(terms) === kind);
  const years = months.map((terms) => yearOf(priceKind(terms) === kind ? terms : first, { currency, kwh }));
  const missing = [...new Set(years.flatMap((year) => year.missing))];
  if (missing.length > 0) return { kind, amount: null, later: null, missing };
  return { kind, amount: years.reduce((sum, { amount }) => sum + amount / 12, 0), later: years.at(-1).amount, missing };
}

/**
 * Whether an amount a year can be what electricity costs altogether. A monthly fee that was taken for the whole price leaves
 * next to nothing for the kWh.
 */
export function canBeWholeBill(amount, terms = {}, currency) {
  const { fixedPriceOrePerKwh: price, monthlyFeeSek: fee = 0, annualConsumptionKwh: kwh = 0 } = terms;
  const least = price === undefined ? (LEAST_PER_KWH[currency] ?? LEAST_PER_KWH.SEK) : price / 2;
  return amount > 12 * fee + (kwh * least) / 100;
}
