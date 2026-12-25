import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createContractStore, resolveContract, runContractAction } from "../scripts/lib/contracts.mjs";
import { isFormOf } from "../scripts/lib/word-forms.mjs";

const NOW = new Date("2026-12-28T09:00:00Z");
const price = (amount, period = "month", currency = "SEK") => ({ amount, currency, period });

function withRegister(contracts = []) {
  const stateDir = mkdtempSync(join(tmpdir(), "hilla-contract-names-"));
  const store = createContractStore({ stateDir });
  let counter = 0;
  const context = { store, now: NOW, today: "2026-12-28", random: () => Buffer.from([0, 0, 0, (counter += 1)]) };
  const run = (action, input) => runContractAction(action, input, context);
  const approve = (action, input) => {
    const preview = run(action, input);
    return preview.status === "preview" ? run(action, { ...input, approval: { digest: preview.digest, replyText: "ja" } }) : preview;
  };
  for (const contract of contracts) assert.equal(approve("add", contract).status, "saved", contract.provider);
  return { store, run, approve, count: () => readdirSync(store.recordsDir).filter((name) => name.endsWith(".json")).length, cleanup: () => rmSync(stateDir, { recursive: true, force: true }) };
}

describe("word forms", () => {
  it("tell a Swedish or Finnish form of a word from another word", () => {
    for (const [base, ...forms] of [
      ["försäkring", "försäkringen", "försäkringens", "försäkringar", "försäkringarna"],
      ["bredband", "bredbandet"], ["elavtal", "elavtalet"], ["gym", "gymmet"], ["el", "elen"], ["telia", "telias"],
      ["vakuutus", "vakuutuksen", "vakuutukseni", "vakuutuksesta", "vakuutusta", "vakuutuksia"],
      ["liittymä", "liittymän", "liittymäni", "liittymästä"], ["puhelin", "puhelimen"], ["jäsenyys", "jäsenyyden"],
      ["netti", "netin"], ["koti", "kodin"], ["kortti", "kortin"], ["suominen", "suomisen"],
      ["elisa", "elisan", "elisaa", "elisalta"], ["fortum", "fortumin", "fortumilta"], ["if", "ifin", "ifs"],
    ]) {
      for (const form of forms) assert.ok(isFormOf(form, base), `${form} of ${base}`);
    }
    for (const [other, base] of [["elisa", "el"], ["ifrån", "if"], ["bilen", "bild"], ["elnät", "el"], ["sala", "sali"], ["telia", "tele2"], ["auto", "autovakuutus"]]) {
      assert.ok(!isFormOf(other, base), `${other} isn't ${base}`);
    }
  });
});

describe("finding a contract by the user's words", () => {
  const CONTRACTS = [
    { category: "mobile", provider: "Esimerkki Oyj", product: "Liittymä 5G" },
    { category: "car_insurance", provider: "Exempel Försäkring AB", product: "Helförsäkring", label: "Volvo" },
    { category: "home_insurance", provider: "Exempel Försäkring AB" },
    { category: "electricity", provider: "Norrsken Energi", terms: { agreement: "supply" } },
    { category: "broadband", provider: "Fibra", product: "Fiber 250" },
    { category: "gym", provider: "Kunto", product: "Kuukausijäsenyys" },
    { category: "streaming", provider: "Filmia" },
  ];
  const cases = {
    Swedish: [["elavtalet", "electricity"], ["strömavtalet hos Norrsken", "electricity"], ["försäkringen på Volvon", "car_insurance"], ["min bilförsäkring", "car_insurance"], ["hemförsäkringen", "home_insurance"], ["bredbandet från Fibra", "broadband"], ["Filmias abonnemang", "streaming"], ["gymmet", "gym"], ["mobilabonnemanget", "mobile"]],
    Finnish: [["Esimerkin liittymä", "mobile"], ["sähkösopimukseni", "electricity"], ["Norrskenin sähkösopimus", "electricity"], ["kotivakuutukseni", "home_insurance"], ["autovakuutuksen", "car_insurance"], ["Fibran netti", "broadband"], ["laajakaistani", "broadband"], ["kuntosalin jäsenyys", "gym"], ["puhelinliittymästä", "mobile"], ["Filmian tilaus", "streaming"]],
    English: [["my car insurance", "car_insurance"], ["the Volvo", "car_insurance"], ["the Fibra one", "broadband"], ["my phone contract", "mobile"]],
  };
  for (const [language, words] of Object.entries(cases)) {
    it(`understands ${language}`, () => {
      const { store, cleanup } = withRegister(CONTRACTS);
      try {
        const { records } = store.listWithIssues();
        for (const [target, category] of words) {
          const found = resolveContract(records, { target });
          assert.deepEqual([found.status, found.record?.category], ["resolved", category], target);
        }
      } finally {
        cleanup();
      }
    });
  }

  it("still asks when the words fit several, and finds none for something else", () => {
    const { store, cleanup } = withRegister(CONTRACTS);
    try {
      const { records } = store.listWithIssues();
      assert.equal(resolveContract(records, { target: "försäkringen hos Exempel" }).status, "ambiguous");
      assert.equal(resolveContract(records, { target: "vakuutukseni" }).status, "ambiguous");
      for (const target of ["hundförsäkringen", "Telian liittymä", "elnätet i stugan"]) assert.equal(resolveContract(records, { target }).status, "none", target);
    } finally {
      cleanup();
    }
  });
});

