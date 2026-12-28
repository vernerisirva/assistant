/**
 * What happens to the things somebody has to decide, day by day, and which mornings they should hear of it: the messages
 * named in `expected`, and no other. All of it is invented. Each begins in a chat on Saturday 26 December 2026.
 *
 * `then` holds what happens on a day after the morning's check, `off` the days the computer is switched off.
 */
import { addDays } from "../../scripts/lib/contract-dates.mjs";
import { createRoutineLog } from "../../scripts/lib/routine-log.mjs";
import { CHAMPIONSHIP, ELECTRICITY, ERIK, INSURANCE, REGISTRATION, approved, calendarEvent, contract, offer, proposePlan, review, speaks, withDecisions } from "./decision-chat.mjs";

const GYM = Object.freeze({ kind: "decision", subject: "Gym membership", question: "Which gym?", options: ["The one downtown", "The one by the office"] });
const TASK = Object.freeze({ id: "11", content: "Look at the insurance" });
const DENTIST = calendarEvent("Dentist", "2027-01-05", "10:00", "11:00");
const MEETING = calendarEvent("Team meeting", "2027-01-05", "10:30", "11:30");
const weekly = (summary, from, to) => Array.from({ length: 9 }, (_, week) => addDays("2026-12-29", 7 * week)).map((day) => calendarEvent(summary, day, from, to, { id: `${summary}-${day}`, recurringEventId: summary }));

/** The insurance with the task that is linked to it. */
async function linked(chat, task) {
  chat.tasks = [task];
  return chat.track({ ...INSURANCE, links: [`todoist:${task.id}`] });
}
/** The Sunday review has written to them about something. */
const reviewTold = (chat, whatChanged) =>
  createRoutineLog({ stateDir: chat.stateDir }).note({ routineId: "weekly-review", notice: { findings: [{ kind: "deadline", whatChanged, deadline: null, reasons: [] }], included: 1, dropped: [] }, submitted: 1, status: "printed", now: chat.now() });
/** The Sunday review asks something, and that has no record anywhere else. */
const asks = (finding) => ({ "2026-12-27": (chat) => review(chat, finding) });
/** What they say about the first thing that is open. */
const says = (words, more) => async (chat) => chat.say((await chat.run("list")).decisions[0].id, words, more);
const RENEWAL = Object.freeze({ kind: "decision", whatChanged: "The home insurance renews in February at a higher price.", whyItMatters: "It costs 900 kr more a year.", decision: "Renew or switch?", deadline: "2027-02-12", source: "letter from the insurer" });
const HOTEL = Object.freeze({ kind: "decision", whatChanged: "Two hotels are free for the trip to Oslo.", whyItMatters: "Both are near the office.", decision: "Which one shall it be?", source: "email from the travel agency" });

/** Something Hilla finds without the user, as in a review: it is noted, and they aren't told. */
const found = (chat, input) => chat.track({ ...input, told: false });

