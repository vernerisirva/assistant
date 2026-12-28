/**
 * What the evaluation (docs/operations/evaluation.md) has found wrong in Hilla's helpers, written down as it should be.
 * Each test passes as long as the defect is there and fails when it is gone: then it goes, the other way round, to the
 * file where it belongs. The names are those in the evaluation's reports.
 */
import assert, { AssertionError } from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareContractOffers } from "../scripts/lib/contract-offers.mjs";
import { createContractStore, normalizeContractFields, runContractAction } from "../scripts/lib/contracts.mjs";
import { readAnswer } from "../scripts/lib/decision-words.mjs";
import { createQuestionLog } from "../scripts/lib/open-questions.mjs";
import { normalizeCustomRecipe, resolveRecipe } from "../scripts/lib/recipes.mjs";
import { checkConsent } from "../scripts/lib/shown-proposal.mjs";
import { buildComparison } from "../scripts/lib/travel-deals.mjs";
import { buildOpenClawConfig } from "../scripts/render-openclaw-config.mjs";

const knownDefect = (id, shouldBe, holds) =>
  test(`${id}: ${shouldBe}`, () => {
    try {
      holds();
    } catch (error) {
      if (error instanceof AssertionError) return;
      throw error;
    }
    assert.fail("This is repaired. Move the test to where it belongs, without the wrapping.");
  });
/** What a test needs to get as far as the defect. No AssertionError, so that it isn't taken for the defect itself. */
const orStop = (isRight, result) => {
  if (!isRight) throw new Error(JSON.stringify(result));
};