describe("the same contract twice", () => {
  const insurance = { category: "car_insurance", provider: "Exempel Försäkring", currentPrice: price(5400, "year") };

  it("is noticed however the company is written", () => {
    for (const [first, second] of [
      ["Exempel Försäkring", "Exempel Försäkring AB"], ["Exempel Försäkring", "Exempel Försäkring AB (publ)"], ["Exempel Försäkring", "EXEMPEL FÖRSÄKRING"], ["Exempel Försäkring", "Aktiebolaget Exempel Försäkring"],
      ["Esimerkki", "Esimerkki Oyj"], ["Esimerkki Oy", "Oy Esimerkki Ab"], ["Esimerkki", "Esimerkki Suomi Oy"], ["Exempel", "Exempel Sverige AB"], ["Exempel Bredband", "ExempelBredband"], ["Exempel", "Exempel.se"], ["Exempel", "Exempel Mobil"],
    ]) {
      const { approve, count, cleanup } = withRegister([{ ...insurance, provider: first }]);
      try {
        const again = approve("add", { ...insurance, provider: second });
        assert.equal(again.status, "duplicate", `${first} and ${second}`);
        assert.match(again.telegramText, /Is this the same contract/);
        assert.equal(count(), 1);
      } finally {
        cleanup();
      }
    }
  });

  it("isn't seen in another company, another kind of insurance or one with a label of its own", () => {
    const { approve, count, cleanup } = withRegister([{ ...insurance, provider: "Exempel AB" }]);
    try {
      for (const other of [{ provider: "Exemplar AB" }, { provider: "AB Volt" }, { category: "home_insurance" }, { label: "Volvo" }]) {
        assert.equal(approve("add", { ...insurance, provider: "Exempel", ...other }).status, "saved", JSON.stringify(other));
      }
      assert.equal(count(), 5);
    } finally {
      cleanup();
    }
  });

  it("is asked about when the new one doesn't say which, and when it is filed as something more general", () => {
    const { approve, count, cleanup } = withRegister([{ ...insurance, label: "Volvo" }, { category: "streaming", provider: "Filmia" }]);
    try {
      const again = approve("add", insurance);
      assert.equal(again.status, "duplicate");
      assert.match(again.telegramText, /Car insurance \(Exempel Försäkring, Volvo\)/);
      assert.equal(approve("add", { category: "other", provider: "Filmia Oy" }).status, "duplicate");
      assert.equal(approve("add", { category: "other_insurance", provider: "Exempel Försäkring AB" }).status, "duplicate");
      assert.equal(count(), 2);
    } finally {
      cleanup();
    }
  });

  it("can't come from a change of the name either", () => {
    const { store, approve, cleanup } = withRegister([insurance, { ...insurance, label: "Saab" }]);
    try {
      const saab = store.listWithIssues().records.find((record) => record.label === "Saab");
      const changed = approve("update", { id: saab.id, changes: { label: null } });
      assert.equal(changed.status, "duplicate");
      assert.match(changed.telegramText, /That would make it the same as Car insurance \(Exempel Försäkring\)/);
      assert.equal(store.read(saab.id).label, "Saab");
      assert.equal(approve("update", { id: saab.id, changes: { notes: "Checked with the family" } }).status, "saved");
    } finally {
      cleanup();
    }
  });

  it("is no obstacle once the old one has ended", () => {
    const { approve, cleanup } = withRegister([insurance]);
    try {
      assert.equal(approve("end", { target: "car insurance", endReason: "switched" }).status, "saved");
      assert.equal(approve("add", insurance).status, "saved");
    } finally {
      cleanup();
    }
  });
});
