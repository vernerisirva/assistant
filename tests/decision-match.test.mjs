/** Which matter a sentence is about. Two that are taken for one lose the user a deadline; one that is taken for two costs a glance. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isNamedIn } from "../scripts/lib/decision-match.mjs";

const [MONDAY, FRIDAY, IN_APRIL] = ["2027-02-08", "2027-02-12", "2027-04-20"];
const isAbout = (name, text, { last = MONDAY, day = FRIDAY } = {}) => isNamedIn({ names: [name], days: [last] }, { text, day });
/** As for two sentences, of which neither is a name. */
const areOne = (one, other) => isAbout(one, other) || isAbout(other, one);

describe("a sentence is about a matter", () => {
  for (const [name, text] of [
    ["Club championship", "The club championship can still be joined until Friday."],
    ["Passport renewal", "The passport runs out on 12 February."],
    ["Summer cottage booking", "The booking for the summer cottage has to be confirmed by Friday."],
    ["Concert tickets", "Tickets for the concert go on sale on Friday."],
    ["Housing association meeting", "The housing association holds its annual meeting on Friday: vote by proxy?"],
    ["Klubbmästerskapet", "Anmälan till klubbmästerskapet stänger på fredag."],
    ["Bredbandsavtal", "Bredbandsavtalet löper ut den 12 februari."],
    ["Årsmötet i golfklubben", "Golfklubben håller årsmöte på fredag, anmälan krävs."],
    ["Seuran mestaruuskilpailu", "Ilmoittautuminen seuran mestaruuskilpailuun päättyy perjantaina."],
    ["Auton katsastus", "Auton katsastus pitää varata viimeistään perjantaina."],
    ["Sähkösopimus", "Sähkösopimuksen määräaika päättyy 12. helmikuuta."],
  ]) {
    it(`that has all of its name in it, in any form: ${name}`, () => assert.equal(isAbout(name, text), true, text));
  }

  for (const [name, text] of [
    ["Car insurance", "The home insurance renews on Friday."],
    ["Vattenfall electricity invoice December", "The electricity invoice from Fortum for December is due on Friday."],
    ["Club championship registration fee", "The registration fee for the club dinner is due on Friday."],
    ["Railway tickets to Göteborg", "The railway tickets to Malmö can be changed until Friday."],
    ["Visa for India", "The Visa card expires in February."],
    ["Hotellet i Oslo", "Hotellet i Bergen måste bekräftas senast fredag."],
    ["Fakturan från Ellevio", "Fakturan från Fortum förfaller på fredag."],
    ["Auton katsastus", "Auton vakuutus uusiutuu perjantaina."],
    ["Lento Málagaan", "Lento Lissaboniin on 90 euroa halvempi perjantaihin asti."],
    // Nothing in it says what it is.
    ["Reply by Friday", "Reply to the landlord by Friday."],
  ]) {
    it(`but not one that only sounds like it: ${name}`, () => assert.equal(isAbout(name, text), false, text));
  }

  it("only when the days fit, as far as they are known", () => {
    const text = "The summer cottage has to be paid.";
    assert.equal(isAbout("Summer cottage", text, { day: IN_APRIL }), false, "another time");
    for (const unknown of [{ last: null }, { day: null }, { last: null, day: null }]) assert.equal(isAbout("Summer cottage", text, unknown), true, JSON.stringify(unknown));
    // One word says too little without a day on both sides.
    assert.equal(isAbout("Passport", "The passport runs out on Friday."), true);
    for (const unknown of [{ last: null }, { day: null }]) assert.equal(isAbout("Passport", "The passport office has moved.", unknown), false, JSON.stringify(unknown));
  });

  it("by any of its names and days", () => {
    const contract = { names: ["Electricity", "Exempel Energi"], days: ["2027-02-01", "2027-02-15"] };
    for (const [text, day, is] of [["The electricity contract runs out.", "2027-02-15", true], ["Exempel Energi raises its price.", "2027-02-01", true], ["Exempel Energi raises its price.", "2027-03-01", false], ["The home insurance renews.", "2027-02-15", false]]) {
      assert.equal(isNamedIn(contract, { text, day }), is, text);
    }
  });
});

describe("what two reviews ask", () => {
  for (const [one, other] of [
    ["Registration for the club championship closes on Friday.", "The club championship: the registration ends on 12 February."],
    ["The home insurance renews in February at a higher price.", "Your home insurance will be renewed on 12 February unless you cancel."],
    ["Early-bird tickets for the design conference end on Friday.", "The design conference sells early-bird tickets until Friday."],
    ["Fritidsklubben behöver svar om sommarlägret senast fredag.", "Svar om sommarlägret ska till fritidsklubben senast fredag."],
    ["Ilmoittautuminen seuran mestaruuskilpailuun päättyy perjantaina.", "Seuran mestaruuskilpailun ilmoittautuminen sulkeutuu 12. helmikuuta."],
  ]) {
    it(`is one matter in other words: ${one}`, () => assert.equal(areOne(one, other), true, other));
  }

  for (const [one, other] of [
    ["The invoice from Vattenfall is due on Friday.", "The invoice from Telia is due on Friday."],
    ["Registration for the club championship closes on Friday.", "Registration for the club dinner closes on Friday."],
    ["Anna needs an answer about the cottage by Friday.", "Anna needs an answer about the concert by Friday."],
    ["The landlord offers a parking space.", "The landlord raises the rent from March."],
    ["Fakturan från Vattenfall förfaller på fredag.", "Fakturan från Telia förfaller på fredag."],
    ["Fritidsklubben behöver svar om sommarlägret senast onsdag.", "Fritidsklubben behöver svar om vintercupen senast fredag."],
    ["Taloyhtiö kysyy kantaa parvekeremonttiin keskiviikkoon mennessä.", "Taloyhtiö kysyy kantaa pihatalkoisiin perjantaihin mennessä."],
  ]) {
    it(`is two, however alike it reads: ${one}`, () => assert.equal(areOne(one, other), false, other));
  }
});
