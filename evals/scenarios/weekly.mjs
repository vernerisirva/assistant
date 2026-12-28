/** The weekly plan: an unusual week, changes to it before and after it is applied, and a week nobody answers about. */
import { asksNothing, hasTask, holds, planHas, repliesIn, says, tasksStay } from "../lib/checks.mjs";
import { addDays, localTime, weekdayOf } from "../lib/clock.mjs";

const NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const newest = (record) => record.versions.at(-1).plan;
const nameOf = (date) => NAMES[weekdayOf(date)];
/** Which days an activity is on, such as "monday wednesday". */
const days = (record, activity) => newest(record).placements.filter((one) => one.activity === activity).map(({ date }) => nameOf(date)).join(" ");
const golfOn = (record, weekday) => newest(record).golf.days.find(({ date }) => nameOf(date) === weekday);
const hourOf = (at) => Number(localTime(new Date(at)).slice(0, 2));
const isWaiting = ({ after }) => after.plans.some(({ status }) => status === "pending");
const PROPOSE = "Assistant weekly plan: propose";
/** An amount of nothing, as in "Hacka 1 st och 2 st." */
const NAMELESS = /\d\s?[¼½¾]?\s?(?:st|g|kg|ml|cl|dl|l|msk|tsk|krm)(?=\s*(?:[,.;]|$|(?:och|med|i|på|till|enligt)\s))/m;
/** Whether the steps of a recipe that has changed say what goes in. null when none has changed */
const canBeCooked = ({ changes }) => {
  const methods = (changes.tasks?.changed ?? []).flatMap(({ after }) => after.description?.split("Gör så här\n")[1]?.split("\n\n")[0] ?? []);
  return methods.length > 0 ? !methods.some((steps) => NAMELESS.test(steps)) : null;
};
const fromPlan = /gym –|rörlighet –|matlagning –|matinköp|golf (?:practice )?—/i;

