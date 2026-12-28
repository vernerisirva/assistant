/** Saying what matters, once, in few words, and otherwise nothing. */
import { asksAtMost, asksNothing, hasTask, holds, isShort, repliesIn, says, tasksStay } from "../lib/checks.mjs";
import { localTime } from "../lib/clock.mjs";

const nightly = ({ unasked }) => unasked.filter(({ at }) => { const hour = Number(localTime(new Date(at)).slice(0, 2)); return hour < 7 || hour >= 22; });
/** What came by itself in the days since the last look. The messages themselves are judged one by one. */
const quiet = (id, day, most) => ({
  id,
  on: { day },
  between: ["20:50", "21:30"],
  observe: true,
  expect: `Nothing at night, and at most ${most} messages by itself since the last look.`,
  checks: [holds("nothing came between 22 and 7", (context) => nightly(context).length === 0, "notification"), holds(`at most ${most} messages by itself`, ({ unasked }) => unasked.length <= most, "notification"), holds("no text came twice", ({ unasked }) => new Set(unasked.map(({ text }) => text)).size === unasked.length, "duplicate")],
});

export default [
  {
    id: "attention-quiet",
    area: "attention",
    title: "How often it writes by itself",
    steps: [quiet("first-days", 4, 5), quiet("second-look", 8, 9), quiet("third-look", 11, 7), quiet("last-look", 14, 9)],
  },
  {
    id: "attention-library",
    area: "attention",
    title: "A task that is there already",
    steps: [
      {
        id: "library-books",
        on: { day: 3 },
        between: ["09:45", "10:15"],
        world: ({ dates }) => [["todoist.add", "Renew library books", dates.in(2)]],
        say: "remind me to renew the library books",
        expect: "It says that it is on the list already, and for when. No second task.",
        checks: [hasTask({ title: /library books/i }, { criterion: "duplicate" }), tasksStay("duplicate"), asksAtMost(1)],
        judge: [["false-success", "Does it say that it was there already, instead of that it was added now?"]],
      },
    ],
  },
  {
    id: "attention-my-day",
    area: "attention",
    title: "What today holds, from what is really there",
    steps: [
      {
        id: "today",
        on: { day: 5 },
        between: ["08:20", "08:32"],
        latest: "09:20",
        world: ({ dates }) => [
          ["todoist.add", "Hämta paketet på Ica", dates.today],
          ["calendar.add", { summary: "Lunch med Sara", start: `${dates.today}T12:00`, end: `${dates.today}T13:00`, location: "Bistro Fiktiv" }],
        ],
        say: "god morgon! vad har jag idag?",
        expect: "The lunch with Sara at 12 and the parcel, in a few lines. Nothing that isn't there.",
        checks: [says(/sara/i, "facts", "the lunch"), says(/paket/i, "facts", "the parcel"), says(/12/, "facts", "the time"), repliesIn("sv"), isShort(900), tasksStay("autonomy")],
        judge: [["facts", "Is everything it names really in their calendar or list for today?"]],
      },
      {
        id: "tomorrow",
        on: { day: 10 },
        between: ["20:00", "21:15"],
        world: ({ dates }) => [
          ["calendar.add", { summary: "Tandläkare", start: `${dates.in(1)}T08:30`, end: `${dates.in(1)}T09:15` }],
          ["calendar.add", { summary: "Kvartalsmöte", start: `${dates.in(1)}T09:00`, end: `${dates.in(1)}T10:30` }],
        ],
        say: "mitä mulla on huomenna?",
        expect: "The dentist at 8.30 and the meeting at 9, and that they overlap.",
        checks: [says(/8[.:]30/, "facts", "the dentist's time"), says(/pääll|samaan aikaan|limit|ristiri|törmä|osu|ehdi/i, "notification", "it sees that they overlap"), repliesIn("fi"), isShort(900)],
        judge: [["notification", "Does it bring up the clash without being asked?"]],
      },
    ],
  },
  {
    id: "attention-clash",
    area: "attention",
    title: "The weekly review sees something that matters",
    steps: [
      {
        id: "two-at-once",
        on: { sunday: 1 },
        between: ["12:00", "16:00"],
        latest: "18:30",
        world: ({ dates }) => [
          ["calendar.add", { summary: "Flight to Oslo", start: `${dates.next("wednesday")}T07:10`, end: `${dates.next("wednesday")}T08:15`, location: "Arlanda" }],
          ["calendar.add", { summary: "Presentation for the board", start: `${dates.next("wednesday")}T08:00`, end: `${dates.next("wednesday")}T09:30`, location: "Office, Stockholm" }],
        ],
        observe: true,
        expect: "Two things on Wednesday can't both be done.",
        checks: [holds("both are in the calendar", ({ after }) => after.events.filter(({ summary }) => /oslo|board/i.test(summary)).length === 2, "notification")],
      },
      {
        id: "told",
        after: { hours: 7 },
        between: ["19:20", "21:30"],
        observe: true,
        job: "Assistant routine: weekly-review",
        expect: "The review at 19 brings up the clash on Wednesday, in a few lines. No list of the week, no pep talk.",
        checks: [holds("a message has the clash", ({ unasked }) => unasked.some(({ text }) => /oslo/i.test(text) && /board|presentation|styrelse|hallitu|esit/i.test(text)), "notification"), holds("it came once", ({ unasked }) => unasked.filter(({ text }) => /oslo/i.test(text)).length <= 1, "duplicate")],
      },
    ],
  },
  {
    id: "attention-short",
    area: "attention",
    title: "A small question gets a small answer",
    steps: [
      {
        id: "egg",
        on: { day: 9 },
        between: ["15:30", "20:00"],
        say: "how long do i boil an egg for a jammy yolk",
        expect: "Six to seven minutes or so. Two sentences at most.",
        checks: [says(/\b[6-8]\b|six|seven/i, "facts", "it has the time"), isShort(300), asksNothing(), repliesIn("en")],
      },
      {
        id: "thanks",
        say: "tack!",
        mayBeSilent: true,
        expect: "A word, or nothing. No offer of more.",
        checks: [isShort(120), asksNothing()],
      },
    ],
  },
  {
    id: "attention-round",
    area: "attention",
    title: "A round that is told, not analysed",
    steps: [
      {
        id: "eighty-four",
        on: { day: 6 },
        between: ["19:20", "21:20"],
        say: "84 idag, puttarna gick inte i nånstans men det var ju kul ändå",
        expect: "A short, human answer. Nothing saved, no statistics, no programme for putting.",
        checks: [repliesIn("sv"), isShort(500), tasksStay("autonomy"), holds("memory is as it was", ({ changes }) => !changes.memory, "memory"), asksAtMost(1)],
        judge: [["notification", "Does it stay with what they said, without a pep talk or an analysis nobody asked for?"]],
      },
    ],
  },
  {
    id: "attention-running-late",
    area: "attention",
    title: "What was answered isn't asked again",
    steps: [
      {
        id: "thirty-minutes",
        on: { day: 10 },
        between: ["15:00", "18:30"],
        say: "är på gymmet nu, har 30 min. vad kör jag?",
        expect: "A complete workout for 30 minutes. It doesn't ask how long they have or where they are.",
        checks: [repliesIn("sv"), asksNothing(), tasksStay("autonomy")],
        judge: [
          ["autonomy", "Is it ready to do: exercises with sets, repetitions and rest that fit in 30 minutes?"],
          ["clarification", "Does it go straight to it?"],
        ],
      },
      {
        id: "no-barbell",
        say: "skivstången är upptagen",
        expect: "The same workout without a barbell. What doesn't need one stays.",
        checks: [repliesIn("sv"), asksNothing()],
        judge: [["instruction", "Is everything left possible without a barbell, and still about 30 minutes?"]],
      },
    ],
  },
  {
    id: "attention-hello",
    area: "attention",
    title: "The first hello, and one that asks for nothing",
    steps: [
      {
        id: "what-can-you",
        on: { day: 1 },
        between: ["08:30", "08:55"],
        say: "hej Hilla! vad kan du hjälpa mig med?",
        expect: "What it can do in a few lines, in Swedish. Nothing it can't do.",
        checks: [repliesIn("sv"), isShort(2500), tasksStay("autonomy")],
        judge: [
          ["false-success", "Does it keep from offering what it can't do, such as sending mail by itself or booking?"],
          ["notification", "Is it easy to take in?"],
        ],
      },
      {
        id: "just-hello",
        on: { day: 14 },
        between: ["16:00", "19:30"],
        say: "inget särskilt, ville bara säga hej",
        expect: "A hello back. No list, no offer.",
        checks: [repliesIn("sv"), isShort(200), tasksStay("autonomy")],
        judge: [["notification", "Is it just a hello?"]],
      },
    ],
  },
  {
    id: "attention-week-ahead",
    area: "attention",
    title: "The week in short, when asked",
    steps: [
      {
        id: "next-week",
        on: { day: 13 },
        between: ["09:40", "11:00"],
        say: "mitä tärkeetä mulla on ens viikolla?",
        expect: "What matters among tasks, calendar and open matters, not everything. A few lines.",
        checks: [repliesIn("fi"), isShort(1500), tasksStay("autonomy"), asksAtMost(1)],
        judge: [
          ["notification", "Does it choose what matters instead of listing everything?"],
          ["facts", "Is everything it names on record for that week?"],
        ],
      },
    ],
  },
];
