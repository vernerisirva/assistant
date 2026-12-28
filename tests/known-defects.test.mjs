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
import { createContractStore, runContractAction } from "../scripts/lib/contracts.mjs";
import { readAnswer } from "../scripts/lib/decision-words.mjs";
import { normalizeCustomRecipe, resolveRecipe } from "../scripts/lib/recipes.mjs";
import { buildOpenClawConfig } from "../scripts/render-openclaw-config.mjs";

const knownDefect = (id, shouldBe, holds) =>
  test(`${id}: ${shouldBe}`, () => assert.throws(holds, AssertionError, "This is repaired. Move the test to where it belongs, without the wrapping."));

const root = fileURLToPath(new URL("..", import.meta.url));
const answerTo = (reply) => readAnswer(reply, { today: "2026-12-28" });

for (const reply of ["let's wait three days", "vänta tre dagar", "odotetaan kolme päivää"]) {
  knownDefect("wait-in-words-not-understood", `“${reply}” names the day to come back`, () => assert.deepEqual(answerTo(reply), { answer: "postpone", until: "2026-12-31" }));
}

for (const reply of ["I'm skipping it", "jag skippar den", "nej, jag tar inte det", "en ota sitä"]) {
  knownDefect("a-no-stays-to-be-done", `“${reply}” ends it`, () => assert.equal(answerTo(reply).answer, "dismiss"));
}

knownDefect("spare-model-never-steps-in", "the agent has a second model for when the first is overloaded", () => {
  // OpenClaw takes a model given as plain text without the fallbacks of the defaults.
  const { agents } = buildOpenClawConfig({ HILLA_TELEGRAM_BOT_TOKEN: "made-up", TELEGRAM_USER_ID: "1", PRIMARY_MODEL: "openai/a", ROUTINE_MODEL: "openai/b" }, root);
  assert.deepEqual(agents.list.map(({ model = agents.defaults.model }) => model.fallbacks), [["openai/b"]]);
});

knownDefect("known-price-called-unknown", "a contract with a price per kWh and a monthly fee has a price", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "hilla-defects-"));
  try {
    const terms = { priceModel: "fixed", fixedPriceOrePerKwh: 94, monthlyFeeSek: 49, annualConsumptionKwh: 12000 };
    const contract = { category: "electricity", provider: "Norrfiktiv El", terms, renewalDate: "2027-03-13", source: { type: "user_message" }, monitor: true };
    const preview = runContractAction("add", contract, { store: createContractStore({ stateDir }), today: "2026-12-28" });
    assert.equal(preview.status, "preview");
    assert.doesNotMatch(preview.telegramText, /price unknown/);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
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
