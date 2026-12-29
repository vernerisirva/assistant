/** What electricity costs, worked out from the parts of its price (electricity.mjs). Every company and price is made up. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canBeWholeBill, openPriceDays, settledOn, termSteps, termsOn, twelveMonthsFrom, withTerms, yearOf } from "../scripts/lib/electricity.mjs";

const SEK = { currency: "SEK" };
const fixed = Object.freeze({ priceModel: "fixed", fixedPriceOrePerKwh: 94, monthlyFeeSek: 49, annualConsumptionKwh: 12_000 });
const spot = Object.freeze({ priceModel: "spot", markupOrePerKwh: 6.9, monthlyFeeSek: 49, annualConsumptionKwh: 9000 });
/** 94 öre and 49 kr a month, which becomes 69 kr on 12 January, until 13 March. */
const contract = Object.freeze({ terms: fixed, discountEndDate: "2027-01-12", renewalDate: "2027-03-13", nextTerms: { discountEndDate: { monthlyFeeSek: 69 } } });

describe("what a year of electricity costs", () => {
  it("is the price per kWh times the use, and twelve monthly fees", () => {
    assert.deepEqual(yearOf(fixed, SEK), { kind: "fixed", amount: 11_868, missing: [] });
    assert.equal(yearOf({ ...fixed, monthlyFeeSek: 69 }, SEK).amount, 12_108);
    assert.equal(yearOf({ ...fixed, monthlyFeeSek: 0 }, SEK).amount, 11_280);
    assert.equal(yearOf(fixed, { ...SEK, kwh: 6000 }).amount, 6228);
  });

  it("is with a market price only what the supplier adds", () => {
    const { kind, amount } = yearOf(spot, SEK);
    assert.deepEqual([kind, Math.round(amount)], ["market", 1209]);
    assert.equal(yearOf({ ...spot, priceModel: "variable" }, SEK).kind, "market");
  });

  it("is nothing while a part is missing, which is named", () => {
    for (const [part, name] of [["fixedPriceOrePerKwh", "perKwh"], ["monthlyFeeSek", "monthlyFee"], ["annualConsumptionKwh", "yearlyUse"]]) {
      assert.deepEqual(yearOf({ ...fixed, [part]: undefined }, SEK), { kind: "fixed", amount: null, missing: [name] });
    }
    assert.deepEqual(yearOf({ monthlyFeeSek: 49 }, SEK), { kind: null, amount: null, missing: ["perKwh", "yearlyUse"] });
    // A fee of nothing is known. One nobody mentioned isn't.
    assert.deepEqual(yearOf({ ...fixed, monthlyFeeSek: 0 }, SEK).missing, []);
  });

  it("has VAT in it, added where the prices are without: 25 % in kronor and 25,5 % in euros", () => {
    assert.equal(yearOf({ ...fixed, pricesIncludeVat: false }, SEK).amount, 11_868 * 1.25);
    assert.equal(yearOf({ ...fixed, pricesIncludeVat: true }, SEK).amount, 11_868);
    const finnish = { priceModel: "fixed", fixedPriceOrePerKwh: 10, monthlyFeeSek: 5, annualConsumptionKwh: 5000, pricesIncludeVat: false };
    assert.equal(Math.round(yearOf(finnish, { currency: "EUR" }).amount * 100), 70_280);
  });
});

