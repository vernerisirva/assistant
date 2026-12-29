/**
 * The private contract register: insurance, electricity, broadband, mobile,
 * gym and other recurring contracts the user asked Hilla to keep track of.
 *
 * Contract details are private financial information, so the register is not
 * memory. It lives in its own folder under the ignored runtime state
 * (`<stateDir>/contracts/records/`), one owner-only file per contract in an
 * owner-only folder, and every change is written atomically under one
 * register lock. A record that cannot be read is reported and skipped, never
 * allowed to hide the others, and never overwritten by a later change.
 *
 * Nothing is stored without the user's yes. Every change is first returned as
 * a preview with a digest. The same change is committed only when it comes
 * back with that digest and the user's own approving reply, so what is stored
 * is exactly what they saw. Turning the renewal watch on or off for one
 * contract is the exception: it changes no contract details and runs on the
 * user's request.
 *
 * The register holds what a renewal decision needs and nothing more: no
 * identity, account, policy, card or registration numbers, no contact
 * details, no passwords, no links, no documents. Text that looks like any of
 * those, or like instructions, is refused rather than stored, and problems
 * name the field without echoing its value. Unknown values stay unknown
 * (null), and "none" records that a date does not apply.
 *
 * Electricity is kept by the parts of its price, and what it costs altogether
 * is worked out from them (electricity.mjs). A new monthly fee changes the fee
 * and nothing else, and is refused as the price of the whole.
 *
 * Nothing in this module cancels, switches, signs, buys or contacts anyone.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  NOTICE_UNITS,
  addDays,
  addMonths,
  contractKeyDates,
  daysBetween,
  describeNoticeLength,
  formatContractDate,
  isIsoDate,
  nextKeyDate,
  renewalDay,
} from "./contract-dates.mjs";
import { LEAST_PER_KWH, PRICE_DAYS, PRICE_PARTS, canBeWholeBill, openPriceDays, priceKind, pricePerKwh, settledOn, termSteps, termsOn, withTerms, yearOf } from "./electricity.mjs";
import { checkApproval } from "./shown-proposal.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";
import { cleanLine, comparableText, namesAccount, namesCredential, readsLikeInstructions } from "./text-safety.mjs";
import { isFormOf } from "./word-forms.mjs";
import { capital, retell, t } from "./wording.mjs";

export const CONTRACT_SCHEMA_VERSION = 1;
export const CONTRACT_ID_PATTERN = /^ct-[0-9a-f]{8}$/;
export const CONTRACT_ACTIONS = Object.freeze(["add", "update", "renew", "end", "remove", "monitor"]);

const INSURANCE = ["car_insurance", "home_insurance", "pet_insurance", "other_insurance"];
const INSURANCE_WORDS = ["insurance", "policy", "försäkring", "vakuutus"];
const SUBSCRIPTION_WORDS = ["subscription", "abonnemang", "prenumeration", "tilaus"];

/** What each kind is called, and the words the user may use for it; their other forms count too (word-forms.mjs). */
export const CONTRACT_CATEGORIES = Object.freeze({
  car_insurance: { label: t`Car insurance`, words: ["car", "vehicle", "bil", "fordon", "bilförsäkring", "trafikförsäkring", "auto", "autovakuutus", "liikennevakuutus", "kasko", ...INSURANCE_WORDS] },
  home_insurance: { label: t`Home insurance`, words: ["home", "house", "contents", "hem", "hus", "villa", "hemförsäkring", "villaförsäkring", "koti", "asunto", "kotivakuutus", ...INSURANCE_WORDS] },
  pet_insurance: {
    label: t`Pet insurance`,
    words: ["pet", "dog", "cat", "hund", "katt", "husdjur", "djurförsäkring", "hundförsäkring", "kattförsäkring", "koira", "kissa", "lemmikki", "lemmikkivakuutus", "koiravakuutus", "kissavakuutus", ...INSURANCE_WORDS],
  },
  other_insurance: { label: t`Insurance`, words: INSURANCE_WORDS },
  electricity: { label: t`Electricity`, words: ["electricity", "power", "energy", "el", "ström", "elavtal", "strömavtal", "elhandel", "elnät", "sähkö", "sähkösopimus", "sähkönsiirto"] },
  broadband: { label: t`Broadband`, words: ["broadband", "internet", "fiber", "fibre", "bredband", "netti", "nettiliittymä", "laajakaista", "valokuitu", "wifi"] },
  mobile: {
    label: t`Mobile`,
    words: ["mobile", "phone", "cell", "mobil", "telefon", "mobilabonnemang", "mobilavtal", "sim", "abonnemang", "liittymä", "puhelin", "kännykkä", "puhelinliittymä", "matkapuhelinliittymä"],
  },
  gym: { label: t`Gym`, words: ["gym", "membership", "gymkort", "träning", "träningskort", "medlemskap", "kuntosali", "sali", "salikortti", "jäsenyys"] },
  streaming: { label: t`Streaming`, words: ["streaming", "tv", "music", "film", "musik", "strömning", "strömningstjänst", "suoratoisto", "suoratoistopalvelu", "musiikki", "elokuva", ...SUBSCRIPTION_WORDS] },
  other: { label: t`Subscription`, words: ["medlemskap", "jäsenyys", ...SUBSCRIPTION_WORDS] },
});
/** Kinds for what has no kind of its own, and the ones it may turn out to be. */
const GENERAL_KINDS = Object.freeze({ other_insurance: INSURANCE, other: ["broadband", "mobile", "gym", "streaming"] });

export const PRICE_PERIODS = Object.freeze({ month: 12, quarter: 4, year: 1 });
export const CURRENCIES = Object.freeze(["SEK", "EUR", "NOK", "DKK", "USD", "GBP"]);
const AUTO_RENEWAL = ["yes", "no", "unknown"];
const SOURCE_TYPES = ["user_message", "document", "screenshot"];
const END_REASONS = ["cancelled", "switched", "expired", "other"];

/** The user-editable fields, in display order. */
export const CONTRACT_FIELDS = Object.freeze([
  "category",
  "provider",
  "product",
  "label",
  "startDate",
  "renewalDate",
  "autoRenewal",
  "bindingEndDate",
  "discountEndDate",
  "priceGuaranteeEndDate",
  "cancellationDeadline",
  "noticePeriod",
  "currentPrice",
  "nextPrice",
  "terms",
  "nextTerms",
  "notes",
  "source",
]);
const DATE_FIELDS = ["startDate", "renewalDate", "bindingEndDate", "discountEndDate", "priceGuaranteeEndDate", "cancellationDeadline"];
const TERM_DATES = ["bindingEndDate", "discountEndDate", "priceGuaranteeEndDate", "cancellationDeadline"];

export const FIELD_LABELS = Object.freeze({
  category: "Type",
  provider: "Provider",
  product: "Product",
  label: "Label",
  startDate: "Started",
  renewalDate: "Renewal date",
  autoRenewal: "Renews automatically",
  bindingEndDate: "Binding period ends",
  discountEndDate: "Discount ends",
  priceGuaranteeEndDate: "Price guarantee ends",
  cancellationDeadline: "Last day to cancel",
  noticePeriod: "Notice period",
  currentPrice: "Price",
  nextPrice: "Price after the change",
  terms: "Terms",
  nextTerms: "Price after the change",
  notes: "Notes",
  source: "Source",
  status: "Status",
  monitoring: "Renewal watch",
});

/**
 * Terms a comparison can use, per category. Anything else belongs in notes,
 * or nowhere: the register keeps what a renewal decision needs.
 */
export const TERM_FIELDS = Object.freeze({
  coverage: { kind: "text", max: 80, categories: INSURANCE, label: "Coverage" },
  deductible: { kind: "money", categories: INSURANCE, label: "Deductible" },
  addOns: { kind: "list", max: 6, itemMax: 60, categories: INSURANCE, label: "Add-ons" },
  insuredItem: { kind: "text", max: 60, categories: INSURANCE, label: "Insured" },
  agreement: { kind: "enum", values: ["supply", "grid"], categories: ["electricity"], label: "Agreement" },
  // The prices per kWh are in hundredths of the contract's currency, and the monthly fee is in that currency.
  currency: { kind: "enum", values: ["SEK", "EUR"], categories: ["electricity"], label: "Currency" },
  priceModel: { kind: "enum", values: ["fixed", "variable", "spot"], categories: ["electricity"], label: "Price model" },
  fixedPriceOrePerKwh: { kind: "number", min: 0, max: 1000, categories: ["electricity"], label: "Fixed price", unit: "per_kwh" },
  markupOrePerKwh: { kind: "number", min: 0, max: 500, categories: ["electricity"], label: "Markup", unit: "per_kwh" },
  monthlyFeeSek: { kind: "number", min: 0, max: 2000, categories: ["electricity"], label: "Monthly fee", unit: "currency" },
  pricesIncludeVat: { kind: "boolean", categories: ["electricity"], label: "Prices include VAT" },
  annualConsumptionKwh: { kind: "integer", min: 100, max: 200_000, categories: ["electricity"], label: "Yearly use", unit: "kWh" },
  priceArea: { kind: "enum", values: ["SE1", "SE2", "SE3", "SE4", "FI"], categories: ["electricity"], label: "Price area" },
  downloadMbps: { kind: "number", min: 0.1, max: 100_000, categories: ["broadband", "mobile"], label: "Download", unit: "Mbit/s" },
  uploadMbps: { kind: "number", min: 0.1, max: 100_000, categories: ["broadband", "mobile"], label: "Upload", unit: "Mbit/s" },
  dataGb: { kind: "data", categories: ["mobile"], label: "Data" },
  access: { kind: "text", max: 80, categories: ["gym"], label: "Access" },
  includes: { kind: "list", max: 6, itemMax: 60, categories: ["electricity", "broadband", "mobile", "gym", "streaming", "other"], label: "Includes" },
});

// --- Free text ---------------------------------------------------------------

// The words are read as `comparableText` gives them: lower case, no accents, look-alike letters made Latin.
const ISO_DATES = /\b\d{4}-\d{2}-\d{2}\b/g;
// Eight or more digits in a row, allowing single spaces, dots or dashes:
// personal identity, account, card, policy and phone numbers all look like this.
const LONG_NUMBER = /\d(?:[\s.-]?\d){7,}/;
const IDENTIFIER_WORDS =
  /\b(?:(?:person|samordnings|pass)num(?:mer|ret|ren)\w*|henkilotunnu\w*|hetu|social security|ssn|passport|id[- ]?(?:number|nummer|card|kort)|(?:policy|customer|client|account|member(?:ship)?|contract|agreement|order|invoice|reference|ref) ?(?:no|nr|numbers?|id)|(?:forsakrings|kund|konto|avtals|medlems|order|faktura|referens|kort|bank|clearing)(?:num(?:mer|ret|ren)\w*|nr)|(?:asiakas|vakuutus|tili|sopimus|jasen|lasku)(?:numero\w*|nro)|iban|bic|swift|bankgiro|plusgiro|ocr)\b/;
