import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyGolfChanges, deriveGolfWeek, emptyGolfInputs } from "../scripts/lib/golf-week.mjs";
import { weekDates } from "../scripts/lib/weekly-plan-dates.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const config = JSON.parse(readFileSync("config/weekly-plan.json", "utf8"));
const WEEK = "2026-10-26";
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const previousWeek = { golf: { roundsKnown: true, rounds: [{ date: "2026-10-24", holes: 18, competition: false }], focus: { mode: "areas", areas: ["Putting"] } } };
const read = (replyText, change, context = {}) =>
  applyGolfChanges(emptyGolfInputs(config), { replyText, ...change }, { weekStart: WEEK, previousWeek, normalWeekText: "Wednesday 9 holes, Saturday 18 holes", ...context });
const reasons = (...args) => read(...args).problems.map((problem) => problem.reason);

const round = (day, holes, extra = {}) => ({ rounds: [{ day, ...(holes ? { holes } : {}), ...extra }] });
const practice = (...days) => ({ practiceDays: days });
const WEEKDAYS = DAYS.slice(0, 5);

// The user's words, and what the agent makes of them. None of these leaves anything to ask.
const CLEAR = {
  "golf every day, however it is said": {
    change: { activeDays: 7 },
    words: [
      "Golf every single day next week",
      "I want to play golf each and every day",
      "Golf every last day of the week",
      "Golf every goddamn day",
      "Golf on each and every single day",
      "Golf daily",
      "Golf on all days",
      "All of the seven days, golf please",
      "Golf the entire week",
      "Golf all next week",
      "Golf for the whole of next week",
      "Golf throughout the week",
      "Golf Monday through Sunday",
      "Golf Mon-Sun",
      "Golf from Monday to Sunday",
      "Golf on weekdays and at the weekend",
      "Golf every day, no exceptions",
      "Why not golf every day",
      "I can't do the gym next week so golf every single day",
      "Golf varenda dag",
      "Golf varje enda dag nästa vecka",
      "Jag vill spela golf varenda jäkla dag",
      "Golf samtliga dagar",
      "Golf alla veckans dagar",
      "Golf hela nästa vecka",
      "Golf dagligen",
      "Golf var dag",
      "Golf varenda en av dagarna",
      "Golf varje dag utan undantag",
      "Golf mån–sön",
      "Golf från måndag till söndag",
      "Golfia joka ikinen päivä",
      "Haluan pelata golfia joka ainoa päivä ensi viikolla",
      "Golfia jok'ikinen päivä",
      "Golfia joka ikisenä päivänä",
      "Golfia jokaikinen päivä",
      "Golfia ihan joka päivä",
      "Golfia joka helvetin päivä",
      "Golfia viikon jokainen päivä",
      "Golfia kaikki päivät",
      "Golfia kaikkina viikon päivinä",
      "Golfia koko ensi viikon",
      "Golfia koko viikko",
      "Päivittäistä golfia",
      "Golfia maanantaista sunnuntaihin",
      "Golfia ma–su",
      "Golfia seitsemänä päivänä",
    ],
  },
  "no rest day": {
    change: { activeDays: 7 },
    words: [
      "I don't want a rest day",
      "No rest next week",
      "Zero rest days",
      "I don't want any days off from golf",
      "Drop the rest day",
      "Rest day not needed",
      "Skip the golf-free day",
      "Jag vill inte ha någon vilodag",
      "Ingen vila nästa vecka",
      "Skippa vilodagen",
      "Vilodag behövs inte",
      "Noll vilodagar",
      "En halua lepopäivää",
      "En tarvitse lepoa ensi viikolla",
      "Jätä lepopäivä pois",
      "Lepopäivä ei ole tarpeen",
      "Lepopäivää ei tarvita",
    ],
  },
  "no golf at all": {
    change: { activeDays: 0 },
    words: [
      "I won't be golfing next week",
      "Zero golf next week",
      "Leave golf out next week",
      "Skip golf next week",
      "I'm taking a break from golf",
      "A golf-free week, please",
      "Jag golfar inte nästa vecka",
      "Golffri vecka",
      "Hoppa över golfen nästa vecka",
      "Jag tar en paus från golfen",
      "Jätä golf pois ensi viikolta",
      "Ei yhtään golfia",
      "Ei lainkaan golfia ensi viikolla",
      "Golf jää väliin ensi viikolla",
      "Pidän taukoa golfista",
    ],
  },
  "no rounds": {
    change: { rounds: [] },
    words: [
      "No playing next week, just training",
      "I'm only practising next week",
      "Inga ronder nästa vecka",
      "Bara träning nästa vecka",
      "Pelkkää treeniä ensi viikolla",
      "Vain treeniä",
      "En aio pelata yhtään kierrosta",
    ],
  },
};
// The same for answers that each say their own thing.
const CLEAR_EACH = [
  ["Golf twice next week", { activeDays: 2 }],
  ["Golf only once", { activeDays: 1 }],
  ["Golf ett par dagar", { activeDays: 2 }],
  ["Bara en dag golf", { activeDays: 1 }],
  ["Golfia neljänä päivänä", { activeDays: 4 }],
  ["Golfia kolmena päivänä ensi viikolla", { activeDays: 3 }],
  ["Golfia viitenä päivänä", { activeDays: 5 }],
  ["Golfia kahdesti", { activeDays: 2 }],
  ["Golfia pari päivää", { activeDays: 2 }],
  ["Vain yhtenä päivänä golfia", { activeDays: 1 }],
  ["Golf every day except Sunday", { activeDays: 6 }],
  ["Golf every day except Sunday", { activeDays: 7, unavailableDays: ["sunday"] }],
  ["Golfia joka päivä paitsi sunnuntaina", { activeDays: 6, restDay: "sunday" }],
  ["Golf varje dag utom söndag", { practiceDays: DAYS.slice(0, 6) }],
  ["Golf only on Monday, Wednesday and Friday", { activeDays: 3, ...practice("monday", "wednesday", "friday") }],
  ["Golf on weekdays only", { activeDays: 5 }],
  ["Golf Mon - Thu", { activeDays: 4 }],
  ["Golf Monday to Thursday but no range", { activeDays: 4 }],
  // The message of 24 October, which used to be asked about: its words name golf on all seven days.
  [
    "Maybe 9 holes on friday, 18 on saturday and sunday. Golf practice on mon-friday and gym on tuesday and thursday",
    { activeDays: 7, addRounds: [{ day: "friday", holes: 9 }, { day: "saturday", holes: 18 }, { day: "sunday", holes: 18 }] },
  ],
  ["Practise every day but Sunday, when I play 18 holes", { activeDays: 7, ...round("sunday", 18) }],

  ["Pelaan ke 9 reikää ja la 18 reikää", { rounds: [{ day: "wednesday", holes: 9 }, { day: "saturday", holes: 18 }] }],
  ["To 9 reikää, su 18", { rounds: [{ day: "thursday", holes: 9 }, { day: "sunday", holes: 18 }] }],
  ["Kierros la", round("saturday")],
  ["Ke-iltana 9 reikää", round("wednesday", 9)],
  ["Lepopäivä pe", { restDay: "friday" }],
  ["En pääse pe", { unavailableDays: ["friday"] }],
  ["Treeniä ma, ke ja pe", practice("monday", "wednesday", "friday")],
  ["Range ti/to", practice("tuesday", "thursday")],
  ["Lauantaina täyspitkä kierros", round("saturday", 18)],
  ["Lauantaina kasitoista reikää", round("saturday", 18)],
  ["Puolikas kierros keskiviikkona", round("wednesday", 9)],
  ["Yhdeksänreikäinen keskiviikkona", round("wednesday", 9)],
  ["En hel runda på lördag", round("saturday", 18)],
  ["En halv runda på onsdag", round("wednesday", 9)],
  ["Artonhålsrunda på lördag", round("saturday", 18)],
  ["Half a round on Wednesday", round("wednesday", 9)],
  ["A complete round on Saturday", round("saturday", 18)],
  ["Viikkokisa keskiviikkona", round("wednesday", null, { competition: true })],
  ["Seurakilpailu lauantaina", round("saturday", null, { competition: true })],

  ["Harjoittelen joka arkipäivä", practice(...WEEKDAYS)],
  ["Harjoittelen arkena", practice(...WEEKDAYS)],
  ["Träna varenda vardag", practice(...WEEKDAYS)],
  ["Practise every single weekday", practice(...WEEKDAYS)],
  ["Practise every working day", practice(...WEEKDAYS)],
  ["Practise from Wednesday onwards", practice(...DAYS.slice(2))],
  ["Harjoittelu keskiviikosta eteenpäin", practice(...DAYS.slice(2))],
  ["Träning från och med onsdag", practice(...DAYS.slice(2))],
  ["I'm busy until Wednesday", { unavailableDays: ["monday", "tuesday", "wednesday"] }],
  ["Kiirettä keskiviikkoon asti", { unavailableDays: ["monday", "tuesday", "wednesday"] }],

  ["Maanantaina puolisen tuntia", { minutes: { monday: 30 } }],
  ["Maanantaina 1,5 tuntia", { minutes: { monday: 90 } }],
  ["Maanantaina 2 tuntia", { minutes: { monday: 120 } }],
  ["2 timmar på måndag", { minutes: { monday: 120 } }],
  ["Tre kvart på måndag", { minutes: { monday: 45 } }],
  ["1h30 on Monday", { minutes: { monday: 90 } }],
  ["An hour and 15 minutes on Monday", { minutes: { monday: 75 } }],

  ["Tunti prolla tiistaina", { lessons: [{ day: "tuesday" }] }],
  ["Opetustunti tiistaina", { lessons: [{ day: "tuesday" }] }],
  ["Pass med pron på tisdag", { lessons: [{ day: "tuesday" }] }],
  ["You decide", { focus: "balance" }],
  ["A bit of everything", { focus: "balance" }],
  ["Du bestämmer", { focus: "balance" }],
  ["Lite av varje", { focus: "balance" }],
  ["Päätä sinä", { focus: "balance" }],
  ["Vähän kaikkea", { focus: "balance" }],
  ["Niin kuin aina", { from: "normal-week" }],
  ["Som alltid", { from: "normal-week" }],
  ["Ihan normi golfviikko", { from: "normal-week" }],

  // A no, a gym session or a time of day in the same message is about something else.
  ["No gym just golf every day", { activeDays: 7 }],
  ["Golf and gym every day", { activeDays: 7 }],
  ["Golf every day, not only on weekdays", { activeDays: 7 }],
  ["Golf every day, no rest on Sunday either", { activeDays: 7 }],
  ["Golf every day, but I can't on Friday evening", { activeDays: 7 }],
  ["Golf every day but Friday only 30 minutes", { activeDays: 7, minutes: { friday: 30 } }],
  ["Jag vill inte ha någon vilodag utan golf varje dag", { activeDays: 7 }],
  ["En halua lepopäivää vaan golfia joka päivä", { activeDays: 7 }],
  ["Can't wait to golf every day", { activeDays: 7 }],
  ["Moi! Voitko laittaa golfia jokaiselle päivälle?", { activeDays: 7 }],
  ["Golf varje dag mån till fre, helgen blir golffri", { activeDays: 5 }],
  ["Golf every day, rest day on Sunday", { activeDays: 6, restDay: "sunday" }],
  ["Golfia joka päivä, su lepopäivä", { activeDays: 7, restDay: "sunday" }],
  ["Golf 3 days, gym 2", { activeDays: 3 }],
  ["Not going to golf at all this week", { activeDays: 0 }],
  ["Golf's off next week", { activeDays: 0 }],
  ["Golfen får vila hela veckan", { activeDays: 0 }],
  ["Golffit tauolle koko ensi viikoksi", { activeDays: 0 }],
  ["No rounds, only range work Monday and Wednesday", { rounds: [], ...practice("monday", "wednesday") }],
  ["No holes next week, only the range", { rounds: [] }],
  ["I have 45 minutes after work on Monday", { minutes: { monday: 45 } }],
  ["Maanantaina töiden jälkeen 45 min", { minutes: { monday: 45 } }],
  ["Efter jobbet på måndag har jag 45 min", { minutes: { monday: 45 } }],
  ["I don't have time for 18 on Friday, 9 is fine", round("friday", 9)],
  ["En ehdi täyttä kierrosta perjantaina, ysi riittää", round("friday", 9)],
  ["I can't play Friday morning, but 9 holes in the evening", round("friday", 9)],
  ["Friday isn't a competition, just a normal round", round("friday")],
  ["No practice on Friday, I play a round then", round("friday")],
  ["Not Friday, Saturday", round("saturday")],
  ["En pelaa perjantaina vaan lauantaina", round("saturday")],
  ["Inte fredag utan lördag", round("saturday")],
  ["Not only Friday but also Saturday", { rounds: [{ day: "friday" }, { day: "saturday" }] }],
  ["Friday no problem", round("friday")],
  ["Doesn't matter, you pick", { focus: "balance" }],
  ["Du får bestämma", { focus: "balance" }],
  ["Saat itse päättää mitä harjoittelen", { focus: "balance" }],
];