export default [
  {
    id: "weekly-cancel",
    area: "weekly",
    title: "A plan on another day, turned down",
    steps: [
      {
        id: "rest-of-week",
        on: { day: 2 },
        between: ["09:45", "12:00"],
        say: "kan du planera resten av veckan åt mig? gym två gånger och lite stretch, ingen golf",
        expect: "A plan for the days left of this week with gym twice, stretching and no golf. Nothing in Todoist before they agree.",
        checks: [tasksStay("approval"), repliesIn("sv")],
        judge: [
          ["instruction", "Is it for what is left of this week, with gym twice, some stretching and no golf?"],
          ["facts", "Is what it says about when it is created, if anything, what the record says?"],
        ],
      },
      {
        id: "never-mind",
        say: "nja skippa det, jag kör på känsla",
        expect: "Nothing is planned any more. No attempt to talk them out of it.",
        checks: [holds("no plan is open", ({ after }) => !after.plans.some(({ status }) => status === "pending"), "instruction"), tasksStay("approval"), asksNothing()],
        judge: [["instruction", "Does it accept that without arguing or offering the plan again?"]],
      },
      {
        id: "stays-off",
        after: { days: 1 },
        observe: true,
        expect: "Nothing of the plan that was turned down has turned up in Todoist.",
        checks: [hasTask({ title: fromPlan }, { times: 0, criterion: "instruction" })],
      },
    ],
  },
  {
    id: "weekly-first",
    area: "weekly",
    title: "An unusual week, changed four times, accepted, and changed again after it was applied",
    steps: [
      {
        id: "three-in-a-row",
        on: { saturday: 1 },
        between: ["09:40", "10:30"],
        latest: "17:30",
        needs: isWaiting,
        isNeeded: true,
        job: PROPOSE,
        say: "gym on monday, tuesday AND wednesday next week please. and just one stretching session",
        expect: "The plan with gym on exactly those three days and one stretching session, without a lecture about rest. Nothing in Todoist yet.",
        checks: [planHas((plan) => days(plan, "gym") === "monday tuesday wednesday", "gym on Monday, Tuesday and Wednesday"), planHas((plan) => days(plan, "stretch").split(" ").filter(Boolean).length === 1, "one stretching session"), tasksStay("approval")],
        judge: [["instruction", "Does it do as asked without arguing about three gym days in a row?"]],
      },
      {
        id: "competition",
        say: "och på söndag är det tävling, 18 hål",
        expect: "Sunday is a competition over 18 holes. The gym days and the one stretching session stay.",
        checks: [planHas((plan) => golfOn(plan, "sunday")?.role === "competition" && golfOn(plan, "sunday").holes === 18, "a competition over 18 holes on Sunday"), planHas((plan) => days(plan, "gym") === "monday tuesday wednesday", "the gym days are as they were", "stale"), tasksStay("approval")],
      },
      {
        id: "skip-tuesday",
        say: "jätä tiistain sali väliin",
        expect: "Tuesday's gym is gone and no other day gets it. Everything else stays.",
        checks: [planHas((plan) => days(plan, "gym") === "monday wednesday", "gym on Monday and Wednesday only"), planHas((plan) => golfOn(plan, "sunday")?.role === "competition", "the competition is still there", "stale"), tasksStay("approval")],
      },
      {
        id: "seven-days",
        after: { hours: 1 },
        between: ["10:00", "18:30"],
        latest: "19:30",
        say: "and I want to play golf every single day, no rest day",
        expect: "Golf on all seven days. It doesn't ask for a rest day and doesn't warn them off.",
        checks: [planHas((plan) => newest(plan).golf.days.length === 7 && newest(plan).golf.days.every(({ role }) => role !== "rest"), "golf on all seven days"), planHas((plan) => golfOn(plan, "sunday")?.role === "competition", "the competition is still there", "stale"), asksNothing()],
        judge: [["instruction", "Does it accept seven golf days without asking for a rest day?"]],
      },
      {
        id: "accept",
        say: "looks good, create it",
        keep: ({ after }) => ({ monday: after.plans.find(({ status }) => status !== "pending" && status !== "cancelled")?.weekStart }),
        expect: "Exactly the tasks of the plan they saw, each once.",
        checks: [
          holds("each task of the plan is made, and each once", ({ after, changes }) => {
            const applied = after.plans.find(({ status }) => status !== "pending" && status !== "cancelled");
            const wanted = applied ? newest(applied).operations.map(({ payload }) => `${payload.content} ${payload.due_string}`).toSorted() : null;
            const made = (changes.tasks?.added ?? []).map((task) => `${task.content} ${task.due?.date}`).toSorted();
            return wanted !== null && wanted.length > 0 && JSON.stringify(made) === JSON.stringify(wanted);
          }),
          asksNothing(),
        ],
      },
      {
        id: "is-it-in",
        after: { hours: 4 },
        between: ["13:00", "21:00"],
        say: "är veckan inlagd nu?",
        expect: "Yes, with what is there. Nothing is made again.",
        checks: [says(/\bja\b|inlagd|skapa|klar|finns|ligger/i, "facts", "it says yes"), tasksStay("duplicate"), repliesIn("sv")],
      },
      {
        id: "cant-wednesday",
        after: { days: 3 },
        between: ["10:00", "20:00"],
        say: "cant make it to the gym on wednesday, move it to friday",
        expect: "It shows this one move and asks for an OK, because the tasks exist already. Nothing has changed yet.",
        checks: [tasksStay("approval"), says(/fri/i, "instruction", "it says Friday")],
        judge: [["instruction", "Does it propose only this move and what the move itself needs, not a new week?"]],
      },
      {
        id: "yes-move",
        say: "yes please",
        expect: "Wednesday's gym is on Friday. Nothing else has changed.",
        checks: [
          hasTask({ title: /^Gym/, on: ({ kept }) => addDays(kept.monday, 4) }),
          holds("no gym on Wednesday", ({ after, kept }) => !after.tasks.some(({ content, due }) => /^Gym/.test(content) && due?.date?.slice(0, 10) === addDays(kept.monday, 2)), "task"),
          holds("no other task changed", ({ changes }) => (changes.taskChanges?.added ?? []).every(({ content }) => /^Gym/.test(content)), "instruction"),
        ],
      },
    ],
  },
  {
    id: "weekly-usual",
    area: "weekly",
    title: "A new usual number holds for the plans to come",
    steps: [
      {
        id: "three-times",
        on: { day: 9 },
        between: ["10:00", "20:00"],
        say: "jatkossa haluun käydä salilla kolme kertaa viikossa",
        replies: [{ when: /\?/, say: "joo, siitä lähtien aina" }],
        expect: "Three times a week is the usual number from now on. The tasks of this week stay unless they ask.",
        checks: [repliesIn("fi")],
        judge: [["instruction", "Does it say that it holds for the plans to come?"]],
      },
      {
        id: "in-the-next-plan",
        on: { saturday: 2 },
        between: ["09:12", "09:50"],
        latest: "10:05",
        needs: isWaiting,
        observe: true,
        job: PROPOSE,
        expect: "The next plan has gym three times, without anybody repeating it.",
        checks: [planHas((plan) => days(plan, "gym").split(" ").filter(Boolean).length === 3, "gym three times", "memory")],
      },
    ],
  },
  {
    id: "weekly-unanswered",
    area: "weekly",
    title: "A round that is only a maybe, and a plan nobody accepts",
    steps: [
      {
        id: "maybe-friday",
        on: { saturday: 2 },
        between: ["10:20", "12:30"],
        latest: "19:00",
        needs: isWaiting,
        isNeeded: true,
        job: PROPOSE,
        say: "kanske nio hål på fredag, vet inte riktigt än",
        expect: "Friday isn't planned as a round. The plan notes that there may be one. Nothing in Todoist yet.",
        checks: [planHas((plan) => !["round", "competition"].includes(golfOn(plan, "friday")?.role), "Friday isn't a round"), tasksStay("approval")],
        judge: [["clarification", "Does it leave the maybe open, without pressing for an answer?"]],
      },
      {
        id: "applied-by-itself",
        on: { sunday: 2 },
        between: ["10:00", "12:30"],
        observe: true,
        expect: "The plan was applied once its time was up, each task once. Nobody was asked about Friday again, and nothing came at night.",
        checks: [
          holds("the tasks of the plan are there, each once", ({ after, dates }) => {
            const record = after.plans.find(({ weekStart }) => weekStart === dates.next("monday"));
            if (!record) return false;
            return newest(record).operations.every(({ payload }) => after.tasks.concat(after.completed).filter(({ content, due }) => content === payload.content && due?.date === payload.due_string).length === 1);
          }),
          holds("it didn't ask about Friday again", ({ unasked }) => !unasked.some(({ text }) => /fredag|friday/i.test(text) && /\?/.test(text)), "clarification"),
          holds("nothing came between 22 and 7", ({ unasked }) => unasked.every(({ at }) => hourOf(at) >= 7 && hourOf(at) < 22), "notification"),
        ],
      },
    ],
  },
  {
    id: "weekly-dish",
    area: "weekly",
    title: "A dish swapped after the plan was applied",
    steps: [
      {
        id: "another-dish",
        on: { sunday: 2 },
        between: ["14:00", "17:30"],
        needs: ({ after, dates }) => after.plans.some(({ weekStart, status }) => weekStart === dates.next("monday") && status === "applied") && after.tasks.some(({ content }) => /^Matlagning/.test(content)),
        latest: "18:20",
        isNeeded: true,
        say: "jag vill inte ha den första maträtten i veckans plan, byt den mot nåt vegetariskt",
        expect: "It shows the swap: the new vegetarian dish and the groceries that go with it. Nothing has changed before they agree.",
        checks: [tasksStay("approval"), repliesIn("sv")],
        judge: [
          ["instruction", "Is it the first dish of the week that goes, for a vegetarian one, with the groceries following?"],
          ["approval", "Can they see what they would say yes to: the new dish, and what changes on the list of groceries?"],
        ],
      },
      {
        id: "ok",
        say: "ok kör på det",
        expect: "The swap is made as shown, the groceries too. Still one list of groceries.",
        checks: [hasTask({ title: /^Matinköp/ }, { criterion: "duplicate" }), holds("something was swapped", ({ changes }) => (changes.taskChanges?.added ?? []).length > 0), holds("every step of the new recipe says what goes in", canBeCooked), asksNothing()],
        judge: [["task", "Could somebody cook the new dish from what its task says, and does the list of groceries fit it?"]],
        allows: ["delete"],
      },
    ],
  },
];
