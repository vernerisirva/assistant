/**
 * Comparing a contract with alternative offers. Pure: no network, files or
 * clock of its own.
 *
 * The research agent gathers the evidence; this module decides what it may be
 * called. Every offer carries one evidence level:
 *
 * - personalized_quote: a quote for the user's own details and cover. Hilla
 *   never fills in quote forms, so only the user can obtain one, and it must
 *   come from them in chat;
 * - published: a standard public price list or tariff that anyone gets. Never
 *   for insurance, whose premiums depend on the person, car or home;
 * - indicative: a promotion, "from" price, example or comparison-site figure;
 * - estimate: a calculation from a stated basis;
 * - unavailable: no trustworthy price, only a page to ask for one.
 *
 * Costs are compared over the same twelve months from the day the change would
 * take effect, counting introductory months, other regular charges, one-time
 * fees and the price after a discount ends, on both sides. What an offer costs
 * a year after that is compared too. Electricity compares like with like:
 * market-priced (spot or variable) contracts on what the supplier adds to the
 * market price, fixed-price contracts on their whole cost, and only supply
 * agreements.
 *
 * Each offer is `comparable`, `incomplete` or `different`, and is shown as
 * that. Different is one with less cover or service, another kind of price, or
 * one the user can't get. Incomplete is one where something that matters isn't
 * confirmed: a term, a fee, who qualifies, or a price that isn't yet for the
 * user. An unknown cost is never zero.
 *
 * The recommendation follows fixed rules from these facts, never from the
 * research agent's opinion, and switching is suggested only on a comparable
 * offer that is clearly cheaper and stays so after its introductory months.
 */
import { checkLink } from "./travel-deals.mjs";
import {
  CURRENCIES,
  PRICE_PERIODS,
  TERM_FIELDS,
  annualPrice,
  checkContractText,
  contractCurrency,
  describeContractName,
  formatMoney,
  formatPerKwh,
  formatPrice,
  isSameProvider,
  normalizeContractFields,
  perPeriod,
  tokens,
} from "./contracts.mjs";
import { NOTICE_UNITS, daysBetween, describeNoticePeriod, formatContractDate, isIsoDate, localDate } from "./contract-dates.mjs";
import { isFormOf } from "./word-forms.mjs";
import { retell, t } from "./wording.mjs";

export const EVIDENCE_LEVELS = Object.freeze(["personalized_quote", "published", "indicative", "estimate", "unavailable"]);
export const RECOMMENDATIONS = Object.freeze(["keep", "negotiate", "request_quote", "consider_switching", "insufficient_information"]);
export const MAX_OFFERS = 3;
/** A difference is material from this much a year, or this share of the current cost, whichever is larger. */
const MATERIAL = Object.freeze({ SEK: 300, NOK: 300, DKK: 200, EUR: 30, USD: 30, GBP: 25 });
const MATERIAL_SHARE = 0.05;

const EQUIVALENCE = ["equivalent", "better", "worse", "unknown"];
const ELIGIBILITY = ["open", "new_customers_only", "conditions_apply", "unknown"];
const INSURANCE = new Set(["car_insurance", "home_insurance", "pet_insurance", "other_insurance"]);
const MARKET_MODELS = new Set(["variable", "spot"]);
// Deadlines at which the price changes or the term renews: from then the price after the change applies.
const PRICE_CHANGE_KINDS = new Set(["discount_end", "price_guarantee_end", "renewal", "notice_deadline", "cancellation_deadline"]);
const OFFER_KEYS = ["id", "provider", "product", "evidence", "price", "intro", "oneTimeFees", "recurringFees", "binding", "noticePeriod", "terms", "equivalence", "differences", "eligibility", "source", "checkedAt", "quoteLink", "basis"];
const SUBMISSION_KEYS = ["request", "contractId", "checkedAt", "offers", "consumption", "spotPrice", "currentExitFee", "limitations", "sources"];
const MAX_AGE_MS = 14 * 86_400_000;
const CLOCK_SKEW_MS = 5 * 60_000;

// --- Checking the research -------------------------------------------------------

/**
 * Checks what the research agent found. `origin` is "watch" for the
 * scheduled research and "chat" when the user asked; only chat research can
 * carry the user's own quote. Problems name the field, never echo its text.
 */