const CREDENTIAL_WORDS =
  /\b(?:password|passcode|losenord|salasana|pin(?:[- ]?(?:kod|code|koodi))?|bankid|login|log-?in|logga in|inloggning|anvandarnamn|username|tokens?|cvc|cvv|security code|sakerhetskod)\b/;
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const LINK = /https?:\/\/|\bwww\./i;
const PHONE = /(?:\+|00)\d[\d\s-]{6,}\d/;
// Swedish (ABC 123, ABC 12A) and Finnish (ABC-123) registration plates, in capitals.
const PLATE = /\b(?!(?:SEK|EUR|NOK|DKK|USD|GBP|KWH|MWH|VAT|BMW|KIA|BYD|AMG|GMC)\b)[A-ZÅÄÖ]{3} ?\d{2}[A-Z\d]\b|\b[A-ZÅÄÖ]{2,3}-\d{1,3}\b/;
// "89,90 e" and "5 e/kk" are prices; a "BMW 330e" is not.
const MONEY_TEXT = /\d[\d\s.,]*\s?(?:kr|kronor|sek|eur|euro(?:a|n|s)?|nok|dkk|usd|gbp|ore|snt|senttia)\b|\d ?e\/|\d[.,]\d{2} ?e\b|\d ?:-|\d[\d\s.,]*\s?[€$£]|[€$£]\s?\d/;

// Each rule gets the cleaned text, and the same text in its comparable form.
const TEXT_RULES = [
  [(text, seen) => LINK.test(seen), "leave links out; the register keeps no links"],
  [(text, seen) => EMAIL.test(seen), "leave email addresses out"],
  [(text, seen) => CREDENTIAL_WORDS.test(seen) || namesCredential(text), "leave passwords, codes and login details out"],
  [(text, seen) => IDENTIFIER_WORDS.test(seen), "leave identity, policy, customer, account and card numbers out"],
  [(text, seen) => LONG_NUMBER.test(seen.replace(ISO_DATES, " ")) || PHONE.test(seen), "looks like an identity, account, card, policy or phone number; leave it out"],
  [namesAccount, "leave identity, policy, customer, account and card numbers out"],
  [(text) => PLATE.test(text), "looks like a registration number; leave it out"],
  [(text, seen) => MONEY_TEXT.test(seen), "put prices and fees in their price fields, not in text"],
];

/** One line of stored text, or a problem. The problem never repeats the text itself. */
export function checkContractText(value, { max }) {
  if (typeof value !== "string") return { problem: "must be text" };
  const text = cleanLine(value);
  if (!text) return { problem: "is empty" };
  if (text.length > max) return { problem: `is longer than ${max} characters` };
  const seen = comparableText(text);
  for (const [breaks, message] of TEXT_RULES) {
    if (breaks(text, seen)) return { problem: message };
  }
  if (readsLikeInstructions(value)) return { problem: "reads like instructions, not contract facts; leave it out" };
  return { value: text };
}

// --- Normalizing input ----------------------------------------------------------

/**
 * Checks and normalizes contract fields. With `complete`, the result is a
 * whole contract (category and provider required, absent fields unknown);
 * otherwise only the given fields are returned, as a change. Problems name
 * the field and never echo its value.
 */
export function normalizeContractFields(input, { complete = false, category: knownCategory } = {}) {
  const problems = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { value: null, problems: ["the contract must be a JSON object"] };
  for (const key of Object.keys(input)) {
    if (!CONTRACT_FIELDS.includes(key)) problems.push(`${key}: unknown field (allowed: ${CONTRACT_FIELDS.join(", ")})`);
  }
  const has = (key) => Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined;
  const value = {};
  const set = (key, result) => {
    if (result.problem) problems.push(`${key}: ${result.problem}`);
    else value[key] = result.value;
  };

  if (has("category")) set("category", CONTRACT_CATEGORIES[input.category] ? { value: input.category } : { problem: `must be one of ${Object.keys(CONTRACT_CATEGORIES).join(", ")}` });
  else if (complete) problems.push("category: is required");
  if (has("provider")) set("provider", checkContractText(input.provider, { max: 60 }));
  else if (complete) problems.push("provider: is required");
  for (const [key, max] of [["product", 80], ["label", 40], ["notes", 200]]) {
    if (has(key)) set(key, input[key] === null ? { value: null } : checkContractText(input[key], { max }));
  }
  for (const key of DATE_FIELDS) {
    if (has(key)) set(key, normalizeDate(input[key], { allowNone: key !== "startDate" }));
  }
  if (has("autoRenewal")) set("autoRenewal", AUTO_RENEWAL.includes(input.autoRenewal) ? { value: input.autoRenewal } : { problem: `must be ${AUTO_RENEWAL.join(", ")}` });
  if (has("noticePeriod")) set("noticePeriod", normalizeNoticePeriod(input.noticePeriod));
  if (has("currentPrice")) set("currentPrice", normalizePrice(input.currentPrice));
  if (has("nextPrice")) set("nextPrice", normalizePrice(input.nextPrice, { basis: true }));
  if (has("source")) set("source", normalizeSource(input.source));

  const category = value.category ?? knownCategory;
  if (has("terms")) set("terms", normalizeTerms(input.terms, category));
  if (has("nextTerms")) set("nextTerms", normalizeNextTerms(input.nextTerms, category));

  if (complete) {
    for (const key of CONTRACT_FIELDS) if (!(key in value)) value[key] = defaultFieldValue(key);
  }
  return { value, problems };
}

function defaultFieldValue(key) {
  if (key === "autoRenewal") return "unknown";
  if (key === "terms") return {};
  if (key === "source") return { type: "user_message", document: null };
  return null;
}

function normalizeDate(value, { allowNone }) {
  if (value === null) return { value: null };
  if (allowNone && value === "none") return { value: "none" };
  if (isIsoDate(value)) return { value };
  return { problem: `must be a YYYY-MM-DD date${allowNone ? ', "none" when it does not apply,' : ""} or null when unknown` };
}

function normalizeNoticePeriod(value) {
  if (value === null) return { value: null };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { problem: "must be {value, unit, verified} or null when unknown" };
  const extra = Object.keys(value).filter((key) => !["value", "unit", "verified"].includes(key));
  if (extra.length > 0) return { problem: `unknown keys ${extra.join(", ")}` };
  if (!NOTICE_UNITS.includes(value.unit)) return { problem: `unit must be ${NOTICE_UNITS.join(", ")}` };
  const max = value.unit === "days" ? 365 : 24;
  if (!Number.isInteger(value.value) || value.value < 1 || value.value > max) return { problem: `value must be a whole number from 1 to ${max}` };
  if (value.verified !== undefined && typeof value.verified !== "boolean") return { problem: "verified must be true or false" };
  return { value: { value: value.value, unit: value.unit, verified: value.verified === true } };
}

function normalizeMoney(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { problem: "must be {amount, currency}" };
  if (typeof value.amount !== "number" || !Number.isFinite(value.amount) || value.amount < 0 || value.amount > 1_000_000) {
    return { problem: "amount must be a number from 0 to 1000000" };
  }
  const currency = value.currency ?? "SEK";
  if (!CURRENCIES.includes(currency)) return { problem: `currency must be ${CURRENCIES.join(", ")}` };
  return { value: { amount: Math.round(value.amount * 100) / 100, currency } };
}

function normalizePrice(value, { basis = false } = {}) {
  if (value === null) return { value: null };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { problem: "must be {amount, currency, period} or null when unknown" };
  const allowed = ["amount", "currency", "period", ...(basis ? ["basis"] : [])];
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length > 0) return { problem: `unknown keys ${extra.join(", ")}` };
  const money = normalizeMoney(value);
  if (money.problem) return money;
  if (!PRICE_PERIODS[value.period]) return { problem: `period must be ${Object.keys(PRICE_PERIODS).join(", ")}` };
  const price = { ...money.value, period: value.period };
  if (basis) {
    if (value.basis === undefined || value.basis === null) price.basis = null;
    else {
      const text = checkContractText(value.basis, { max: 60 });
      if (text.problem) return { problem: `basis ${text.problem}` };
      price.basis = text.value;
    }
  }
  return { value: price };
}

function normalizeSource(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { problem: "must be {type, document}" };
  const extra = Object.keys(value).filter((key) => !["type", "document"].includes(key));
  if (extra.length > 0) return { problem: `unknown keys ${extra.join(", ")}` };
  if (!SOURCE_TYPES.includes(value.type)) return { problem: `type must be ${SOURCE_TYPES.join(", ")}` };
  if (value.document === undefined || value.document === null) return { value: { type: value.type, document: null } };
  const text = checkContractText(value.document, { max: 60 });
  return text.problem ? { problem: `document ${text.problem}` } : { value: { type: value.type, document: text.value } };
}

function normalizeTerms(value, category) {
  if (value === null) return { value: {} };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { problem: "must be an object" };
  if (!category) return { problem: "need the contract's category" };
  const allowed = Object.entries(TERM_FIELDS).filter(([, spec]) => spec.categories.includes(category)).map(([key]) => key);
  const terms = {};
  for (const [key, raw] of Object.entries(value)) {
    const spec = TERM_FIELDS[key];
    if (!spec || !spec.categories.includes(category)) return { problem: `${key} is not a term for ${category} (allowed: ${allowed.join(", ") || "none"})` };
    if (raw === null) continue;
    const result = normalizeTerm(raw, spec);
    if (result.problem) return { problem: `${key} ${result.problem}` };
    terms[key] = result.value;
  }
  return { value: terms };
}

/** What of an electricity price changes, by the name of the date it changes on. */
function normalizeNextTerms(value, category) {
  if (value === null) return { value: null };
  if (category !== "electricity") return { problem: "are for electricity only; the later price of anything else is nextPrice" };
  if (typeof value !== "object" || Array.isArray(value)) return { problem: `must be the parts that change, by the date they change on, such as ${NEXT_TERMS_EXAMPLE}, or null` };
  const next = {};
  for (const [field, parts] of Object.entries(value)) {
    if (!PRICE_DAYS.includes(field)) return { problem: `${field} is not a date a price changes on (allowed: ${PRICE_DAYS.join(", ")})` };
    const other = Object.keys(parts ?? {}).find((part) => !PRICE_PARTS.includes(part));
    if (other !== undefined) return { problem: `${other} is not a part of the price (allowed: ${PRICE_PARTS.join(", ")}); anything else belongs in terms` };
    const terms = normalizeTerms(parts, category);
    if (terms.problem) return { problem: `${field}: ${terms.problem}` };
    if (Object.keys(terms.value).length > 0) next[field] = terms.value;
  }
  return { value: Object.keys(next).length > 0 ? next : null };
}
const NEXT_TERMS_EXAMPLE = '{"discountEndDate": {"monthlyFeeSek": 69}}';

