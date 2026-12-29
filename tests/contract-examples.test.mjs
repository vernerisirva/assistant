/**
 * Contracts as people in Sweden and Finland have them, from saving to the
 * comparison. Every company, price and person here is made up.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { earliestActionDeadline } from "../scripts/lib/contract-dates.mjs";
import { compareContractOffers, formatOfferReply } from "../scripts/lib/contract-offers.mjs";
import { emptyWatchState, evaluateContract, renderAlert, contractWatchSettings } from "../scripts/lib/contract-watch.mjs";
import { contractConsistencyProblems, formatContractLines, normalizeContractFields } from "../scripts/lib/contracts.mjs";
import { inLanguage } from "../scripts/lib/wording.mjs";
import { englishIn } from "./fixtures/english-left.mjs";

const TODAY = "2026-12-28";
const NOW = new Date("2026-12-28T09:00:00Z");
const CHECKED = "2026-12-28T08:30:00Z";
const SETTINGS = contractWatchSettings({});
const kr = (amount, period = "month") => ({ amount, currency: "SEK", period });
const eur = (amount, period = "month") => ({ amount, currency: "EUR", period });

/** The contract as the register would keep it. */
function contract(fields) {
  const { value, problems } = normalizeContractFields(fields, { complete: true });
  assert.deepEqual([...problems, ...contractConsistencyProblems(value)], [], fields.provider);
  return { ...value, status: "active", monitoring: { enabled: true, until: null }, history: [] };
}

/** What an offer is and costs, by provider, with the recommendation and the reply the user gets. */
function compare(record, offers, { origin = "watch", ...research } = {}) {
  const listed = offers.map((offer, index) => ({
    id: "ABC"[index],
    evidence: "published",
    oneTimeFees: [],
    recurringFees: [],
    terms: {},
    equivalence: "equivalent",
    eligibility: "open",
    source: `https://annat-${index}.example.com/pris`,
    checkedAt: CHECKED,
    ...offer,
  }));
  const result = compareContractOffers({ contract: record, research: { checkedAt: CHECKED, offers: listed, ...research }, deadline: earliestActionDeadline(record, { today: TODAY }), origin, now: NOW });
  assert.deepEqual(result.problems ?? [], []);
  const { comparison } = result;
  const { kind, offer } = comparison.recommendation;
  const reply = () => formatOfferReply(record, comparison, { today: TODAY });
  // The comparison is kept in English, and told in the language of whoever reads it.
  for (const language of ["sv", "fi"]) assert.deepEqual(englishIn(inLanguage(language, reply)), [], inLanguage(language, reply));
  return {
    comparison,
    match: Object.fromEntries(comparison.offers.map(({ provider, match }) => [provider, match])),
    advice: [kind, comparison.offers.find(({ id }) => id === offer)?.provider ?? null],
    offer: (provider) => comparison.offers.find((candidate) => candidate.provider === provider),
    text: reply(),
  };
}