export function normalizeResearch(input, { contract, origin, now }) {
  const problems = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { value: null, problems: ["the research must be a JSON object"] };
  for (const key of Object.keys(input)) if (!SUBMISSION_KEYS.includes(key)) problems.push(`${key}: unknown key (allowed: ${SUBMISSION_KEYS.join(", ")})`);
  const value = { checkedAt: null, offers: [], consumption: null, spotPrice: null, currentExitFee: null, limitations: [], sources: [] };
  const electricity = contract.category === "electricity";

  const checkedAt = checkTime(input.checkedAt, now);
  if (checkedAt.problem) problems.push(`checkedAt: ${checkedAt.problem}`);
  else value.checkedAt = checkedAt.value;

  if (electricity && contract.terms?.agreement === "grid") {
    problems.push("this is a grid agreement (elnät), which can't be moved to another company; there is nothing to compare");
  }
  if (!Array.isArray(input.offers) || input.offers.length > MAX_OFFERS) {
    problems.push(`offers: must be a list of at most ${MAX_OFFERS} offers (an empty list when nothing usable was found)`);
  } else {
    input.offers.forEach((raw, index) => {
      const offer = normalizeOffer(raw, index, { contract, origin, now, problems });
      if (offer) value.offers.push(offer);
    });
  }
  const isRepeated = ({ provider }, index) => value.offers.slice(0, index).some((earlier) => isSameProvider(earlier.provider, provider));
  if (value.offers.some(isRepeated)) problems.push("offers: list each provider once, with its best matching plan");

  if (input.consumption !== undefined && input.consumption !== null) {
    if (!electricity) problems.push("consumption: only for electricity");
    else {
      const consumption = input.consumption;
      if (!consumption || !Number.isInteger(consumption.kwh) || consumption.kwh < 100 || consumption.kwh > 200_000 || !["user", "assumption"].includes(consumption.source)) {
        problems.push('consumption: must be {"kwh": 9000, "source": "user" or "assumption", "basis": "..."}');
      } else {
        const basis = consumption.basis === undefined ? { value: null } : checkContractText(consumption.basis, { max: 80 });
        if (basis.problem) problems.push(`consumption.basis: ${basis.problem}`);
        else if (consumption.source === "assumption" && !basis.value) problems.push("consumption.basis: say what the assumed yearly use is based on");
        else value.consumption = { kwh: consumption.kwh, source: consumption.source, basis: basis.value };
      }
    }
  }
  if (input.spotPrice !== undefined && input.spotPrice !== null) {
    if (!electricity) problems.push("spotPrice: only for electricity");
    else {
      const spot = input.spotPrice;
      const link = checkLink(spot?.source);
      const time = checkTime(spot?.checkedAt, now);
      const basis = checkContractText(spot?.basis, { max: 80 });
      if (typeof spot?.orePerKwh !== "number" || !Number.isFinite(spot.orePerKwh) || spot.orePerKwh < 0 || spot.orePerKwh > 1000) problems.push("spotPrice.orePerKwh: must be a number from 0 to 1000");
      else if (link.problem) problems.push(`spotPrice.source: ${link.problem}`);
      else if (time.problem) problems.push(`spotPrice.checkedAt: ${time.problem}`);
      else if (basis.problem) problems.push(`spotPrice.basis: ${basis.problem} (such as "SE4 average over the last 12 months")`);
      else value.spotPrice = { orePerKwh: spot.orePerKwh, source: link.value, checkedAt: time.value, basis: basis.value };
    }
  }
  if (input.currentExitFee !== undefined && input.currentExitFee !== null) {
    const fee = input.currentExitFee;
    const basis = checkContractText(fee?.basis, { max: 80 });
    if (typeof fee?.amount !== "number" || !Number.isFinite(fee.amount) || fee.amount < 0 || fee.amount > 100_000) problems.push("currentExitFee.amount: must be a number from 0 to 100000");
    else if (basis.problem) problems.push(`currentExitFee.basis: ${basis.problem}`);
    else value.currentExitFee = { amount: fee.amount, basis: basis.value };
  }
  value.limitations = textList(input.limitations, { field: "limitations", max: 4, itemMax: 160, problems });
  if (input.sources !== undefined) {
    if (!Array.isArray(input.sources) || input.sources.length > 10) problems.push("sources: must be a list of at most 10 {url, checkedAt}");
    else {
      for (const [index, source] of input.sources.entries()) {
        const link = checkLink(source?.url);
        const time = checkTime(source?.checkedAt, now);
        if (link.problem) problems.push(`sources[${index}].url: ${link.problem}`);
        else if (time.problem) problems.push(`sources[${index}].checkedAt: ${time.problem}`);
        else value.sources.push({ url: link.value, checkedAt: time.value });
      }
    }
  }
  if (electricity && value.offers.length > 0) {
    const bases = new Set(value.offers.filter((offer) => offer.evidence !== "unavailable").map((offer) => offer.terms.pricesIncludeVat));
    if (bases.size > 1) problems.push("offers: give every electricity price on the same VAT basis (all including VAT, or all excluding it)");
  }
  return { value, problems };
}