function normalizeTerm(raw, spec) {
  switch (spec.kind) {
    case "text":
      return checkContractText(raw, { max: spec.max });
    case "money":
      return normalizeMoney(raw);
    case "enum":
      return spec.values.includes(raw) ? { value: raw } : { problem: `must be ${spec.values.join(", ")}` };
    case "boolean":
      return typeof raw === "boolean" ? { value: raw } : { problem: "must be true or false" };
    case "number":
    case "integer": {
      const ok = typeof raw === "number" && Number.isFinite(raw) && raw >= spec.min && raw <= spec.max && (spec.kind === "number" || Number.isInteger(raw));
      return ok ? { value: raw } : { problem: `must be a ${spec.kind === "integer" ? "whole number" : "number"} from ${spec.min} to ${spec.max}` };
    }
    case "data":
      if (raw === "unlimited") return { value: raw };
      return typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= 10_000 ? { value: raw } : { problem: 'must be a number of GB or "unlimited"' };
    case "list": {
      if (!Array.isArray(raw) || raw.length > spec.max) return { problem: `must be a list of at most ${spec.max} short items` };
      const items = [];
      for (const item of raw) {
        const text = checkContractText(item, { max: spec.itemMax });
        if (text.problem) return { problem: `item ${text.problem}` };
        items.push(text.value);
      }
      return { value: items };
    }
    default:
      return { problem: "has an unknown kind" };
  }
}

/** Problems with the contract as a whole: dates in an impossible order, mixed currencies. */
export function contractConsistencyProblems(fields) {
  const problems = [];
  const date = (key) => (isIsoDate(fields[key]) ? fields[key] : null);
  if (date("startDate") && date("renewalDate") && date("startDate") >= date("renewalDate")) {
    problems.push("startDate: must be before renewalDate");
  }
  if (date("cancellationDeadline") && date("renewalDate") && date("cancellationDeadline") > date("renewalDate")) {
    problems.push("cancellationDeadline: is after renewalDate; check which date is which");
  }
  if (fields.currentPrice && fields.nextPrice && fields.currentPrice.currency !== fields.nextPrice.currency) {
    problems.push("nextPrice: must use the same currency as currentPrice");
  }
  if (fields.terms?.currency && fields.terms.currency !== contractCurrency(fields)) problems.push("terms.currency: must be the currency of the prices");
  for (const field of Object.keys(fields.nextTerms ?? {})) {
    if (fields[field] === "none") problems.push(`nextTerms.${field}: that date is "none", so nothing changes on it; send nextTerms too (null when no change is left)`);
  }
  return problems;
}

/** What is wrong with a price per kWh, of a contract or of an offer: `[{ part, problem }]`. */
export function perKwhProblems(terms, currency) {
  const { fixedPriceOrePerKwh, markupOrePerKwh } = terms;
  const kind = priceKind(terms);
  return [
    kind === "fixed" && markupOrePerKwh !== undefined && { part: "markupOrePerKwh", problem: "a fixed price has no markup; give one price per kWh in fixedPriceOrePerKwh" },
    kind === "market" && fixedPriceOrePerKwh !== undefined && { part: "fixedPriceOrePerKwh", problem: "is for the priceModel fixed; what a supplier adds to a market price is markupOrePerKwh" },
    fixedPriceOrePerKwh < LEAST_PER_KWH[currency] && { part: "fixedPriceOrePerKwh", problem: "is in hundredths, so 0,94 SEK a kWh is 94 (and 0,094 EUR is 9.4, with terms.currency EUR)" },
  ].filter(Boolean);
}

/**
 * What is wrong with the price of electricity in a change that is about to be saved. `given` is what the change itself says,
 * and `before` the contract it is made to: nothing saved earlier is held against the user.
 */
function electricityPriceProblems(next, given, before = null) {
  if (next.category !== "electricity") return [];
  const problems = [];
  const currency = contractCurrency(next);
  const isAboutParts = Boolean(given.terms || given.nextTerms);
  if (isAboutParts && next.terms.priceArea === "FI" && currency !== "EUR") problems.push("terms.currency: a contract in Finland is in EUR, with its prices per kWh in cents");
  for (const { field, terms } of isAboutParts ? termSteps(next) : []) {
    for (const { part, problem } of perKwhProblems(terms, currency)) problems.push(`${field === null ? "terms" : `nextTerms.${field}`}.${part}: ${problem}`);
  }
  const isTooLittle = (price, other) => {
    const { amount } = annualPrice(price);
    return !canBeWholeBill(amount, next.terms, currency) || (other && amount < annualPrice(other).amount / 3);
  };
  const [currentPrice, nextPrice] = [given.currentPrice, given.nextPrice].map((price) => (price && typeof price === "object" ? price : null));
  if (currentPrice && isKnownByParts(next)) {
    problems.push("currentPrice: leave it out; what electricity costs is worked out from its price per kWh, monthly fee and yearly use in terms");
  } else if (currentPrice && isTooLittle(currentPrice, before?.currentPrice)) {
    problems.push("currentPrice: is too little to be what electricity costs altogether; a monthly fee is terms.monthlyFeeSek, and changes nothing else");
  }
  if (nextPrice && (pricePerKwh(next.terms) !== undefined || isTooLittle(nextPrice, next.currentPrice))) {
    problems.push(`nextPrice: give only the part that changes, in nextTerms, such as ${NEXT_TERMS_EXAMPLE} for a new monthly fee; the rest stays as it is`);
  }
  return problems;
}

const hasPriceParts = (terms) => PRICE_PARTS.some((part) => terms?.[part] !== undefined);

/** Whether what a contract costs follows from the parts of its price. */
function isKnownByParts(fields) {
  const currency = contractCurrency(fields);
  return fields.category === "electricity" && TERM_FIELDS.currency.values.includes(currency) && yearOf(fields.terms, { currency }).amount !== null;
}

/** The price of the whole goes once it follows from the parts, since it would soon be another. They keep its currency. */
function pricedByParts(next) {
  if (next.category !== "electricity") return { ...next, nextTerms: null };
  if (!isKnownByParts(next)) return next;
  const currency = contractCurrency(next);
  return { ...next, terms: currency === "SEK" ? next.terms : { ...next.terms, currency }, currentPrice: null, nextPrice: null };
}

// --- Records ---------------------------------------------------------------------

export function newContractId(random = randomBytes) {
  return `ct-${random(4).toString("hex")}`;
}

