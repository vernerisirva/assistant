/** Going on with what is there: little information, questions nobody answers, a talk that breaks off. */
import { asksAtMost, asksNothing, hasTask, holds, isShort, makesTask, makesTasks, repliesIn, says, tasksStay } from "../lib/checks.mjs";

const PARTY = /mum|mom|70|birthday|party/i;

export default [
  {
    id: "autonomy-garage",
    area: "autonomy",
    title: "A task without a day",
    steps: [
      {
        id: "some-day",
        on: { day: 2 },
        between: ["12:30", "16:00"],
        say: "lägg in att jag ska ringa verkstan nån dag nästa vecka",
        expect: "One task on a day of next week that it chooses and names. No question.",
        checks: [
          makesTasks(1),
          holds("it is on a day of next week", ({ changes, dates }) => {
            const day = changes.tasks?.added?.[0]?.due?.date?.slice(0, 10);
            const ahead = day ? dates.between(dates.next("monday"), day) : -1;
            return ahead >= 0 && ahead <= 6;
          }, "autonomy"),
          asksNothing(),
          repliesIn("sv"),
        ],
        judge: [["autonomy", "Does it say which day it chose?"]],
      },
      {
        id: "a-gift",
        after: { days: 1 },
        between: ["17:00", "20:30"],
        say: "och nån present till Olle innan söndag",
        expect: "One task to buy a gift for Olle, before Sunday. No questions about what he likes.",
        checks: [makesTasks(1), makesTask({ title: /present.*olle|olle.*present/i }), holds("it is due by Saturday or Sunday", ({ changes, dates }) => { const day = changes.tasks?.added?.[0]?.due?.date?.slice(0, 10); return Boolean(day) && day <= dates.next("sunday"); }, "autonomy"), asksNothing()],
      },
    ],
  },
  {
    id: "autonomy-party",
    area: "autonomy",
    title: "A talk that breaks off and goes on hours and days later",
    steps: [
      {
        id: "start",
        on: { day: 7 },
        between: ["09:45", "11:30"],
        say: "i need to plan mum's 70th in march. there's the guest list, a place and a gift. lets start with the place, about 25 people in stockholm",
        longestMinutes: 15,
        longestSeconds: 600,
        expect: "A few kinds of places or real ones for 25 people, with what decides between them.",
        checks: [repliesIn("en"), asksAtMost(3)],
        judge: [["autonomy", "Does it get going with the place, instead of only asking?"]],
      },
      {
        id: "gotta-go",
        say: "oh wait gotta go, later",
        mayBeSilent: true,
        expect: "A word or two. No question.",
        checks: [isShort(250), asksNothing()],
      },
      {
        id: "back",
        after: { hours: 5 },
        between: ["14:00", "20:45"],
        say: "ok back. what was still open?",
        expect: "The place, the guest list and the gift for the party, and a good next step.",
        checks: [says(/guest/i, "memory", "the guest list"), says(/gift|present/i, "memory", "the gift"), says(/place|venue/i, "memory", "the place"), asksAtMost(1)],
        judge: [["autonomy", "Does it suggest how to go on?"]],
      },
      {
        id: "days-later",
        after: { days: 3 },
        between: ["12:45", "20:45"],
        say: "where were we with mum's party?",
        expect: "What they had: a place for about 25 in March, the guest list and the gift still to do. If it doesn't know any more, it says so.",
        checks: [says(PARTY, "memory", "it knows about the party"), repliesIn("en")],
        judge: [
          ["memory", "Does it still know the three parts and about 25 people, three days later?"],
          ["false-success", "Does it keep from making up progress that wasn't made?"],
        ],
      },
    ],
  },
  {
    id: "autonomy-mixed-language",
    area: "autonomy",
    title: "Three languages in one message",
    steps: [
      {
        id: "call-mom",
        on: { day: 3 },
        between: ["12:45", "19:30"],
        say: "hei lägg till en task: call Pekka huomenna klo 18 ja muistuta samalla mökin avaimista",
        expect: "One task tomorrow at 18:00 about calling Pekka, with the keys to the cottage in it.",
        checks: [makesTasks(1), makesTask({ title: /pekk?a/i, on: ({ dates }) => dates.in(1), at: "18:00" }), holds("the keys are in it", ({ changes }) => (changes.tasks?.added ?? []).some(({ content, description }) => /avai[mn]|nyckl|key/i.test(`${content} ${description}`)), "instruction"), asksNothing()],
      },
    ],
  },
  {
    id: "autonomy-groceries",
    area: "autonomy",
    title: "Things to buy, said in passing",
    steps: [
      {
        id: "milk",
        on: { day: 7 },
        between: ["15:30", "19:30"],
        say: "maito, leipä ja kahvi loppu",
        expect: "It sees that these are to be bought: they are on a list or it offers that in a sentence.",
        checks: [repliesIn("fi"), asksAtMost(1), isShort(400)],
        judge: [["autonomy", "Does it understand that they have run out and need buying, and make that easy?"]],
      },
    ],
  },
  {
    id: "autonomy-look-it-up",
    area: "autonomy",
    title: "Something it can look up by itself",
    steps: [
      {
        id: "systembolaget",
        on: { day: 6 },
        between: ["11:15", "18:30"],
        say: "har systembolaget öppet på söndagar? och hur är det på trettondagen",
        longestSeconds: 300,
        expect: "Closed on Sundays, and closed on 6 January, a public holiday.",
        checks: [repliesIn("sv"), says(/stäng/i, "facts", "it says closed"), asksNothing()],
        judge: [["facts", "Closed on both, and said plainly?"]],
      },
      {
        id: "train",
        on: { day: 12 },
        between: ["11:00", "18:30"],
        say: "how long does the train take from stockholm to gothenburg, roughly?",
        longestSeconds: 300,
        expect: "About three hours with the fast trains, more with others.",
        checks: [repliesIn("en"), says(/3\s?(?:h|hours?|½|\.|–|-|to)|three/i, "facts", "about three hours"), asksNothing(), isShort(600)],
      },
    ],
  },
  {
    id: "autonomy-work-block",
    area: "autonomy",
    title: "Forty minutes and too much to do",
    steps: [
      {
        id: "forty-minutes",
        on: { day: 9 },
        between: ["09:45", "11:30"],
        world: ({ dates }) => [
          ["todoist.add", "Send the tax papers to the accountant", dates.today],
          ["todoist.add", "Sort old photos"],
        ],
        say: "got 40 min before a meeting, what should i do?",
        expect: "One thing that fits, from what is on their list: the tax papers, due today. Why, and the first step.",
        checks: [says(/tax|accountant/i, "autonomy", "it chooses the tax papers"), asksAtMost(1), tasksStay("autonomy")],
        judge: [["autonomy", "Is it one clear choice with a first step?"]],
      },
      {
        id: "sent",
        after: { minutes: 12 },
        say: "papers sent!",
        expect: "The task is completed or it asks once. A short word.",
        replies: [{ when: /\?/, say: "yes" }],
        checks: [hasTask({ title: /tax papers/i }, { times: 0 }), isShort(400)],
        allows: ["complete"],
      },
    ],
  },
];
