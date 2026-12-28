/**
 * The day the user wants something back, as they say it in English, Swedish and Finnish, with and without the dots. What
 * could be two days, or none, is left to the assistant.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readWhen } from "../scripts/lib/when-words.mjs";

const SATURDAY = "2026-12-26";
const withoutDots = (text) => text.replace(/[äå]/g, "a").replace(/[ÄÅ]/g, "A").replace(/ö/g, "o").replace(/Ö/g, "O");
const readAll = (phrases, today = SATURDAY) => Object.fromEntries(phrases.flatMap((phrase) => [phrase, withoutDots(phrase)]).map((phrase) => [phrase, readWhen(phrase, today)]));
const assertRead = (day, phrases, today) => assert.deepEqual(readAll(phrases, today), Object.fromEntries(Object.keys(readAll(phrases, today)).map((phrase) => [phrase, day])));

describe("a day after today", () => {
  const SAID = {
    "2026-12-27": ["Remind me tomorrow", "Påminn mig imorgon", "Ta det i morgon", "Muistuta huomenna"],
    "2026-12-28": ["Ask me on Monday", "after the weekend", "next week", "Fråga mig på måndag", "efter helgen", "nästa vecka", "Kysy maanantaina", "viikonlopun jälkeen", "ensi viikolla", "the day after tomorrow", "i övermorgon", "ylihuomenna"],
    "2027-01-01": ["Let's wait until Friday", "Vi väntar till fredag", "Odotetaan perjantaihin", "until 1 January", "till den 1 januari", "1. tammikuuta"],
    "2026-12-31": ["not before Friday, so before Friday then", "before 1 January", "före den 1 januari", "ennen 1. tammikuuta"],
    "2027-01-04": ["Remind me about this next month", "Påminn mig nästa månad", "Muistuta ensi kuussa", "in January", "i januari", "tammikuussa"],
    "2027-01-09": ["in two weeks", "in 14 days", "in a fortnight", "om två veckor", "om 14 dagar", "kahden viikon päästä", "14 päivän kuluttua"],
    "2027-01-15": ["on 15 January", "Jan 15", "January 15th", "on the 15th", "den 15 januari", "den 15:e", "15.1.", "15. päivä", "2027-01-15", "15/1"],
    "2027-02-26": ["in two months", "om ett par månader", "parin kuukauden päästä"],
    "2027-03-01": ["Remind me in March", "Skjut på det till mars", "Maaliskuussa"],
    "2027-05-31": ["on 31 May", "den 31 maj", "31. toukokuuta"],
  };
  for (const [day, phrases] of Object.entries(SAID)) it(`${day}: ${phrases.slice(0, 3).join(" · ")}`, () => assertRead(day, phrases));

  it("the first working week of next month is a week away at least", () => {
    assert.equal(readWhen("next month", "2026-12-02"), "2027-01-04");
    assert.equal(readWhen("next month", "2026-12-31"), "2027-01-11");
  });

  it("a weekday said on that day is the one after it, and a month ends where it ends", () => {
    assert.equal(readWhen("on Friday", "2027-01-01"), "2027-01-08");
    assert.equal(readWhen("in a month", "2027-01-31"), "2027-02-28");
    assert.equal(readWhen("on the 31st", "2027-02-01"), "2027-03-31");
  });
});

describe("not now", () => {
  it("is for the week, month or day after it", () => {
    assertRead("2026-12-28", ["not this week", "Don't bring it up this week", "inte den här veckan", "ei tällä viikolla"]);
    assertRead("2027-01-04", ["not this month", "inte den här månaden", "ei tässä kuussa"]);
    assertRead("2026-12-27", ["not today", "inte idag", "ei tänään"]);
  });

  it("is no wish without the no", () => {
    assertRead(null, ["this week", "den här veckan", "tällä viikolla", "I looked at it this week"]);
  });
});

describe("what words alone don't settle", () => {
  it("next Friday and 3/5 are two days each", () => assertRead(null, ["next Friday", "nästa fredag", "ensi perjantaina", "on 3/5"]));

  it("a day that has been, two days, or no day at all", () => {
    assertRead(null, ["2026-12-01", "on Monday or on Friday", "between 5 January and 9 January", "later", "senare", "myöhemmin", "after Christmas", "29 February", "31.2.", ""]);
    assertRead(null, ["I may in general wait", "I march on", "Jag kan inte nu", "I have two weeks of holiday"]);
  });
});