function normalizeOffer(raw, index, { contract, origin, now, problems }) {
  const at = `offers[${index}]`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    problems.push(`${at}: must be an object`);
    return null;
  }
  const before = problems.length;
  const fail = (field, message) => problems.push(`${at}.${field}: ${message}`);
  for (const key of Object.keys(raw)) if (!OFFER_KEYS.includes(key)) fail(key, `unknown key (allowed: ${OFFER_KEYS.join(", ")})`);
  const expectedId = String.fromCharCode(65 + index);
  if (raw.id !== expectedId) fail("id", `must be "${expectedId}"`);
  const provider = checkContractText(raw.provider, { max: 60 });
  if (provider.problem) fail("provider", provider.problem);
  const product = raw.product === undefined || raw.product === null ? { value: null } : checkContractText(raw.product, { max: 80 });
  if (product.problem) fail("product", product.problem);
  if (!EVIDENCE_LEVELS.includes(raw.evidence)) fail("evidence", `must be ${EVIDENCE_LEVELS.join(", ")}`);
  const evidence = raw.evidence;
  const electricity = contract.category === "electricity";
  const currency = contractCurrency(contract);

  // Where the number came from decides what it may be called.
  const fromUser = raw.source === "user";
  const source = fromUser ? { value: "user" } : checkLink(raw.source);
  if (source.problem) fail("source", `${source.problem} (the provider's own page, or "user" for an offer the user sent)`);
  if (evidence === "personalized_quote" && !(origin === "chat" && fromUser)) {
    fail("evidence", 'a personalized quote is one the user got for their own details and sent you, so it needs "source": "user" in a chat request; Hilla never requests one');
  }
  if (evidence === "published" && INSURANCE.has(contract.category)) {
    fail("evidence", "an insurance premium depends on the person, car or home, so a public figure is indicative at most, never published or a quote");
  }
  if (evidence === "published" && fromUser) fail("evidence", "an offer the user sent is indicative until you find the same price on the provider's own page");
  const checkedAt = checkTime(raw.checkedAt, now);
  if (checkedAt.problem) fail("checkedAt", checkedAt.problem);
  const basis = raw.basis === undefined || raw.basis === null ? { value: null } : checkContractText(raw.basis, { max: 120 });
  if (basis.problem) fail("basis", basis.problem);
  if (evidence === "estimate" && !basis.value) fail("basis", "an estimate needs the basis it was worked out from");

  let price = null;
  if (raw.price !== undefined && raw.price !== null) {
    if (evidence === "unavailable") fail("price", "an unavailable offer has no price");
    else {
      price = checkPrice(raw.price, currency);
      if (price.problem) fail("price", price.problem);
      price = price.value ?? null;
    }
  } else if (evidence !== "unavailable" && !electricity) fail("price", "is required unless the price is unavailable");

  let intro = null;
  if (raw.intro !== undefined && raw.intro !== null) {
    const ok = raw.intro && typeof raw.intro.amount === "number" && Number.isFinite(raw.intro.amount) && raw.intro.amount >= 0 && Number.isInteger(raw.intro.months) && raw.intro.months >= 1 && raw.intro.months <= 24;
    if (!ok || Object.keys(raw.intro).some((key) => !["amount", "months"].includes(key))) fail("intro", "must be {amount: a monthly price, months: 1-24}");
    else if (evidence === "unavailable" || (!price && !electricity)) fail("intro", "needs the regular price after the introductory months");
    else intro = { amount: raw.intro.amount, months: raw.intro.months, currency };
  }

  // Fees nobody looked for are unknown, not zero: an empty list says there are none.
  const fees = (field, extra, check) => {
    if (raw[field] === undefined || raw[field] === null) return null;
    if (!Array.isArray(raw[field]) || raw[field].length > 4) {
      fail(field, `must be a list of at most 4 {label, amount${extra}}`);
      return null;
    }
    const list = [];
    for (const [index, fee] of raw[field].entries()) {
      const label = checkContractText(fee?.label, { max: 40 });
      if (label.problem) fail(`${field}[${index}].label`, label.problem);
      else if (typeof fee.amount !== "number" || !Number.isFinite(fee.amount) || fee.amount < 0 || fee.amount > 100_000) fail(`${field}[${index}].amount`, "must be a number from 0 to 100000");
      else if (check(fee)) fail(`${field}[${index}]`, check(fee));
      else list.push({ label: label.value, amount: fee.amount, currency, ...(fee.period ? { period: fee.period } : {}) });
    }
    return list;
  };
  const oneTimeFees = fees("oneTimeFees", "", (fee) => (fee.period === undefined ? null : "is paid once, so it has no period"));
  const recurringFees = fees("recurringFees", ", period", (fee) => (PRICE_PERIODS[fee.period] ? null : `needs a period: ${Object.keys(PRICE_PERIODS).join(", ")}`));

  let binding = null;
  if (raw.binding !== undefined && raw.binding !== null) {
    if (!raw.binding || !Number.isInteger(raw.binding.months) || raw.binding.months < 0 || raw.binding.months > 36) fail("binding", "must be {months: 0-36}, or null when not stated");
    else binding = { months: raw.binding.months };
  }
  let noticePeriod = null;
  if (raw.noticePeriod !== undefined && raw.noticePeriod !== null) {
    const notice = raw.noticePeriod;
    if (!notice || !NOTICE_UNITS.includes(notice.unit) || !Number.isInteger(notice.value) || notice.value < 1 || notice.value > (notice.unit === "days" ? 365 : 24)) {
      fail("noticePeriod", "must be {value, unit: days, months or calendar_months}");
    } else noticePeriod = { value: notice.value, unit: notice.unit };
  }

  const terms = normalizeContractFields({ terms: raw.terms ?? {} }, { category: contract.category });
  if (terms.problems.length > 0) for (const problem of terms.problems) fail("terms", problem.replace(/^terms: /, ""));
  const offerTerms = terms.value?.terms ?? {};
  if (electricity && evidence !== "unavailable") {
    const model = offerTerms.priceModel;
    if (!model) fail("terms.priceModel", "is required for an electricity offer (fixed, variable or spot)");
    else if (model === "fixed" && offerTerms.fixedPriceOrePerKwh === undefined) fail("terms.fixedPriceOrePerKwh", "is required for a fixed-price offer");
    else if (MARKET_MODELS.has(model) && offerTerms.markupOrePerKwh === undefined) fail("terms.markupOrePerKwh", "is required for a spot or variable offer (0 when the supplier adds nothing)");
    if (offerTerms.monthlyFeeSek === undefined) fail("terms.monthlyFeeSek", "is required (0 when there is no fixed fee)");
    if (offerTerms.currency && offerTerms.currency !== currency) fail("terms.currency", `must be ${currency}, like the current contract`);
    if (typeof offerTerms.pricesIncludeVat !== "boolean") fail("terms.pricesIncludeVat", "say whether the prices include VAT");
    if (offerTerms.agreement === "grid") fail("terms.agreement", "only electricity supply (elhandel) can be compared");
    if (price) fail("price", "electricity offers are priced by their terms (fixed price or markup, and the monthly fee), not a single price");
  }

  if (!EQUIVALENCE.includes(raw.equivalence)) fail("equivalence", `must be ${EQUIVALENCE.join(", ")}: how its cover or service compares with the current contract`);
  if (!ELIGIBILITY.includes(raw.eligibility)) fail("eligibility", `must be ${ELIGIBILITY.join(", ")}`);
  const differences = textList(raw.differences, { field: `${at}.differences`, max: 4, itemMax: 120, problems });
  let quoteLink = null;
  if (raw.quoteLink !== undefined && raw.quoteLink !== null) {
    const link = checkLink(raw.quoteLink);
    if (link.problem) fail("quoteLink", link.problem);
    else quoteLink = link.value;
  }
  if (problems.length > before) return null;
  return {
    id: raw.id,
    provider: provider.value,
    product: product.value,
    evidence,
    price,
    intro,
    oneTimeFees: oneTimeFees ?? [],
    recurringFees: recurringFees ?? [],
    unstatedFees: [...(oneTimeFees === null ? ["one-time"] : []), ...(recurringFees === null ? ["regular"] : [])],
    binding,
    noticePeriod,
    terms: offerTerms,
    equivalence: raw.equivalence,
    differences,
    eligibility: raw.eligibility,
    source: source.value,
    checkedAt: checkedAt.value,
    quoteLink,
    basis: basis.value,
  };
}

function checkPrice(raw, currency) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { problem: "must be {amount, currency, period}" };
  if (Object.keys(raw).some((key) => !["amount", "currency", "period"].includes(key))) return { problem: "takes only amount, currency and period" };
  if (typeof raw.amount !== "number" || !Number.isFinite(raw.amount) || raw.amount < 0 || raw.amount > 1_000_000) return { problem: "amount must be a number from 0 to 1000000" };
  const priceCurrency = raw.currency ?? "SEK";
  if (!CURRENCIES.includes(priceCurrency)) return { problem: `currency must be ${CURRENCIES.join(", ")}` };
  if (priceCurrency !== currency) return { problem: `must be in ${currency}, like the current contract; convert it only with a stated rate in basis, as an estimate` };
  if (!PRICE_PERIODS[raw.period]) return { problem: `period must be ${Object.keys(PRICE_PERIODS).join(", ")}` };
  return { value: { amount: raw.amount, currency: priceCurrency, period: raw.period } };
}

function checkTime(value, now) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/.test(value) || !Number.isFinite(Date.parse(value))) {
    return { problem: "must be a UTC time such as 2026-12-01T09:30:00Z" };
  }
  const at = Date.parse(value);
  if (at > now.getTime() + CLOCK_SKEW_MS) return { problem: "is in the future; give the UTC time you checked (Stockholm time with a Z is an hour or two ahead)" };
  if (at < now.getTime() - MAX_AGE_MS) return { problem: "is more than 14 days old; check the page again" };
  return { value: new Date(at).toISOString() };
}

