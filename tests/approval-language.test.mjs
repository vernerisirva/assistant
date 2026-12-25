import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isPlainNo,
  YES_TO,
  approvalLanguagePolicy,
  isApprovalMessage,
  isPlainYes,
  readYes,
} from "../scripts/lib/approval-language.mjs";
import { isRequest } from "../scripts/lib/consent-words.mjs";

const allOf = (replies, test, expected) =>
  assert.deepEqual(replies.filter((reply) => test(reply) !== expected), [], `expected ${expected}`);

describe("approval language", () => {
  it("accepts natural approval replies when an approval is pending", () => {
    for (const phrase of [
      "approve",
      "ok",
      "okay",
      "that's ok",
      "thats is ok",
      "yes, do it",
      "go ahead",
      "proceed",
      "sounds good",
      "looks good",
      "sure",
    ]) {
      assert.equal(isApprovalMessage(phrase, { hasPendingApproval: true }), true, phrase);
    }
  });

  it("does not treat approvals as valid without a pending approval prompt", () => {
    assert.equal(isApprovalMessage("approve", { hasPendingApproval: false }), false);
  });

  it("rejects denials, questions, and ambiguous hedges", () => {
    for (const phrase of [
      "no",
      "do not approve",
      "don't do it",
      "stop",
      "cancel",
      "is that ok?",
      "can you approve this?",
      "maybe ok",
      "probably fine",
    ]) {
      assert.equal(isApprovalMessage(phrase, { hasPendingApproval: true }), false, phrase);
    }
  });

  it("checks the raw reply, so a question mark in any script, an ellipsis or a non-positive emoji is not an approval", () => {
    for (const phrase of [
      "ok？",
      "ok ❓",
      "ok ❔",
      "yes ⁉\uFE0F",
      "ok‽",
      "¿ok",
      "ok…",
      "ok...",
      "ok..",
      "fine…",
      "ok 🤔",
      "ok 👎",
      "okay ❌",
      "sure 🙄",
      "ok ✋",
      "ok ❤\uFE0F",
      "ok :/",
      "o\u200Bk",
      "👍",
    ]) {
      assert.equal(isApprovalMessage(phrase, { hasPendingApproval: true }), false, phrase);
    }
  });

  it("accepts a plain approval with ordinary punctuation or a positive emoji", () => {
    for (const phrase of ["OK!", "Looks good.", "that’s ok", "ok 👍", "OK 👍🏼", "ok ✅", "yes please", "Ok, go ahead!"]) {
      assert.equal(isApprovalMessage(phrase, { hasPendingApproval: true }), true, phrase);
    }
  });

  it("accepts plain Swedish and Finnish approvals", () => {
    for (const phrase of ["ja", "Ja tack", "japp", "okej", "kör", "Kör på!", "visst", "absolut", "låter bra", "Ser bra ut", "godkänt", "gör det", "joo", "kyllä", "selvä", "käy", "sopii", "näyttää hyvältä", "hyväksyn"]) {
      assert.equal(isApprovalMessage(phrase, { hasPendingApproval: true }), true, phrase);
    }
  });

  it("reads approve in each language, by itself and of what it is about", () => {
    for (const phrase of ["Approve", "Godkänn", "godkänn det", "Godkann", "Hyväksyn", "Hyväksy", "hyvaksy se"]) assert.deepEqual(readYes(phrase, YES_TO.change), { named: false, count: 1 }, phrase);
    for (const phrase of ["Approve the changes", "Godkänn ändringarna", "Hyväksy muutokset"]) assert.deepEqual([readYes(phrase, YES_TO.change)?.named, readYes(phrase, YES_TO.create)], [true, null], phrase);
    for (const phrase of ["Approve the plan", "Godkänn planen", "Hyväksy suunnitelma"]) assert.deepEqual([readYes(phrase, YES_TO.create)?.named, readYes(phrase, YES_TO.change)], [true, null], phrase);
    for (const phrase of ["Godkänn inte", "Godkänn?", "Godkänn bara gymmet", "Godkänn allt utom fredag", "Älä hyväksy", "Hyväksy?", "Hyväksy vain kuntosali", "Approve only the gym"]) {
      assert.equal(readYes(phrase, [...YES_TO.change, ...YES_TO.create]), null, phrase);
    }
  });

  it("rejects Swedish and Finnish replies that ask, hedge, refuse or change something", () => {
    for (const phrase of ["ja?", "kanske", "nej", "inte nu", "vänta", "ja men utan lax", "kör men flytta gymmet", "ehkä", "ei", "joo mutta ei lohta", "en tiedä"]) {
      assert.equal(isApprovalMessage(phrase, { hasPendingApproval: true }), false, phrase);
    }
  });

  it("refuses a reply longer than 240 characters", () => {
    assert.equal(isApprovalMessage(`ok${"!".repeat(238)}`, { hasPendingApproval: true }), true);
    assert.equal(isApprovalMessage(`ok${"!".repeat(239)}`, { hasPendingApproval: true }), false);
  });

  it("documents short approval examples for prompts", () => {
    assert.ok(approvalLanguagePolicy.acceptedExamples.includes("approve"));
    assert.ok(approvalLanguagePolicy.acceptedExamples.includes("that's ok"));
    assert.ok(approvalLanguagePolicy.acceptedExamples.includes("go ahead"));
  });
});