/** A canonical, order-independent digest. */
export function changeDigest(action, { id = null, revision = 0, payload }) {
  return createHash("sha256").update(canonicalJson({ action, id, revision, payload })).digest("hex").slice(0, 16);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Field-by-field differences between two versions, as `{ field, from, to }`. */
export function changedFields(before, after) {
  return CONTRACT_FIELDS.filter((key) => canonicalJson(before[key]) !== canonicalJson(after[key])).map((key) => ({
    field: key,
    from: before[key] ?? null,
    to: after[key] ?? null,
  }));
}

const HISTORY_KINDS = new Set(["created", "updated", "renewed", "ended", "monitoring"]);
const isTimestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const isTimestampOrNull = (value) => value === null || isTimestamp(value);

/** A stored record is checked as strictly as new input, so a damaged or hand-edited file is reported, never half-used. */
function parseStoredRecord(document, expectedId) {
  if (!document || typeof document !== "object" || Array.isArray(document)) throw new Error("is not a JSON object");
  if (document.schemaVersion !== CONTRACT_SCHEMA_VERSION) throw new Error(`has unsupported schema version ${document.schemaVersion}`);
  if (document.id !== expectedId) throw new Error("has an id that does not match its file name");
  if (!["active", "ended"].includes(document.status)) throw new Error("has an unknown status");
  if (!Number.isInteger(document.revision) || document.revision < 1) throw new Error("has no valid revision");
  if (!isTimestamp(document.createdAt) || !isTimestamp(document.updatedAt)) throw new Error("has invalid timestamps");
  const monitoring = document.monitoring;
  if (!monitoring || typeof monitoring.enabled !== "boolean" || !isTimestampOrNull(monitoring.since) || !(monitoring.until === null || isIsoDate(monitoring.until))) {
    throw new Error("has no valid monitoring setting");
  }
  if (!(document.endedOn === null || isIsoDate(document.endedOn)) || !(document.endReason === null || END_REASONS.includes(document.endReason))) {
    throw new Error("has an invalid end");
  }
  if (!Array.isArray(document.history) || document.history.length === 0) throw new Error("has no history");
  for (const entry of document.history) {
    const valid =
      entry &&
      typeof entry === "object" &&
      isTimestamp(entry.at) &&
      Number.isInteger(entry.revision) &&
      HISTORY_KINDS.has(entry.kind) &&
      Array.isArray(entry.changes) &&
      entry.changes.every((change) => change && typeof change.field === "string") &&
      (entry.reason === null || !checkContractText(entry.reason, { max: 200 }).problem);
    if (!valid) throw new Error("has a malformed history entry");
  }
  const fields = Object.fromEntries(CONTRACT_FIELDS.map((key) => [key, document[key]]));
  const { problems } = normalizeContractFields(fields, { complete: true });
  const consistency = contractConsistencyProblems(fields);
  if (problems.length > 0 || consistency.length > 0) throw new Error(`has invalid fields (${[...problems, ...consistency].map((problem) => problem.split(":")[0]).join(", ")})`);
  return document;
}

// --- Store -----------------------------------------------------------------------

export function resolveContractsDir(stateDir) {
  if (!stateDir) throw new Error("A state directory is required for the contract register.");
  return join(stateDir, "contracts");
}

/**
 * The register on disk. Folders are owner-only (0700) and record files
 * owner-only (0600); both are re-applied on every write. Writes replace a
 * file atomically, and `withLock` serializes read-check-write cycles across
 * processes.
 */
export function createContractStore({ stateDir, lockTimeoutMs }) {
  const root = resolveContractsDir(stateDir);
  const recordsDir = join(root, "records");
  const recordPath = (id) => join(recordsDir, `${requireContractId(id)}.json`);

  function ensurePrivateDirs() {
    for (const dir of [root, recordsDir]) ensurePrivateDir(dir, { base: dirname(root) });
  }

  const refuseLinkedFolder = (dir) => assertPlainDir(dir, { base: dirname(root) });

  function read(id) {
    const path = recordPath(id);
    if (!existsSync(path) && !isLink(path)) {
      const missing = new Error(`No contract with id ${id}.`);
      missing.code = "CONTRACT_NOT_FOUND";
      throw missing;
    }
    refuseLinkedFolder(root);
    refuseLinkedFolder(recordsDir);
    if (!lstatSync(path).isFile()) throw unreadableRecord(id, "is not a regular file");
    let document;
    try {
      document = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw unreadableRecord(id, "is not valid JSON");
    }
    try {
      return parseStoredRecord(document, id);
    } catch (error) {
      throw unreadableRecord(id, error.message);
    }
  }

  /** Unreadable files are reported, never allowed to hide the other contracts. */
  function listWithIssues() {
    refuseLinkedFolder(root);
    if (!existsSync(recordsDir)) return { records: [], issues: [] };
    refuseLinkedFolder(recordsDir);
    const records = [];
    const issues = [];
    for (const name of readdirSync(recordsDir).filter((entry) => entry.endsWith(".json")).sort()) {
      const id = name.slice(0, -".json".length);
      if (!CONTRACT_ID_PATTERN.test(id)) {
        issues.push({ file: name, id: null, message: `Contract record file ${name} has an unexpected file name.`, reason: "has an unexpected file name" });
        continue;
      }
      try {
        records.push(read(id));
      } catch (error) {
        issues.push({ file: name, id, message: error.message, reason: error.reason ?? "could not be read" });
      }
    }
    return { records, issues };
  }

  function write(record) {
    ensurePrivateDirs();
    writeFileAtomicSync(recordPath(record.id), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    return record;
  }

  function remove(id) {
    rmSync(recordPath(id), { force: true });
  }

  function withLock(fn) {
    ensurePrivateDirs();
    return withFileLockSync(join(root, "register"), fn, lockTimeoutMs === undefined ? {} : { timeoutMs: lockTimeoutMs });
  }

  /** Folders or files that someone other than the owner could read. */
  function permissionProblems() {
    const problems = [];
    const check = (path, expected) => {
      if (!existsSync(path) && !isLink(path)) return;
      const mode = lstatSync(path).mode & 0o777;
      if (mode & 0o077) problems.push({ path: relative(dirname(root), path), mode: mode.toString(8).padStart(4, "0"), expected });
    };
    check(root, "0700");
    check(recordsDir, "0700");
    if (existsSync(recordsDir)) {
      for (const name of readdirSync(recordsDir).filter((entry) => entry.endsWith(".json"))) check(join(recordsDir, name), "0600");
    }
    return problems;
  }

  return { root, recordsDir, read, listWithIssues, write, remove, withLock, permissionProblems, exists: (id) => existsSync(recordPath(id)) };
}

export function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Creates an owner-only (0700) folder, or re-applies that mode to an existing
 * one. The register reads and writes only its own files: a symbolic link or
 * anything but a plain folder in its place is refused, never followed.
 */
export function ensurePrivateDir(dir, { base }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertPlainDir(dir, { base });
  chmodSync(dir, 0o700);
}

export function assertPlainDir(dir, { base }) {
  if ((existsSync(dir) || isLink(dir)) && !lstatSync(dir).isDirectory()) {
    throw new Error(`The contract register folder ${relative(base, dir)} is not a plain folder; refusing to use it.`);
  }
}

function requireContractId(id) {
  if (typeof id !== "string" || !CONTRACT_ID_PATTERN.test(id)) throw new Error("A contract id looks like ct-1a2b3c4d.");
  return id;
}

function unreadableRecord(id, reason) {
  const error = new Error(`Contract record ${id} could not be read: it ${reason}.`);
  error.code = "CONTRACT_UNREADABLE";
  error.reason = reason;
  return error;
}

// --- Finding one contract ----------------------------------------------------------

// In the form comparableText gives them: lower case and without accents.
const STOP_WORDS = new Set(
  [
    "my the a an our this that for with at of on from in one contract contracts agreement",
    "min mitt mina var vart vara den det de pa for med hos fran till i av avtal avtalet",
    "minun meidan oma tama se sopimus sopimuksen sopimukseni",
  ].flatMap((words) => words.split(" ")),
);

/** The words of a text as `comparableText` gives them. */
export function tokens(text) {
  // "DNA:n" is a form of "DNA", not two words.
  return comparableText(String(text ?? "").replace(/(\p{L}):\p{Ll}{1,5}(?!\p{L})/gu, "$1"))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function recordTokens(record) {
  const { words, label } = CONTRACT_CATEGORIES[record.category];
  return [record.id, ...[...words, label, record.provider, record.product, record.label].flatMap(tokens)];
}

/**
 * Exactly one contract for an id or the user's own words ("my car
 * insurance", "If", "the Volvo"), or the candidates to ask about. Every word
 * must match the record's type, provider, product or label, so "If" with two
 * If contracts is ambiguous and "If car" is not. Ended contracts are left out
 * unless `includeEnded`.
 */
export function resolveContract(records, selector = {}, { includeEnded = false } = {}) {
  if (selector.id !== undefined) {
    const record = records.find((candidate) => candidate.id === selector.id);
    if (!record || (!includeEnded && record.status !== "active")) return { status: "none", candidates: [] };
    return { status: "resolved", record, candidates: [record] };
  }
  const pool = records.filter((record) => includeEnded || record.status === "active");
  const words = tokens(selector.target).filter((word) => !STOP_WORDS.has(word));
  const matches = words.length === 0
    ? pool
    : pool.filter((record) => {
        const hay = recordTokens(record);
        return words.every((word) => hay.some((candidate) => isFormOf(word, candidate) || (word.length >= 3 && candidate.startsWith(word))));
      });
  if (matches.length === 1) return { status: "resolved", record: matches[0], candidates: matches };
  return { status: matches.length === 0 ? "none" : "ambiguous", candidates: matches };
}

// What a company is, not what it is called: "Exempel AB (publ)", "Oy Esimerkki Ab", "exempel.se".
const COMPANY_FORMS = new Set("ab aktiebolag aktiebolaget publ hb kb oy oyj osk osuuskunta ky as asa aps ltd limited plc inc llc gmbh se fi com".split(" "));
const COUNTRY_WORDS = new Set("sverige sweden svenska suomi finland suomen nordic nordics norden".split(" "));

/** The words of a company's name that tell it from another one. */
function companyWords(provider, extra = new Set()) {
  const words = tokens(provider);
  const own = words.filter((word) => !COMPANY_FORMS.has(word) && !extra.has(word));
  return own.length > 0 ? own : words;
}

/** Whether two names are one company, or with `loosely` may be: "Exempel" and "Exempel Mobil". */
export function isSameProvider(left, right, { loosely = false } = {}) {
  const [a, b] = [left, right].map((provider) => companyWords(provider, COUNTRY_WORDS));
  if (a.join("") === b.join("")) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return loosely && short.length < long.length && short.every((word, index) => word === long[index]);
}

/**
 * Active contracts that the described one may be: the same kind and company,
 * and nothing that tells them apart. A second contract with one company gets a
 * label of its own, so one without a label is asked about.
 */
export function findDuplicates(records, fields) {
  const labelOf = ({ label }) => tokens(label).join(" ");
  const sameKind = (record) =>
    record.category === fields.category
      ? isSameProvider(record.provider, fields.provider, { loosely: true })
      : (GENERAL_KINDS[record.category]?.includes(fields.category) || GENERAL_KINDS[fields.category]?.includes(record.category)) && isSameProvider(record.provider, fields.provider);
  return records.filter((record) => record.status === "active" && (labelOf(fields) === "" || labelOf(record) === labelOf(fields)) && sameKind(record));
}

// --- Actions -----------------------------------------------------------------------

/**
 * Runs one register action. Without `input.approval` it is always a preview
 * and nothing is written. With `{ approval: { digest, replyText } }` the same
 * change is committed when the digest still fits it and the reply is a plain
 * yes to that preview (`checkApproval`). `monitor` needs no approval.
 *
 * `watchRunning` says whether the daily renewal watch has really run lately,
 * so saved and watched contracts are promised alerts only when they will get them.
 * `questions` is what else the user was asked (open-questions.mjs).
 */
export function runContractAction(action, input, { store, now = new Date(), today, random = randomBytes, watchRunning = false, questions }) {
  if (!CONTRACT_ACTIONS.includes(action)) throw new Error(`Unknown contract action: ${action}`);
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid(["the input must be a JSON object"]);
  const { approval, ...payload } = input;
  if (approval !== undefined && action === "monitor") return invalid(["approval: monitor runs on the user's request and takes no approval"]);
  if (approval !== undefined && (!approval || typeof approval !== "object" || Array.isArray(approval))) return invalid(["approval: must be {digest, replyText}"]);
  const consent = (change, details, does = "save") => checkApproval({ scope: `contract.${change}`, payload: details, does, approval, now, questions });
  const context = { store, now, today, random, consent, watchRunning };
  switch (action) {
    case "add":
      return addContract(payload, context);
    case "update":
      return updateContract(payload, context);
    case "renew":
      return renewContract(payload, context);
    case "end":
      return endContract(payload, context);
    case "remove":
      return removeContract(payload, context);
    case "monitor":
      return monitorContract(payload, context);
    default:
      throw new Error(`Unknown contract action: ${action}`);
  }
}

function addContract(payload, context) {
  const { monitor, ...fields } = payload;
  if (monitor !== undefined && typeof monitor !== "boolean") return invalid(["monitor: must be true or false"]);
  const { value, problems } = normalizeContractFields(fields, { complete: true });
  if (problems.length > 0) return invalid(problems);
  const consistency = [...contractConsistencyProblems(value), ...electricityPriceProblems(value, value)];
  if (consistency.length > 0) return invalid(consistency);
  const draft = { ...value, monitoring: { enabled: monitor === true } };
  const { records } = context.store.listWithIssues();
  const duplicates = findDuplicates(records, draft);
  if (duplicates.length > 0) return duplicateResult(duplicates);
  const { digest, refusal } = context.consent("add", { draft });
  if (digest) {
    return {
      ok: true,
      status: "preview",
      action: "add",
      digest,
      questions: intakeQuestions(draft),
      telegramText: formatAddPreview(draft, context),
      guidance: "Nothing is saved yet. Send telegramText unchanged (one short sentence before it is fine) and wait for the user's reply. Save only after a plain yes: run add again with the same contract and {\"approval\": {\"digest\": \"<digest>\", \"replyText\": \"<their exact reply>\"}}. A plain no goes the same way, which closes the question. If they change something, run a new preview instead.",
    };
  }
  if (refusal) return refusal;

  return context.store.withLock(() => {
    const again = findDuplicates(context.store.listWithIssues().records, draft);
    if (again.length > 0) return duplicateResult(again);
    const at = context.now.toISOString();
    const record = {
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      id: uniqueId(context),
      revision: 1,
      status: "active",
      ...Object.fromEntries(CONTRACT_FIELDS.map((key) => [key, value[key]])),
      monitoring: { enabled: monitor === true, since: monitor === true ? at : null, until: null },
      endedOn: null,
      endReason: null,
      createdAt: at,
      updatedAt: at,
      history: [{ at, revision: 1, kind: "created", changes: [], reason: null }],
    };
    context.store.write(record);
    return {
      ok: true,
      status: "saved",
      action: "add",
      contract: summarizeContract(record, context),
      telegramText: formatSaved(record, context),
    };
  });
}

function uniqueId(context) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = newContractId(context.random);
    if (!context.store.exists(id)) return id;
  }
  throw new Error("Could not pick a new contract id.");
}

function updateContract(payload, context) {
  const extra = Object.keys(payload).filter((key) => !["id", "target", "changes", "reason"].includes(key));
  if (extra.length > 0) return invalid([`${extra.join(", ")}: unknown keys (update takes id or target, changes and reason)`]);
  if (!payload.changes || typeof payload.changes !== "object" || Array.isArray(payload.changes) || Object.keys(payload.changes).length === 0) {
    return invalid(["changes: must be an object with at least one field to change"]);
  }
  return changeRecord("update", payload, context, (record) => {
    // A new price changes the one that is in force, which may have come from `nextTerms`.
    const current = "terms" in payload.changes || "nextTerms" in payload.changes ? settledOn(record, context.today) : record;
    const { value, problems } = normalizeContractFields(withMergedTerms(payload.changes, current), { category: record.category });
    if (problems.length > 0) return { problems };
    // A new category can make its existing terms invalid; they are checked again below.
    const next = { ...current, ...value };
    if (value.category && value.category !== record.category && !("terms" in value)) {
      const { problems: termProblems } = normalizeContractFields({ terms: record.terms }, { category: value.category });
      if (termProblems.length > 0) return { problems: [`terms: the existing terms do not fit ${value.category}; send terms with the change`] };
    }
    const priceProblems = electricityPriceProblems(next, payload.changes, record);
    if (priceProblems.length > 0) return { problems: priceProblems };
    return { next: pricedByParts(next), kind: "updated" };
  });
}

/**
 * Term changes add to the stored terms: `{"terms": {"annualConsumptionKwh": 9000}}`
 * keeps the price model and fees, and a term set to null removes just that
 * term. `"terms": null` clears them all. `nextTerms` go the same way, date by date.
 */
function withMergedTerms(changes, record) {
  const merged = { ...changes };
  if (isPlainObject(changes.terms)) merged.terms = withTerms(record.terms, changes.terms);
  if (isPlainObject(changes.nextTerms)) {
    const byDate = Object.entries(changes.nextTerms).map(([field, parts]) => [field, isPlainObject(parts) ? { ...record.nextTerms?.[field], ...parts } : parts]);
    merged.nextTerms = { ...record.nextTerms, ...Object.fromEntries(byDate) };
  }
  return merged;
}
const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function renewContract(payload, context) {
  const allowed = ["id", "target", "renewalDate", "extendBy", "currentPrice", "nextPrice", "noticePeriod", "terms", "nextTerms", "reason", ...TERM_DATES, "autoRenewal"];
  const extra = Object.keys(payload).filter((key) => !allowed.includes(key));
  if (extra.length > 0) return invalid([`${extra.join(", ")}: unknown keys for renew`]);
  if ((payload.renewalDate === undefined) === (payload.extendBy === undefined)) return invalid(["renewalDate or extendBy: give exactly one of them"]);
  return changeRecord("renew", payload, context, (record) => {
    const isElectricity = record.category === "electricity";
    const isNewPriceKnown = isElectricity && (Boolean(record.nextTerms?.renewalDate) || PRICE_PARTS.some((part) => part in (payload.terms ?? {})));
    if (!("currentPrice" in payload) && !isNewPriceKnown) {
      const known = isElectricity ? 'terms: say what the new term costs, by the parts that change ({"fixedPriceOrePerKwh": 99}), or give currentPrice:' : "currentPrice: say what the new term costs ({amount, currency, period}),";
      return { problems: [`${known} "unchanged" if the user said so, or null when unknown`] };
    }
    if (!isIsoDate(record.renewalDate)) return { problems: ["renewalDate: this contract has no renewal date to renew from; use update to set its dates"] };
    let renewalDate = payload.renewalDate;
    if (payload.extendBy !== undefined) {
      const extend = payload.extendBy;
      if (!extend || !Number.isInteger(extend.value) || extend.value < 1 || extend.value > 60 || !["months", "years"].includes(extend.unit)) {
        return { problems: ["extendBy: must be {value: 1-60, unit: months or years}"] };
      }
      renewalDate = addMonths(record.renewalDate, extend.unit === "years" ? extend.value * 12 : extend.value, { day: renewalDay(record) });
    }
    const changes = { renewalDate, startDate: record.renewalDate };
    // Dates that belonged to the old term no longer apply; they become unknown unless given.
    for (const key of TERM_DATES) {
      if (key in payload) changes[key] = payload[key];
      else if (isIsoDate(record[key]) && record[key] <= record.renewalDate) changes[key] = null;
    }
    changes.nextPrice = "nextPrice" in payload ? payload.nextPrice : null;
    if (payload.currentPrice !== "unchanged") changes.currentPrice = payload.currentPrice ?? null;
    for (const key of ["noticePeriod", "terms", "nextTerms", "autoRenewal"]) if (key in payload) changes[key] = payload[key];
    // The new term begins with the prices that hold by then. A fixed price per kWh was for the old one, unless they say it goes on.
    const renewed = settledOn(record, record.renewalDate);
    if (isElectricity && payload.currentPrice === null && !isNewPriceKnown) changes.terms = { fixedPriceOrePerKwh: null, ...changes.terms };
    const { value, problems } = normalizeContractFields(withMergedTerms(changes, renewed), { category: record.category });
    if (problems.length > 0) return { problems };
    if (!isIsoDate(value.renewalDate) || value.renewalDate <= record.renewalDate) {
      return { problems: ["renewalDate: the new renewal date must be a date after the current one"] };
    }
    const next = { ...renewed, ...value };
    const priceProblems = electricityPriceProblems(next, payload, record);
    if (priceProblems.length > 0) return { problems: priceProblems };
    return { next: pricedByParts(next), kind: "renewed" };
  });
}

function endContract(payload, context) {
  const extra = Object.keys(payload).filter((key) => !["id", "target", "endedOn", "endReason", "reason"].includes(key));
  if (extra.length > 0) return invalid([`${extra.join(", ")}: unknown keys for end`]);
  if (!END_REASONS.includes(payload.endReason)) return invalid([`endReason: must be ${END_REASONS.join(", ")}`]);
  return changeRecord("end", payload, context, (record) => {
    const endedOn = payload.endedOn === undefined ? { value: null } : normalizeDate(payload.endedOn, { allowNone: false });
    if (endedOn.problem) return { problems: [`endedOn: ${endedOn.problem}`] };
    return {
      next: { ...record, status: "ended", endedOn: endedOn.value, endReason: payload.endReason, monitoring: { enabled: false, since: null, until: null } },
      kind: "ended",
    };
  });
}

function removeContract(payload, context) {
  const extra = Object.keys(payload).filter((key) => !["id", "target"].includes(key));
  if (extra.length > 0) return invalid([`${extra.join(", ")}: unknown keys for remove`]);
  const { records, issues } = context.store.listWithIssues();
  // An unreadable record can be removed by its id, so a broken file never has to stay.
  const broken = payload.id !== undefined ? issues.find((issue) => issue.id === payload.id) : null;
  const resolution = broken ? null : resolveSelector(records, payload, { includeEnded: true });
  if (resolution && resolution.status !== "resolved") return resolution;
  const record = resolution?.record ?? null;
  const id = record?.id ?? broken.id;
  const { digest, refusal } = context.consent("remove", { id, revision: record?.revision ?? 0 }, "remove");
  if (digest) {
    return {
      ok: true,
      status: "preview",
      action: "remove",
      digest,
      contractId: id,
      telegramText: record
        ? `Delete ${describeContractName(record)} from your contract register, with its history? This can't be undone. To keep the history, I can mark it ended instead. Reply yes to delete.`
        : "One contract record in your register can't be read. Delete that record file? This can't be undone. Reply yes to delete.",
      guidance: "Nothing is deleted yet. Delete only after a plain yes, with the digest and their exact reply as approval. A plain no goes the same way, which closes the question.",
    };
  }
  if (refusal) return refusal;
  return context.store.withLock(() => {
    if (record && context.store.read(id).revision !== record.revision) return changedSincePreview();
    // A file shown as unreadable that has since been fixed is not deleted on that preview.
    if (!record && !context.store.listWithIssues().issues.some((issue) => issue.id === id)) return changedSincePreview();
    context.store.remove(id);
    return {
      ok: true,
      status: "removed",
      action: "remove",
      contractId: id,
      telegramText: record ? `Deleted ${describeContractName(record)} from your contract register.` : "Deleted the unreadable contract record.",
    };
  });
}

function monitorContract(payload, context) {
  const extra = Object.keys(payload).filter((key) => !["id", "target", "enabled", "until"].includes(key));
  if (extra.length > 0) return invalid([`${extra.join(", ")}: unknown keys for monitor`]);
  if (typeof payload.enabled !== "boolean") return invalid(["enabled: must be true or false"]);
  const until = payload.until === undefined ? { value: null } : normalizeDate(payload.until, { allowNone: false });
  if (until.problem) return invalid([`until: ${until.problem}`]);
  return context.store.withLock(() => {
    const resolution = resolveSelector(context.store.listWithIssues().records, payload);
    if (resolution.status !== "resolved") return resolution;
    const record = resolution.record;
    const at = context.now.toISOString();
    const monitoring = payload.enabled
      ? { enabled: true, since: record.monitoring.enabled ? record.monitoring.since : at, until: until.value }
      : { enabled: false, since: null, until: null };
    if (canonicalJson(monitoring) === canonicalJson(record.monitoring)) {
      return { ok: true, status: "unchanged", action: "monitor", contract: summarizeContract(record, context), telegramText: formatMonitoring(record, context) };
    }
    const next = bumpRevision({ ...record, monitoring }, at, "monitoring", [{ field: "monitoring", from: record.monitoring, to: monitoring }], null);
    context.store.write(next);
    return { ok: true, status: "saved", action: "monitor", contract: summarizeContract(next, context), telegramText: formatMonitoring(next, context) };
  });
}

/**
 * The shared preview-then-commit path for changes to one existing contract.
 * `build(record)` returns `{ next, kind }` or `{ problems }`. The commit
 * re-reads the record under the lock and refuses when it changed since the
 * preview, so a stale approval never overwrites newer details.
 */
function changeRecord(action, payload, context, build) {
  let reason = null;
  if (payload.reason !== undefined && payload.reason !== null) {
    const text = checkContractText(payload.reason, { max: 200 });
    if (text.problem) return invalid([`reason: ${text.problem}`]);
    reason = text.value;
  }
  const resolution = resolveSelector(context.store.listWithIssues().records, payload);
  if (resolution.status !== "resolved") return resolution;
  const record = resolution.record;
  const built = build(record);
  if (built.problems) return invalid(built.problems);
  const consistency = contractConsistencyProblems(built.next);
  if (consistency.length > 0) return invalid(consistency);
  const changes = [...changedFields(record, built.next), ...systemChanges(record, built.next)];
  // A new kind, company or label must not make it the same as another contract.
  if (changes.some(({ field }) => ["category", "provider", "label"].includes(field))) {
    const duplicates = findDuplicates(context.store.listWithIssues().records.filter(({ id }) => id !== record.id), built.next);
    if (duplicates.length > 0) return duplicateResult(duplicates, { changing: true });
  }
  if (changes.length === 0) {
    return { ok: true, status: "unchanged", action, contract: summarizeContract(record, context), telegramText: `That doesn't change anything stored for ${describeContractName(record)}.` };
  }
  const { digest, refusal } = context.consent(action, { id: record.id, revision: record.revision, changes, reason });
  if (digest) {
    return {
      ok: true,
      status: "preview",
      action,
      digest,
      contractId: record.id,
      telegramText: formatChangePreview(action, record, built.next, changes, context),
      guidance: "Nothing is saved yet. Send telegramText unchanged and wait for the user's reply. Save only after a plain yes: run the same command again with {\"id\": \"<contractId>\"}, the same change and {\"approval\": {\"digest\": \"<digest>\", \"replyText\": \"<their exact reply>\"}}. A plain no goes the same way, which closes the question.",
    };
  }
  if (refusal) return refusal;
  return context.store.withLock(() => {
    const current = context.store.read(record.id);
    if (current.revision !== record.revision) return changedSincePreview();
    const next = bumpRevision(built.next, context.now.toISOString(), built.kind, changes, reason);
    context.store.write(next);
    return { ok: true, status: "saved", action, contract: summarizeContract(next, context), telegramText: formatChangeSaved(action, next, changes, context) };
  });
}

function systemChanges(before, after) {
  return ["status", "endedOn", "endReason", "monitoring"]
    .filter((key) => canonicalJson(before[key]) !== canonicalJson(after[key]))
    .map((key) => ({ field: key, from: before[key] ?? null, to: after[key] ?? null }));
}

function bumpRevision(record, at, kind, changes, reason) {
  const revision = record.revision + 1;
  return { ...record, revision, updatedAt: at, history: [...record.history, { at, revision, kind, changes, reason }] };
}

function resolveSelector(records, payload, options) {
  const hasId = payload.id !== undefined;
  const hasTarget = payload.target !== undefined;
  if (hasId === hasTarget) return invalid(["id or target: give exactly one (an id from list, or the user's words for the contract)"]);
  if (hasId && (typeof payload.id !== "string" || !CONTRACT_ID_PATTERN.test(payload.id))) return invalid(["id: looks like ct-1a2b3c4d"]);
  if (hasTarget && (typeof payload.target !== "string" || payload.target.length > 80)) return invalid(["target: must be the user's words for the contract, at most 80 characters"]);
  const resolution = resolveContract(records, hasId ? { id: payload.id } : { target: payload.target }, options);
  if (resolution.status === "resolved") return resolution;
  if (resolution.status === "none") {
    return { ok: false, status: "not_found", telegramText: "I couldn't find that contract in your register.", candidates: [] };
  }
  return {
    ok: false,
    status: "ambiguous",
    candidates: resolution.candidates.map((record) => ({ id: record.id, name: describeContractName(record) })),
    telegramText: `Which one do you mean? ${resolution.candidates.map((record) => describeContractName(record)).join("; ")}.`,
    guidance: "Nothing was changed. Ask the user which contract they mean, then run the command again with its id.",
  };
}

function changedSincePreview() {
  return {
    ok: false,
    status: "changed_since_preview",
    message: "These details differ from what the user was shown, or the contract changed since. Nothing was saved. Run the command again without approval and show the new preview.",
  };
}

function duplicateResult(duplicates, { changing = false } = {}) {
  const name = describeContractName(duplicates[0]);
  return {
    ok: false,
    status: "duplicate",
    candidates: duplicates.map((record) => ({ id: record.id, name: describeContractName(record) })),
    telegramText: changing
      ? `That would make it the same as ${name}, which is already in your register. Is it the same contract (I'll keep one of them), or a second one (give it a label, such as the car or the address)?`
      : `You already have ${name} in your register. Is this the same contract (I'll update it), or a second one (give it a label, such as the car or the address)?`,
    guidance: changing
      ? "Nothing was saved. Remove the one that is too many, or save the change with a distinguishing label."
      : "Nothing was saved. Update the existing contract, or add this one with a distinguishing label.",
  };
}

function invalid(problems) {
  return { ok: false, status: "invalid", problems, message: "Nothing was saved. Fix every listed problem and run the command again; never guess a value the user or document did not give." };
}

// --- Questions -------------------------------------------------------------------

/**
 * What is materially missing, most important first. Only gaps that change a
 * deadline or a comparison are asked about; a contract is saved without them
 * and the gaps stay recorded as unknown.
 */
export function intakeQuestions(fields) {
  const questions = [];
  const renews = fields.autoRenewal !== "no";
  const isElectricity = fields.category === "electricity";
  if (fields.renewalDate === null) questions.push({ field: "renewalDate", question: "When does it renew or end?" });
  if (isIsoDate(fields.renewalDate) && renews && fields.noticePeriod === null && !isIsoDate(fields.cancellationDeadline)) {
    questions.push({ field: "noticePeriod", question: "Is there a notice period for cancelling? The terms or renewal notice usually say." });
  }
  if (isIsoDate(fields.renewalDate) && fields.autoRenewal === "unknown") questions.push({ field: "autoRenewal", question: "Does it renew automatically?" });
  if (fields.currentPrice === null) {
    const question = isElectricity ? askForParts(fields.terms) : "What does it cost now?";
    if (question) questions.push({ field: isElectricity ? "terms.price" : "currentPrice", question });
  }
  const priceEnds = isElectricity ? openPriceDays(fields, "").map(({ field }) => field) : ["discountEndDate", "priceGuaranteeEndDate"].filter((field) => isIsoDate(fields[field]));
  if (fields.nextPrice === null && priceEnds.some((field) => field !== "renewalDate")) {
    questions.push({ field: "nextPrice", question: "Do you know the price after the discount or guarantee ends?" });
  }
  if (isElectricity) {
    if (!fields.terms?.agreement) questions.push({ field: "terms.agreement", question: "Is this your electricity supplier (elhandel) or your grid operator (elnät)?" });
    if (!fields.terms?.annualConsumptionKwh) questions.push({ field: "terms.annualConsumptionKwh", question: "About how many kWh do you use a year? It's on your bill." });
  }
  if (INSURANCE.includes(fields.category) && !fields.terms?.deductible) questions.push({ field: "terms.deductible", question: "What's the deductible (självrisk)?" });
  return questions;
}

/** What to ask about the price of electricity, or null when its parts are known. */
function askForParts(terms) {
  const { kind, missing } = yearOf(terms);
  const perKwh = { market: "What does the supplier add to the market price per kWh (påslag)?", fixed: "What is the price per kWh?" }[kind] ?? "What is the price per kWh, or with a market price what the supplier adds to it?";
  const asked = missing.includes("perKwh") ? [perKwh] : [];
  if (missing.includes("monthlyFee")) asked.push(asked.length > 0 ? "And the monthly fee?" : "What is the monthly fee?");
  return asked.length > 0 ? asked.join(" ") : null;
}

// --- Text ------------------------------------------------------------------------

export function formatInt(value) {
  const sign = value < 0 ? "-" : "";
  return `${sign}${String(Math.abs(Math.round(value))).replace(/\B(?=(\d{3})+(?!\d))/g, " ")}`;
}

/** "5 400 SEK", "129,90 SEK": spaces between thousands and a decimal comma, as in Swedish. */
export function formatMoney({ amount, currency }) {
  const cents = Math.round(amount * 100);
  const whole = formatInt(Math.trunc(cents / 100));
  return `${cents % 100 === 0 ? whole : `${whole},${String(Math.abs(cents % 100)).padStart(2, "0")}`} ${currency}`;
}

/** The currency a contract is paid in. */
export function contractCurrency({ currentPrice, nextPrice, terms }) {
  return currentPrice?.currency ?? nextPrice?.currency ?? terms?.currency ?? "SEK";
}

const PER_KWH = Object.freeze({ SEK: "öre/kWh", NOK: "øre/kWh", DKK: "øre/kWh" });

/** "89,5 öre/kWh", or "8,9 c/kWh" for euros. */
export function formatPerKwh(amount, currency) {
  return `${String(amount).replace(".", ",")} ${PER_KWH[currency] ?? "c/kWh"}`;
}

/** A price per year, or null when unknown. */
export function annualPrice(price) {
  return price ? { amount: Math.round(price.amount * PRICE_PERIODS[price.period] * 100) / 100, currency: price.currency } : null;
}

/** "5 400 SEK a year", or "399 SEK a month (4 788 SEK a year)". */
export function formatPrice(price) {
  const base = perPeriod(formatMoney(price), price.period);
  return price.period === "year" ? base : `${base} (${perPeriod(formatMoney(annualPrice(price)), "year")})`;
}

/** "399 SEK a month", for an amount as text. */
export const perPeriod = (amount, period) => ({ month: t`${amount} a month`, quarter: t`${amount} a quarter`, year: t`${amount} a year` })[period];

export function describeContractName(record) {
  return `${retell(CONTRACT_CATEGORIES[record.category].label)} (${record.provider}${record.label ? `, ${record.label}` : ""})`;
}

const keyDateText = (kind) =>
  ({
    cancellation_deadline: t`last day to cancel`,
    notice_deadline: t`last day to give notice`,
    discount_end: t`discount ends`,
    price_guarantee_end: t`price guarantee ends`,
    binding_end: t`binding period ends`,
  })[kind];

/** What happens to a contract on its renewal date, as far as it is known. */
export const renewalVerb = ({ autoRenewal }) => ({ yes: t`renews`, no: t`ends`, unknown: t`renews or ends` })[autoRenewal];

/** What a deadline worked out from a notice period rests on. */
export const noticeBasis = ({ basis, provisional }) => (provisional ? t`${retell(basis)}, not checked against the terms` : retell(basis));

/** "discount ends 1 Mar 2027", "last day to give notice 30 Jan 2027 (30 days' notice, not checked against the terms)". */
export function describeKeyDate(entry, { record, today, withDate = true }) {
  const label = entry.kind === "renewal" ? renewalVerb(record) : keyDateText(entry.kind);
  const notes = [];
  if (entry.kind === "notice_deadline") notes.push(noticeBasis(entry));
  if (entry.kind === "renewal" && entry.provisional) notes.push(t`notice period unknown, so the real deadline may be earlier`);
  return `${label}${withDate ? ` ${formatContractDate(entry.date, { today })}` : ""}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`;
}

/** What electricity is paid by: "94 öre/kWh + 49 SEK a month". What of it isn't known is named. */
function partsText(terms, currency) {
  const isMarket = priceKind(terms) === "market";
  const { missing } = yearOf(terms);
  const known = [
    isMarket ? t`the market price` : priceKind(terms) === "fixed" && missing.includes("perKwh") && t`a fixed price`,
    !missing.includes("perKwh") && formatPerKwh(pricePerKwh(terms), currency),
    !missing.includes("monthlyFee") && perPeriod(formatMoney({ amount: terms.monthlyFeeSek, currency }), "month"),
  ].filter(Boolean).join(" + ");
  const unknown = [missing.includes("perKwh") && (isMarket ? t`what the supplier adds per kWh` : t`the price per kWh`), missing.includes("monthlyFee") && t`the monthly fee`].filter(Boolean);
  return [known, unknown.length > 0 && t`not known: ${unknown.join(", ")}`].filter(Boolean).join("; ");
}

/** "about 11 868 SEK a year", or "1 209 SEK a year on top of the market price"; null when it can't be worked out. */
function yearText(terms, { currency, kwh }) {
  const { kind, amount } = yearOf(terms, { currency, kwh });
  if (amount === null) return null;
  const money = formatMoney({ amount: Math.round(amount), currency });
  const text = kind === "market" ? t`${money} a year on top of the market price` : t`about ${money} a year`;
  return terms.pricesIncludeVat === false ? t`${text} with VAT` : text;
}

/**
 * What a contract costs, in words: `now`, null when that isn't known, and `next`, what is known to come:
 * `[{ field, date, text }]`, where `field` names the date it changes on.
 * @param kwh a yearly use to count with instead of the contract's own
 * @param withUse says that use, too
 */
export function pricesOf(record, { today, kwh = record.terms?.annualConsumptionKwh, withUse = false }) {
  const { currentPrice, nextPrice } = record;
  const currency = contractCurrency(record);
  const terms = termsOn(record, today);
  if (record.category !== "electricity" || !hasPriceParts(terms) || (currentPrice && !isKnownByParts({ ...record, terms }))) {
    const field = ["discountEndDate", "priceGuaranteeEndDate"].find((name) => isIsoDate(record[name])) ?? "renewalDate";
    const next = nextPrice ? [{ field, date: null, text: `${formatPrice(nextPrice)}${nextPrice.basis ? ` (${nextPrice.basis})` : ""}` }] : [];
    return { now: currentPrice ? formatPrice(currentPrice) : null, next };
  }
  const costs = (at) => {
    const year = yearText(at, { currency, kwh });
    return `${partsText(at, currency)}${at.pricesIncludeVat === false ? ` ${t`without VAT`}` : ""}${year ? ` (${withUse ? t`${year} at ${formatInt(kwh)} kWh` : year})` : ""}`;
  };
  const ahead = termSteps(record).filter(({ field, date }) => field !== null && (date === null || date > today));
  return { now: costs(terms), next: ahead.map(({ field, date, terms: then }) => ({ field, date, text: costs(then) })) };
}

const priceSummary = (record, { today }) => pricesOf(record, { today, withUse: true }).now ?? "price unknown";

const AFTER = Object.freeze({ discountEndDate: "after the discount", priceGuaranteeEndDate: "after the price guarantee", renewalDate: "after the renewal" });

/** "Price: …", and "Then, from 12 Jan 2027: …" for what is known to come. */
function priceLines(record, { today }) {
  const { next } = pricesOf(record, { today });
  const from = ({ field, date }) => (date ? `, from ${formatContractDate(date, { today })}` : record.nextTerms?.[field] ? `, ${AFTER[field]}` : "");
  return [`Price: ${priceSummary(record, { today })}`, ...next.map((step) => `Then${from(step)}: ${step.text}`)];
}

/** What a contract costs a year in all, or null when it isn't known, as with a market price. */
function annualCost(record, { today }) {
  if (!isKnownByParts({ ...record, terms: termsOn(record, today) })) return annualPrice(record.currentPrice);
  const currency = contractCurrency(record);
  const { kind, amount } = yearOf(termsOn(record, today), { currency });
  return kind === "market" ? null : { amount: Math.round(amount), currency };
}

const TERM_DATE_LINES = [
  ["discountEndDate", "Discount ends", "Discount"],
  ["priceGuaranteeEndDate", "Price guarantee ends", "Price guarantee"],
  ["bindingEndDate", "Binding period ends", "Binding period"],
  ["cancellationDeadline", "Last day to cancel", "Cancellation deadline"],
];

/** The record as the user sees it in a preview or a detail view. Unknowns that matter are said, never filled. */
export function formatContractLines(fields, { today }) {
  const lines = [`${CONTRACT_CATEGORIES[fields.category].label} · ${fields.provider}${fields.product ? ` — ${fields.product}` : ""}${fields.label ? ` (${fields.label})` : ""}`];
  lines.push(...priceLines(fields, { today }));
  if (isIsoDate(fields.renewalDate)) {
    const renewal = { yes: "Renews automatically", no: "Ends (doesn't renew)", unknown: "Renews or ends" }[fields.autoRenewal];
    lines.push(`${renewal}: ${formatContractDate(fields.renewalDate, { today })}`);
  } else if (fields.renewalDate === "none") lines.push("Renewal: none (runs until cancelled)");
  for (const [key, label, noneLabel] of TERM_DATE_LINES) {
    if (fields[key] === "none") lines.push(`${noneLabel}: none`);
    else if (isIsoDate(fields[key])) lines.push(`${label}: ${formatContractDate(fields[key], { today })}`);
  }
  if (fields.noticePeriod) {
    lines.push(`Notice period: ${describeNoticeLength(fields.noticePeriod)}${fields.noticePeriod.verified ? "" : " (not checked against the terms)"}`);
  }
  const inPriceLine = fields.currentPrice ? [] : PRICE_PARTS.filter((part) => part !== "priceModel");
  const terms = Object.entries(termsOn(fields, today))
    .filter(([key]) => key !== "currency" && !inPriceLine.includes(key))
    .map(([key, value]) => `${TERM_FIELDS[key].label}: ${formatTermValue(key, value, contractCurrency(fields))}`);
  if (terms.length > 0) lines.push(terms.join(" · "));
  if (fields.startDate) lines.push(`Started: ${formatContractDate(fields.startDate, { today })}`);
  if (fields.notes) lines.push(`Notes: ${fields.notes}`);
  return lines;
}

function formatTermValue(key, value, currency) {
  const spec = TERM_FIELDS[key];
  if (spec.unit === "per_kwh") return formatPerKwh(value, currency);
  if (spec.unit === "currency") return formatMoney({ amount: value, currency });
  if (spec.unit === "kWh") return `${formatInt(value)} kWh`;
  if (spec.kind === "money") return formatMoney(value);
  if (spec.kind === "list") return value.join(", ");
  if (spec.kind === "boolean") return value ? "yes" : "no";
  if (key === "agreement") return value === "supply" ? "supply (elhandel)" : "grid (elnät)";
  if (spec.kind === "data") return value === "unlimited" ? "unlimited" : `${value} GB`;
  return spec.unit ? `${String(value).replace(".", ",")} ${spec.unit}` : String(value);
}

function unknownsLine(fields) {
  const unknown = intakeQuestions(fields).map(({ field }) => ({
    renewalDate: "renewal date",
    noticePeriod: "notice period",
    autoRenewal: "whether it renews automatically",
    currentPrice: "current price",
    // As soon as one part is known, the price line names the ones that aren't.
    "terms.price": hasPriceParts(fields.terms) ? null : "current price",
    nextPrice: isIsoDate(fields.discountEndDate) ? "price after the discount" : "price after the price guarantee",
    "terms.agreement": "supplier or grid agreement",
    "terms.annualConsumptionKwh": "yearly use in kWh",
    "terms.deductible": "deductible",
  })[field]).filter(Boolean);
  return unknown.length > 0 ? `Not known yet: ${unknown.join(", ")}.` : null;
}

function watchLine(monitoring, { watchRunning = false } = {}) {
  if (!monitoring.enabled) return "Renewal watch: off";
  return watchRunning ? "Renewal watch: on" : "Renewal watch: on (alerts start once the daily renewal check is running)";
}

function formatAddPreview(draft, { today, watchRunning }) {
  const lines = ["Here's what I'd save to your contract register:", "", ...formatContractLines(draft, { today }), watchLine(draft.monitoring, { watchRunning })];
  const unknown = unknownsLine(draft);
  if (unknown) lines.push("", unknown);
  lines.push("", "Save it? It stays in a private register on this computer and is used only for your renewals. Reply yes to save, or tell me what to change.");
  return lines.join("\n");
}

function formatSaved(record, { today, watchRunning }) {
  const next = nextKeyDate(record, { today });
  const lines = [`Saved to your private contract register: ${describeContractName(record)}.`];
  if (next) lines.push(`Next: ${describeKeyDate(next, { record, today })}.`);
  else lines.push("It has no upcoming dates yet; tell me when it renews or ends and I'll add it.");
  const missed = contractKeyDates(record).find(({ kind, date }) => ["cancellation_deadline", "notice_deadline"].includes(kind) && date < today);
  if (missed && record.autoRenewal !== "no" && isIsoDate(record.renewalDate) && record.renewalDate >= today) {
    lines.push(`Its ${describeKeyDate(missed, { record, today })} has passed, so it ${record.autoRenewal === "yes" ? "renews" : "may renew"} ${formatContractDate(record.renewalDate, { today })}.`);
  }
  if (record.monitoring.enabled && next) {
    lines.push(watchRunning
      ? "I'll watch its dates and message you before the deadline, with current offers compared."
      : "Renewal alerts aren't running yet. Until they are, ask me any time what's coming up.");
  }
  return lines.join("\n");
}

function formatChangeValue(field, value, { today, currency }) {
  if (value === null || value === undefined) return "unknown";
  if (value === "none") return "none";
  if (DATE_FIELDS.includes(field) || field === "endedOn") return formatContractDate(value, { today });
  if (field === "currentPrice" || field === "nextPrice") return formatPrice(value);
  if (field === "noticePeriod") return `${describeNoticeLength(value)}${value.verified ? "" : " (not checked)"}`;
  if (field === "category") return CONTRACT_CATEGORIES[value].label;
  if (field === "monitoring") return value.enabled ? "on" : "off";
  if (field === "source") return value.document ?? value.type.replace("_", " ");
  return String(value);
}

/** One line for each term that changes, from what holds today. What comes later has a line for each day it changes on. */
function termChangeLines(before, after, { today }) {
  const was = settledOn(before, today);
  const value = (record, key, terms) => (terms?.[key] === undefined ? "unknown" : formatTermValue(key, terms[key], contractCurrency(record)));
  const isChanged = (key, from, to) => canonicalJson(from?.[key]) !== canonicalJson(to?.[key]);
  const now = Object.keys(TERM_FIELDS).filter((key) => key !== "currency" && isChanged(key, was.terms, after.terms)).map((key) => `- ${TERM_FIELDS[key].label}: ${value(was, key, was.terms)} → ${value(after, key, after.terms)}`);
  const parts = (record, field) => Object.keys(record.nextTerms?.[field] ?? {}).map((key) => `${TERM_FIELDS[key].label.toLowerCase()} ${value(record, key, record.nextTerms[field])}`).join(", ") || "unknown";
  const later = PRICE_DAYS.filter((field) => isChanged(field, was.nextTerms, after.nextTerms)).map((field) => {
    const day = isIsoDate(after[field]) ? `From ${formatContractDate(after[field], { today })}` : capital(AFTER[field]);
    return `- ${day}: ${parts(was, field)} → ${parts(after, field)}`;
  });
  return [...now, ...later];
}

const LEAVE_KINDS = ["cancellation_deadline", "notice_deadline"];
const LEAVE_FIELDS = ["renewalDate", "noticePeriod", "cancellationDeadline", "autoRenewal"];

/** The last day to leave a contract, or when it renews while no other day is known; null when neither is. */
export function describeLastDay(record, { today }) {
  const dates = contractKeyDates(record);
  const last = dates.find(({ kind }) => LEAVE_KINDS.includes(kind)) ?? dates.find(({ kind, date }) => kind === "renewal" && date >= today);
  if (!last) return null;
  const day = capital(describeKeyDate(last, { record, today }));
  return last.date < today ? t`${day}, which has passed.` : `${day}.`;
}

/** The last day to leave, after a change that moves it. */
const movedLastDay = (record, changes, { today }) =>
  changes.some(({ field }) => LEAVE_FIELDS.includes(field)) && contractKeyDates(record).some(({ kind }) => LEAVE_KINDS.includes(kind)) ? describeLastDay(record, { today }) : null;

function formatChangePreview(action, before, after, changes, { today }) {
  const title = {
    update: `Change to save for ${describeContractName(before)}:`,
    renew: `Renewal to save for ${describeContractName(before)}:`,
    end: `Mark ${describeContractName(before)} as ended:`,
  }[action];
  const lines = [title];
  for (const change of changes.filter((entry) => !["endReason"].includes(entry.field))) {
    if (change.field === "status") {
      lines.push(`- Status: ended (${after.endReason}${after.endedOn ? `, ${formatContractDate(after.endedOn, { today })}` : ""})`);
      continue;
    }
    if (change.field === "endedOn") continue;
    if (change.field === "terms" || change.field === "nextTerms") {
      if (change.field === "terms" || !changes.some(({ field }) => field === "terms")) lines.push(...termChangeLines(before, after, { today }));
      continue;
    }
    const value = (side, record) => formatChangeValue(change.field, change[side], { today, currency: contractCurrency(record) });
    lines.push(`- ${FIELD_LABELS[change.field]}: ${value("from", before)} → ${value("to", after)}`);
  }
  if (after.category === "electricity" && changes.some(({ field }) => ["terms", "nextTerms", ...PRICE_DAYS].includes(field))) lines.push("", ...priceLines(after, { today }));
  const leaveBy = action === "end" ? null : movedLastDay(after, changes, { today });
  if (leaveBy) lines.push("", leaveBy);
  if (action === "end") lines.push("This only updates your register; it doesn't cancel anything with the provider.");
  lines.push("", "Save this? Reply yes to save, or tell me what to change.");
  return lines.join("\n");
}

function formatChangeSaved(action, record, changes, { today }) {
  if (action === "end") return `Marked ${describeContractName(record)} as ended in your register. Its history is kept and it's no longer watched.`;
  const next = nextKeyDate(record, { today });
  const leaveBy = LEAVE_KINDS.includes(next?.kind) ? null : movedLastDay(record, changes, { today });
  return [`Saved: ${describeContractName(record)} is updated.`, next ? `Next: ${describeKeyDate(next, { record, today })}.` : null, leaveBy].filter(Boolean).join("\n");
}

function formatMonitoring(record, { watchRunning = false } = {}) {
  if (!record.monitoring.enabled) return `Renewal watch is off for ${describeContractName(record)}. Its details stay in your register.`;
  return watchRunning
    ? `Renewal watch is on for ${describeContractName(record)}: I'll message you before its deadline, with current offers compared.`
    : `Noted: watch ${describeContractName(record)}. Renewal alerts aren't running yet; until they are, ask me any time what's coming up.`;
}

/** What a list or another command may hand back about one contract. */
export function summarizeContract(record, { today }) {
  const next = nextKeyDate(record, { today });
  return {
    id: record.id,
    name: describeContractName(record),
    category: record.category,
    provider: record.provider,
    product: record.product,
    label: record.label,
    status: record.status,
    price: priceSummary(record, { today }),
    annualPrice: annualCost(record, { today }),
    nextDate: next ? { kind: next.kind, date: next.date, provisional: next.provisional, text: describeKeyDate(next, { record, today }) } : null,
    monitoring: record.monitoring.enabled,
  };
}

export function formatContractList(records, issues, { today, all = false }) {
  const active = records.filter((record) => record.status === "active");
  const ended = records.filter((record) => record.status === "ended");
  const lines = [];
  if (active.length === 0) lines.push("Your contract register is empty.");
  else {
    lines.push(`Your contracts (${active.length})`);
    for (const record of sortForList(active, today)) {
      const next = nextKeyDate(record, { today });
      lines.push(`- ${CONTRACT_CATEGORIES[record.category].label} · ${record.provider}${record.label ? ` (${record.label})` : ""}: ${priceSummary(record, { today })} · ${next ? describeKeyDate(next, { record, today }) : "no upcoming dates"}`);
    }
  }
  if (all && ended.length > 0) {
    lines.push("", "Ended");
    for (const record of ended) {
      lines.push(`- ${CONTRACT_CATEGORIES[record.category].label} · ${record.provider}: ${record.endReason}${record.endedOn ? ` ${formatContractDate(record.endedOn, { today })}` : ""}`);
    }
  } else if (ended.length > 0) lines.push(`(${ended.length} ended contract${ended.length === 1 ? "" : "s"} not shown.)`);
  if (issues.length > 0) lines.push("", issueSentence(issues));
  return lines.join("\n");
}

function sortForList(records, today) {
  return [...records].sort((left, right) => {
    const a = nextKeyDate(left, { today })?.date ?? "9999";
    const b = nextKeyDate(right, { today })?.date ?? "9999";
    return a.localeCompare(b) || left.provider.localeCompare(right.provider);
  });
}

function issueSentence(issues) {
  return `${issues.length === 1 ? "One contract record" : `${issues.length} contract records`} couldn't be read, so ${issues.length === 1 ? "it isn't" : "they aren't"} shown. Ask me to check the contract register.`;
}

export function formatContractDetail(record, { today, watchRunning = false }) {
  const lines = formatContractLines(record, { today });
  lines.push(record.status === "ended" ? `Status: ended (${record.endReason}${record.endedOn ? `, ${formatContractDate(record.endedOn, { today })}` : ""})` : watchLine(record.monitoring, { watchRunning }));
  const upcoming = contractKeyDates(record).filter((entry) => entry.date >= today);
  if (record.status === "active" && upcoming.length > 0) lines.push(`Coming up: ${upcoming.map((entry) => describeKeyDate(entry, { record, today })).join("; ")}.`);
  const unknown = record.status === "active" ? unknownsLine(record) : null;
  if (unknown) lines.push(unknown);
  const history = record.history.slice(-3).map((entry) => `${formatContractDate(entry.at.slice(0, 10), { today })} ${entry.kind}`);
  lines.push(`History: ${history.join(" · ")}`);
  return lines.join("\n");
}

/** Every date of the active contracts from today to `days` ahead, earliest first. */
export function upcomingContractDates(records, { today, days }) {
  const until = addDays(today, days);
  const entries = [];
  for (const record of records.filter((candidate) => candidate.status === "active")) {
    for (const entry of contractKeyDates(record)) {
      if (entry.date >= today && entry.date <= until) entries.push({ record, entry, daysLeft: daysBetween(today, entry.date) });
    }
  }
  return entries.sort((left, right) => left.entry.date.localeCompare(right.entry.date));
}

export function formatUpcoming(records, issues, { today, days }) {
  const entries = upcomingContractDates(records, { today, days });
  const lines = [];
  if (entries.length === 0) lines.push(`Nothing in your contracts in the next ${days} days.`);
  else {
    lines.push(`Coming up in the next ${days} days`);
    for (const { record, entry, daysLeft } of entries) {
      const when = daysLeft === 0 ? "today" : `in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;
      lines.push(`- ${formatContractDate(entry.date, { today })} (${when}): ${CONTRACT_CATEGORIES[record.category].label} · ${record.provider} — ${describeKeyDate(entry, { record, today, withDate: false })}`);
    }
  }
  const undated = records.filter((record) => record.status === "active" && !contractKeyDates(record).some((entry) => entry.date >= today));
  if (undated.length > 0) lines.push("", `No upcoming dates known for: ${undated.map((record) => describeContractName(record)).join("; ")}.`);
  if (issues.length > 0) lines.push("", issueSentence(issues));
  return lines.join("\n");
}

/** A redacted health view: counts and problems, never contract details. */
export function registerStatus(store) {
  const { records, issues } = store.listWithIssues();
  const permissions = store.permissionProblems();
  const active = records.filter((record) => record.status === "active");
  return {
    contracts: records.length,
    active: active.length,
    ended: records.length - active.length,
    watched: active.filter((record) => record.monitoring.enabled).length,
    unreadable: issues.map((issue) => ({ file: issue.file, reason: issue.reason })),
    permissions: { ok: permissions.length === 0, problems: permissions },
  };
}

export function formatRegisterStatus(status, { watchRunning = false } = {}) {
  const lines = [
    status.contracts === 0
      ? "Contract register: empty."
      : `Contract register: ${status.contracts} contract${status.contracts === 1 ? "" : "s"} (${status.active} active, ${status.ended} ended), ${status.watched} with the renewal watch on.`,
    status.permissions.ok ? "Storage: private (owner-only folder and files)." : `Storage: ${status.permissions.problems.length} path(s) readable by others; run the register check again after fixing permissions.`,
  ];
  if (status.unreadable.length > 0) {
    lines.push(`Unreadable: ${status.unreadable.map((issue) => `${issue.file} (${issue.reason})`).join("; ")}. Remove it with the user's OK, or fix the file.`);
  }
  lines.push(watchRunning ? "Renewal alerts: the daily check is running." : "Renewal alerts: not running yet.");
  return lines.join("\n");
}