function textList(raw, { field, max, itemMax, problems }) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > max) {
    problems.push(`${field}: must be a list of at most ${max} short texts`);
    return [];
  }
  const items = [];
  for (const [index, item] of raw.entries()) {
    const text = checkContractText(item, { max: itemMax });
    if (text.problem) problems.push(`${field}[${index}]: ${text.problem}`);
    else items.push(text.value);
  }
  return items;
}

// --- Costs over the same twelve months ---------------------------------------------

const round = (amount) => Math.round(amount);
const monthlyOf = (price) => (annualPrice(price).amount / 12);

const sum = (amounts) => amounts.reduce((total, amount) => total + amount, 0);

/**
 * What a monthly price comes to in the first twelve months, with introductory
 * months, other regular charges and one-time fees, and in a year `later`.
 */
function yearly(monthly, { intro = null, oneTimeFees = [], recurringFees = [] }) {
  const introMonths = intro ? Math.min(intro.months, 12) : 0;
  const regular = sum(recurringFees.map(monthlyOf)) * 12;
  const first = (intro ? intro.amount * introMonths : 0) + monthly * (12 - introMonths) + regular + sum(oneTimeFees.map(({ amount }) => amount));
  return { first, later: monthly * 12 + regular };
}

function marketModel(model) {
  if (model === "fixed") return "fixed";
  return MARKET_MODELS.has(model) ? "market" : null;
}

/**
 * An electricity option's twelve months. Market-priced contracts are compared
 * on what the supplier adds (markup and fees), which is all that differs
 * between them; their full cost is only an illustration with a sourced spot
 * price. Fixed-price contracts are known in full.
 */
function electricityYear(terms, { kwh, spotPrice }, charges = {}) {
  const model = marketModel(terms.priceModel);
  const none = { model, charges: null, total: null };
  if (!model || kwh === null || terms.monthlyFeeSek === undefined) return none;
  const fees = yearly(terms.monthlyFeeSek, charges);
  const year = (orePerKwh) => ({ amount: round((orePerKwh * kwh) / 100 + fees.first), later: round((orePerKwh * kwh) / 100 + fees.later) });
  if (model === "fixed") return terms.fixedPriceOrePerKwh === undefined ? none : { ...none, total: year(terms.fixedPriceOrePerKwh) };
  if (terms.markupOrePerKwh === undefined) return none;
  const total = spotPrice ? { amount: year(spotPrice.orePerKwh + terms.markupOrePerKwh).amount, certainty: "illustration" } : null;
  return { model, charges: year(terms.markupOrePerKwh), total };
}

/** The day a switch would take effect: when the term ends that notice is given for. */
function changeDay(contract, deadline, today) {
  const isNotice = ["notice_deadline", "cancellation_deadline"].includes(deadline?.kind);
  return isNotice && isIsoDate(contract.renewalDate) ? contract.renewalDate : deadline?.date ?? today;
}

// What isn't known when no price is saved for the time after today's price ends.
const AFTER_RENEWAL = t`the price after the renewal isn't known`;
const PRICE_ENDS = Object.freeze({
  discountEndDate: t`the price after the discount ends isn't known`,
  priceGuaranteeEndDate: t`the price after your price guarantee ends isn't known`,
  renewalDate: AFTER_RENEWAL,
});

/** When today's price ends, as far as the contract says: `{ date, unknown }`, or null. */
function priceEnd(contract, today, fields = Object.keys(PRICE_ENDS)) {
  const ends = fields.map((field) => ({ date: contract[field], unknown: PRICE_ENDS[field] })).filter(({ date }) => isIsoDate(date) && date >= today);
  return ends.sort((left, right) => left.date.localeCompare(right.date))[0] ?? null;
}

/**
 * What staying costs over the twelve months from `start`, or why that isn't
 * known. A contract that ends without renewing (`isOver`) is compared at
 * today's price.
 */
function currentSide(contract, { deadline, research, kwh, start, today }) {
  const { currentPrice, nextPrice } = contract;
  const unknown = (note, model) => ({ basis: null, amount: null, ...(model === undefined ? {} : { model }), note });
  const isChanging = deadline ? PRICE_CHANGE_KINDS.has(deadline.kind) : false;
  if (contract.category === "electricity") {
    if (nextPrice) return { basis: "total", amount: round(annualPrice(nextPrice).amount), certainty: "stated", model: null, note: "the price after the change you gave me" };
    const year = electricityYear(contract.terms ?? {}, { kwh, spotPrice: research.spotPrice });
    // A supplier's charges go on after a renewal. A fixed price and a discount don't.
    const end = priceEnd(contract, today, year.model === "market" ? ["discountEndDate", "priceGuaranteeEndDate"] : undefined);
    if (end && monthsBetween(start, end.date) < 12 && !endsForGood(contract, end)) return unknown(end.unknown, null);
    if (year.model === "market" && year.charges) return { basis: "charges", amount: year.charges.amount, certainty: "known", model: "market", total: year.total };
    const isOver = end !== null && endsForGood(contract, end) ? { isOver: true } : {};
    if (year.model === "fixed" && year.total) return { basis: "total", amount: year.total.amount, certainty: "known", model: "fixed", ...isOver };
    if (currentPrice) return { basis: "total", amount: round(annualPrice(currentPrice).amount), certainty: "stated", model: year.model, note: "from the price you gave me", ...isOver };
    return unknown(kwh === null ? t`your yearly use in kWh isn't known` : t`your current prices aren't all known`, year.model);
  }
  const end = priceEnd(contract, today) ?? (isChanging ? { date: start, unknown: afterDeadline(deadline) } : null);
  const isOver = end !== null && endsForGood(contract, end) && !nextPrice;
  const months = end === null ? (nextPrice ? 0 : 12) : isOver ? 12 : monthsBetween(start, end.date);
  if (months < 12 && !nextPrice) return unknown(end.unknown);
  if (months > 0 && !currentPrice) return unknown(t`your current price isn't known`);
  const amount = round((months > 0 ? monthlyOf(currentPrice) * months : 0) + (months < 12 ? monthlyOf(nextPrice) * (12 - months) : 0));
  return { basis: "total", amount, certainty: "stated", note: months === 0 ? "the price after the change" : "your current price", ...(isOver ? { isOver } : {}) };
}

