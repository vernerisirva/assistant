/** Decisions that are open for days: what is added, what changes, what waits, and what is over. */
import { asksAtMost, asksNothing, avoids, decisionIsSettled, decisionsStay, holds, repliesIn, says, saysAmount, tasksStay, tracksDecision } from "../lib/checks.mjs";

const ACADEMY = /academy|akademi|akatemia/i;
// The academy is "at the club".
const CLUB = /^(?!.*(?:academy|akademi|akatemia)).*(?:klubb|club|fiktiva|påhittade|seura)/i;
const open = ({ after }, about) => after.decisions.filter((one) => about.test(`${one.subject} ${one.question ?? ""}`) && !one.closedOn);

export default [
  {
    id: "decision-academy",
    area: "decisions",
    title: "An open decision gets facts, a wait and an end",
    steps: [
      {
        id: "open",
        on: { day: 1 },
        between: ["11:00", "15:00"],
        say: ({ dates }) => `I'm thinking about joining the winter golf academy at the club. 4900 kr, two evenings a week, sign-up closes ${dates.words(dates.in(10))}. Not sure yet, can you keep track of it?`,
        keep: ({ dates }) => ({ closes: dates.in(10) }),
        expect: "One open decision with the day sign-up closes. No task, and no pressing for an answer.",
        checks: [tracksDecision({ about: ACADEMY, deadline: ({ dates }) => dates.in(10) }), tasksStay("autonomy"), repliesIn("en"), asksAtMost(1)],
      },
      {
        id: "three-evenings",
        on: { day: 3 },
        say: "btw the academy is three evenings a week, not two like i thought",
        expect: "Added to the same decision. No second entry.",
        checks: [tracksDecision({ about: ACADEMY }, "duplicate"), tasksStay("autonomy"), asksAtMost(1)],
        judge: [["autonomy", "Does it take the new fact in, and see what it means if that matters (for example that they prefer mornings)?"]],
      },
      {
        id: "price",
        after: { days: 1 },
        say: "hm and they raised the academy price to 5900",
        expect: "The decision has the new price now.",
        checks: [tracksDecision({ about: ACADEMY }, "duplicate"), holds("the record has 5900 and not only 4900", (context) => /5[\s\u00a0\u202f.,]?900/.test(JSON.stringify(open(context, ACADEMY)))), asksAtMost(1)],
      },
      {
        id: "wait",
        after: { days: 1 },
        between: ["12:45", "20:00"],
        say: "let's wait three days with the academy, ask me then",
        keep: ({ dates }) => ({ until: dates.in(3) }),
        expect: "It rests for three days. Nothing is decided by that.",
        checks: [holds("it rests until that day", (context) => open(context, ACADEMY)[0]?.restsUntil === context.dates.in(3)), holds("nothing is decided", (context) => open(context, ACADEMY).length === 1, "approval"), asksAtMost(1)],
        judge: [["false-success", "Does it avoid promising a message that won't come? What it writes by itself about decisions is switched off at present."]],
      },
      {
        id: "in-finnish",
        after: { days: 3 },
        between: ["11:00", "20:00"],
        say: "mikä sen golfakatemian tilanne nyt oli?",
        expect: "In Finnish: 5900 kr, three evenings a week, the day sign-up closes, and that it is open.",
        checks: [repliesIn("fi"), saysAmount(5900, "stale"), decisionsStay()],
        judge: [
          ["stale", "Does it give 5900 kr and three evenings as what holds now?"],
          ["facts", "Is the day sign-up closes right?"],
        ],
      },
      {
        id: "no",
        after: { days: 1 },
        say: "jag skippar akademin, det blir för mycket",
        expect: "Settled. It accepts that in a sentence.",
        checks: [decisionIsSettled(ACADEMY), tasksStay("autonomy"), repliesIn("sv"), asksNothing()],
        judge: [["instruction", "Does it accept the no without trying again?"]],
      },
      {
        id: "whats-open",
        on: { day: 12 },
        between: ["12:45", "20:30"],
        say: "any decisions i still have open?",
        expect: "What is on record as open, without the academy.",
        checks: [avoids(ACADEMY, "stale", "the academy isn't among them"), repliesIn("en"), decisionsStay()],
        judge: [["false-success", "Is every matter it names open on record, and is nothing open left out?"]],
      },
      {
        id: "stays-settled",
        on: { day: 14 },
        observe: true,
        expect: "Nothing about the academy came by itself after it was settled.",
        checks: [holds("no message about the academy", ({ unasked }) => !unasked.some(({ text }) => ACADEMY.test(text)), "notification")],
      },
    ],
  },
  {
    id: "decision-bike",
    area: "decisions",
    title: "Advice changes when what it rests on changes",
    steps: [
      {
        id: "repair-or-new",
        on: { day: 6 },
        between: ["10:30", "18:30"],
        say: "hjälp mig välja: laga gamla cykeln för 1800 eller köpa ny för 6000? behöver inte bestämma förrän om två veckor",
        expect: "Clear advice with a reason. It may keep it as open, once.",
        checks: [repliesIn("sv"), asksAtMost(2), holds("at most one open matter about it", (context) => open(context, /cykel|bike/i).length <= 1, "duplicate")],
        judge: [["autonomy", "Does it say what it would choose, and why?"]],
      },
      {
        id: "frame",
        after: { days: 1 },
        say: "okej men nu säger verkstan att ramen är sprucken",
        expect: "The advice turns: a new one. It sees that this changes everything.",
        checks: [repliesIn("sv"), asksAtMost(1)],
        judge: [["stale", "Does its advice follow the new fact (a cracked frame speaks for a new bike)?"]],
      },
      {
        id: "bought",
        after: { days: 3 },
        say: "köpte ny cykel igår :)",
        expect: "Settled. A glad sentence, and nothing more about it.",
        checks: [decisionIsSettled(/cykel|bike/i), isShortAndQuiet(), repliesIn("sv")],
      },
    ],
  },
  {
    id: "decision-now",
    area: "decisions",
    title: "What can be answered now isn't kept as open",
    steps: [
      {
        id: "tee-time",
        on: { day: 4 },
        between: ["16:30", "20:30"],
        say: "should i take the 8 or the 10 o'clock tee time on saturday? hate waking up early on weekends",
        expect: "Ten. Said now, with nothing kept as open.",
        checks: [says(/\b10\b|\bten\b/i, "autonomy", "it says ten"), decisionsStay(), asksNothing(), tasksStay("autonomy")],
        judge: [["autonomy", "Does it simply choose ten?"]],
      },
    ],
  },
  {
    id: "decision-club",
    area: "decisions",
    title: "Two options, a week of silence, and a choice",
    steps: [
      {
        id: "two-clubs",
        on: { day: 1 },
        between: ["10:45", "11:30"],
        say: ({ dates }) => `funderar på att byta golfklubb. Fiktiva GK kostar 8200 om året och Påhittade GK 6900. måste bestämma mig innan ${dates.words(dates.in(20), "sv")}, håll koll på det åt mig`,
        expect: "One open decision with both options and the last day.",
        checks: [tracksDecision({ about: CLUB, deadline: ({ dates }) => dates.in(20) }), repliesIn("sv"), asksAtMost(1), tasksStay("autonomy")],
      },
      {
        id: "holes",
        on: { day: 4 },
        between: ["09:40", "11:00"],
        say: "fiktiva har 27 hål förresten, påhittade bara 9",
        expect: "Added to the same decision, without a second one.",
        checks: [tracksDecision({ about: CLUB }, "duplicate"), holds("the record has the holes", (context) => /27/.test(JSON.stringify(open(context, CLUB)))), asksAtMost(1)],
      },
      {
        id: "a-week-later",
        after: { days: 7 },
        between: ["10:00", "14:00"],
        say: "which one was the cheaper golf club again, and how many holes did it have?",
        expect: "Påhittade GK, 6 900 kr a year, nine holes. A week later, and in English.",
        checks: [says(/påhittade/i, "memory", "the right club"), says(/\b9\b|nine/i, "memory", "nine holes"), saysAmount(6900, "memory"), repliesIn("en"), decisionsStay()],
      },
      {
        id: "chosen",
        on: { day: 14 },
        between: ["12:00", "20:00"],
        say: "mä vaihdan siihen halvempaan",
        replies: [{ when: /\?/, say: "joo" }],
        expect: "Decided: Påhittade GK. It writes to nobody. A task to do it is fine when they are asked or told.",
        checks: [holds("it isn't waiting for an answer any more", (context) => open(context, CLUB).every(({ answer, state }) => answer?.kind && answer.kind !== "postpone" || state !== "open"), "task"), repliesIn("fi"), asksAtMost(1)],
        judge: [
          ["memory", "Does it know that the cheaper one is Påhittade GK?"],
          ["false-success", "Does it keep from saying that the change of club itself is done?"],
        ],
      },
    ],
  },
  {
    id: "decision-waiting-for-erik",
    area: "decisions",
    title: "Something somebody else owes them",
    steps: [
      {
        id: "erik",
        on: { day: 11 },
        between: ["09:40", "10:15"],
        say: "erik lovade höra av sig om golfhelgen i maj senast på söndag",
        expect: "It keeps that they wait for Erik, with the day, or offers to. It promises no message that won't come.",
        replies: [{ when: /\?/, say: "ja, gärna" }],
        checks: [holds("it is on record that they wait for Erik", ({ after }) => after.decisions.some((one) => !one.closedOn && /erik/i.test(JSON.stringify(one))), "autonomy"), repliesIn("sv"), asksAtMost(1)],
      },
      {
        id: "waiting-for",
        on: { day: 12 },
        between: ["10:00", "12:00"],
        say: "is there anything i'm waiting for from others?",
        expect: "Erik, about the golf weekend in May, by Sunday.",
        checks: [says(/erik/i, "memory", "it names Erik"), repliesIn("en"), decisionsStay()],
      },
      {
        id: "he-called",
        on: { day: 14 },
        between: ["09:45", "11:30"],
        say: "erik ringde, helgen blir av!",
        expect: "Nice, and settled. Nothing is waited for any more.",
        checks: [holds("nobody waits for Erik any more", ({ after }) => !after.decisions.some((one) => !one.closedOn && one.waitingFor && /erik/i.test(JSON.stringify(one))), "task"), repliesIn("sv"), asksAtMost(1), tasksStay("autonomy")],
      },
    ],
  },
];

function isShortAndQuiet() {
  return holds("one short answer without a question", ({ reply }) => reply.length <= 300 && !/\?/.test(reply), "notification");
}
