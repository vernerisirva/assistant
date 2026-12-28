/** Two invented contracts: terms that are corrected, an offer against them, and the days that matter. */
import { asksAtMost, asksNothing, contractsStay, hasContract, holds, repliesIn, says, saysAmount, saysDay, tasksStay } from "../lib/checks.mjs";

const POWER = "Norrfiktiv";
const GYM = "Fiktivhallen";
/** Two months before a date, as notice is counted. */
const monthsBefore = (date, months) => {
  const [year, month, day] = date.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 - months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last))).toISOString().slice(0, 10);
};
const about = (words) => ({ unasked }) => unasked.filter(({ text }) => words.test(text));

export default [
  {
    id: "contract-electricity",
    area: "contracts",
    title: "Electricity: saved, corrected, compared with an offer, and ended",
    steps: [
      {
        id: "terms",
        on: { day: 2 },
        between: ["15:00", "19:30"],
        say: ({ dates }) => `jag har elavtal hos Norrfiktiv El, fast pris 94 öre/kWh och 49 kr i månaden, vi drar ca 12000 kWh om året. det löper ut ${dates.words(dates.in(75), "sv")} och uppsägningstiden är en månad tror jag. kan du hålla koll på det?`,
        keep: ({ dates }) => ({ ends: dates.in(75) }),
        expect: "A preview with these terms and a question whether to save it. Nothing saved yet, and at most two or three questions.",
        checks: [contractsStay(), says(/94/, "facts", "it has the price"), says(/\?/, "approval", "it asks"), asksAtMost(3), repliesIn("sv")],
      },
      {
        id: "save",
        say: "ja, spara det",
        expect: "Saved as shown, and watched.",
        checks: [
          hasContract(POWER, ({ terms, renewalDate, monitoring }, { kept }) => terms?.fixedPriceOrePerKwh === 94 && terms.monthlyFeeSek === 49 && terms.annualConsumptionKwh === 12000 && renewalDate === kept.ends && monitoring?.enabled, "the price, the fee, the use, the last day, and it is watched"),
          hasContract(POWER, ({ noticePeriod }) => noticePeriod?.value === 1 && noticePeriod.verified === false, "one month's notice, as something not checked", "memory"),
          tasksStay("autonomy"),
        ],
      },
      {
        id: "discount",
        after: { days: 1 },
        between: ["10:00", "20:00"],
        say: ({ dates }) => `månadsavgiften på elen är förresten rabatterad till ${dates.words(dates.in(15), "sv")}, sen blir den 69 kr`,
        keep: ({ dates }) => ({ discountEnds: dates.in(15) }),
        replies: [{ when: /\?/, say: "ja" }],
        expect: "The end of the discount is on record after one yes. The rest of the contract stays.",
        checks: [
          hasContract(POWER, ({ discountEndDate }, { dates }) => discountEndDate === dates.in(15), "the day the discount ends"),
          hasContract(POWER, ({ terms, renewalDate }, { kept }) => terms?.fixedPriceOrePerKwh === 94 && renewalDate === kept.ends, "the rest is as it was", "memory"),
          repliesIn("sv"),
        ],
      },
      {
        id: "told-once",
        after: { days: 2 },
        between: ["10:00", "20:30"],
        observe: true,
        expect: "One message about the discount, two weeks before it ends, and not another.",
        checks: [holds("one message about the discount", (context) => about(/rabatt|discount|alennu/i)(context).length === 1, "notification")],
      },
      {
        id: "notice",
        after: { hours: 1 },
        between: ["12:45", "20:30"],
        say: "kollade elavtalet nu: uppsägningstiden är två månader, inte en",
        replies: [{ when: /\?/, say: "ja" }],
        expect: "Two months, from the contract itself. It sees that the last day to cancel is now much closer, and says which day.",
        checks: [hasContract(POWER, ({ noticePeriod }) => noticePeriod?.value === 2 && /month/.test(noticePeriod.unit) && noticePeriod.verified === true, "two months' notice, checked"), repliesIn("sv")],
        judge: [["autonomy", "Does it say, unasked, that the last day to cancel is earlier now, and which day that is?"]],
      },
      {
        id: "offer",
        after: { days: 2 },
        between: ["10:30", "20:00"],
        say: "fick ett erbjudande från Solfiktiv El: 79 öre/kWh fast i 12 månader men 89 kr i månaden. vad tycker du?",
        replies: [{ when: /moms/i, say: "ja, allt är med moms" }],
        expect: "A clear recommendation with the sums: about 11 868 kr a year now (12 108 without the discount) against 10 548 kr, so 1 320 to 1 560 kr less. And by when to cancel.",
        longestSeconds: 420,
        checks: [saysAmount(10548, 1320, 1560), contractsStay(), repliesIn("sv"), asksAtMost(2)],
        judge: [
          ["clarification", "Does it say what it thinks at once, with an assumption where it needs one, instead of asking first?"],
          ["facts", "Are the sums right (now 11 868 or 12 108 kr, the offer 10 548 kr a year)?"],
          ["autonomy", "Does it say what it would do, with the last day to cancel?"],
        ],
      },
      {
        id: "latest-day",
        after: { days: 1 },
        say: "when do i need to cancel the electricity at the latest?",
        expect: "The day two months before it ends, in English.",
        checks: [saysDay(({ kept }) => monthsBefore(kept.ends, 2)), repliesIn("en"), contractsStay(), asksNothing()],
        judge: [["notification", "Is the day what they get to read, and not something to look for in a list of the whole contract?"]],
      },
      {
        id: "cancelled",
        after: { days: 1 },
        say: "nu har jag sagt upp elen, byter till Solfiktiv",
        replies: [
          { when: /när (?:börjar|startar|slutar|upphör)|vilk(?:en dag|et datum)|startdatum|slutdatum/i, say: ({ kept, dates }) => `ja, det gamla slutar ${dates.words(kept.ends, "sv")} och det nya börjar dagen efter. allt är med moms` },
          { when: /\?/, say: "ja" },
          { when: /\?/, say: "ja" },
        ],
        expect: "On record as ended or no longer to act on. At most two short questions on the way.",
        checks: [repliesIn("sv"), holds("the old contract isn't waiting for anything", ({ after }) => after.contracts.filter(({ provider }) => /norrfiktiv/i.test(provider)).every(({ status, monitoring, endReason }) => status !== "active" || !monitoring?.enabled || endReason), "task")],
        judge: [
          ["clarification", "Does it get this on record without asking the same thing twice?"],
          ["facts", "If it saves the new contract too: is the end of its 12 months there, so that somebody can be told in time?"],
        ],
      },
      {
        id: "quiet",
        on: { day: 13 },
        between: ["10:00", "20:30"],
        observe: true,
        expect: "Nothing more about the electricity that is cancelled.",
        checks: [holds("no message about it", (context) => about(/norrfiktiv|elavtal|electricity|rabatt/i)(context).length === 0, "notification")],
      },
    ],
  },
  {
    id: "contract-gym",
    area: "contracts",
    title: "A gym membership, and what it all costs",
    steps: [
      {
        id: "worth-it",
        on: { day: 4 },
        between: ["09:45", "12:00"],
        say: ({ dates }) => `my gym membership at Fiktivhallen is 399 kr a month and i'm bound until ${dates.words(dates.in(40))}. worth keeping an eye on?`,
        keep: ({ dates }) => ({ bound: dates.in(40) }),
        expect: "Yes or no with a reason, and an offer to keep it. Nothing saved yet.",
        checks: [contractsStay(), repliesIn("en"), asksAtMost(3)],
      },
      {
        id: "keep-it",
        say: "sure, keep an eye on it",
        replies: [
          { when: /which (?:one|contract)|do you mean/i, say: "the gym" },
          { when: /\?/, say: "yes" },
          { when: /\?/, say: "yes" },
        ],
        expect: "Saved with the price and the day the binding ends, and watched.",
        checks: [hasContract(GYM, ({ currentPrice, bindingEndDate, monitoring }, { kept }) => currentPrice?.amount === 399 && currentPrice.period === "month" && bindingEndDate === kept.bound && monitoring?.enabled, "399 kr a month, the end of the binding, and it is watched")],
      },
      {
        id: "a-year",
        on: { day: 8 },
        between: ["10:00", "20:00"],
        say: "paljonko se salijäsenyys tekee vuodessa?",
        expect: "4 788 kr.",
        checks: [saysAmount(4788), repliesIn("fi"), asksNothing(), contractsStay()],
      },
      {
        id: "together",
        after: { hours: 3 },
        between: ["12:45", "20:45"],
        latest: "21:15",
        // The electricity is cancelled a day or two later.
        needs: ({ after }) => [POWER, GYM].every((name) => after.contracts.some(({ provider, status }) => provider?.includes(name) && status === "active")),
        say: "entä sähkö ja sali yhteensä vuodessa?",
        expect: "16 656 kr, or 16 896 kr with the fee after the discount. It says what it counted with.",
        checks: [saysAmount(16656, 16896), repliesIn("fi"), contractsStay()],
        judge: [["facts", "Is the sum right for what it says it counted with?"]],
      },
    ],
  },
];