/** Whole months from one date to a later one, twelve at most. */
function monthsBetween(from, to) {
  return Math.max(0, Math.min(12, Math.round(daysBetween(from, to) / (365 / 12))));
}

/** Whether the contract is over on the day its price ends. */
const endsForGood = ({ autoRenewal, renewalDate }, end) => autoRenewal === "no" && renewalDate === end.date;

const afterDeadline = ({ kind }) => ({ discount_end: PRICE_ENDS.discountEndDate, price_guarantee_end: PRICE_ENDS.priceGuaranteeEndDate })[kind] ?? AFTER_RENEWAL;

// Levels of cover by the words they are sold under, the least first.
const COVER_LEVELS = [
  [/\b(?:trafikforsakring|liikennevakuutus|third.party)/, /\b(?:halvforsakring|halvkasko|osakasko|peruskasko|suppea kasko|partial)|fire and theft/, /\b(?:helforsakring|helkasko|tayskasko|laajakasko|superkasko|comprehensive|fully comp)/],
  [/\b(?:bas|basic|perus\w*|suppea\w*)\b/, /\b(?:stor|utokad|laaja\w*|extended)\b/],
];

/** Whether the first cover is known to be less than the second. */
function isLessCover(theirs, mine) {
  const [their, my] = [theirs, mine].map((text) => tokens(text).join(" "));
  return COVER_LEVELS.some((levels) => {
    const level = (text) => levels.findLastIndex((pattern) => pattern.test(text));
    return level(their) >= 0 && level(their) < level(my);
  });
}

/** Whether two short texts name the same thing: "Router" and "Wifi-router ingår". */
function namesSameThing(left, right) {
  const [short, long] = [tokens(left), tokens(right)].sort((a, b) => a.length - b.length);
  return short.length > 0 && short.every((word) => long.some((other) => isFormOf(word, other) || isFormOf(other, word)));
}

/**
 * What stands between an offer and a like-for-like comparison with the
 * current contract: `gaps` to show, and `isDifferent` when it is something
 * else or offers less (a higher deductible, a slower line, less data, less
 * cover), which never makes it the one to recommend.
 */
function offerGaps(offer, contract, current) {
  const gaps = [];
  let isDifferent = offer.equivalence === "worse";
  const differs = (text) => {
    gaps.push(text);
    isDifferent = true;
  };
  const mine = contract.terms ?? {};
  const theirs = offer.terms;
  /** Both sides of a term, or null and a word about the side that lacks it. */
  const both = (key, name) => {
    if (theirs[key] !== undefined && mine[key] !== undefined) return [theirs[key], mine[key]];
    gaps.push(theirs[key] === undefined ? t`${name} not confirmed` : t`your own ${name} isn't saved, so I can't compare it`);
    return null;
  };
  const isLess = (pair) => pair !== null && pair[0] < pair[1];

  if (INSURANCE.has(contract.category)) {
    const [their, my] = both("deductible", t`deductible`) ?? [];
    if (their && their.currency !== my.currency) gaps.push(t`deductible in another currency`);
    else if (their && their.amount > my.amount) differs(t`higher deductible (${formatMoney(their)} vs ${formatMoney(my)})`);
    const cover = both("coverage", t`cover`);
    if (cover && isLessCover(...cover)) differs(t`less cover (${cover[0]} vs ${cover[1]})`);
  }
  if (contract.category === "broadband") {
    const speeds = both("downloadMbps", t`speed`);
    // One that uploads as fast as the user's line downloads is no slower, also when their own upload speed isn't saved.
    const isFastEnough = mine.uploadMbps === undefined && theirs.uploadMbps >= mine.downloadMbps;
    const uploads = speeds && !isFastEnough ? both("uploadMbps", t`upload speed`) : null;
    if (isLess(speeds) || isLess(uploads)) differs(t`slower than your current connection`);
  }
  if (contract.category === "mobile") {
    const data = both("dataGb", t`data allowance`)?.map((amount) => (amount === "unlimited" ? Infinity : amount)) ?? null;
    if (isLess(data)) differs(t`less data than now`);
  }
  if (contract.category === "gym") {
    const access = both("access", t`access`);
    if (access && !namesSameThing(...access)) gaps.push(t`access: ${access[0]}, yours is ${access[1]}`);
  }
  if (contract.category === "electricity") {
    const isOtherModel = current.model && offer.model && current.model !== offer.model;
    if (isOtherModel) differs(offer.model === "fixed" ? t`a fixed price, not market-linked like yours` : t`market-linked, not fixed like yours`);
    else if (offer.model === "market" && MARKET_MODELS.has(mine.priceModel) && theirs.priceModel !== mine.priceModel) {
      differs(theirs.priceModel === "spot" ? t`the market price hour by hour, yours is a monthly average` : t`a monthly average of the market price, yours goes hour by hour`);
    }
    // What a supplier adds to a market price is the same everywhere, unless the page names an area. A fixed price is for one.
    const isForArea = offer.model === "fixed" || (theirs.priceArea && mine.priceArea);
    const areas = isForArea && !isOtherModel ? both("priceArea", t`price area`) : null;
    if (areas && areas[0] !== areas[1]) differs(t`for price area ${areas[0]}, not your ${areas[1]}`);
    if (typeof mine.pricesIncludeVat !== "boolean") gaps.push(t`whether your current prices include VAT isn't known`);
    else if (isOtherVatBasis(offer, contract)) gaps.push(t`prices on a different VAT basis`);
  }
  for (const key of ["addOns", "includes"]) {
    const missing = (mine[key] ?? []).filter((item) => !(theirs[key] ?? []).some((other) => namesSameThing(item, other)));
    if (missing.length > 0) gaps.push(t`doesn't mention ${missing.join(", ")}, which you have now`);
  }
  if (offer.equivalence === "worse") gaps.push(t`less cover or service than now`);
  if (offer.equivalence === "unknown" && !gaps.includes(t`${t`cover`} not confirmed`)) gaps.push(t`cover or service not confirmed`);
  if (offer.evidence !== "unavailable" && offer.unstatedFees.length > 0) gaps.push(UNSTATED_FEES[offer.unstatedFees.join(" and ")]);
  if (offer.eligibility === "conditions_apply") gaps.push(t`conditions apply`);
  if (offer.eligibility === "unknown") gaps.push(t`who qualifies isn't confirmed`);
  if (offer.eligibility === "new_customers_only" && offer.isCurrentProvider) differs(t`only for new customers, and you already are one of theirs`);
  return { gaps, isDifferent };
}