describe("a plain yes", () => {
  it("is one when every part of the reply is", () => {
    allOf(["Yes", "yes please", "Go ahead", "ok 👍", "please do", "Sure, thanks", "yes please, thank you", "Ja", "ja tack", "ja gärna", "ok gor sa", "Joo", "kyllä kiitos", "jep tee se", "ok kör, do it", "yes kiitos"], isPlainYes, true);
    allOf(
      [
        "aye, crack on", "Go on then, that's great", "That would be lovely, thank you. Please proceed.", "yesss exactly that 🔥", "cool cool make it happen",
        "självklart, fixa det", "jo men det är klart", "precis så vill jag ha det, tack", "aa jättebra, in med den",
        "anna palaa vaan", "Se käy oikein hyvin, ole hyvä ja tee niin.", "hyvä on, lyö lukkoon", "tottakai, siitä vaan", "jep, confirmed, tack",
      ],
      isPlainYes,
      true,
    );
  });

  it("is not one with anything else in it, and never a request on its own", () => {
    allOf(
      ["", undefined, "Thanks", "perfect", "all good thanks", "fine, thanks", "det går bra tack", "ok thanks", "yes?", "ok…", "yes if you must", "ja ja", "joo joo", "yes no", "ja men inte nu", "joo ehkä", "yes to the first one", "ok 🙄", "not yes", "jo visst för det funkade ju", "jo visst", "yeah right", "yes 😏", "jaaa", "exactly the opposite", "precis tvärtom", "just joo", "go on then, but shorter", "hyvä on, mutta myöhemmin", "bet you won't", "klockrent, tack", "no", "nej", "ei"],
      isPlainYes,
      false,
    );
    allOf(["Yes", "ja", "joo", "ok", "Go ahead"], isRequest, false);
  });

  it("finds the parts where one of them could also start another way", () => {
    allOf(
      [
        "Yes please do it", "Yes, please do it", "Please do it", "Exactly, that is fine", "I approve, this is good", "Let's go ahead",
        "Gärna, det går bra", "Jag godkänner, det blir perfekt", "Kör på, det funkar", "Precis, så gör vi",
        "Hyvä, näin tehdään", "Toteuta, se on ok", "Just niin tehdään",
      ],
      isPlainYes,
      true,
    );
    allOf(["Yes please do it tomorrow", "Please don't do it", "Precis, så gör vi inte", "Nyt toimii hyvin", "Just ok by me"], isPlainYes, false);
  });

  it("reads everyday wordings of one, also when it is said twice", () => {
    allOf(
      [
        "lgtm go ahead", "yep yep do it please", "Right, that's what I wanted. Yes.", "k cool yes do it", "Yes, it's fine", "Spot on, ship it 🚀", "That's okay",
        "Bra, då gör vi så", "Ja, det är okej för mig", "Snyggt! Kör.", "Det kan du göra", "oki doki, kör på", "Det ser jättefint ut, kör du",
        "Hienoa, kiitos! Toteuta vaan.", "jep kunnossa, menoksi", "Joo, otetaan se", "Voit", "joo sitä just halusin. kiitos!",
      ],
      isPlainYes,
      true,
    );
    allOf(["yep yep", "sure sure, ok", "It's fine", "That's it", "Jag är nöjd", "Kunnossa", "Det funkar nu", "Nyt toimii", "That's okay, thanks", "Joo just", "Good idea", "k", "You may be right", "Voit unohtaa sen"], isPlainYes, false);
  });

  it("reads a verdict as a yes, however it is worded", () => {
    allOf(
      [
        "That all looks really good to me", "Everything looks great", "It looks right", "Sounds like a plan", "Looks perfect, thank you",
        "Det här ser jättebra ut", "Allt ser bra ut tycker jag", "Det känns bra", "Ser perfekt ut, tack!", "Det blir bra så",
        "Se näyttää tosi hyvältä", "Hyvältä kuulostaa", "Mun mielestä näyttää hyvältä", "Nayttaa hyvalta", "Suunnitelma näyttää hyvältä, kiitos",
      ],
      isPlainYes,
      true,
    );
    allOf(
      [
        "Looks fine for now", "That looks good on you", "Looks good otherwise", "It looked good", "Seems good", "Looks like rain", "Looks better", "Sounds good in theory",
        "Det ser bättre ut", "Ser bra ut förutom fredag", "Det såg bra ut", "Det verkar bra", "Det ser inte bra ut", "Ser nästan bra ut",
        "Näytti hyvältä", "Näyttää paremmalta", "Vaikuttaa hyvältä", "Ei näytä hyvältä", "Näyttää melkein hyvältä", "Näyttää hyvältä paitsi perjantai",
      ],
      isPlainYes,
      false,
    );
  });

  it("isn't put together from words that only take note, give in or say thanks", () => {
    allOf(["Oh ok", "Mm, okej", "Aha, selvä", "Well, fine", "Ok, thank you", "Okej tack", "Selvä, kiitos", "Kiitos ja kiitos", "Hyvä ja kiitos", "Great, thanks", "All good now", "Bara okej", "Just fine"], isPlainYes, false);
    allOf(["Oh yes, please", "Well yes, go ahead", "Thanks, looks good", "Tack, det ser bra ut", "Kiitos, näyttää hyvältä", "Aa just niin, kiitos", "Käy, kiitos"], isPlainYes, true);
  });

  it("stays no yes when a yes stands beside words that only say how things are now", () => {
    allOf(["Ok, that works now", "Yes, all good now", "Ja, det funkar nu", "Okej, nu funkar det bra", "Joo, nyt toimii", "Ok, nyt toimii hyvin", "Nyt toimii, kiitos, joo"], isPlainYes, false);
  });

  it("waits for the rest of a reply that breaks off", () => {
    allOf(["Yes and", "Approve and", "Yes just", "Ok, och", "Joo ja", "Kyllä, hyvä ja", "Yes,", "Ja -"], isPlainYes, false);
    allOf(["Yes and go ahead", "Yes, just do it", "Kör och gör det", "Joo ja tee se", "Ok, ja", "Tack, ja"], isPlainYes, true);
  });

  it("takes the words of one question as a yes to that question only", () => {
    const said = {
      save: ["Yes, save it", "Ja tack, spara det", "Joo, tallenna se", "Looks good, remember it"],
      follow: ["Yes, start following it", "Ja, följ den", "Joo, ala seurata sitä"],
      remove: ["Yes, delete it", "Ja, ta bort den", "Joo, poista se", "Go ahead, remove it"],
      change: ["Yes, make the changes", "Ja, gör ändringarna", "Joo, tee muutokset", "Looks good, approve the changes"],
      create: ["Yes, create them", "Ser bra ut, lägg in uppgifterna", "Joo, luo tehtävät", "Perfect, put them in Todoist"],
    };
    assert.deepEqual(Object.keys(said), Object.keys(YES_TO));
    for (const [question, replies] of Object.entries(said)) {
      allOf(replies, (reply) => isPlainYes(reply, YES_TO[question]), true);
      allOf(replies, isPlainYes, false);
      for (const other of Object.keys(YES_TO).filter((name) => name !== question)) allOf(replies, (reply) => isPlainYes(reply, YES_TO[other]), false);
    }
    allOf(["Yes, don't delete it", "Delete it?", "Ja, ta inte bort den", "Joo, älä poista sitä", "Yes, delete the other one", "Yes, delete it and the list"], (reply) => isPlainYes(reply, YES_TO.remove), false);
  });

  it("reads the longest reply it accepts without getting stuck", () => {
    // "All right" is one part, or two when "all" is a yes of its own: that is 2 to the power of 23 ways.
    for (const unit of ["yes ", "looks ", "det ser ", "näyttää ", "kör ", "all right ", "'"]) {
      const started = performance.now();
      isPlainYes(`${unit.repeat(240).slice(0, 238)} x`, [...YES_TO.create, "all"]);
      assert.ok(performance.now() - started < 1000, `slow on repeated ${JSON.stringify(unit)}`);
    }
  });
});

