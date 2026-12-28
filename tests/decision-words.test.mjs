/**
 * What the user answers about an open decision. An answer read wrong makes Hilla silent about something that matters, or
 * brings back what they were done with. So what doesn't say one thing is read as nothing, and the assistant asks.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readAnswer } from "../scripts/lib/decision-words.mjs";

const TODAY = "2026-12-26";
const read = (reply) => readAnswer(reply, { today: TODAY });
const assertRead = (answer, replies) => assert.deepEqual(Object.fromEntries(replies.map((reply) => [reply, read(reply).answer])), Object.fromEntries(replies.map((reply) => [reply, answer])));

const SAID = {
  postpone: {
    en: ["Remind me about this next month", "Let's wait until Friday", "Not now", "later", "Ask me again in two weeks", "Can you remind me about this next week?", "not this week", "bring it up again on Friday", "Let's look at it in January", "wait", "Hold off until March", "I'll think about it, remind me on Monday", "push it to next week", "give me until Friday", "let's leave it until March", "we'll decide on Friday"],
    sv: ["Påminn mig om det här nästa månad", "Vi väntar till fredag", "Ta upp det igen om två veckor", "inte nu", "Kan du påminna mig om det nästa vecka?", "inte den här veckan", "Vi avvaktar", "skjut på det till mars", "Fråga mig igen i januari", "hör av dig om en vecka", "kan vi ta det nästa vecka?", "jag bestämmer mig i januari", "lägg det på is till mars"],
    fi: ["Muistuta tästä ensi kuussa", "Odotetaan perjantaihin", "Palataan tähän kahden viikon päästä", "ei nyt", "Voitko muistuttaa tästä ensi viikolla?", "myöhemmin", "Muistuta minua maanantaina", "en ehdi nyt, muistuta huomenna", "jätetään maanantaihin", "päätän perjantaina", "kysy minulta ensi viikolla"],
  },
  handled: {
    en: ["I've already handled it", "It's done", "done", "Already sorted", "I took care of it", "I've booked it", "It's been taken care of", "I already renewed it", "I've handled it, stop reminding me", "I cancelled it last week", "I called them yesterday, it's sorted"],
    sv: ["Jag har redan fixat det", "Det är klart", "klart", "Det är redan ordnat", "Jag tog hand om det", "Jag har sagt upp avtalet", "har fixat det", "jag ringde dem igår, det är löst"],
    fi: ["Hoidin sen jo", "Se on jo hoidettu", "Olen jo hoitanut sen", "hoidettu", "Uusin sen jo", "Se on kunnossa", "tein sen eilen", "peruin sen eilen"],
  },
  watch: {
    en: ["Keep monitoring it", "Keep an eye on it", "Let me know if something changes", "just keep an eye on it for now", "tell me if the price drops", "keep me posted"],
    sv: ["Fortsätt bevaka det", "Håll koll på det", "Håll ett öga på det", "Säg till om något ändras", "bevaka det åt mig"],
    fi: ["Seuraa sitä edelleen", "Pidä sitä silmällä", "Jatka seuraamista", "Kerro jos jokin muuttuu", "seuraa tilannetta"],
  },
  dismiss: {
    en: ["Don't bring this up again", "Forget it", "Stop reminding me about this", "never mind", "I'm not interested", "please don't mention it again", "Stop watching it", "I don't want to hear about this again"],
    sv: ["Ta inte upp det här igen", "Sluta påminna mig om det", "Glöm det", "Påminn mig inte om det här igen", "Strunta i det", "Det är inte aktuellt längre", "nej tack, inte intresserad", "jag vill inte höra mer om det"],
    fi: ["Älä ota tätä enää esille", "Älä muistuta tästä enää", "Unohda se", "Anna olla", "Lopeta muistuttelu", "Ei kiinnosta", "Ei ole enää ajankohtainen", "en halua kuulla tästä enää"],
  },
  mine: {
    en: ["I'll handle it myself", "I'll take care of it", "leave it to me", "I'll do it tonight"],
    sv: ["Jag fixar det själv", "Jag tar hand om det", "jag ringer själv", "det fixar jag"],
    fi: ["Hoidan sen itse", "Teen sen itse", "soitan itse"],
  },
};

describe("what the user says about an open decision", () => {
  for (const [answer, byLanguage] of Object.entries(SAID)) {
    for (const [language, replies] of Object.entries(byLanguage)) it(`${answer}, in ${language}`, () => assertRead(answer, replies));
  }

  it("names the day to come back, when it says one", () => {
    const until = (reply) => read(reply).until;
    assert.equal(until("Let's wait until Friday"), "2027-01-01");
    assert.equal(until("Fortsätt bevaka det till mars"), "2027-03-01");
    assert.equal(until("Hoidan sen itse maanantaina"), "2026-12-28");
    assert.equal(until("Not now"), null);
    assert.equal(until("I booked it for 5 January"), null, "what is done doesn't come back");
  });
});

describe("a no and a time", () => {
  it("not until then is a delay, and no farewell", () => {
    for (const [reply, until] of Object.entries({
      "Don't remind me until Friday": "2027-01-01",
      "Don't bring this up again this week": "2026-12-28",
      "Don't bring this up before 15 January": "2027-01-14",
      "Påminn mig inte förrän på fredag": "2027-01-01",
      "Ta inte upp det igen den här veckan": "2026-12-28",
      "Älä muistuta ennen perjantaita": "2026-12-31",
      "Älä ota tätä esille tällä viikolla": "2026-12-28",
    })) assert.deepEqual(read(reply), { answer: "postpone", until }, reply);
  });

  it("a time that isn't a day is asked about, and never taken for never", () => assertRead(null, ["Don't bring this up until I'm back", "Ta inte upp det före semestern", "Älä muistuta ennen kuin palaan"]));

  it("not unless something changes is watching it", () => assertRead("watch", ["Don't remind me unless something changes", "Påminn mig inte om inte något ändras", "Älä muistuta ellei jokin muutu"]));
});

describe("what isn't an answer", () => {
  it("a question", () => assertRead(null, ["Did I handle it?", "Have you handled it?", "is it done?", "Should I remind them?", "Why did you remind me?", "Har jag fixat det?", "är det klart?", "Onko se hoidettu?", "What did you recommend?"]));

  it("something that isn't done, or may not be", () =>
    assertRead(null, ["I haven't handled it yet", "It's not done", "I think I've handled it", "Jag har inte fixat det än", "Det är inte klart", "Kanske har jag fixat det", "En ole hoitanut sitä vielä", "Se ei ole vielä hoidettu", "Yeah right, I've handled it"]));

  it("a step on the way, with an answer still to come", () =>
    assertRead(null, ["I called them yesterday", "I've sent it to them", "I've booked it but they haven't confirmed", "Handled, now I'm waiting for their reply", "Jag har ringt dem", "Jag har bokat, men väntar på bekräftelse", "Soitin heille eilen", "Varasin sen, mutta odotan vahvistusta"]));

  it("a request for advice", () => assertRead(null, ["Shall we wait?", "Should we wait until Friday?", "Ska vi vänta?", "Can we drop it?"]));

  it("a no to stopping", () => assertRead(null, ["Don't forget it", "Glöm inte det", "Älä unohda sitä", "Don't stop reminding me", "I don't want you to stop monitoring it"]));

  it("two answers that don't go together", () => assertRead(null, ["Keep monitoring it but don't bring it up again", "Done, but remind me next month"]));

  it("what somebody else did, or a fact about it", () => assertRead(null, ["they moved it to Thursday", "she cancelled our meeting", "The deadline is on Friday", "I've been waiting for two weeks", "I'm waiting for their reply"]));

  it("a choice, a thank you or a yes, which only the conversation explains", () => assertRead(null, ["Go with option A", "Vi kör på kvällsflyget", "ok", "yes", "kiitos", "tack", "tell me more", "I'm not sure", "vet inte", "en tiedä", ""]));
});