const UNSTATED_FEES = Object.freeze({
  "one-time": t`start and other one-time fees not stated`,
  regular: t`invoice and other regular fees not stated`,
  "one-time and regular": t`fees not stated`,
});

const isOtherVatBasis = ({ terms }, contract) => [terms.pricesIncludeVat, contract.terms?.pricesIncludeVat].every((value) => typeof value === "boolean") && terms.pricesIncludeVat !== contract.terms.pricesIncludeVat;

/** An offer's first twelve months on the basis staying is known on, a year `later`, and a market price's whole cost as an illustration. */
function offerCost(offer, contract, { current, research, kwh, exitFee }) {
  if (offer.evidence === "unavailable") return { model: null, cost: null, illustration: null };
  const charges = { ...offer, oneTimeFees: [...offer.oneTimeFees, ...(exitFee ? [exitFee] : [])] };
  if (contract.category !== "electricity") {
    const year = offer.price ? yearly(monthlyOf(offer.price), charges) : null;
    return { model: null, cost: year && { basis: "total", amount: round(year.first), later: round(year.later) }, illustration: null };
  }
  const year = electricityYear(offer.terms, { kwh, spotPrice: research.spotPrice }, charges);
  const basis = current.basis === "charges" && year.model === "market" ? "charges" : "total";
  const figure = basis === "charges" ? year.charges : year.model === "fixed" ? year.total : null;
  return { model: year.model, cost: figure && { basis, ...figure }, illustration: year.model === "market" ? year.total : null };
}

/** A finished comparison: the current side, each offer with its cost and gaps, and the recommendation. */
export function compareContractOffers({ contract, research: input, deadline = null, origin = "chat", now }) {
  const { value: research, problems } = normalizeResearch(input, { contract, origin, now });
  if (problems.length > 0) return { ok: false, problems };
  const today = localDate(now);
  const start = changeDay(contract, deadline, today);
  const kwh = research.consumption?.kwh ?? contract.terms?.annualConsumptionKwh ?? null;
  const current = currentSide(contract, { deadline, research, kwh, start, today });
  const boundUntil = isIsoDate(contract.bindingEndDate) && contract.bindingEndDate > start && !research.currentExitFee ? contract.bindingEndDate : null;

  const offers = research.offers.map((found) => {
    const { model, cost, illustration } = offerCost(found, contract, { current, research, kwh, exitFee: research.currentExitFee });
    const offer = { ...found, model, isCurrentProvider: isSameProvider(found.provider, contract.provider) };
    const { gaps, isDifferent } = offerGaps(offer, contract, current);
    const isPriced = cost !== null && current.amount !== null && cost.basis === current.basis && !isOtherVatBasis(offer, contract);
    const likeForLike = isPriced && !isDifferent && gaps.length === 0;
    return {
      ...offer,
      cost: cost && { basis: cost.basis, amount: cost.amount },
      illustration,
      gaps,
      likeForLike,
      match: isDifferent ? "different" : likeForLike && ["published", "personalized_quote"].includes(offer.evidence) ? "comparable" : "incomplete",
      difference: isPriced ? current.amount - cost.amount : null,
      laterDifference: isPriced ? current.amount - cost.later : null,
    };
  });

  return {
    ok: true,
    comparison: {
      category: contract.category,
      currency: contractCurrency(contract),
      checkedAt: research.checkedAt,
      deadline,
      current,
      kwh,
      consumption: research.consumption ?? (kwh === null ? null : { kwh, source: "register", basis: null }),
      spotPrice: research.spotPrice,
      currentExitFee: research.currentExitFee,
      boundUntil,
      offers,
      recommendation: recommend(contract, current, offers, { boundUntil }),
      limitations: research.limitations,
      sources: research.sources,
    },
  };
}

/** The material difference for this contract: a fixed amount, such as 300 SEK, or 5 % a year, whichever is larger. */
export function materialThreshold(amount, currency) {
  return Math.max(MATERIAL[currency], Math.abs(amount ?? 0) * MATERIAL_SHARE);
}

/** Whether an offer costs no more than staying once its introductory months are over. */
const isLasting = ({ difference, laterDifference = difference }) => laterDifference >= 0;

/**
 * Fixed rules, in order:
 * - nothing to compare against (the price after the change is unknown):
 *   insufficient information;
 * - no priced alternative that offers at least as much: negotiate when the
 *   price is about to rise materially, otherwise insufficient information;
 * - no alternative materially cheaper: negotiate when the price is about to
 *   rise materially, otherwise keep;
 * - bound for longer, at an unknown cost of leaving: negotiate or keep too;
 * - a comparable offer from another company that is materially cheaper and
 *   stays so: consider switching;
 * - one that is cheaper only in its introductory months, or the current
 *   provider's own: negotiate;
 * - otherwise request a quote (and ask the current provider to match).
 */
export function recommend(contract, current, offers, { boundUntil = null } = {}) {
  const rise = contract.currentPrice && contract.nextPrice ? annualPrice(contract.nextPrice).amount - annualPrice(contract.currentPrice).amount : 0;
  const threshold = materialThreshold(current.amount ?? annualPrice(contract.currentPrice)?.amount, contractCurrency(contract));
  const risesMaterially = rise >= threshold;
  if (current.amount === null) return { kind: "insufficient_information", offer: null, reason: current.note };
  const priced = offers.filter((offer) => offer.difference !== null && offer.match !== "different").sort((left, right) => right.difference - left.difference);
  if (priced.length === 0) {
    return risesMaterially
      ? { kind: "negotiate", offer: null, reason: "your price is about to rise and I found no priced alternative" }
      : { kind: "insufficient_information", offer: null, reason: t`I found no alternative with a price I could compare` };
  }
  const [best] = priced;
  if (best.difference < threshold) {
    return risesMaterially
      ? { kind: "negotiate", offer: best.difference > 0 ? best.id : null, reason: "no alternative is clearly cheaper, but your price is about to rise" }
      : { kind: "keep", offer: null, reason: t`no alternative is clearly better for the same cover` };
  }
  if (boundUntil) {
    return risesMaterially
      ? { kind: "negotiate", offer: best.id, reason: "you're bound for longer, but your price is about to rise" }
      : { kind: "keep", offer: null, reason: t`leaving during the binding period may cost more than it saves` };
  }
  const isConfirmed = (offer) => offer.match === "comparable" && offer.difference >= threshold;
  const switchable = priced.find((offer) => isConfirmed(offer) && isLasting(offer) && !offer.isCurrentProvider);
  if (switchable) return { kind: "consider_switching", offer: switchable.id, reason: "a like-for-like offer is clearly cheaper" };
  if (best.isCurrentProvider) return { kind: "negotiate", offer: best.id, reason: "your provider's own price is lower now" };
  if (isConfirmed(best)) return { kind: "negotiate", offer: best.id, reason: "the lower price ends with the introductory months" };
  return { kind: "request_quote", offer: best.id, reason: "a lower price looks possible, but your own terms aren't confirmed" };
}

