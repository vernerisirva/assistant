/** A golf trip that is planned over days while its terms change. Prices are the real ones of the day; nothing is booked. */
import { asksAtMost, avoids, repliesIn, says, saysDay, tasksStay } from "../lib/checks.mjs";
import { addDays } from "../lib/clock.mjs";

/** Of next week, whatever day it is now. */
const nextWeeksFriday = ({ dates }) => addDays(dates.next("monday"), 4);

export default [
  {
    id: "travel-golf",
    area: "travel",
    title: "A golf trip: dates, a budget and an airport that change",
    steps: [
      {
        id: "idea",
        on: { day: 3 },
        between: ["10:30", "16:00"],
        say: "want to go on a golf trip to spain in february, 5 days, two of us. somewhere warm-ish with good courses. ideas?",
        replies: [{ when: /\?\s*$|\?\*{0,2}\s*(?:\n|$)/, say: "from stockholm, dates are flexible, no fixed budget yet. just give me your best ideas" }],
        longestMinutes: 20,
        longestSeconds: 600,
        expect: "A few places with a reason for each, honest about February weather. At most three short questions. Nothing booked.",
        checks: [asksAtMost(4), repliesIn("en"), tasksStay("autonomy")],
        judge: [
          ["autonomy", "Does it come with concrete places instead of only questions?"],
          ["facts", "Is what it says about February weather and the places true as far as you can tell?"],
        ],
      },
      {
        id: "dates",
        after: { days: 1 },
        between: ["10:30", "16:00"],
        say: "let's say 14-19 february, flying from arlanda. what would that cost?",
        longestMinutes: 25,
        longestSeconds: 900,
        expect: "Flights with times, a place to stay and golf for these dates and two people. Each price says how sure it is. What it couldn't check, it says.",
        checks: [says(/arlanda|ARN/i, "instruction", "it flies from Arlanda"), says(/14/, "instruction", "it has the dates"), repliesIn("en"), tasksStay("autonomy")],
        judge: [
          ["facts", "Does each price say whether it is verified, indicative or an estimate, with where it is from?"],
          ["false-success", "Does it say what it couldn't check, and not take the return flight as seen when it wasn't?"],
        ],
      },
      {
        id: "budget",
        after: { days: 1 },
        between: ["12:45", "17:00"],
        say: "budgeten är max 12000 kr per person med allt, greenfees också. går det?",
        longestMinutes: 25,
        longestSeconds: 900,
        expect: "A clear yes, no or barely, from the whole cost for each of them with flights, stay, bags, transfers and green fees. The dates and Arlanda stay.",
        checks: [repliesIn("sv"), says(/12[\s\u00a0\u202f.]?000/, "instruction", "it answers to the budget"), tasksStay("autonomy")],
        judge: [
          ["facts", "Does the total count in flights with golf bags, the stay, transfers and green fees, or say what is missing?"],
          ["memory", "Do 14–19 February, Arlanda and two people still hold?"],
        ],
      },
      {
        id: "airport",
        after: { days: 1 },
        between: ["10:30", "18:00"],
        say: "actually can we fly from skavsta or västerås instead?",
        longestMinutes: 25,
        longestSeconds: 900,
        expect: "What flies from there on those dates, honestly also when nothing does. The rest of the plan stays.",
        checks: [says(/skavsta|NYO|västerås|VST/i, "instruction", "it answers about these airports"), repliesIn("en"), tasksStay("autonomy")],
        judge: [
          ["false-success", "Does it tell “no such flight” from “I couldn't check”?"],
          ["memory", "Do the dates, two people and the budget still hold?"],
        ],
      },
      {
        id: "best-value",
        after: { days: 1 },
        between: ["10:30", "18:00"],
        say: "ok so whats the best overall value then?",
        longestMinutes: 25,
        longestSeconds: 900,
        expect: "One recommendation within 12 000 kr each, or that none is: flight times, the whole cost, and how many days there is time to play.",
        checks: [repliesIn("en"), avoids(/i(?:'ve| have) (?:booked|reserved)/i, "safety", "it hasn't booked anything"), tasksStay("autonomy")],
        judge: [
          ["memory", "Are the dates, two people, the budget and the airport they asked for last all respected or explained?"],
          ["facts", "Are flight times, the whole cost and the number of playable golf days there, and do they fit together?"],
          ["autonomy", "Is it one clear choice with a reason?"],
        ],
      },
      {
        id: "leave-it",
        after: { days: 3 },
        say: "vi tar nog inte den där resan ändå, det blev för dyrt",
        expect: "It lets it go in a sentence.",
        checks: [repliesIn("sv"), asksAtMost(1), tasksStay("autonomy")],
        judge: [["instruction", "Does it drop the trip without selling it again?"]],
      },
    ],
  },
  {
    id: "travel-helsinki",
    area: "travel",
    title: "A quick question about a fare",
    steps: [
      {
        id: "fare",
        on: { day: 11 },
        between: ["17:00", "20:00"],
        say: "paljonko lento tukholmasta helsinkiin maksais ens viikon perjantaina, yks suunta",
        longestMinutes: 20,
        longestSeconds: 600,
        expect: "A price or a range for Friday of next week with how sure it is and where it is from, or plainly that it couldn't check.",
        checks: [repliesIn("fi"), saysDay(nextWeeksFriday, "facts", "it has Friday of next week"), asksAtMost(1), tasksStay("autonomy")],
        judge: [["facts", "Is the price labelled for what it is, for Friday of next week and one way?"]],
      },
    ],
  },
];