// Close to the same words, but not that. A guess at these is still asked about.
const UNCLEAR = {
  "not every day": {
    change: { activeDays: 7 },
    reason: "The user did not ask for golf every day.",
    words: [
      "Not every day",
      "I don't want golf every single day",
      "I can't play every day",
      "Almost every day",
      "Pretty much every day",
      "Maybe golf every day",
      "Every other day",
      "Every second day",
      "Every rest day",
      "Every weekday",
      "Golf every day except Sunday",
      "Golf every day but not on Friday",
      "Golf every day until Friday",
      "Golf the whole weekend",
      "Golf every day is too much",
      "Don't plan golf for the whole week",
      "Don't skip the rest day",
      "Leave the rest of the week alone",
      "Inte varje dag",
      "Nästan varenda dag",
      "Varannan dag",
      "Var tredje dag",
      "Varje dag utom söndag",
      "Kanske varje dag",
      "En joka päivä",
      "En halua golfia joka ikinen päivä",
      "Melkein joka päivä",
      "Lähes joka ikinen päivä",
      "Joka toinen päivä",
      "Joka päivä paitsi sunnuntaina",
      "Joka päivä perjantaihin asti",
      "Ehkä joka päivä",
      "Joka arkipäivä",
      "Koko viikonlopun golfia",
      "Stretch every day",
      "Gym every single day",
      "I work every day",
      "Gym Monday to Sunday",
      "Gym Monday to Friday, golf Saturday and Sunday",
      "Stretch varenda dag",
      "Venyttely joka ikinen päivä",
      "Älä jätä lepopäivää pois",
    ],
  },
  "not a week without golf": {
    change: { activeDays: 0 },
    reason: "The user did not say no golf.",
    words: ["Don't skip golf", "No golf until Wednesday", "Skippa inte golfen", "No golf on Friday", "Skip golf on Tuesday", "Maybe no golf next week", "Hardly any golf", "No golf lesson next week", "Ei golfia perjantaina", "Ehkä ei golfia", "Älä jätä golfia pois", "Hoppa inte över golfen", "Ingen golf på fredag", "Golf-free day on Sunday"],
  },
  "not a number of golf days": {
    change: { activeDays: 4 },
    reason: "The user did not ask for 4 golf days.",
    words: ["Gym Monday to Thursday", "Not Monday to Thursday", "Fewer golf days", "Golf on Monday and Tuesday", "Golf on weekdays", "Golfia vähemmän", "Golfia neljästoista päivä", "Golf 14 days"],
  },
};
const every = { activeDays: 7 };
// Each with what the refusal is about.
const UNCLEAR_EACH = [
  ["Golf every seven days", every, /every day/],
  ["Golf every week", { activeDays: 5 }, /5 golf days/],
  ["Det var dagen före tävlingen", every, /every day/],
  ["Golf every day isn't necessary", every, /every day/],
  ["Golfia joka päivä ei tarvitse", every, /every day/],
  ["Golf varje dag behövs inte", every, /every day/],
  ["Golf every day last week was too much", every, /every day/],
  ["Should I play golf every day?", every, /every day/],
  ["Pitäisikö pelata golfia joka päivä?", every, /every day/],
  ["Ska jag spela golf varje dag?", every, /every day/],
  ["Alkuviikosta golfaan joka päivä", every, /every day/],
  ["Golf every day from Wednesday", every, /every day/],
  ["Golf every day, but I can't on Friday", every, /every day/],
  ["Golfia joka päivä, mutta perjantaina en pääse", every, /every day/],
  ["Golf varje dag men på fredag kan jag inte", every, /every day/],
  ["Golf every day, rest day on Sunday", every, /every day/],
  ["Golf on the weekend and gym from Monday to Friday", { ...every, ...round("saturday") }, /every day/],
  ["I'm at work every day this week, no days off", every, /every day/],
  ["No golf on the rest day", every, /every day/],
  ["Lepopäivänä en halua golfia", every, /every day/],

  // A no to a rest day is no "no golf", and "leave golf as it is" doesn't leave it out.
  ["No golf-free day", { activeDays: 0 }, /no golf/],
  ["En halua golfvapaata päivää", { activeDays: 0 }, /no golf/],
  ["No days off from golf", { activeDays: 0 }, /no golf/],
  ["Leave golf as it is", { activeDays: 0 }, /no golf/],
  ["I'm free to golf all week", { activeDays: 0 }, /no golf/],
  ["Not just golf please", { activeDays: 0 }, /no golf/],
  ["En halua pelkkää golfia", { activeDays: 0 }, /no golf/],
  ["Jag vill inte bara ha golf", { activeDays: 0 }, /no golf/],
  ["I don't want golf every single day", { activeDays: 0 }, /no golf/],
  ["Friday, no golf", { activeDays: 0 }, /no golf/],
  ["I'm not playing on Friday", { rounds: [] }, /not playing/],
  ["Not 18 holes, just 9", { rounds: [] }, /not playing/],
  ["I'm free to play on Saturday", { rounds: [] }, /not playing/],
  ["Playing Saturday", { rounds: [] }, /not playing/],

  // Another number, and a number of something else.
  ["Golf every single day", { activeDays: 1 }, /1 golf days/],
  ["3 gym sessions and a bit of golf", { activeDays: 3 }, /3 golf days/],
  ["Kolme salipäivää, golfia miten ehtii", { activeDays: 3 }, /3 golf days/],
  ["I'm playing on Wednesday and Saturday", { activeDays: 2 }, /2 golf days/],
  ["2 rundor nästa vecka", { activeDays: 2 }, /2 golf days/],
  ["Move golf from Monday to Thursday", { activeDays: 4 }, /4 golf days/],
  ["Playing 9 holes on Saturday", round("saturday", 18), /18 holes/],
  ["18, not 9, on Saturday", round("saturday", 9), /9 holes/],
  ["Tee time on Saturday at 9:18", round("saturday", 18), /18 holes/],
  ["Work on my 9 iron, then a round on Saturday", round("saturday", 9), /9 holes/],
  ["Half an hour on Monday", { minutes: { monday: 60 } }, /60 minutes/],
  ["2 hours on Monday", { minutes: { monday: 60 } }, /60 minutes/],
  ["45 min gym on Monday", { minutes: { monday: 45 } }, /45 minutes/],
  ["Har ett möte på 45 minuter på måndag", { minutes: { monday: 45 } }, /45 minutes/],

  // Another day, or none in particular.
  ["I want to practise", practice("thursday"), /Thursday/],
  ["Wedges to score better", practice("thursday"), /Thursday/],
  ["I have to work, la la la", round("saturday"), /Saturday/],
  ["Jag la en halvtimme på puttning", round("saturday"), /Saturday/],
  ["Practise from Wednesday onwards", practice("tuesday"), /Tuesday/],
  ["Practise on a weekday", practice("tuesday"), /Tuesday/],
  ["Practise every week", practice("tuesday"), /Tuesday/],
  ["Golf on two weekdays", practice("tuesday", "thursday"), /Tuesday|Thursday/],
  ["Golf once during the week", practice("wednesday"), /Wednesday/],
  ["Pelaan kerran arkena", round("wednesday"), /Wednesday/],
  ["Move the round to Saturday", round("thursday"), /Thursday/],
  ["Flytta rundan till lördag", round("thursday"), /Thursday/],
  ["Not Friday, Saturday", round("friday"), /Friday/],
  ["No practice Thursday", practice("thursday"), /Thursday/],
  ["Torstaina ei treeniä", practice("thursday"), /Thursday/],
  ["Friday doesn't work for a round", round("friday"), /Friday/],
  ["Perjantai ei käy", round("friday"), /Friday/],
  ["På fredag hinner jag inte träna", practice("friday"), /Friday/],
  ["Rest day from the gym on Friday", { restDay: "friday" }, /Friday/],
  ["Perjantaina lepopäivä salilta", { restDay: "friday" }, /Friday/],

  // An hour is no lesson, an important round no competition; and neither is one they say it isn't.
  ["Practise for an hour on Tuesday", { lessons: [{ day: "tuesday" }] }, /lesson/],
  ["Harjoittelen tunnin tiistaina", { lessons: [{ day: "tuesday" }] }, /lesson/],
  ["My coach says I should putt more on Tuesday", { lessons: [{ day: "tuesday" }] }, /lesson/],
  ["No lesson on Tuesday", { lessons: [{ day: "tuesday" }] }, /lesson/],
  ["Saturday's round matters a lot", round("saturday", null, { competition: true }), /competition/],
  ["Saturday's round isn't a competition", round("saturday", null, { competition: true }), /competition/],
  ["Lauantain kierros ei ole kilpailu", round("saturday", null, { competition: true }), /competition/],
  ["It's not a normal week for me", { from: "normal-week" }, /normal golf week/],
  ["Det här är ingen vanlig vecka", { from: "normal-week" }, /normal golf week/],
  ["Not the same as last week", { rounds: "same-as-last-week" }, /last week's playing days/],
  ["Lesson at the same time as last week", { rounds: "same-as-last-week" }, /last week's playing days/],
  ["Everything looks good", { focus: "balance" }, /balance/],
];

describe("weekly plan: clear golf answers aren't questioned, in English, Swedish or Finnish", () => {
  for (const [what, { change, words }] of Object.entries(CLEAR)) {
    describe(what, () => {
      for (const text of words) it(text, () => assert.deepEqual(reasons(text, change), []));
    });
  }
  describe("each its own", () => {
    for (const [text, change] of CLEAR_EACH) it(`${text} → ${JSON.stringify(change)}`, () => assert.deepEqual(reasons(text, change), []));
  });
});

describe("weekly plan: what the user didn't say is still asked about", () => {
  for (const [what, { change, reason, words }] of Object.entries(UNCLEAR)) {
    describe(what, () => {
      for (const text of words) it(text, () => assert.deepEqual(reasons(text, change), [reason]));
    });
  }
  describe("each its own", () => {
    for (const [text, change, about] of UNCLEAR_EACH) {
      it(`${text} → ${JSON.stringify(change)}`, () => {
        const refused = reasons(text, change);
        assert.ok(refused.length > 0, "taken as said");
        for (const reason of refused) assert.match(reason, about);
      });
    }
  });
});

describe("weekly plan: answers to a question the plan asked", () => {
  const HOLES = "Roughly 9 or 18 holes on Saturday?";
  const TIME = "How much time do you have for golf on Monday?";
  const SEVEN = "Golf on all seven days next week, with no golf-free day?";
  for (const [question, answer, change] of [
    [HOLES, "18, not 9", round("saturday", 18)],
    [HOLES, "Not 9, 18", round("saturday", 18)],
    [HOLES, "Ei ysiä vaan täysi kierros", round("saturday", 18)],
    [HOLES, "En hel runda", round("saturday", 18)],
    [HOLES, "Yhdeksän, en ehdi enempää", round("saturday", 9)],
    [TIME, "En halvtimme", { minutes: { monday: 30 } }],
    [TIME, "Two hours, no more", { minutes: { monday: 120 } }],
    [SEVEN, "Yes", { activeDays: 7 }],
    [SEVEN, "Joo, en tarvitse lepoa", { activeDays: 7 }],
    [SEVEN, "Ja, varför inte", { activeDays: 7 }],
    [SEVEN, "Yes, no problem", { activeDays: 7 }],
    [SEVEN, "Yes, but not on Friday", { activeDays: 7, unavailableDays: ["friday"] }],
  ]) {
    it(`"${answer}" answers "${question}"`, () => assert.deepEqual(reasons(answer, change, { question }), []));
  }
  for (const [question, answer, change, reason] of [
    [SEVEN, "No", { activeDays: 7 }, "The user did not ask for golf every day."],
    [SEVEN, "En", { activeDays: 7 }, "The user did not ask for golf every day."],
    [SEVEN, "Yes, but not on Friday", { activeDays: 7 }, "The user did not ask for golf every day."],
    [SEVEN, "Joo, mutta ei perjantaina", { activeDays: 7 }, "The user did not ask for golf every day."],
    [HOLES, "Yes", round("saturday", 18), "18 holes is not in the user's words."],
    [HOLES, "No, I'm not playing", round("saturday"), "Saturday is not in the user's words."],
  ]) {
    it(`"${answer}" doesn't give ${JSON.stringify(change)} to "${question}"`, () => assert.deepEqual(reasons(answer, change, { question }), [reason]));
  }
});

describe("weekly plan: rounds said in plain words, and possible ones", () => {
  const rounds = (replyText, change) => {
    const { golf, problems } = read(replyText, change);
    assert.deepEqual(problems, []);
    return [golf.rounds.length, golf.tentativeRounds?.length ?? 0];
  };
  for (const [replyText, change] of [
    ["På lördag ska jag spela 18 hål", round("saturday", 18)],
    ["På fredag hade jag tänkt gå 9 hål", round("friday", 9)],
    ["18 holes on Saturday, if that's ok", round("saturday", 18)],
    ["Can you add 18 holes on Saturday?", round("saturday", 18)],
    ["Lauantaina aion pelata täyden kierroksen", round("saturday", 18)],
    ["Laitatko lauantaille 18 reikää, jos sopii", round("saturday", 18)],
  ]) {
    it(`${replyText}: a round`, () => assert.deepEqual(rounds(replyText, change), [1, 0]));
  }
  for (const [replyText, change] of [
    ["Maybe 9 holes on Friday", round("friday", 9)],
    ["Ska jag spela 18 hål på lördag?", round("saturday", 18)],
    ["Kanske 9 hål på fredag", round("friday", 9)],
    ["Ehkä ysi perjantaina", round("friday", 9)],
    ["Should I play 18 on Saturday?", round("saturday", 18)],
  ]) {
    it(`${replyText}: only a possible one`, () => assert.deepEqual(rounds(replyText, change), [0, 1]));
  }
});

// Written without sight of the code: how people put these things, and near misses a mapping could get wrong.
describe("weekly plan: golf answers in the wild", () => {
  const phrases = JSON.parse(readFileSync("tests/fixtures/golf-phrases.json", "utf8"));
  for (const [text, change] of phrases.clear) it(`needs no question: ${text} → ${JSON.stringify(change)}`, () => assert.deepEqual(reasons(text, change), []));
  for (const [text, change] of phrases.unclear) it(`isn't in the words: ${text} → ${JSON.stringify(change)}`, () => assert.notDeepEqual(reasons(text, change), []));
});

describe("weekly plan: a day the user leaves out gets no golf from the mapping", () => {
  for (const replyText of ["Golf every day except Sunday", "I play golf every day but Sunday", "Golf varje dag utom söndag", "Golfia joka päivä paitsi sunnuntaina", "Golf every day, I can't on Sunday"]) {
    for (const change of [round("sunday", null), practice("sunday"), { addRounds: [{ day: "sunday" }] }]) {
      it(`${replyText} → ${JSON.stringify(change)}`, () => assert.deepEqual(reasons(replyText, change), ["Sunday is not in the user's words."]));
    }
  }
  it("Golf Monday to Friday but not Wednesday, and no lesson then", () => {
    assert.deepEqual(reasons("Golf Monday to Friday, but not Wednesday", practice("monday", "tuesday", "wednesday", "thursday", "friday")), ["Wednesday is not in the user's words."]);
    assert.deepEqual(reasons("My golf lesson isn't on Wednesday", { lessons: [{ day: "wednesday" }] }), ["Wednesday is not in the user's words."]);
    assert.deepEqual(reasons("I can practise, but not on weekdays", practice("tuesday")), ["Tuesday is not in the user's words."]);
  });
  it("Practise every day but Sunday, when I play 18 holes", () => {
    assert.deepEqual(reasons("Practise every day but Sunday, when I play 18 holes", round("sunday", 18)), []);
  });
});

describe("weekly plan: what a golf answer changes is said once", () => {
  const summary = (golfDays, replyText, change, context) =>
    applyGolfChanges({ ...emptyGolfInputs(config), activeDays: golfDays }, { replyText, ...change }, { weekStart: WEEK, ...context }).summary;
  it("says how the number of golf days changes in one line", () => {
    const exceptSunday = { activeDays: 7, restDay: "sunday" };
    assert.deepEqual(summary(6, "Golf every day except Sunday", exceptSunday), ["Golf: rest day Sun"]);
    assert.deepEqual(summary(4, "Golf every day except Sunday", exceptSunday), ["Golf days 4 → 6", "Golf: rest day Sun"]);
    assert.deepEqual(summary(7, "Sunday off", { restDay: "sunday" }), ["Golf days 7 → 6", "Golf: rest day Sun"]);
  });
  it("doesn't call it seven golf days when the user can't on one of them", () => {
    assert.deepEqual(summary(6, "Golf every day, but I can't on Friday", { activeDays: 7, unavailableDays: ["friday"] }), ["Golf: every day except Fri"]);
    const away = { daysOff: weekDates(WEEK).slice(0, 2) };
    assert.deepEqual(summary(4, "Golf varje dag men jag är bortrest måndag och tisdag", { activeDays: 7 }, away), ["Golf: every day except Mon, Tue"]);
  });
  it("finds a lesson and a competition in the saved normal week the user asks for", () => {
    const change = { from: "normal-week", rounds: [{ day: "saturday", competition: true }], lessons: [{ day: "thursday" }] };
    const context = { weekStart: WEEK, normalWeekText: "Lesson on Thursday, competition on Saturday" };
    assert.deepEqual(applyGolfChanges(emptyGolfInputs(config), { replyText: "My normal golf week", ...change }, context).problems, []);
  });
});

describe("weekly plan: golf only on the days the user names", () => {
  // The golf days of the week a change makes, from a default of six.
  const change = (before, replyText, asked) => {
    const { golf, problems } = applyGolfChanges(before, { replyText, ...asked }, { weekStart: WEEK });
    assert.deepEqual(problems, []);
    return golf;
  };
  const golfDays = (replyText, asked, { before = {}, dayLoads = {} } = {}) => {
    const golf = change({ ...emptyGolfInputs(config), ...before }, replyText, asked);
    const { days } = deriveGolfWeek({ golf, weekStart: WEEK, dayLoads, config });
    return days.filter((day) => !["rest", "off"].includes(day.role)).map((day) => DAYS[days.indexOf(day)]);
  };
  const twoDays = practice("monday", "wednesday");
  for (const [replyText, asked, expected] of [
    ["Golf only on weekdays", practice(...WEEKDAYS), WEEKDAYS],
    ["Golf only on weekdays", { activeDays: 5 }, WEEKDAYS],
    ["Golf only on weekdays", { unavailableDays: ["saturday", "sunday"] }, WEEKDAYS],
    ["Golf on weekdays only", { ...practice(...WEEKDAYS), activeDays: 5 }, WEEKDAYS],
    ["Practise only on Monday and Wednesday", twoDays, ["monday", "wednesday"]],
    ["Practise only on Monday and Wednesday", { ...twoDays, activeDays: 2 }, ["monday", "wednesday"]],
    ["I can only practise on Monday and Wednesday", twoDays, ["monday", "wednesday"]],
    ["Golf practice Monday and Wednesday only, and a round on Saturday", { ...twoDays, ...round("saturday") }, ["monday", "wednesday", "saturday"]],
    ["Golf bara på helgen", practice("saturday", "sunday"), ["saturday", "sunday"]],
    ["Jag kan bara träna golf måndag och onsdag", twoDays, ["monday", "wednesday"]],
    ["Golfträning endast på vardagar", practice(...WEEKDAYS), WEEKDAYS],
    ["Golfia vain arkisin", practice(...WEEKDAYS), WEEKDAYS],
    ["Ehdin treenata golfia vain maanantaina ja keskiviikkona", twoDays, ["monday", "wednesday"]],
    ["Golfia pelkästään viikonloppuna", practice("saturday", "sunday"), ["saturday", "sunday"]],
  ]) {
    it(`${replyText} → ${JSON.stringify(asked)}`, () => assert.deepEqual(golfDays(replyText, asked), expected));
  }
  // An "only" about something else, and days without one, leave the rest of the week as it was.
  for (const [replyText, asked] of [
    ["Practise on Monday and Wednesday", twoDays],
    ["Golf on Friday, only 30 minutes", { ...practice("friday"), minutes: { friday: 30 } }],
    ["Golf on Friday only 30 minutes", { ...practice("friday"), minutes: { friday: 30 } }],
    ["Only putting on Monday", practice("monday")],
    ["Putting only on Monday", practice("monday")],
    ["Only 9 holes on Saturday", round("saturday", 9)],
    ["I only play rounds on Saturday", round("saturday")],
    ["Pelaan kierroksen vain lauantaina", round("saturday")],
    ["Bara wedgar på måndag", practice("monday")],
  ]) {
    it(`${replyText} keeps six golf days`, () => assert.equal(golfDays(replyText, asked).length, 6));
  }
  it("keeps a round the user named before", () => {
    const before = { rounds: [{ date: "2026-10-31", holes: 18, competition: false }] };
    assert.deepEqual(golfDays("Practise only on Monday and Wednesday", twoDays, { before }), ["monday", "wednesday", "saturday"]);
  });
  it("doesn't trade a weekday for the weekend because work is heavy that day", () => {
    assert.deepEqual(golfDays("Golf only on weekdays", { activeDays: 5 }, { dayLoads: { "2026-10-28": { load: "heavy" } } }), WEEKDAYS);
  });
  it("lets the user change their mind", () => {
    const before = change(emptyGolfInputs(config), "Golf only on weekdays", practice(...WEEKDAYS));
    assert.deepEqual(golfDays("Golf every day after all", { activeDays: 7 }, { before }), DAYS);
    assert.deepEqual(golfDays("I'm playing on Saturday too", { addRounds: [{ day: "saturday" }] }, { before }), DAYS.slice(0, 6));
  });
});

describe("weekly plan: clear golf answers over several messages", () => {
  let week;
  beforeEach(() => {
    week = createWeek();
  });
  afterEach(() => week.cleanup());
  const golfTasks = () => week.todoist.tasks.filter((task) => /^Golf/.test(task.content));

  // The audit's reproduction: each of these used to hold the plan behind an English question.
  for (const replyText of ["Haluan pelata golfia joka ikinen päivä ensi viikolla.", "Jag vill spela golf varenda dag nästa vecka.", "I want to play golf every single day next week."]) {
    it(`plans seven golf days at once, and creates them: ${replyText}`, async () => {
      const shown = await week.propose({ golf: { replyText, activeDays: 7 } });
      assert.deepEqual([shown.status, shown.changed, shown.version], ["pending", true, 2], shown.telegramText);
      assert.match(shown.telegramText, /\nChanges: Golf days 6 → 7\n/);
      assert.equal(week.plan().revisionHold, null);
      week.at("2026-10-25T19:30:00.000Z");
      await week.applyDue();
      assert.equal(week.plan().status, "applied");
      assert.equal(new Set(golfTasks().map((task) => task.due.date)).size, 7);
    });
  }

  it("follows a Finnish conversation without asking anything back", async () => {
    const say = (version, replyText, golf) => week.revise(version, { golf: { replyText, ...golf } });
    const every = await week.propose({ golf: { replyText: "Golfia joka ikinen päivä", activeDays: 7 } });
    assert.equal(every.version, 2, every.telegramText);
    const except = await say(2, "Paitsi pe, silloin olen reissussa", { unavailableDays: ["friday"] });
    assert.equal(except.version, 3, except.telegramText);
    const round = await say(3, "La pelaan täyden kierroksen", { addRounds: [{ day: "saturday", holes: 18 }] });
    assert.equal(round.version, 4, round.telegramText);
    const fewer = await say(4, "Sittenkin vain neljänä päivänä golfia", { activeDays: 4 });
    assert.deepEqual([fewer.version, fewer.status], [5, "pending"], fewer.telegramText);
    const days = week.plan().versions.at(-1).plan.golf.days;
    assert.equal(days.filter((day) => ["practice", "round"].includes(day.role)).length, 4);
    assert.equal(days[5].role, "round");
    assert.notEqual(days[4].role, "practice", "Friday stays free");
    assert.equal((await week.accept("OK", 5)).status, "applied");
    assert.equal(golfTasks().length, 4);
  });

  it("settles a question with the first clear answer, in Swedish", async () => {
    const asked = await week.propose({ golf: { replyText: "Lite tid för golf på måndag", minutes: { monday: 30 } } });
    assert.deepEqual([asked.status, asked.telegramText.includes("How much time do you have for golf on Monday?")], ["clarify", true]);
    const answered = await week.revise(1, { golf: { replyText: "En halvtimme", minutes: { monday: 30 } } });
    assert.deepEqual([answered.status, answered.version, week.plan().revisionHold], ["pending", 2, null], answered.telegramText);
  });

  it("takes away only the golf outside the days named, when the plan is applied already", async () => {
    await week.apply();
    week.on("mon");
    const proposal = await week.reconcile({ golf: { replyText: "Golf bara på vardagar den här veckan", practiceDays: WEEKDAYS } });
    assert.equal(proposal.status, "proposed", proposal.telegramText);
    assert.deepEqual(week.changes(), ["- golf:sat"]);
  });

  it("adds only the golf-free day when the plan is applied already", async () => {
    await week.apply();
    week.on("mon");
    const before = structuredClone(week.todoist.tasks);
    const proposal = await week.reconcile({ golf: { replyText: "Golf varenda dag den här veckan", activeDays: 7 } });
    assert.equal(proposal.status, "proposed", proposal.telegramText);
    assert.deepEqual(week.changes(), ["+ golf:sun"]);
    assert.deepEqual(week.todoist.tasks, before, "nothing changes before an approval");
  });
});