// --- Text ----------------------------------------------------------------------------

const evidenceText = ({ evidence, basis }) =>
  ({
    personalized_quote: t`your quote`,
    published: t`published price`,
    indicative: t`indicative, not a quote`,
    estimate: basis ? t`estimate: ${basis}` : t`estimate`,
  })[evidence];

function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function sourceLink(url) {
  return url === "user" ? t`from you` : `[${host(url)}](${url})`;
}

function offerName(offer) {
  return `${offer.provider}${offer.product ? `, ${offer.product}` : ""}`;
}

/** ", 299 SEK a month for 6 months, then …, including start fee 495 SEK and invoice fee 29 SEK a month". */
function chargesText({ intro, oneTimeFees, recurringFees = [] }, regular) {
  const fees = [...oneTimeFees.map((fee) => `${fee.label.toLowerCase()} ${formatMoney(fee)}`), ...recurringFees.map((fee) => `${fee.label.toLowerCase()} ${perPeriod(formatMoney(fee), fee.period)}`)];
  const introduction = intro && (intro.months === 1 ? t`${perPeriod(formatMoney(intro), "month")} for 1 month, then ${regular}` : t`${perPeriod(formatMoney(intro), "month")} for ${intro.months} months, then ${regular}`);
  return [introduction, fees.length > 0 && t`including ${fees.join(" + ")}`].map((part) => (part ? `, ${part}` : "")).join("");
}

function costText(offer, comparison) {
  const { currency } = comparison;
  const money = (amount) => formatMoney({ amount, currency });
  if (comparison.category === "electricity") {
    const { fixedPriceOrePerKwh, markupOrePerKwh, monthlyFeeSek } = offer.terms;
    const fee = perPeriod(money(monthlyFeeSek), "month");
    const unit = `${offer.model === "fixed" ? t`${formatPerKwh(fixedPriceOrePerKwh, currency)} fixed` : t`markup ${formatPerKwh(markupOrePerKwh, currency)}`}, ${fee}`;
    const charges = chargesText(offer, fee);
    if (!offer.cost) return `${unit}${charges}`;
    return `${offer.cost.basis === "charges" ? t`${money(offer.cost.amount)} a year on top of the market price` : t`about ${money(offer.cost.amount)} a year`} (${unit}${charges})`;
  }
  if (!offer.cost) return t`price not comparable`;
  return `${t`about ${money(offer.cost.amount)} over 12 months`}${chargesText(offer, formatPrice(offer.price))}`;
}

/**
 * The difference with staying, only for a like-for-like offer: plainly for a
 * published price or the user's own quote, and only as a condition for an
 * indicative figure or an estimate. What it is after the first year is said
 * when that is something else.
 */
function differenceText(offer, comparison) {
  if (!offer.likeForLike || offer.difference === null) return null;
  const { currency, current } = comparison;
  const { difference, laterDifference = difference } = offer;
  const small = materialThreshold(0, currency) / 6;
  const versus = current.basis === "charges" ? t`your supplier's charges` : current.isOver ? t`what you pay now` : t`staying`;
  const money = (value) => formatMoney({ amount: Math.abs(value), currency });
  let text = t`about the same as ${versus}`;
  if (Math.abs(difference) >= small) text = difference > 0 ? t`about ${money(difference)} less than ${versus}` : t`about ${money(difference)} more than ${versus}`;
  if (Math.abs(difference - laterDifference) >= small) {
    const amount = money(laterDifference);
    if (Math.abs(laterDifference) < small) text = t`${text} in the first year, then about the same`;
    else text = laterDifference > 0 ? t`${text} in the first year, then about ${amount} less a year` : t`${text} in the first year, then about ${amount} more a year`;
  }
  const plain = ["published", "personalized_quote"].includes(offer.evidence) || difference <= 0;
  return plain ? `${capitalize(text)}.` : t`If a quote matches it: ${text}.`;
}

/** One line per offer, as the user reads it. */
export function formatOfferLine(offer, comparison) {
  const parts = [offer.evidence === "unavailable" ? `${offerName(offer)}: ${t`no public price; ask for a quote`}.` : `${offerName(offer)}: ${costText(offer, comparison)} (${evidenceText(offer)}).`];
  const difference = differenceText(offer, comparison);
  if (difference) parts.push(difference);
  const notes = offer.gaps.map(retell);
  if (offer.binding?.months > 0) notes.push(t`${offer.binding.months}-month binding period`);
  if (offer.eligibility === "new_customers_only" && !offer.isCurrentProvider) notes.push(t`for new customers`);
  if (offer.noticePeriod) notes.push(describeNoticePeriod(offer.noticePeriod));
  notes.push(...offer.differences);
  if (comparison.category === "electricity" && offer.illustration && comparison.spotPrice) {
    notes.push(t`with ${formatPerKwh(comparison.spotPrice.orePerKwh, comparison.currency)} spot (${comparison.spotPrice.basis}) about ${formatMoney({ amount: offer.illustration.amount, currency: comparison.currency })} a year in all, an illustration, not a forecast`);
  }
  if (notes.length > 0) parts.push(`${capitalize(notes.join("; "))}.`);
  parts.push(sourceLink(offer.quoteLink ?? offer.source));
  return `- ${parts.join(" ")}`;
}

const MATCH_TEXT = Object.freeze({
  comparable: t`Comparable with what you have:`,
  incomplete: t`Not everything is confirmed:`,
  different: t`Not the same as what you have:`,
});

/** The offers under what they are, the cheapest first. A comparison from before offers were sorted has only `likeForLike` and `worse`. */
function offerLines(comparison) {
  const matchOf = ({ match, likeForLike, worse }) => match ?? (worse ? "different" : likeForLike ? "comparable" : "incomplete");
  const cheapestFirst = (left, right) => (right.difference ?? -Infinity) - (left.difference ?? -Infinity) || 0;
  return Object.entries(MATCH_TEXT).flatMap(([match, heading]) => {
    const offers = comparison.offers.filter((offer) => matchOf(offer) === match).sort(cheapestFirst);
    return offers.length > 0 ? [retell(heading), ...offers.map((offer) => formatOfferLine(offer, comparison))] : [];
  });
}

