// What a no is, in the words people use: it closes the question, and nothing that isn't one may.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { YES_TO, isPlainYes, readYes } from "../scripts/lib/approval-language.mjs";
import { isNo, isPlainNo, turnsDown } from "../scripts/lib/refusal-language.mjs";

const all = (replies, check, expected) => assert.deepEqual(replies.filter((reply) => check(reply) !== expected), [], `should be ${expected}`);
const plain = (does) => (reply) => isPlainNo(reply, does);
const anyNo = (does) => (reply) => isNo(reply, does);

describe("a plain no", () => {
  it("turns something down, in each language", () => {
    all(["No", "no thanks", "Nope, leave it", "Don't do it", "Cancel", "Never mind", "👎", "No, thanks anyway", "Leave them as they are"], plain(), true);
    all(["Nej", "nej tack", "Nä, låt det vara", "Avbryt", "Gör inte det", "Nej tack ändå", "Strunta i det"], plain(), true);
    all(["Ei", "ei kiitos", "Ei, anna olla", "Älä tee", "Peruuta", "Ala muuta mitaan", "Ei tarvii, kiitti kuitenkin"], plain(), true);
    all(["Please don't do it", "Nej, tack så mycket", "Ei kiitos paljon", "nooo", "neeej", "Hmm, no", "wait, no", "nej förresten"], plain(), true);
  });

  it("is no other answer: a yes, a doubt, a delay, a question or another wish", () => {
    for (const does of [undefined, "remove", "save"]) {
      all(["Yes", "No problem, go ahead", "Not now", "Not yet", "Maybe not", "No?", "No, make it Sunday", "No gym on Friday", "", "No, maybe", "No, yes", "No, not sure"], plain(does), false);
      all(["Ja", "Inga problem, kör", "Inte nu", "Nej?", "Nej, ta söndag istället", "Kanske inte"], plain(does), false);
      all(["Joo", "Ei haittaa, tee se", "Ei vielä", "Ei tiistaina", "Ei kun sunnuntaina", "Ehkä ei", "En tiedä"], plain(does), false);
    }
    // Whatever closes a question never also says yes to it.
    for (const phrase of ["No", "Nej tack", "Ei, anna olla", "Cancel", "👎"]) assert.equal(isPlainYes(phrase), false, phrase);
  });

  it("can say what not to do, or what to do instead, about the thing in question", () => {
    all(["No, keep it.", "no keep it", "Don't delete it.", "please don't delete that task", "I don't want to delete it", "you don't need to remove it", "keep it for now", "leave it on the list", "I still need it", "no thank you, keep it on my list"], plain("remove"), true);
    all(["Nej, behåll den.", "nej behall den", "Ta inte bort den", "ta den inte bort", "radera den inte", "nej förresten, låt den vara", "den ska vara kvar", "jag behöver den fortfarande", "jag vill inte att du tar bort den"], plain("remove"), true);
    all(["Ei, pidä se.", "ei pida se", "Älä poistakaan.", "älä sittenkään poista sitä", "älkää poistako sitä", "ei poisteta", "en halua poistaa sitä", "anna sen olla", "se saa jäädä", "tarvitsen sitä vielä"], plain("remove"), true);
    all(["don't save that", "spara inte det", "kom inte ihåg det", "älä tallenna sitä", "ei tallenneta"], plain("save"), true);
    all(["don't move it", "keep it as it is", "flytta den inte", "älä siirrä sitä", "ei muuteta"], plain("change"), true);
    all(["No, don't create these", "nej, skapa dem inte", "älä luo niitä"], plain("create"), true);
    // The same words about something else are another matter.
    all(["don't save it", "spara inte det", "älä tallenna sitä"], plain("remove"), false);
  });

  it("isn't a yes: “keep it” saves what is to be saved, and keeps what is to be deleted", () => {
    for (const reply of ["Keep it", "yes keep it"]) assert.deepEqual([isNo(reply, "save"), readYes(reply, YES_TO.save) !== null], [false, true], reply);
    for (const reply of ["Keep it", "behåll den", "pidä se"]) assert.deepEqual([isPlainNo(reply, "remove"), readYes(reply, YES_TO.remove)], [true, null], reply);
    all(["delete it", "ta bort den", "poista se", "take it away", "don't keep it", "behåll den inte", "älä pidä sitä", "I don't need it anymore", "jag behöver den inte längre", "en tarvitse sitä enää"], plain("remove"), false);
  });

  it("isn't what sounds like one: in Finnish “no” is “well”, and in Swedish “en” is “a”", () => {
    all(["no hyvä", "no niin", "no joo", "No kiva", "no kiitos", "en kopp kaffe", "Anna", "let me think", "senare eller nu"], plain("remove"), false);
    all(["no hyvä", "no niin", "no joo", "no hyvä, tee se", "nej det ser bra ut", "nej, det ser bra ut", "en kopp kaffe"], anyNo("remove"), false);
  });
});

describe("a no in the answer to a question", () => {
  it("is one whatever else the answer says", () => {
    all(["No, make it Sunday", "no, I still have to call them", "not now", "later", "Actually, keep that one", "yeah, no", "No, why would you?", "I haven't done it yet", "I'd rather keep the one from Monday", "Yes. No wait, keep it"], anyNo("remove"), true);
    all(["Nej, ta söndag istället", "inte nu", "senare", "jag vill inte att du raderar Ring klubben", "det är inte klart än", "ja nej"], anyNo("remove"), true);
    all(["Ei, siirrä se perjantaille", "ei vielä", "myöhemmin", "en ole tehnyt sitä vielä", "joo ei"], anyNo("remove"), true);
  });

  it("isn't there when they agree, ask back, or don't know yet", () => {
    all(["yes", "Yes, delete it, I don't need it anymore", "No problem, go ahead", "why not", "Which one is that?", "Why not?", "not sure", "maybe not", "I don't know", "no idea", "what's the weather tomorrow"], anyNo("remove"), false);
    all(["okej ta bort den", "inga problem", "varför inte", "vet inte", "kanske inte", "ingen aning"], anyNo("remove"), false);
    all(["joo poista vaan", "ei haittaa", "miksi ei", "en tiedä", "ehkä ei", "ei mitään hajua"], anyNo("remove"), false);
  });
});

describe("a no in the chat that nobody passed on", () => {
  const next = (reply) => turnsDown(reply, "remove", { isNext: true });
  const later = (reply) => turnsDown(reply, "remove", { isNext: false });

  it("counts in the first message after the question", () => {
    all(["No", "nej tack", "ei", "no, I still have to call them", "Hmm, no", "No, why would you?", "Nej, behåll den", "älä poista"], next, true);
    all(["yes", "what's the weather", "no gym on Friday", "I can't play on Sunday", "not sure", "No?", "nej det ser bra ut"], next, false);
  });

  it("counts later only when it says what not to do", () => {
    all(["don't delete it after all", "and keep that task please", "behåll den", "Älä sittenkään poista sitä"], later, true);
    all(["No", "nej tack", "ei", "no, on Sunday", "cancel", "keep it short", "don't save that", "shall I keep it?"], later, false);
  });
});