describe("a plain no", () => {
  it("turns something down, in each language", () => {
    allOf(["No", "no thanks", "Nope, leave it", "Don't do it", "Cancel", "Never mind", "👎", "No, thanks anyway", "Leave them as they are"], isPlainNo, true);
    allOf(["Nej", "nej tack", "Nä, låt det vara", "Avbryt", "Gör inte det", "Nej tack ändå", "Strunta i det"], isPlainNo, true);
    allOf(["Ei", "ei kiitos", "Ei, anna olla", "Älä tee", "Peruuta", "Ala muuta mitaan", "Ei tarvii, kiitti kuitenkin"], isPlainNo, true);
    allOf(["Please don't do it", "Nej, tack så mycket", "Ei kiitos paljon"], isPlainNo, true);
  });

  it("is no other answer: a yes, a doubt, a delay, a question or another wish", () => {
    allOf(["Yes", "No problem, go ahead", "Not now", "Not yet", "Maybe not", "No?", "No, make it Sunday", "No gym on Friday", "", "No, maybe", "No, yes", "No, not sure"], isPlainNo, false);
    allOf(["Ja", "Inga problem, kör", "Inte nu", "Nej?", "Nej, ta söndag istället", "Kanske inte"], isPlainNo, false);
    allOf(["Joo", "Ei haittaa, tee se", "Ei vielä", "Ei tiistaina", "Ei kun sunnuntaina", "Ehkä ei", "En tiedä"], isPlainNo, false);
    // Whatever closes a question never also says yes to it.
    for (const phrase of ["No", "Nej tack", "Ei, anna olla", "Cancel", "👎"]) assert.equal(isPlainYes(phrase), false, phrase);
  });
});