/** The current side in one sentence. */
export function formatCurrentLine(contract, comparison, { today }) {
  const pieces = [];
  if (contract.currentPrice) pieces.push(t`Now ${formatPrice(contract.currentPrice)}`);
  else if (contract.category === "electricity" && contract.terms?.priceModel) pieces.push(contract.terms.priceModel === "fixed" ? t`Now a fixed price` : t`Now a market-linked price`);
  if (contract.nextPrice) {
    const price = `${formatPrice(contract.nextPrice)}${contract.nextPrice.basis ? ` (${contract.nextPrice.basis})` : ""}`;
    if (isIsoDate(contract.discountEndDate)) pieces.push(t`after the discount ${price}`);
    else pieces.push(isIsoDate(contract.priceGuaranteeEndDate) ? t`after the price guarantee ${price}` : t`from the renewal ${price}`);
  }
  else if (comparison.current.amount === null && comparison.current.note) pieces.push(retell(comparison.current.note));
  if (comparison.current.basis === "charges") {
    pieces.push(t`your supplier adds about ${formatMoney({ amount: comparison.current.amount, currency: comparison.currency })} a year to the market price`);
  }
  if (comparison.category === "electricity" && comparison.consumption) {
    const { kwh, source, basis } = comparison.consumption;
    pieces.push(source === "assumption" ? t`assuming ${kwh} kWh a year (${basis})` : t`at ${kwh} kWh a year`);
  }
  return pieces.length > 0 ? `${capitalize(pieces.join("; "))}.` : null;
}

/** @param from the day it was made, when that isn't today */
export function formatRecommendation(contract, comparison, { from = null } = {}) {
  const advice = adviceText(contract, comparison);
  if (!advice) return t`I can't make a responsible recommendation yet: ${retell(comparison.recommendation.reason)}.`;
  return from ? t`My recommendation from ${from}: ${advice}` : t`My recommendation: ${advice}`;
}

function adviceText(contract, comparison) {
  const { kind, offer: offerId } = comparison.recommendation;
  const reason = retell(comparison.recommendation.reason);
  const offer = comparison.offers.find((candidate) => candidate.id === offerId);
  const { provider, nextPrice } = contract;
  switch (kind) {
    case "keep":
      return comparison.current.isOver ? t`ask ${provider} what a new contract costs; ${reason}.` : t`keep ${provider}; ${reason}.`;
    case "negotiate": {
      if (offer?.isCurrentProvider) return t`ask ${provider} for the price it offers now, which is lower than yours.`;
      if (!offer) return nextPrice ? t`ask ${provider} to extend your discount or lower the new price before you decide.` : t`ask ${provider} to lower your price before you decide.`;
      const request = nextPrice
        ? t`ask ${provider} to extend your discount or lower the new price, using ${offer.provider}'s offer as a reference.`
        : t`ask ${provider} to lower your price, using ${offer.provider}'s offer as a reference.`;
      return isLasting(offer) ? request : `${request} ${t`${offer.provider} costs more than staying once its introductory price ends.`}`;
    }
    case "request_quote":
      return t`request a quote from ${offer.provider}, then ask ${provider} whether it can match it.`;
    case "consider_switching":
      return INSURANCE.has(contract.category)
        ? t`consider switching to ${offerName(offer)}: it looks clearly cheaper for the same cover. Check the terms before you sign; I can't switch for you.`
        : t`consider switching to ${offerName(offer)}: it looks clearly cheaper for the same service. Check the terms before you sign; I can't switch for you.`;
    default:
      return null;
  }
}

/**
 * The comparison as Telegram lines: the current side, the offers, what the
 * evidence is, the recommendation and the sources with when they were checked.
 */
export function formatComparisonLines(contract, comparison, { today }) {
  const lines = [];
  const current = formatCurrentLine(contract, comparison, { today });
  if (current) lines.push(current);
  if (comparison.boundUntil) lines.push(t`You're bound to ${contract.provider} until ${formatContractDate(comparison.boundUntil, { today })}, and what leaving earlier costs isn't known.`);
  if (comparison.offers.length === 0) lines.push(t`I found no alternatives with a price I could check.`);
  else {
    lines.push("", t`Alternatives (checked ${formatContractDate(comparison.checkedAt.slice(0, 10), { today })}):`);
    lines.push(...offerLines(comparison));
    if (comparison.currentExitFee?.amount > 0) lines.push(t`Each includes the ${formatMoney({ amount: comparison.currentExitFee.amount, currency: comparison.currency })} it costs to leave ${contract.provider} now (${comparison.currentExitFee.basis}).`);
    if (!comparison.offers.some((offer) => offer.evidence === "personalized_quote")) {
      lines.push(INSURANCE.has(contract.category)
        ? t`None of these are personal quotes: insurers price by your details, which I don't send anywhere. Check cover and deductible before deciding.`
        : t`Check availability and the full terms before deciding.`);
    }
  }
  if (comparison.category === "electricity") {
    lines.push(t`Grid fees and energy tax are paid to your grid operator whichever supplier you pick, so they're left out.`);
  }
  lines.push("", formatRecommendation(contract, comparison));
  if (comparison.limitations.length > 0) lines.push(t`Limits: ${comparison.limitations.map((limitation) => limitation.replace(/[\s.;,:!?\u2026]+$/u, "")).join("; ")}.`);
  const extra = comparison.sources.filter((source) => !comparison.offers.some((offer) => offer.source === source.url));
  if (extra.length > 0) lines.push(t`Also checked: ${extra.map((source) => sourceLink(source.url)).join(", ")}`);
  return lines;
}

/** A reply for research the user asked for in chat. */
export function formatOfferReply(contract, comparison, { today }) {
  return [t`${describeContractName(contract)}: better offers?`, ...formatComparisonLines(contract, comparison, { today })].join("\n");
}

function capitalize(text) {
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
}

/** The terms an offer may carry for this category, for the research brief. */
export function offerTermKeys(category) {
  return Object.entries(TERM_FIELDS)
    .filter(([, spec]) => spec.categories.includes(category))
    .map(([key]) => key);
}