describe("electricity in Sweden", () => {
  const spot = contract({
    category: "electricity",
    provider: "Exempel Energi",
    bindingEndDate: "2027-02-28",
    autoRenewal: "yes",
    noticePeriod: { value: 1, unit: "calendar_months", verified: true },
    terms: { agreement: "supply", priceModel: "spot", markupOrePerKwh: 8, monthlyFeeSek: 49, pricesIncludeVat: true, annualConsumptionKwh: 12_000, priceArea: "SE3" },
  });
  const terms = { priceModel: "spot", markupOrePerKwh: 3, monthlyFeeSek: 39, pricesIncludeVat: true };

  it("tells a comparable contract from another kind of price and from a start offer", () => {
    const { match, advice, offer, text } = compare(spot, [
      { provider: "Annan El", terms },
      { provider: "Fasta El", terms: { priceModel: "fixed", fixedPriceOrePerKwh: 92, monthlyFeeSek: 0, pricesIncludeVat: true, priceArea: "SE3" }, binding: { months: 12 } },
      { provider: "Rörliga El", terms: { ...terms, priceModel: "variable", markupOrePerKwh: 0 } },
    ]);
    assert.deepEqual(match, { "Annan El": "comparable", "Fasta El": "different", "Rörliga El": "different" });
    assert.deepEqual(advice, ["consider_switching", "Annan El"], "though the monthly average has the lowest markup");
    // 12 000 kWh at 8 öre and 12 × 49, against 3 öre and 12 × 39.
    assert.deepEqual([offer("Annan El").cost.amount, offer("Annan El").difference], [828, 720]);
    assert.match(text, /Comparable with what you have:\n- Annan El: 828 SEK a year on top of the market price \(markup 3 öre\/kWh, 39 SEK a month\) \(published price\)\. About 720 SEK less than your supplier's charges\./);
    assert.match(text, /Not the same as what you have:\n- Rörliga El: .* A monthly average of the market price, yours goes hour by hour\.[^\n]*\n- Fasta El: .* A fixed price, not market-linked like yours; 12-month binding period\./);
  });

  it("takes a market price for another area for another offer, but doesn't miss an area the page leaves out", () => {
    const { match, advice, text } = compare(spot, [{ provider: "Annan El", terms: { ...terms, priceArea: "SE4" } }]);
    assert.deepEqual([match["Annan El"], advice[0]], ["different", "insufficient_information"]);
    assert.match(text, /For price area SE4, not your SE3\./);
    assert.equal(compare(spot, [{ provider: "Annan El", terms }]).match["Annan El"], "comparable", "the supplier's charges are the same everywhere");
  });

  it("adds VAT to prices that are without it, before it says what they save", () => {
    const { match, advice, offer, text } = compare(spot, [{ provider: "Annan El", terms: { ...terms, pricesIncludeVat: false } }]);
    // 828 kr and a quarter of it, against 1 548.
    assert.deepEqual([match["Annan El"], offer("Annan El").cost.amount, offer("Annan El").difference, advice[0]], ["comparable", 1035, 513, "consider_switching"]);
    assert.match(text, /- Annan El: 1 035 SEK a year on top of the market price with VAT \(markup 3 öre\/kWh, 39 SEK a month, without VAT\)/);
  });

  it("counts a free start and an invoice fee, and says what comes after", () => {
    const { offer, text } = compare(spot, [{ provider: "Annan El", terms, intro: { amount: 0, months: 6 }, recurringFees: [{ label: "Fakturaavgift", ...kr(19) }] }]);
    // The first year: 3 öre, 6 months at 39 and 12 invoices; after that 12 months at 39.
    assert.equal(offer("Annan El").cost.amount, 360 + 6 * 39 + 12 * 19);
    assert.match(text, /\(markup 3 öre\/kWh, 39 SEK a month, 0 SEK a month for 6 months, then 39 SEK a month, including fakturaavgift 19 SEK a month\)/);
    assert.match(text, /About 726 SEK less than your supplier's charges in the first year, then about 492 SEK less a year\./);
  });

  it("doesn't take a fixed price for granted after its term, or one from another price area for the same", () => {
    const fixed = contract({ ...pick(spot), bindingEndDate: null, renewalDate: "2027-02-28", priceGuaranteeEndDate: "2027-02-28", terms: { ...spot.terms, priceModel: "fixed", fixedPriceOrePerKwh: 79, markupOrePerKwh: null } });
    const other = { provider: "Fasta El", terms: { priceModel: "fixed", fixedPriceOrePerKwh: 74, monthlyFeeSek: 39, pricesIncludeVat: true, priceArea: "SE4" } };
    const unknown = compare(fixed, [other]);
    assert.equal(unknown.match["Fasta El"], "different");
    assert.match(unknown.text, /For price area SE4, not your SE3/);
    assert.match(unknown.text, /The comparison is incomplete, so I can't recommend anything yet: the price after your price guarantee ends isn't known\./);
    assert.equal(compare(fixed, [{ ...other, terms: { ...other.terms, priceArea: null } }]).match["Fasta El"], "incomplete");
  });
});

describe("electricity in Finland", () => {
  const fixed = contract({
    category: "electricity",
    provider: "Esimerkki Sähkö Oy",
    product: "Määräaikainen 24 kk",
    renewalDate: "2027-02-28",
    autoRenewal: "no",
    terms: { agreement: "supply", currency: "EUR", priceModel: "fixed", fixedPriceOrePerKwh: 9.9, monthlyFeeSek: 4.9, pricesIncludeVat: true, annualConsumptionKwh: 5000, priceArea: "FI" },
  });
  const offered = { priceModel: "fixed", fixedPriceOrePerKwh: 7.9, monthlyFeeSek: 3.9, pricesIncludeVat: true, priceArea: "FI" };

  it("is kept and compared in euros and cents, and a contract that ends for good with what it costs now", () => {
    assert.match(formatContractLines(fixed, { today: TODAY }).join("\n"), /Price: 9,9 c\/kWh \+ 4,90 EUR a month \(about 554 EUR a year at 5 000 kWh\)\nEnds \(doesn't renew\): 28 Feb 2027\n/);
    const { match, advice, offer, text } = compare(fixed, [{ provider: "Toinen Sähkö", terms: offered, binding: { months: 24 } }, { provider: "Pörssi Sähkö", terms: { priceModel: "spot", markupOrePerKwh: 0.49, monthlyFeeSek: 3.9, pricesIncludeVat: true } }]);
    assert.deepEqual(match, { "Toinen Sähkö": "comparable", "Pörssi Sähkö": "different" });
    assert.deepEqual(advice, ["consider_switching", "Toinen Sähkö"]);
    assert.deepEqual([offer("Toinen Sähkö").cost.amount, offer("Toinen Sähkö").difference], [442, 112]);
    assert.match(text, /- Toinen Sähkö: about 442 EUR a year \(7,9 c\/kWh fixed, 3,90 EUR a month\) \(published price\)\. About 112 EUR less than what you pay now\. 24-month binding period\./);
    assert.doesNotMatch(text, /öre|SEK/);
  });

  it("has nothing to keep when it ends: with no better offer the user asks for a new contract", () => {
    const { text } = compare(fixed, [{ provider: "Toinen Sähkö", terms: { ...offered, fixedPriceOrePerKwh: 9.8, monthlyFeeSek: 4.9 } }]);
    assert.match(text, /My recommendation: ask Esimerkki Sähkö Oy what a new contract costs; no alternative is clearly better/);
  });
});

describe("insurance", () => {
  const car = contract({
    category: "car_insurance",
    provider: "Exempel Försäkring AB",
    product: "Bilförsäkring",
    label: "Volvo",
    currentPrice: kr(6200, "year"),
    nextPrice: { ...kr(7100, "year"), basis: "Förnyelsebrev" },
    renewalDate: "2027-04-01",
    autoRenewal: "yes",
    noticePeriod: { value: 1, unit: "months", verified: true },
    terms: { coverage: "Helförsäkring", deductible: { amount: 3000, currency: "SEK" }, addOns: ["Vägassistans", "Hyrbil"] },
  });
  const same = { coverage: "Helförsäkring", deductible: { amount: 3000, currency: "SEK" }, addOns: ["Vägassistans ingår", "Hyrbil 30 dagar"] };

  it("in Sweden: a quote with the same cover is comparable, half cover isn't, and a missing extra is named", () => {
    const { match, advice, text } = compare(
      car,
      [
        { provider: "Annan Försäkring", evidence: "personalized_quote", source: "user", price: kr(5800, "year"), terms: same },
        { provider: "Halva Försäkring", evidence: "indicative", price: kr(3200, "year"), terms: { ...same, coverage: "Halvförsäkring" } },
        { provider: "Tredje Försäkring", evidence: "indicative", price: kr(450), terms: { ...same, addOns: ["Vägassistans"] }, recurringFees: [{ label: "Fakturaavgift", ...kr(35) }] },
      ],
      { origin: "chat" },
    );
    assert.deepEqual(match, { "Annan Försäkring": "comparable", "Halva Försäkring": "different", "Tredje Försäkring": "incomplete" });
    assert.deepEqual(advice, ["consider_switching", "Annan Försäkring"], "the cheapest one covers less");
    assert.match(text, /- Halva Försäkring: .* Less cover \(Halvförsäkring vs Helförsäkring\)\./);
    assert.match(text, /- Tredje Försäkring: about 5 820 SEK over 12 months, including fakturaavgift 35 SEK a month \(indicative, not a quote\)\. Doesn't mention Hyrbil, which you have now\./);
  });

  it("in Finland: osakasko isn't täyskasko, and a public price is never more than indicative", () => {
    const kasko = contract({
      category: "car_insurance",
      provider: "Esimerkki Vakuutus Oyj",
      currentPrice: eur(640, "year"),
      nextPrice: eur(695, "year"),
      renewalDate: "2027-03-31",
      autoRenewal: "yes",
      noticePeriod: { value: 1, unit: "months", verified: true },
      terms: { coverage: "Täyskasko", deductible: { amount: 300, currency: "EUR" } },
    });
    const { match, advice, text } = compare(kasko, [
      { provider: "Toinen Vakuutus", evidence: "indicative", price: eur(520, "year"), terms: { coverage: "Laajakasko", deductible: { amount: 300, currency: "EUR" } } },
      { provider: "Osa Vakuutus", evidence: "indicative", price: eur(390, "year"), terms: { coverage: "Osakasko", deductible: { amount: 300, currency: "EUR" } } },
      { provider: "Oma Vakuutus", evidence: "indicative", price: eur(450, "year"), terms: { coverage: "Täyskasko", deductible: { amount: 600, currency: "EUR" } } },
    ]);
    assert.deepEqual(match, { "Toinen Vakuutus": "incomplete", "Osa Vakuutus": "different", "Oma Vakuutus": "different" });
    assert.deepEqual(advice, ["request_quote", "Toinen Vakuutus"]);
    assert.match(text, /If a quote matches it: about 175 EUR less than staying\./);
    assert.match(text, /Higher deductible \(600 EUR vs 300 EUR\)/);
  });
});

describe("internet", () => {
  const fibre = contract({
    category: "broadband",
    provider: "Exempel Fiber",
    currentPrice: kr(299),
    nextPrice: kr(449),
    discountEndDate: "2027-02-15",
    bindingEndDate: "2028-02-15",
    noticePeriod: { value: 3, unit: "months", verified: true },
    terms: { downloadMbps: 250, uploadMbps: 250, includes: ["Router"] },
  });
  const line = { downloadMbps: 250, uploadMbps: 250, includes: ["Wifi-router"] };

  it("in Sweden: while bound, a cheaper line is a reason to negotiate, not to leave", () => {
    const { advice, text } = compare(fibre, [{ provider: "Annat Bredband", price: kr(329), terms: line }]);
    assert.deepEqual(advice, ["negotiate", "Annat Bredband"]);
    assert.match(text, /You're bound to Exempel Fiber until 15 Feb 2028, and what leaving earlier costs isn't known\./);
    const free = compare(fibre, [{ provider: "Annat Bredband", price: kr(329), terms: line }], { currentExitFee: { amount: 500, basis: "Enligt villkoren" } });
    assert.equal(free.offer("Annat Bredband").difference, 449 * 12 - 329 * 12 - 500);
    assert.match(free.text, /Each includes the 500 SEK it costs to leave Exempel Fiber now \(Enligt villkoren\)\./);
    assert.deepEqual(free.advice, ["consider_switching", "Annat Bredband"]);
  });

  it("in Sweden: an unstated upload speed or start fee is not confirmed, never slower or free", () => {
    const { match, offer } = compare(fibre, [
      { provider: "Annat Bredband", price: kr(329), terms: { downloadMbps: 250, includes: ["Router"] }, oneTimeFees: undefined },
      { provider: "Långsamma Nätet", price: kr(229), terms: { ...line, uploadMbps: 10 } },
    ]);
    assert.deepEqual(match, { "Annat Bredband": "incomplete", "Långsamma Nätet": "different" });
    assert.deepEqual(offer("Annat Bredband").gaps, ["upload speed not confirmed", "start and other one-time fees not stated"]);
  });

  it("in Sweden: fees nobody looked for are not stated, once or each month, and never zero", () => {
    const free = contract({ ...pick(fibre), bindingEndDate: null });
    const fees = (stated) => compare(free, [{ provider: "Annat Bredband", price: kr(329), terms: line, ...stated }]);
    for (const [stated, gap] of [
      [{ recurringFees: undefined }, "invoice and other regular fees not stated"],
      [{ oneTimeFees: undefined }, "start and other one-time fees not stated"],
      [{ oneTimeFees: undefined, recurringFees: undefined }, "fees not stated"],
    ]) {
      const { match, offer, advice } = fees(stated);
      assert.deepEqual([match["Annat Bredband"], offer("Annat Bredband").gaps, advice[0]], ["incomplete", [gap], "request_quote"]);
    }
    assert.deepEqual(fees({}).advice, ["consider_switching", "Annat Bredband"], "a page that has none is complete");
  });

  it("in Sweden: a line can't be told to be as fast while the user's own upload speed isn't saved, unless it can't be slower", () => {
    const unsaved = contract({ ...pick(fibre), bindingEndDate: null, terms: { downloadMbps: 250 } });
    const offers = (uploads) => uploads.map((uploadMbps, index) => ({ provider: `Annat ${index}`, price: kr(329), terms: { downloadMbps: 250, uploadMbps } }));
    const { match, offer } = compare(unsaved, offers([10, 250, null]));
    assert.deepEqual(match, { "Annat 0": "incomplete", "Annat 1": "comparable", "Annat 2": "incomplete" });
    assert.deepEqual(offer("Annat 0").gaps, ["your own upload speed isn't saved, so I can't compare it"]);
    assert.deepEqual(offer("Annat 2").gaps, ["upload speed not confirmed"]);
  });

  it("in Finland: a start price that only lasts half a year is no reason to switch", () => {
    const netti = contract({ category: "broadband", provider: "Esimerkki Netti Oyj", currentPrice: eur(24.9), nextPrice: eur(34.9), discountEndDate: "2027-01-31", terms: { downloadMbps: 100, uploadMbps: 20 } });
    const { offer, advice, text } = compare(netti, [{ provider: "Toinen Netti", price: eur(39.9), intro: { amount: 14.9, months: 6 }, oneTimeFees: [{ label: "Avausmaksu", amount: 29 }], terms: { downloadMbps: 100, uploadMbps: 20 } }]);
    assert.equal(offer("Toinen Netti").cost.amount, Math.round(6 * 14.9 + 6 * 39.9 + 29));
    assert.match(text, /About 61 EUR less than staying in the first year, then about 60 EUR more a year\./);
    assert.deepEqual(advice, ["negotiate", "Toinen Netti"]);
    assert.match(text, /using Toinen Netti's offer as a reference\. Toinen Netti costs more than staying once its introductory price ends\./);
  });

  it("counts the months left at today's price when the binding ends before the discount does", () => {
    const both = contract({ ...pick(fibre), bindingEndDate: "2027-02-15", discountEndDate: "2027-08-15" });
    assert.equal(compare(both, [{ provider: "Annat Bredband", price: kr(329), terms: line }]).comparison.current.amount, 6 * 299 + 6 * 449);
    const unknown = compare(contract({ ...pick(both), nextPrice: null }), [{ provider: "Annat Bredband", price: kr(329), terms: line }]);
    assert.match(unknown.text, /I can't recommend anything yet: the price after the discount ends isn't known/);
  });
});

describe("subscriptions", () => {
  it("in Sweden: the company's own price for new customers isn't one the user can get, its open price is", () => {
    const phone = contract({ category: "mobile", provider: "Exempel Mobil", currentPrice: kr(349), renewalDate: "2027-02-10", nextPrice: kr(349), terms: { dataGb: 30 } });
    const campaign = compare(phone, [{ provider: "Exempel Mobil AB", price: kr(199), terms: { dataGb: 30 }, eligibility: "new_customers_only" }]);
    assert.equal(campaign.match["Exempel Mobil AB"], "different");
    assert.match(campaign.text, /Only for new customers, and you already are one of theirs\./);
    const open = compare(phone, [{ provider: "Exempel Mobil Sverige AB", price: kr(249), terms: { dataGb: 50 } }]);
    assert.match(open.text, /My recommendation: ask Exempel Mobil for the price it offers now, which is lower than yours\./);
  });

  it("in Sweden: a gym membership is compared on where and what it is for", () => {
    const gym = contract({ category: "gym", provider: "Exempel Gym", currentPrice: kr(499), renewalDate: "2027-02-20", nextPrice: kr(499), terms: { access: "Alla anläggningar", includes: ["Gruppträning"] } });
    const { match, offer } = compare(gym, [
      { provider: "Annat Gym", price: kr(299), terms: { access: "En anläggning", includes: ["Gruppträning"] } },
      { provider: "Tredje Gymmet", price: kr(399), terms: { access: "Alla anläggningar", includes: ["Gruppträning", "Bastu"] } },
    ]);
    assert.deepEqual(match, { "Annat Gym": "incomplete", "Tredje Gymmet": "comparable" });
    assert.deepEqual(offer("Annat Gym").gaps, ["access: En anläggning, yours is Alla anläggningar"]);
  });

  it("in Finland: what a streaming service includes now and another doesn't mention is said", () => {
    const films = contract({ category: "streaming", provider: "Esimerkki Elokuvat", currentPrice: eur(15.99), renewalDate: "2027-02-01", nextPrice: eur(17.99), terms: { includes: ["Neljä näyttöä", "Ei mainoksia"] } });
    const { match, text } = compare(films, [{ provider: "Toiset Elokuvat", price: eur(9.99), terms: { includes: ["Neljä näyttöä"] } }]);
    assert.equal(match["Toiset Elokuvat"], "incomplete");
    assert.match(text, /Doesn't mention Ei mainoksia, which you have now\./);
  });
});

describe("every date by its own name", () => {
  const dates = { renewalDate: "2027-07-01", bindingEndDate: "2027-05-31", discountEndDate: "2027-04-30", priceGuaranteeEndDate: "2027-05-15", autoRenewal: "yes", noticePeriod: { value: 1, unit: "calendar_months", verified: true } };
  const broadband = (fields) => contract({ category: "broadband", provider: "Exempel Fiber", currentPrice: kr(299), terms: { downloadMbps: 100 }, ...fields });
  const alertOn = (record, today) => {
    const { cycle, deadline, event } = evaluateContract(record, emptyWatchState("ct-00000001"), { today, settings: SETTINGS });
    return renderAlert(record, { cycle, deadline, event: { ...event, research: "none" }, research: null }, { today });
  };

  it("an alert says which one is next and names the others", () => {
    assert.match(
      alertOn(broadband(dates), "2027-04-01"),
      /Your discount ends 30 Apr, in 29 days\.\nIt renews 1 Jul\.\nAlso ahead: price guarantee ends 15 May; last day to give notice 31 May \(1 calendar month's notice\); binding period ends 31 May\./,
    );
  });

  for (const [what, fields, sentence] of [
    ["a discount that ends", { discountEndDate: "2027-04-30" }, "Your discount ends 30 Apr, in 7 days."],
    ["a price guarantee that ends", { priceGuaranteeEndDate: "2027-04-30" }, "Your price guarantee ends 30 Apr, in 7 days."],
    ["a contract that ends for good", { renewalDate: "2027-04-30", autoRenewal: "no" }, "It ends 30 Apr, in 7 days."],
    ["a contract that renews by itself", { renewalDate: "2027-04-30", autoRenewal: "yes" }, "It renews 30 Apr, in 7 days. Its notice period isn't known, so the real deadline may be earlier; the terms or renewal notice say."],
    ["a last day to cancel", { cancellationDeadline: "2027-04-30", renewalDate: "2027-05-31", autoRenewal: "yes" }, "The last day to cancel is 30 Apr, in 7 days.\nIt renews 31 May."],
    ["a notice deadline", { renewalDate: "2027-05-31", autoRenewal: "yes", noticePeriod: { value: 1, unit: "months", verified: true } }, "The last day to give notice is 30 Apr, in 7 days (1 month's notice).\nIt renews 31 May."],
    ["a binding period, with the notice it takes", { bindingEndDate: "2027-04-30", noticePeriod: { value: 5, unit: "days", verified: true } }, "Your binding period ends 30 Apr, in 7 days; from then you can leave without a penalty. To leave that day, give notice by 25 Apr (5 days' notice)."],
  ]) {
    it(`${what} is told as that`, () => assert.ok(alertOn(broadband(fields), "2027-04-23").split("\n\n")[0].includes(sentence), alertOn(broadband(fields), "2027-04-23")));
  }
});

/** The fields of a register entry that a user gives. */
function pick({ status, monitoring, history, ...fields }) {
  return fields;
}