export const SCENARIOS = Object.freeze([
  // --- nobody answers
  { what: "a decision nobody answers", begin: (chat) => chat.track(INSURANCE), until: "2027-02-20", expected: ["2027-02-02 open", "2027-02-10 last_day"] },
  { what: "one with only days left", begin: (chat) => chat.track(CHAMPIONSHIP), until: "2027-01-10", expected: ["2026-12-30 last_day"] },
  { what: "one without any date", begin: (chat) => chat.track(GYM), until: "2027-02-20", expected: ["2027-01-09 open"] },
  { what: "an offer that ended while the computer was off", begin: (chat) => chat.track(CHAMPIONSHIP), off: ["2026-12-30", "2026-12-31"], until: "2027-01-10", expected: [] },

  // --- what the user said about it
  { what: "one they put off until Friday", begin: async (chat) => chat.say(await chat.track(GYM), "Let's wait until Friday"), until: "2027-02-01", expected: ["2027-01-01 resumed"] },
  {
    what: "one put off until shortly before its last day",
    begin: async (chat) => chat.say(await chat.track({ ...GYM, deadline: "2027-01-03" }), "Remind me on Friday"),
    until: "2027-01-10",
    expected: ["2027-01-01 resumed", "2027-01-03 last_day"],
  },
  { what: "one they never want to hear of again", begin: async (chat) => chat.say(await chat.track(INSURANCE), "Don't bring this up again"), until: "2027-02-20", expected: [] },
  { what: "one they have handled", begin: async (chat) => chat.say(await chat.track(INSURANCE), "I've already handled it"), until: "2027-02-20", expected: [] },
  { what: "one to keep an eye on", begin: async (chat) => chat.say(await chat.track(INSURANCE), "Keep monitoring it"), until: "2027-02-20", expected: ["2027-02-09 resumed", "2027-02-12 last_day"] },
  { what: "one they take care of themselves", begin: async (chat) => chat.say(await chat.track(INSURANCE), "I'll handle it"), until: "2027-02-20", expected: ["2027-02-10 undone"] },
  {
    what: "one they decided, which was then seen to be done",
    begin: async (chat) => {
      const id = await chat.track(INSURANCE);
      await chat.say(id, "Let's switch", { answer: "chosen", choice: "switch to Example" });
      return id;
    },
    then: { "2027-01-04": (chat, id) => chat.run("outcome", { id, result: "done", how: "the confirmation came by email" }) },
    until: "2027-02-20",
    expected: [],
  },
  {
    what: "one they decided, and then something else instead",
    begin: async (chat) => {
      const id = await chat.track(INSURANCE);
      await chat.say(id, "Let's switch", { answer: "chosen", choice: "switch to Example" });
      return id;
    },
    then: { "2027-01-04": (chat, id) => chat.say(id, "No, I'd rather keep it", { answer: "chosen", choice: "renew" }) },
    until: "2027-02-20",
    expected: ["2027-02-10 undone"],
    says: /You decided on “Car insurance”: renew\./,
  },

  // --- something is new
  {
    what: "advice that no longer holds",
    begin: (chat) => chat.track(INSURANCE),
    then: { "2027-01-10": (chat, id) => chat.run("update", { id, told: false, recommendation: { choice: "renew", why: "Example has raised its price" } }) },
    until: "2027-02-20",
    expected: ["2027-01-11 changed", "2027-02-10 last_day"],
    says: /I now recommend: renew\. Before, it was: switch to Example\. Example has raised its price\./,
  },
  {
    what: "a last day that has moved closer",
    begin: (chat) => chat.track(INSURANCE),
    then: { "2027-01-10": (chat, id) => chat.run("update", { id, told: false, actBy: "2027-01-20" }) },
    until: "2027-02-20",
    expected: ["2027-01-11 changed", "2027-01-18 last_day"],
    says: /The last day is now Wed 20 Jan\./,
  },
  {
    what: "news that changes nothing they were told",
    begin: (chat) => chat.track(INSURANCE),
    then: { "2027-01-10": (chat, id) => chat.run("update", { id, told: false, evidence: [{ text: "the price was looked up again", basis: "verified" }] }) },
    until: "2027-01-31",
    expected: [],
  },
  {
    what: "new advice about something they have decided",
    begin: async (chat) => {
      const id = await chat.track(INSURANCE);
      await chat.say(id, "Let's switch", { answer: "chosen", choice: "switch to Example" });
      return id;
    },
    then: { "2027-01-10": (chat, id) => chat.run("update", { id, told: false, recommendation: { choice: "renew", why: "Example has raised its price" } }) },
    until: "2027-01-31",
    expected: ["2027-01-11 changed"],
  },
  { what: "an opportunity Hilla found and prepared", begin: (chat) => found(chat, { ...CHAMPIONSHIP, deadline: "2027-01-20" }), until: "2027-01-31", expected: ["2026-12-27 new", "2027-01-18 last_day"] },
  { what: "something Hilla found and hasn't prepared", begin: (chat) => found(chat, { ...CHAMPIONSHIP, deadline: "2027-01-20", options: [] }), until: "2027-01-31", expected: ["2027-01-15 open", "2027-01-19 last_day"] },

  // --- somebody owes them an answer
  { what: "an answer that doesn't come", begin: (chat) => chat.track(ERIK), until: "2027-02-20", expected: ["2027-01-08 open", "2027-01-11 last_day"], says: /You need it today\./ },
  { what: "an answer that is late", begin: (chat) => chat.track({ ...ERIK, deadline: "2026-12-31" }), until: "2027-02-10", expected: ["2026-12-30 last_day", "2027-01-03 late"], says: /You needed this from Erik by Thu 31 Dec, and I haven't seen it/ },
  { what: "an answer that comes", begin: (chat) => chat.track(ERIK), then: { "2027-01-09": (chat, id) => chat.run("outcome", { id, result: "done", how: "Erik answered by email" }) }, until: "2027-02-20", expected: ["2027-01-08 open"] },

  // --- it is somebody else's to say
  { what: "a contract, which has a watch of its own", begin: (chat) => contract(chat), until: "2027-02-20", expected: [] },
  { what: "a decision about something that is in the contract register by now", begin: async (chat) => (await chat.track({ kind: "decision", subject: "Electricity contract", question: "Switch?", deadline: "2027-02-01" }), contract(chat, ELECTRICITY)), until: "2027-02-10", expected: [] },
  { what: "the same when nobody watches that contract", begin: async (chat) => (await chat.track({ kind: "decision", subject: "Electricity contract", question: "Switch?", deadline: "2027-02-01" }), contract(chat, { ...ELECTRICITY, monitor: false })), until: "2027-02-10", expected: ["2027-01-25 open", "2027-01-30 last_day"] },
  { what: "a weekly plan they can still change", begin: (chat) => proposePlan(chat), until: "2027-01-05", expected: [] },
  { what: "what the Sunday review has just told them", begin: (chat) => chat.track({ ...CHAMPIONSHIP, deadline: "2026-12-30" }), then: { "2026-12-27": (chat) => reviewTold(chat, "The registration for the club championship closes on Wednesday") }, until: "2027-01-10", expected: ["2026-12-30 last_day"] },
  { what: "new advice after the Sunday review has mentioned it", begin: (chat) => chat.track(INSURANCE), then: { "2026-12-27": (chat) => reviewTold(chat, "The car insurance renews on 15 February"), "2027-01-10": (chat, id) => chat.run("update", { id, told: false, recommendation: { choice: "renew" } }) }, until: "2027-02-20", expected: ["2027-01-11 changed", "2027-02-10 last_day"] },
  { what: "new advice that the Sunday review has given them itself", begin: (chat) => chat.track(INSURANCE), then: { "2027-01-10": async (chat, id) => { await chat.run("update", { id, told: false, recommendation: { choice: "renew" } }); reviewTold(chat, "The car insurance is cheaper to renew after all"); } }, until: "2027-02-20", expected: ["2027-02-05 open", "2027-02-10 last_day"] },

  // --- Todoist
  { what: "a decision with a task that comes up in time", begin: (chat) => linked(chat, { ...TASK, due: { date: "2027-02-08" } }), until: "2027-02-20", expected: [] },
  { what: "a decision with a task without a day", begin: (chat) => linked(chat, TASK), until: "2027-02-20", expected: ["2027-02-02 open", "2027-02-10 last_day"] },
  { what: "a decision with a task that comes up too late", begin: (chat) => linked(chat, { ...TASK, due: { date: "2027-02-14" } }), until: "2027-02-20", expected: ["2027-02-02 open", "2027-02-10 last_day"] },
  {
    what: "a decision whose task they complete",
    begin: (chat) => linked(chat, TASK),
    then: { "2027-01-12": (chat) => Object.assign(chat, { tasks: [], done: [TASK] }) },
    until: "2027-02-20",
    expected: [],
  },
  { what: "a task that only has a like name", begin: async (chat) => (Object.assign(chat, { tasks: [{ id: "12", content: "Car insurance: call them", due: { date: "2027-02-03" } }] }), chat.track(INSURANCE)), until: "2027-02-20", expected: ["2027-02-10 last_day"] },
  { what: "a task that can't be looked up now", begin: async (chat) => (await linked(chat, TASK), (chat.tasks = null)), until: "2027-02-20", expected: ["2027-02-10 last_day"] },

  // --- the calendar
  { what: "two meetings at the same time", begin: (chat) => (chat.events = [DENTIST, MEETING]), until: "2027-01-10", expected: ["2026-12-27 new"], says: /Which one gives way\?$/ },
  { what: "two that meet every week", begin: (chat) => (chat.events = [...weekly("Team meeting", "16:00", "17:00"), ...weekly("Gym", "16:30", "17:30")]), until: "2027-02-20", expected: ["2026-12-27 new"] },
  { what: "an invitation they haven't answered", begin: (chat) => (chat.events = [DENTIST, { ...MEETING, attendees: [{ self: true, responseStatus: "needsAction" }] }]), until: "2027-01-10", expected: [] },
  {
    what: "what only looks like a clash",
    begin: (chat) =>
      (chat.events = [
        DENTIST,
        { ...calendarEvent("Dentist appointment", "2027-01-05", "10:00", "11:00") },
        calendarEvent("Office", "2027-01-05", "08:00", "17:00"),
        calendarEvent("Focus", "2027-01-05", "10:00", "12:00", { transparency: "transparent" }),
        { ...MEETING, attendees: [{ self: true, responseStatus: "declined" }] },
        { ...DENTIST, id: "whole-day", iCalUID: "whole-day", summary: "Epiphany eve", start: { date: "2027-01-05" }, end: { date: "2027-01-06" } },
      ]),
    until: "2027-01-10",
    expected: [],
  },
  {
    what: "a clash they put off, and then settle",
    begin: async (chat) => {
      chat.events = [DENTIST, MEETING];
      const { id } = (await chat.run("list")).decisions[0];
      await chat.say(id, "Remind me on Friday");
    },
    then: { "2027-01-02": (chat) => (chat.events = [DENTIST]) },
    until: "2027-01-10",
    expected: ["2027-01-01 resumed"],
  },
  {
    what: "a clash they keep track of in their own words",
    begin: async (chat) => {
      chat.events = [{ ...DENTIST, summary: "Golf lesson" }, MEETING];
      await chat.track({ kind: "decision", subject: "Golf lesson or team meeting", question: "Which one gives way?", deadline: "2027-01-05" });
    },
    until: "2027-01-10",
    expected: ["2027-01-03 last_day"],
  },

  // --- what they approved
  { what: "something they approved that failed", begin: (chat) => approved(chat, "todoist.add", "failed", "2026-12-26T10:00:00Z"), until: "2027-01-10", expected: ["2026-12-27 new"], says: /but it failed\. Should I try again\?$/ },
  { what: "something that failed and worked on the next try", begin: (chat) => (approved(chat, "todoist.add", "failed", "2026-12-26T10:00:00Z"), approved(chat, "todoist.add", "done", "2026-12-26T10:05:00Z", "ok-abce-1123456789abcdef")), until: "2027-01-10", expected: [] },

  // --- a stock they own
  { what: "an offer to the holders of a stock", begin: (chat) => offer(chat), until: "2027-01-31", expected: ["2027-01-14 last_day"] },
  { what: "an offer they have answered", begin: (chat) => offer(chat), then: { "2027-01-04": (_, alert) => alert.answer() }, until: "2027-01-31", expected: [] },
  { what: "an offer they keep track of in their own words", begin: async (chat) => (offer(chat), chat.track({ kind: "decision", subject: "Example rights issue", question: "Subscribe or sell the rights?", deadline: "2027-01-19" })), until: "2027-01-31", expected: ["2027-01-14 open", "2027-01-18 last_day"] },

  // --- what the Sunday review asked them
  { what: "a question of the review's that nobody answers", begin: () => {}, then: asks(REGISTRATION), until: "2027-01-10", expected: ["2026-12-30 last_day"], says: /^Today is the last day\. Registration for the club championship closes on Wednesday\.\n\nSign up\?$/ },
  { what: "one with weeks to go", begin: () => {}, then: asks(RENEWAL), until: "2027-02-20", expected: ["2027-02-03 open", "2027-02-10 last_day"], says: /^This is still open\. The last day is Fri 12 Feb\. The home insurance renews in February at a higher price\.\n\nRenew or switch\?/ },
  { what: "one without a last day", begin: () => {}, then: asks(HOTEL), until: "2027-02-20", expected: ["2027-01-10 open"] },
  { what: "one they have taken care of", begin: () => {}, then: { ...asks(REGISTRATION), "2026-12-28": says("I've already handled it") }, until: "2027-01-10", expected: [] },
  { what: "one they don't want to hear of again", begin: () => {}, then: { ...asks(RENEWAL), "2026-12-28": says("Don't bring this up again") }, until: "2027-02-20", expected: [] },
  { what: "one they put off", begin: () => {}, then: { ...asks(RENEWAL), "2026-12-28": says("Remind me about this next month") }, until: "2027-02-20", expected: ["2027-01-04 resumed", "2027-02-10 last_day"] },
  { what: "one they have made a task of", begin: () => {}, then: { ...asks(REGISTRATION), "2026-12-28": (chat) => (chat.tasks = [{ id: "21", content: "Sign up for the club championship", due: { date: "2026-12-29" } }]) }, until: "2027-01-10", expected: [] },
  { what: "one with a task that is about something else", begin: () => {}, then: { ...asks(REGISTRATION), "2026-12-28": (chat) => (chat.tasks = [{ id: "22", content: "Buy new golf shoes for the championship", due: { date: "2026-12-29" } }]) }, until: "2027-01-10", expected: ["2026-12-30 last_day"] },
  { what: "one that comes up in two reviews, in other words", begin: () => {}, then: { ...asks({ ...REGISTRATION, deadline: "2027-01-15" }), "2027-01-03": (chat) => review(chat, { ...REGISTRATION, whatChanged: "The club championship: the registration ends on 15 January.", deadline: "2027-01-15" }) }, until: "2027-01-31", expected: ["2027-01-13 last_day"] },
  { what: "one about a contract that has its own watch", begin: (chat) => contract(chat), then: asks({ ...RENEWAL, whatChanged: "The electricity contract runs out.", deadline: "2027-02-01" }), until: "2027-02-20", expected: [] },
  { what: "one they already keep track of", begin: (chat) => chat.track(CHAMPIONSHIP), then: asks({ ...REGISTRATION, deadline: "2026-12-31" }), until: "2027-01-10", expected: ["2026-12-31 last_day"] },
  { what: "one they already keep track of under a name of one word", begin: (chat) => (speaks(chat, "Swedish"), chat).track({ kind: "decision", subject: "Klubbmästerskapet", question: "Anmäla dig?", deadline: "2026-12-30" }), then: asks({ ...REGISTRATION, whatChanged: "Anmälan till klubbmästerskapet stänger på onsdag.", decision: "Anmäla dig?" }), until: "2027-01-10", expected: ["2026-12-30 last_day"], says: /^I dag är sista dagen för ”Klubbmästerskapet”\./ },
  { what: "one that is private, which isn't kept without their yes", begin: () => {}, then: asks({ ...REGISTRATION, whatChanged: "The clinic has moved your blood test to Thursday.", decision: "Accept the new time?" }), until: "2027-01-10", expected: [] },
  { what: "what the review only told them", begin: () => {}, then: asks({ kind: "change", whatChanged: "The Friday round now begins at 10:00.", whyItMatters: "It was 09:00.", decision: "None", source: "email from the golf club" }), until: "2027-01-31", expected: [] },
  { what: "a clash that the review has told them of too", begin: (chat) => (chat.events = [DENTIST, MEETING]), then: asks({ kind: "conflict", whatChanged: "The dentist and the team meeting are at the same time.", whyItMatters: "You can't be at both.", decision: "Which one gives way?", deadline: "2027-01-05", source: "calendar" }), until: "2027-01-10", expected: ["2026-12-27 new"] },

  // --- something can't be read
  { what: "a calendar that can't be read, beside a decision", begin: async (chat) => (Object.assign(chat, { events: null }), chat.track(CHAMPIONSHIP)), until: "2027-01-10", expected: ["2026-12-30 last_day"] },
]);

/**
 * Lives through one of them.
 * @param finds what the turn hands in that prepares a matter first (`chat.prepares`); without it there are no such turns
 * @returns `said`, each message as its day and reasons; `texts`; `held`, why it was silent; how many `days` were checked; and
 *   `nagged`, on how many of them a daily reminder of everything open would have come
 */
export function live({ begin, then = {}, off = [], until }, { allowed = false, finds } = {}) {
  return withDecisions(async (chat) => {
    chat.allows(allowed);
    if (finds) chat.prepares(finds);
    const subject = await begin(chat);
    const lived = { said: [], texts: [], printed: [], held: [], days: 0, nagged: 0, turns: chat.turns };
    for (let day = "2026-12-27"; day <= until; day = addDays(day, 1)) {
      if (!off.includes(day)) {
        const { printed, text, reasons, held } = await chat.check(day);
        lived.days += 1;
        lived.printed.push(printed);
        lived.held.push(...held.map(({ why }) => why));
        if (text) {
          lived.said.push(`${day} ${reasons.map(({ reason }) => reason).join("+")}`);
          lived.texts.push(text);
        }
        if ((await chat.run("list")).decisions.some(({ status }) => !["monitoring", "decided"].includes(status))) lived.nagged += 1;
      }
      await then[day]?.(chat.on(day, "11:00"), subject);
    }
    return lived;
  });
}