function inTemporaryFolder(work) {
  const folder = mkdtempSync(join(tmpdir(), "hilla-defects-"));
  try {
    return work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const root = fileURLToPath(new URL("..", import.meta.url));
const answerTo = (reply) => readAnswer(reply, { today: "2026-12-28" });

for (const reply of ["let's wait three days", "vänta tre dagar", "odotetaan kolme päivää"]) {
  knownDefect("wait-in-words-not-understood", `“${reply}” names the day to come back`, () => assert.deepEqual(answerTo(reply), { answer: "postpone", until: "2026-12-31" }));
}

for (const reply of ["I'm skipping it", "jag skippar den", "nej, jag tar inte det", "en ota sitä"]) {
  knownDefect("a-no-stays-to-be-done", `“${reply}” ends it`, () => assert.equal(answerTo(reply).answer, "dismiss"));
}

for (const reply of ["no, keep it", "nej, behåll den", "ei, pidä se"]) {
  knownDefect("a-no-with-more-words-is-forgotten", `after “${reply}” a later yes deletes nothing`, () => {
    const answers = inTemporaryFolder((folder) => {
      let turn = 0;
      const questions = createQuestionLog({ file: () => join(folder, "questions.json"), turn: () => `turn-${turn}` });
      const say = (replyText, proposal) => {
        turn += 1;
        return checkConsent({ scope: "todoist.delete", payload: { id: "1" }, does: "remove", questions, now: new Date(Date.UTC(2026, 11, 28, 10 + turn)), replyText, proposal });
      };
      const { proposal } = say();
      return [reply, "yes"].map((words) => say(words, proposal).status);
    });
    assert.deepEqual(answers, ["refused", "ask"]);
  });
}

knownDefect("spare-model-never-steps-in", "the agent has a second model for when the first is overloaded", () => {
  // OpenClaw takes a model given as plain text without the fallbacks of the defaults.
  const { agents } = buildOpenClawConfig({ HILLA_TELEGRAM_BOT_TOKEN: "made-up", TELEGRAM_USER_ID: "1", PRIMARY_MODEL: "openai/a", ROUTINE_MODEL: "openai/b" }, root);
  assert.deepEqual(agents.list.map(({ model = agents.defaults.model }) => model.fallbacks), [["openai/b"]]);
});

knownDefect("known-price-called-unknown", "a contract with a price per kWh and a monthly fee has a price", () => {
  const terms = { priceModel: "fixed", fixedPriceOrePerKwh: 94, monthlyFeeSek: 49, annualConsumptionKwh: 12000 };
  const contract = { category: "electricity", provider: "Norrfiktiv El", terms, renewalDate: "2027-03-13", source: { type: "user_message" }, monitor: true };
  const preview = inTemporaryFolder((stateDir) => runContractAction("add", contract, { store: createContractStore({ stateDir }), today: "2026-12-28" }));
  orStop(preview.status === "preview", preview);
  assert.doesNotMatch(preview.telegramText, /price unknown/);
});

/** Norrfiktiv's electricity, 94 öre per kWh and 49 kr a month until 12 January, beside the offer Robin got from Solfiktiv. */
function comparedWithTheOffer({ terms = {}, ...prices }) {
  const electricity = { agreement: "supply", priceModel: "fixed", fixedPriceOrePerKwh: 94, monthlyFeeSek: 49, annualConsumptionKwh: 12000, ...terms };
  const { value, problems } = normalizeContractFields({ category: "electricity", provider: "Norrfiktiv El", terms: electricity, discountEndDate: "2027-01-12", renewalDate: "2027-03-13", ...prices }, { complete: true });
  orStop(problems.length === 0, problems);
  const checkedAt = "2026-12-28T08:30:00Z";
  const known = { evidence: "personalized_quote", oneTimeFees: [], recurringFees: [], equivalence: "equivalent", eligibility: "open", source: "user", checkedAt };
  const offer = { id: "A", provider: "Solfiktiv El", terms: { priceModel: "fixed", fixedPriceOrePerKwh: 79, monthlyFeeSek: 89, pricesIncludeVat: true }, ...known };
  const contract = { ...value, status: "active", monitoring: { enabled: true, until: null }, history: [] };
  const result = compareContractOffers({ contract, research: { checkedAt, offers: [offer] }, now: new Date("2026-12-28T09:00:00Z") });
  orStop(result.comparison, result);
  return result.comparison;
}
const aMonth = (amount) => ({ amount, currency: "SEK", period: "month" });

knownDefect("monthly-fee-saved-as-the-whole-price", "a new monthly fee isn't what electricity costs altogether", () => {
  // "The fee is 69 kr after that" makes 12 108 kr a year, and not 828.
  assert.notEqual(comparedWithTheOffer({ terms: { pricesIncludeVat: true }, nextPrice: aMonth(69) }).current.amount, 828);
});

knownDefect("asks-for-the-offer-they-gave", "whoever has an offer in hand isn't told to ask for one", () => {
  // Whether Norrfiktiv's price has VAT in it isn't known here, as in the conversation.
  const { offers, recommendation } = comparedWithTheOffer({ currentPrice: aMonth(989), nextPrice: aMonth(1009) });
  orStop(offers[0].difference === 1560, offers);
  assert.notEqual(recommendation.kind, "request_quote");
});

knownDefect("recipe-steps-lose-their-ingredients", "a step says what goes in, and not only how much", () => {
  const ingredients = [
    { id: "ris", name: "jasminris", amount: 2.25, unit: "dl", section: "dry-goods" },
    { id: "vatten", name: "vatten", amount: 4.5, unit: "dl", section: "other", staple: true },
  ];
  const recipe = { name: "Kokt ris", servings: 3, ingredients, steps: ["Koka {ris} med {vatten} enligt anvisningen.", "Låt det ånga av under lock."] };
  const [first] = resolveRecipe(normalizeCustomRecipe(recipe, { language: "sv" }), { language: "sv" }).steps;
  assert.match(first, /ris/);
});

knownDefect("priced-line-lists-unpriced-items", "a trip calls only that priced which has a price", () => {
  const found = { currency: "EUR", status: "indicative", checkedAt: "2026-12-28T10:00:00Z" };
  const stay = { item: "hotel", label: "Hotel Fiktiva", amount: 95, per: "room_night", forParty: { adults: 1, rooms: 1 }, source: "https://hotel.example.com/prices", ...found };
  const rounds = { item: "green_fees", amount: 80, per: "round", rounds: 3, source: "https://golf.example.com/prices", ...found };
  const bag = { item: "golf_bag", label: "Golf bag with the airline", status: "unavailable" };
  const where = { title: "Costa del Sol", from: ["ARN"], to: ["AGP"], city: "Marbella", depart: "2027-02-14", return: "2027-02-19" };
  const golf = { rounds: 3, courses: [{ name: "Fiktiva Golf", source: "https://golf.example.com" }], teeTimes: { status: "not_checked" } };
  const option = { id: "A", ...where, golf, why: "Close to the courses.", advantages: ["Short transfers"], tradeOffs: ["Cool evenings"], costs: [stay, rounds, bag] };
  const request = { title: "Golf in February", kind: "golf", travellers: 1, rooms: 1, rounds: 3 };
  const fx = { sekPerUnit: { EUR: 11 }, date: "2026-12-28", source: "https://www.ecb.europa.eu/" };
  const comparison = buildComparison({ request, fx, options: [option] }, { now: new Date("2026-12-28T12:00:00Z") });
  orStop(comparison.ok, comparison);
  assert.doesNotMatch(comparison.telegramText, /^Priced:.*Golf bag/m);
});