describe("a price that changes later", () => {
  it("holds from its day on, for the part that changes and no other", () => {
    assert.deepEqual(termsOn(contract, "2027-01-11"), fixed);
    assert.deepEqual(termsOn(contract, "2027-01-12"), { ...fixed, monthlyFeeSek: 69 });
    assert.deepEqual(settledOn(contract, "2027-01-11"), contract);
    assert.deepEqual(settledOn(contract, "2027-01-12"), { ...contract, terms: { ...fixed, monthlyFeeSek: 69 }, nextTerms: null });
  });

  it("builds on the change before it, and one without a day comes last", () => {
    const both = { ...contract, nextTerms: { renewalDate: { fixedPriceOrePerKwh: 99 }, discountEndDate: { monthlyFeeSek: 69 } } };
    assert.deepEqual(termSteps(both).map(({ field, date, terms }) => [field, date, terms.fixedPriceOrePerKwh, terms.monthlyFeeSek]), [
      [null, null, 94, 49],
      ["discountEndDate", "2027-01-12", 94, 69],
      ["renewalDate", "2027-03-13", 99, 69],
    ]);
    assert.deepEqual(termSteps({ ...both, discountEndDate: null }).map(({ field, date }) => [field, date]), [[null, null], ["renewalDate", "2027-03-13"], ["discountEndDate", null]]);
    assert.deepEqual(termsOn({ ...both, discountEndDate: null }, "2027-02-01"), fixed, "nobody knows the day, so it hasn't come");
  });

  it("drops the price per kWh of the other kind when the kind changes", () => {
    assert.deepEqual(withTerms(fixed, { priceModel: "spot", markupOrePerKwh: 5 }), { priceModel: "spot", markupOrePerKwh: 5, monthlyFeeSek: 49, annualConsumptionKwh: 12_000 });
    assert.equal("markupOrePerKwh" in withTerms(spot, { priceModel: "fixed" }), false);
    assert.equal(withTerms(spot, { priceModel: "variable" }).markupOrePerKwh, 6.9, "both follow the market");
  });

  it("counts in twelve months for the months it holds, and says what a year comes to after them", () => {
    const from = (start, changed = contract) => twelveMonthsFrom(start, changed, SEK);
    assert.deepEqual(from("2026-10-12"), { kind: "fixed", amount: 11_868 + 9 * 20, later: 12_108, missing: [] });
    assert.equal(from("2027-03-13").amount, 12_108);
    assert.equal(from("2026-10-12", { ...contract, discountEndDate: null }).amount, 12_108, "without a day it counts from the start");
    const toMarket = { ...contract, nextTerms: { renewalDate: { priceModel: "spot", markupOrePerKwh: 5 } } };
    assert.deepEqual(from("2026-12-13", toMarket), { kind: "market", amount: 1188, later: 1188, missing: [] }, "a fixed price and a market price don't add up");
    assert.deepEqual(from("2026-10-12", { ...contract, terms: { ...fixed, annualConsumptionKwh: undefined } }).missing, ["yearlyUse"]);
  });

  it("is open after a day that ends the price with no word on the next one", () => {
    const open = (changed, day = "2026-12-28") => openPriceDays({ ...contract, ...changed }, day).map(({ field }) => field);
    assert.deepEqual(open({}), ["renewalDate"], "the discount's end is answered, the renewal isn't");
    assert.deepEqual(open({ nextTerms: null }), ["discountEndDate", "renewalDate"]);
    assert.deepEqual(open({ nextTerms: { renewalDate: { fixedPriceOrePerKwh: 99 } }, discountEndDate: null }), []);
    assert.deepEqual(open({ priceGuaranteeEndDate: "2027-03-13", nextTerms: { renewalDate: { fixedPriceOrePerKwh: 99 } }, discountEndDate: null }), [], "the same day, by its other name");
    assert.deepEqual(open({ terms: spot, nextTerms: null, discountEndDate: null }), [], "what a supplier adds goes on after a renewal");
    assert.deepEqual(open({ renewalDate: "none", nextTerms: null, discountEndDate: null }), []);
    assert.deepEqual(open({}, "2027-04-01"), [], "that has been");
  });
});

describe("an amount a year", () => {
  it("isn't what electricity costs altogether when it leaves next to nothing for the kWh", () => {
    // The monthly fee of 69 kr, taken for the whole price.
    for (const amount of [12 * 69, 12 * 49]) assert.equal(canBeWholeBill(amount, fixed, "SEK"), false, String(amount));
    for (const amount of [11_868, 9000, 12_108]) assert.equal(canBeWholeBill(amount, fixed, "SEK"), true, String(amount));
    assert.equal(canBeWholeBill(828, { annualConsumptionKwh: 12_000 }, "SEK"), false, "7 öre a kWh");
    assert.equal(canBeWholeBill(828, {}, "SEK"), true, "without the use nobody can tell");
    assert.equal(canBeWholeBill(554, { annualConsumptionKwh: 5000 }, "EUR"), true);
  });
});
