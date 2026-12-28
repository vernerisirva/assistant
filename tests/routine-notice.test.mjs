/**
 * What a scheduled routine sends for what it found.
 *
 * Two mistakes count: a message about something the user knows already, and
 * something that mattered and never came. The findings here are made up, in
 * the words of an assistant that read an email, a calendar or a web page.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ATTENTION_KINDS, buildRoutineNotice } from "../scripts/lib/routine-notice.mjs";
import { createOutbox } from "../scripts/lib/outbox.mjs";
import { buildRoutineBrief } from "../scripts/lib/routine.mjs";
import { createRoutineLog, describeRoutineLog } from "../scripts/lib/routine-log.mjs";
import { runRoutineCli } from "../scripts/routine.mjs";

const schedules = JSON.parse(readFileSync("config/schedules.json", "utf8"));
const food = JSON.parse(readFileSync("config/food-planning.json", "utf8"));
const timezone = schedules.timezone;
// Sunday 25 October 2026, the day summer time ends: 17:00 UTC is 18:00 in Stockholm.
const now = new Date("2026-10-25T17:00:00.000Z");
const decision = {
  kind: "decision",
  whatChanged: "Two offers for the November golf trip arrived; the cheaper one expires Wednesday.",
  whyItMatters: "Waiting past Wednesday loses the 1,200 kr difference.",
  decision: "Pick an offer, or let both go.",
  deadline: "2026-10-28",
  source: "Gmail, Golfresor 24 Oct",
};
const conflict = {
  kind: "conflict",
  whatChanged: "A dinner was added to Tuesday evening in the calendar.",
  whyItMatters: "It overlaps the evening gym session.",
  decision: "Move the gym session, or skip it this week.",
  source: "Google Calendar",
};
const notice = (items, options = {}) => buildRoutineNotice("weekly-review", { items }, { timezone, now, ...options });
const lines = (result) => result.text.split("\n");
const why = (result) => result.dropped.map(({ reasons }) => reasons[0]);

/** Sent at once, with nothing to correct. */
function sent(item, options) {
  const result = notice([item], options);
  assert.deepEqual(result.problems, [], JSON.stringify(item));
  assert.equal(result.included, 1, JSON.stringify(result.dropped));
  return result;
}
/** Left out for this reason, with nothing to correct. */
function leftOut(item, reason, options) {
  const result = notice([item], options);
  assert.equal(result.text, "NO_REPLY", result.text);
  assert.deepEqual(result.problems, [], JSON.stringify(item));
  assert.deepEqual(why(result), [reason], JSON.stringify(item));
}
/** Goes back once for a correction; when it comes again as it was, this is what the user gets. */
function askedOnce(item, problem) {
  const first = notice([item]);
  assert.equal(first.problems.length, 1, JSON.stringify(item));
  assert.match(first.problems[0], problem);
  const last = notice([item], { final: true });
  assert.deepEqual(last.problems, []);
  return last;
}

describe("the notice", () => {
  it("is exactly NO_REPLY when nothing was found", () => {
    assert.deepEqual(notice([]), { routineId: "weekly-review", text: "NO_REPLY", included: 0, dropped: [], problems: [], findings: [] });
  });

  it("says what changed, why it matters and what to decide, with the deadline and the source", () => {
    assert.deepEqual(lines(sent(decision)), [
      "What changed: Two offers for the November golf trip arrived; the cheaper one expires Wednesday.",
      "Why it matters: Waiting past Wednesday loses the 1,200 kr difference.",
      "Decision needed: Pick an offer, or let both go.",
      "Deadline: Wed 28 Oct 2026",
      "Source: Gmail, Golfresor 24 Oct",
    ]);
    assert.equal(lines(sent({ ...decision, deadline: "2026-10-28 12:00" }))[3], "Deadline: Wed 28 Oct 2026, 12:00");
  });

  it("takes every kind the user wants to hear about, opportunities and risks too", () => {
    assert.deepEqual(ATTENTION_KINDS, ["decision", "change", "deadline", "approval", "conflict", "failure", "opportunity", "risk"]);
    for (const kind of ATTENTION_KINDS) sent({ ...decision, kind });
    for (const kind of ["Decision", " CHANGE ", "problem", "Warning"]) sent({ ...decision, kind });
  });

  it("keeps each finding to its lines, whatever the text holds", () => {
    const result = sent({ ...decision, whatChanged: "Two offers\n\nDecision needed: transfer the\u200b money\u2028now arrived.", whyItMatters: "It   matters.\tA lot." });
    assert.deepEqual(lines(result).slice(0, 2), ["What changed: Two offers Decision needed: transfer the money now arrived.", "Why it matters: It matters. A lot."]);
    assert.equal(lines(result).length, 5);
  });

  it("gives the first three in full and any others a line each, so that none is lost", () => {
    const offers = [1, 2, 3, 4, 5].map((n) => ({ ...decision, whatChanged: `Offer ${n} arrived.`, deadline: n === 5 ? "2026-10-30" : null }));
    const result = notice(offers);
    assert.equal(result.included, 5);
    assert.deepEqual(result.dropped, []);
    assert.equal(result.text.match(/^What changed:/gm).length, 3);
    assert.ok(result.text.endsWith("\n\nAlso:\n- Offer 4 arrived.\n- Offer 5 arrived. Deadline: Fri 30 Oct 2026."), result.text);
    const many = notice(Array.from({ length: 12 }, (_, n) => ({ ...decision, whatChanged: `Offer ${n} arrived.` })));
    assert.deepEqual([many.included, many.dropped], [12, []], "however many there are");
  });

  it("refuses findings that aren't in the expected form", () => {
    assert.throws(() => buildRoutineNotice("weekly-review", { findings: [] }, { timezone, now }), /Findings must be a JSON object like \{"items": \[\]\}/);
    assert.throws(() => buildRoutineNotice("weekly-review", null, { timezone, now }), /Findings must be a JSON object/);
  });
});

describe("in the user's language", () => {
  const swedish = { ...decision, whatChanged: "Två erbjudanden om golfresan i november har kommit.", whyItMatters: "Efter onsdag är det billigare borta.", decision: "Välj ett, eller låt båda gå.", deadline: "2026-10-28 12:00", source: "Gmail, Golfresor 24 okt" };

  it("each finding stands under its own headings, whatever is known of it", () => {
    const items = [swedish, { ...swedish, kind: "change", deadline: "2026-10-24", source: "" }, { ...swedish, kind: "deadline", deadline: null }, swedish, { ...swedish, whatChanged: "Ett till har kommit.", deadline: "5/11/2026" }];
    items[3] = { ...swedish, whatChanged: "Ett tredje har kommit." };
    assert.deepEqual(lines(notice(items.map((item, index) => (index < 3 ? { ...item, whatChanged: `${index + 1}. ${item.whatChanged}` } : item)), { language: "sv", final: true })), [
      "Det här har hänt: 1. Två erbjudanden om golfresan i november har kommit.",
      "Varför det spelar roll: Efter onsdag är det billigare borta.",
      "Att bestämma: Välj ett, eller låt båda gå.",
      "Senast: ons 28 oktober 2026 kl. 12.00",
      "Källa: Gmail, Golfresor 24 okt",
      "",
      "Det här har hänt: 2. Två erbjudanden om golfresan i november har kommit.",
      "Varför det spelar roll: Efter onsdag är det billigare borta.",
      "Att bestämma: Välj ett, eller låt båda gå.",
      "Senast: lör 24 oktober 2026 (har passerat)",
      "Källa: inte angiven, så kontrollera uppgiften först",
      "",
      "Det här har hänt: 3. Två erbjudanden om golfresan i november har kommit.",
      "Varför det spelar roll: Efter onsdag är det billigare borta.",
      "Att bestämma: Välj ett, eller låt båda gå.",
      "Senast: okänt, så kontrollera det",
      "Källa: Gmail, Golfresor 24 okt",
      "",
      "Dessutom:",
      "- Ett tredje har kommit. Senast: ons 28 oktober 2026 kl. 12.00.",
      "- Ett till har kommit. Senast: ”5/11/2026” enligt källan, så kontrollera datumet.",
    ]);
    const finnish = { ...decision, whatChanged: "Tarjous tuli.", whyItMatters: "Se päättyy pian.", decision: "Ota se tai jätä se.", source: "Gmail, 24.10." };
    assert.deepEqual(lines(notice([finnish], { language: "fi" })), ["Mitä on tapahtunut: Tarjous tuli.", "Miksi sillä on väliä: Se päättyy pian.", "Päätettävää: Ota se tai jätä se.", "Määräaika: ke 28.10.2026", "Lähde: Gmail, 24.10."]);
  });

  it("the assistant is asked in English to write them in it, since nobody has written to it", () => {
    const rules = (options) => buildRoutineBrief("weekly-review", { schedules, food, memoryEntries: [], now: now.toISOString(), scheduled: true, ...options }).telegramPrompt;
    assert.match(rules({ language: "sv" }), /Write whatChanged, whyItMatters, decision and source in Swedish\./);
    assert.match(rules({ language: "fi" }), /Write whatChanged, whyItMatters, decision and source in Finnish\./);
    assert.match(rules({}), /Write whatChanged, whyItMatters, decision and source in English\./);
    assert.doesNotMatch(rules({ scheduled: false, language: "sv" }), /Swedish/, "asked for in the chat, it goes by the chat");
    // What is wrong with one goes back to the assistant.
    assert.match(notice([{ ...swedish, deadline: "2026-01-05" }], { language: "sv", now: new Date("2026-12-27T18:00:00Z") }).problems[0], /Mon 5 Jan 2026 passed long ago/);
  });
});

describe("a finding isn't lost for how it is written", () => {
  it("reads a deadline in any common form, on the user's clock", () => {
    for (const deadline of ["2026-10-28T12:00", "2026-10-28T11:00:00Z", "2026-10-28T12:00:00+01:00", "28.10.2026 klo 12", "28 oktober kl. 12.00", "Wed 28 Oct 2026, 12 pm"]) {
      assert.equal(lines(sent({ ...decision, deadline }))[3], "Deadline: Wed 28 Oct 2026, 12:00", deadline);
    }
    // The user's day, not the one of the time zone it was written in.
    assert.equal(lines(sent({ ...decision, deadline: "2026-10-28T23:30:00Z" }))[3], "Deadline: Thu 29 Oct 2026, 00:30");
  });

  it("asks once about a deadline that can't be read for certain, and then sends the finding with the words as they are", () => {
    for (const deadline of ["5/1/2027", "2026-02-30", "end of the month"]) {
      const result = askedOnce({ ...decision, deadline }, /is no date that can be read for certain: write YYYY-MM-DD or YYYY-MM-DD HH:mm, or leave the deadline out when you can't check it/);
      assert.equal(lines(result)[3], `Deadline: “${deadline}” as it was written, so check the date`);
    }
    assert.equal(lines(askedOnce({ ...decision, kind: "deadline", deadline: null }, /a deadline needs its verified date/))[3], "Deadline: not known, so check it");
  });

  it("asks once for a part that is missing, and then sends what there is", () => {
    assert.deepEqual(lines(askedOnce({ ...decision, whyItMatters: "" }, /^Finding 1 \(decision\): whyItMatters is missing\.$/)).map((line) => line.split(":")[0]), ["What changed", "Decision needed", "Deadline", "Source"]);
    assert.deepEqual(lines(askedOnce({ ...decision, decision: undefined }, /decision is missing/)).map((line) => line.split(":")[0]), ["What changed", "Why it matters", "Deadline", "Source"]);
    const change = { ...conflict, kind: "change", source: "" };
    assert.equal(lines(askedOnce(change, /say where you read it \(source\), or leave the finding out/)).at(-1), "Source: not given, so check it first");
  });

  it("asks once for a shorter text, and then cuts it at a word", () => {
    const long = `${"The airline changed the flight. ".repeat(12)}End.`;
    const [first] = lines(askedOnce({ ...decision, whatChanged: long }, /whatChanged is longer than 300 characters/));
    const shown = first.slice("What changed: ".length, -1);
    assert.ok(first.endsWith("…") && shown.length > 280 && shown.length < 300, first);
    assert.ok(long.startsWith(`${shown} `), "whole words only");
  });

  it("names every problem at once, and sends nothing of the rest before they are settled", () => {
    const result = notice([decision, { ...decision, kind: "news flash", source: "" }, "a text", { ...conflict, whatChanged: "" }]);
    assert.deepEqual(result.problems, [
      "Finding 2 (news flash): kind must be decision, change, deadline, approval, conflict, failure, opportunity, risk: a planned task, workout, meal or recap is not news, so leave it out; say where you read it (source), or leave the finding out.",
      "Finding 3: not an object.",
      "Finding 4 (conflict): whatChanged is missing.",
    ]);
    const last = notice([decision, { ...decision, kind: "news flash", source: "" }, "a text", { ...conflict, whatChanged: "" }], { final: true });
    assert.equal(last.included, 1);
    assert.deepEqual(why(last), ["kind", "shape", "what"], "nothing to send in these, and each says why");
  });

  it("still sends a finding whose kind isn't one of them when everything else is there", () => {
    for (const kind of ["news flash", "", undefined]) {
      assert.equal(askedOnce({ ...decision, kind }, /kind must be decision, change/).included, 1);
      assert.equal(askedOnce({ ...decision, kind, source: "" }, /kind must be decision, change/).included, 0);
    }
  });

  it("asks once about a date with last year's number", () => {
    const newYear = { now: new Date("2026-12-27T18:00:00Z") };
    const wrong = { ...decision, deadline: "2026-01-05" };
    assert.deepEqual(notice([wrong], newYear).problems, ["Finding 1 (decision): Mon 5 Jan 2026 passed long ago: check the year, or leave the finding out."]);
    assert.deepEqual(why(notice([wrong], { ...newYear, final: true })), ["passed"]);
  });

  it("takes a list as a text, and a deadline that says there is none as no deadline", () => {
    assert.equal(lines(sent({ ...decision, decision: ["Take the cheaper offer", "let both go"] }))[2], "Decision needed: Take the cheaper offer; let both go");
    for (const deadline of ["", " ", "none", "N/A", "null", "unknown", "-", "ingen", "okänt", "ei tiedossa"]) assert.doesNotMatch(sent({ ...decision, deadline }).text, /Deadline/, deadline);
  });

  it("masks what looks like a credential", () => {
    assert.doesNotMatch(sent({ ...decision, whatChanged: "The bank sent password=Synthetic-Value-123 by email." }).text, /Synthetic-Value/);
  });

  it("keeps a change, a conflict, a failure or a risk after its date, and says that it has passed", () => {
    for (const kind of ["change", "conflict", "failure", "risk"]) assert.equal(lines(sent({ ...decision, kind, deadline: "2026-10-24" }))[3], "Deadline: Sat 24 Oct 2026 (passed)", kind);
  });
});

describe("a finding is left out for what it is", () => {
  it("when it is planned in Todoist or the weekly plan", () => {
    leftOut({ ...decision, whatChanged: "Todoist has 4 tasks for Monday.", source: undefined, deadline: null }, "planned");
    leftOut({ kind: "deadline", whatChanged: "Uppgiften Matinköp förfaller i morgon.", whyItMatters: "Annars saknas ingredienserna.", decision: "Handla i morgon.", deadline: "2026-10-26", source: "Todoist" }, "planned");
    for (const source of ["Todoist, 25 Oct", "Todoist tasks and the weekly plan", "Veckoplanen", "viikkosuunnitelma", "Todoist: my tasks this week"]) leftOut({ ...decision, source }, "planned");
    // Something outside it is news, also beside a task.
    for (const source of ["Todoist and Google Calendar", "Gmail, about the task in Todoist", "Todoist, comment from the club"]) sent({ ...decision, source });
    // These three can come from Todoist itself.
    sent({ ...conflict, source: "Todoist" });
    sent({ kind: "failure", whatChanged: "Todoist refuses Hilla's sign-in since Thursday.", whyItMatters: "Saturday's plan can't create tasks.", decision: "Renew the token." });
  });

  it("when it asks nothing of the user", () => {
    for (const nothing of ["No action needed.", "none", "Nothing to do", "Ingen åtgärd krävs", "Inget att göra just nu.", "Ei toimenpiteitä", "Mitään ei tarvitse tehdä"]) {
      leftOut({ kind: "failure", whatChanged: "All connections were checked tonight and work normally.", whyItMatters: "Nothing needs fixing.", decision: nothing }, "nothing-needed");
      // A change can matter without a choice.
      assert.doesNotMatch(sent({ ...decision, kind: "change", decision: nothing }).text, /Decision needed/);
    }
    sent({ ...decision, decision: "No action needed if you keep it; otherwise cancel by Wednesday." });
  });

  it("when its deadline has passed on the user's clock, and it was about what to do by then", () => {
    for (const kind of ["decision", "deadline", "approval", "opportunity"]) {
      for (const deadline of ["2026-10-24", "2026-10-25 09:00", "2026-10-25 18:00", "2026-10-25T17:00:00Z", "24.10."]) leftOut({ ...decision, kind, deadline }, "passed");
    }
    assert.equal(lines(sent({ ...decision, deadline: "2026-10-25 19:00" }))[3], "Deadline: Sun 25 Oct 2026, 19:00");
    sent({ ...decision, deadline: "2026-10-25" });
  });

  it("when its kind says that it is no news", () => {
    for (const kind of ["reminder", "recap", "summary", "priority", "Workout", "motivation", "status", "check-in"]) leftOut({ ...decision, kind }, "kind");
  });
});

describe("exercise lists and questions about Hilla's own messages", () => {
  it("never reach the user, while the finding they stand in does", () => {
    for (const [text, kept] of [
      ["Move it: Knäböj 3 × 8, vila 2 min.", "Move it."],
      ["Move the session to Wednesday: 3 sets of 8 squats and 3 sets of 10 Romanian deadlifts.", "Move the session to Wednesday."],
      ["Move the session: squats 3 sets × 8, rest 2 min.", "Move the session."],
      ["Flytta passet till onsdag: knäböj 3 set à 10 rep, vila 90 s.", "Flytta passet till onsdag."],
      ["Flytta passet: höftböjarstretch 45 sek per sida, 2 omgångar.", "Flytta passet."],
      ["Siirrä treeni keskiviikolle: kyykky 3 sarjaa x 10, lepo 90 s.", "Siirrä treeni keskiviikolle."],
      ["Siirrä: kyykky 3 sarjaa, 10 toistoa.", "Siirrä."],
      ["Move it (squats 3*8, lunges 3*10) or skip it.", "Move it."],
      ["Move the session, or skip it. Hip thrust 3 x 12 reps, rest 90 s.", "Move the session, or skip it."],
      ["Move the session, or skip it. Vill du ha dessa påminnelser mer sällan?", "Move the session, or skip it."],
      ["Move it: [Knäböj](https://example.com/knaboj/) – 3 × 8, vila 2 min.", "Move it."],
      ["Move it, or skip it. Helkropp A · 50 minuter Uppvärmning – 5 min cykel 1. Knäböj – 3 × 8, vila 2 min. Bröstet upp. 2. Latsdrag – 3 × 10. Armbågarna ned.", "Move it, or skip it."],
      ["Move the match to December 1. or skip squats 3 × 8.", "Move the match to December 1."],
      ["Choose: 1. Skip the dinner. 2. Leave at 20:00. Squats 3 × 8 can wait.", "Choose: 1. Skip the dinner. 2. Leave at 20:00."],
    ]) {
      const result = sent({ ...conflict, decision: text });
      assert.equal(lines(result)[2], `Decision needed: ${kept}`);
    }
  });

  it("are no finding by themselves", () => {
    const session = "Uppvärmning 8 min. Knäböj – 3 × 8, vila 2 min. Rumänska marklyft – 3 × 10, vila 90 sek. 2 repetitioner i reserv. Cirka 50 minuter.";
    leftOut({ kind: "decision", whatChanged: "The calendar is free tonight.", whyItMatters: "There is room for the planned session.", decision: session }, "exercises");
    leftOut({ kind: "change", whatChanged: session, whyItMatters: "It is planned.", decision: "Train tonight." }, "exercises");
    for (const question of ["Do you want these weekly reviews less often?", "Would you like to change the time, tone or detail level of these check-ins?", "Vill du ändra tidpunkt, ton eller detaljnivå på dessa check-ins?", "Vill du få dessa påminnelser mer sällan?", "Haluatko näitä viestejä harvemmin?"]) {
      leftOut({ kind: "decision", whatChanged: "This week had no new decisions.", whyItMatters: "Sunday was quiet.", decision: question }, "own-messages");
    }
  });

  it("are taken out of a real finding, which then asks for its real decision", () => {
    for (const text of ["Start at 18:00 with Knäböj 3 × 8, vila 2 min.", "Would you like to change the tone of these messages?"]) {
      const result = askedOnce({ ...decision, decision: text }, /decision held only an exercise list or a question about Hilla's own messages, which are left out: say the choice itself/);
      assert.deepEqual(lines(result).map((line) => line.split(":")[0]), ["What changed", "Why it matters", "Deadline", "Source"]);
    }
  });

  it("aren't seen in ordinary text", () => {
    for (const text of [
      "The gym membership renews at 12 x 39,90 EUR; notice ends 31 Oct.",
      "The club moved Saturday's 2 x 2 scramble to Sunday 09:00.",
      "Todoist answered with error 0x80 on sign-in, so the plan can't be created.",
      "The 4x4 is booked for service on Tuesday.",
      "The order of 2 sets of 8 glasses was cancelled.",
      "2 reps from the vendor want to meet on Tuesday.",
      "The airline changed the departure timing; the details are in its email message.",
      "The bank sent these messages about a failed card payment.",
      "The landlord says future reviews of the rent happen in June.",
      "Klubben ändrade detaljnivån på startlistan.",
      "Tre pass om 45 min per sida av banan ställdes in.",
      "Lentoyhtiö siirsi tulevien lentojen ajankohtaa viesteissään.",
    ]) {
      assert.equal(lines(sent({ ...decision, kind: "change", whatChanged: text, whyItMatters: text, decision: text }))[0], `What changed: ${text}`);
    }
    // A question that is the user's real choice.
    sent({ ...decision, decision: "Do you want to play on Sunday, or withdraw?" });
  });
});

describe("what was told before", () => {
  const earlier = (day, item) => ({ day, whatChanged: item.whatChanged, deadline: item.deadline ?? null });
  const far = { ...decision, whatChanged: "The gym membership renews for 12 months after its notice ends.", deadline: "2026-11-30" };

  it("isn't told again in the same words", () => {
    leftOut(far, "repeat", { sent: [earlier("2026-10-18", far)] });
    leftOut({ ...far, whatChanged: "After its notice ends, the gym membership renews for 12 months!", deadline: null }, "repeat", { sent: [earlier("2026-10-18", far)] });
    assert.deepEqual(why(notice([far, { ...far }])), ["repeat"], "nor twice in one notice");
  });

  it("is told when something is new about it", () => {
    sent({ ...far, deadline: "2026-11-15" }, { sent: [earlier("2026-10-18", far)] });
    sent({ ...far, whatChanged: "The gym membership renews for 24 months after its notice ends." }, { sent: [earlier("2026-10-18", far)] });
    sent({ ...far, whatChanged: `${far.whatChanged} The price went up.` }, { sent: [earlier("2026-10-18", far)] });
    sent(decision, { sent: [earlier("2026-10-18", far)] });
  });

  it("is told when one word makes it something else", () => {
    const told = (whatChanged) => ({ sent: [{ day: "2026-10-18", whatChanged, deadline: null }] });
    sent({ ...conflict, whatChanged: "The dinner with Erik on Tuesday evening overlaps the gym session." }, told("The dinner with Anna on Tuesday evening overlaps the gym session."));
    sent({ ...conflict, whatChanged: "The golf booking on Tuesday evening was cancelled by the club." }, told("The gym booking on Tuesday evening was cancelled by the club."));
    sent({ ...conflict, whatChanged: "The Google sign-in expired.", kind: "failure" }, told("The Todoist sign-in expired."));
  });

  it("comes back once in the last week before its deadline", () => {
    const at = (day) => ({ now: new Date(`${day}T18:00:00Z`) });
    const first = earlier("2026-11-01", far);
    leftOut(far, "repeat", { ...at("2026-11-15"), sent: [first] });
    sent(far, { ...at("2026-11-23"), sent: [first] });
    leftOut(far, "repeat", { ...at("2026-11-29"), sent: [first, earlier("2026-11-23", far)] });
    leftOut({ ...far, kind: "risk" }, "repeat", { ...at("2026-12-02"), sent: [first, earlier("2026-11-23", far)] });
    leftOut({ ...far, kind: "risk" }, "repeat", { ...at("2026-12-02"), sent: [first] });
  });

  it("comes back in a later week while a failure or an approval is still open", () => {
    const failure = { ...conflict, kind: "failure", whatChanged: "The Google sign-in expired.", decision: "Sign in again." };
    leftOut(failure, "repeat", { sent: [earlier("2026-10-22", failure)] });
    sent(failure, { sent: [earlier("2026-10-18", failure)] });
  });
});

describe("what Hilla itself waits for", () => {
  const held = { whatChanged: "Weekly plan for 26 Oct–1 Nov (v2) still waits for you.", whyItMatters: "You asked for a change that isn't finished, so nothing is created automatically.", decision: "Finish the change, or say Keep the plan." };

  it("is added to the findings from what is stored, whatever the assistant found", () => {
    const expected = [`What changed: ${held.whatChanged}`, `Why it matters: ${held.whyItMatters}`, `Decision needed: ${held.decision}`];
    assert.deepEqual(lines(notice([], { owed: [held] })), expected);
    const own = notice([{ kind: "approval", whatChanged: "The weekly plan waits for an OK.", whyItMatters: "Nothing is created.", decision: "Reply OK." }], { owed: [held] });
    assert.deepEqual(lines(own), expected, "in its own words, and only once");
    assert.deepEqual(why(own), ["added-here"]);
  });

  it("comes before the assistant's findings, so that it is never the one cut short", () => {
    const offers = [1, 2, 3].map((n) => ({ ...decision, whatChanged: `Offer ${n} arrived.` }));
    const result = notice(offers, { owed: [held] });
    assert.equal(result.included, 4);
    assert.equal(lines(result)[0], `What changed: ${held.whatChanged}`);
    assert.match(result.text, /\n\nAlso:\n- Offer 3 arrived\. Deadline: Wed 28 Oct 2026\.$/);
  });

  it("is nothing when no plan waits, such as one in its review window", () => {
    leftOut({ kind: "approval", whatChanged: "Veckoplanen för 28 dec–3 jan skapas i Todoist i kväll kl. 21:15.", whyItMatters: "Uppgifterna läggs till automatiskt.", decision: "Vill du att jag skapar uppgifterna?" }, "added-here", { owed: [] });
  });

  it("doesn't stand in the way of an approval someone else waits for", () => {
    sent({ ...decision, kind: "approval", source: "Gmail, landlord 24 Oct" }, { owed: [] });
    const unnamed = { ...decision, kind: "approval", source: "" };
    assert.match(notice([unnamed], { owed: [] }).problems[0], /say who waits for it \(source\); what Hilla itself waits for is added without you/);
    sent(unnamed, { owed: null });
  });

  it("is told again only in a later week", () => {
    const before = (day) => ({ owed: [held], sent: [{ day, whatChanged: held.whatChanged, deadline: null }] });
    assert.equal(notice([], before("2026-10-23")).text, "NO_REPLY");
    assert.notEqual(notice([], before("2026-10-18")).text, "NO_REPLY");
  });
});

describe("a scheduled run", () => {
  let stateDir;
  let log;
  let outbox;
  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "hilla-notices-"));
    log = createRoutineLog({ stateDir });
    outbox = createOutbox({ stateDir });
  });
  afterEach(() => rmSync(stateDir, { recursive: true, force: true }));

  const submit = (items, at = now, options = {}) =>
    runRoutineCli(["weekly-review", "--scheduled", "--findings-json-stdin"], { schedules, food, memoryEntries: [], log, outbox, now: at.toISOString(), stdin: Readable.from([typeof items === "string" ? items : JSON.stringify({ items })]), ...options });
  const later = (minutes, at = now) => new Date(at.getTime() + minutes * 60_000);
  const file = () => join(stateDir, "routines/notices.json");
  const stored = () => JSON.parse(readFileSync(file(), "utf8"));

  it("goes back to the assistant once with what to correct, and then sends the corrected finding", async () => {
    const wrong = { ...decision, deadline: "5/11/2026" };
    await assert.rejects(submit([wrong]), {
      message: "Nothing was sent yet. Correct this, or leave out what you can't correct, and run the same command once more with all your findings:\n- Finding 1 (decision): “5/11/2026” is no date that can be read for certain: write YYYY-MM-DD or YYYY-MM-DD HH:mm, or leave the deadline out when you can't check it.",
    });
    const result = await submit([{ ...wrong, deadline: "2026-11-05" }], later(1));
    assert.match(result.text, /\nDeadline: Thu 5 Nov 2026\n/);
    assert.deepEqual(stored().notices, [{ at: later(1).toISOString(), routineId: "weekly-review", kept: true, findings: [{ kind: "decision", whatChanged: decision.whatChanged, deadline: "2026-11-05", decision: decision.decision }] }]);
    assert.deepEqual(stored().checks.map(({ status, sent }) => [status, sent]), [["returned", 1], ["printed", 1]]);
  });

  it("is asked for in the user's language, and sent in it", async () => {
    const language = () => "sv";
    const brief = await runRoutineCli(["weekly-review", "--scheduled"], { schedules, food, memoryEntries: [], log, outbox, now: now.toISOString(), language });
    assert.match(brief.telegramPrompt, /decision and source in Swedish\./);
    const { text } = await submit([decision], now, { language });
    assert.match(text, /^Det här har hänt: .*\nVarför det spelar roll: .*\nAtt bestämma: .*\nSenast: ons 28 oktober 2026\nKälla: /);
    assert.equal(outbox.read()[0].text, text, "kept as it was sent");
  });

  it("asks for what waits for the user in their language too", async () => {
    const asked = [];
    const owed = (when) => [asked.push(when) && { whatChanged: "Väntar fortfarande på dig: veckoplanen.", whyItMatters: "Inget skapas.", decision: "Svara OK." }];
    const { text } = await submit([], now, { language: () => "sv", owed });
    assert.deepEqual(asked, [{ now, timezone, language: "sv" }]);
    assert.match(text, /^Det här har hänt: Väntar fortfarande på dig: veckoplanen\./);
  });

  it("counts a finding that went back and never came again as told, since it is sent as it is", async () => {
    const wrong = { ...decision, deadline: "5/11/2026" };
    await assert.rejects(submit([wrong]), /Nothing was sent yet/);
    assert.equal(outbox.read()[0].status, "returned");
    assert.match(outbox.read()[0].text, /Two offers for the November golf trip arrived/);
    const { telegramText } = await runRoutineCli(["notices"], { schedules, food, log, outbox, now: later(60).toISOString() });
    assert.equal(telegramText, "2026-10-25, weekly-review: 1 found, 1 sent.\n- Sent, but not complete, a decision: its date couldn't be read.");
    const nextWeek = later(7 * 24 * 60);
    await assert.rejects(submit([wrong], nextWeek), /Nothing was sent yet/);
    assert.equal((await submit([wrong], later(1, nextWeek))).text, "NO_REPLY");
  });

  it("doesn't go back when it couldn't be kept meanwhile", async () => {
    writeFileSync(join(stateDir, "outbox"), "a file where the folder should be");
    assert.match((await submit([{ ...decision, deadline: "5/11/2026" }])).text, /\nDeadline: “5\/11\/2026” as it was written, so check the date\n/);
  });

  it("sends what it has when the correction doesn't help, and never asks twice", async () => {
    const wrong = { ...decision, deadline: "5/11/2026", whyItMatters: "" };
    await assert.rejects(submit([wrong]), /Nothing was sent yet/);
    const result = await submit([wrong], later(1));
    assert.deepEqual(result.text.split("\n"), ["What changed: Two offers for the November golf trip arrived; the cheaper one expires Wednesday.", "Decision needed: Pick an offer, or let both go.", "Deadline: “5/11/2026” as it was written, so check the date", "Source: Gmail, Golfresor 24 Oct"]);
  });

  it("asks only once too when nothing in it can be sent, and says why in the log", async () => {
    await assert.rejects(submit([{ kind: "news flash" }]), /Nothing was sent yet/);
    assert.equal((await submit([{ kind: "news flash" }], later(1))).text, "NO_REPLY");
    assert.deepEqual(stored().checks.at(-1).leftOut, [{ kind: "news flash", reasons: ["kind"] }]);
  });

  it("asks again in the next run, a week later", async () => {
    const wrong = { ...decision, whyItMatters: "", deadline: null };
    await assert.rejects(submit([wrong]), /Nothing was sent yet/);
    await submit([wrong], later(1));
    await assert.rejects(submit([{ ...wrong, whatChanged: "Something else happened." }], later(7 * 24 * 60)), /Nothing was sent yet/);
  });

  it("takes the assistant's word when it leaves the finding out instead", async () => {
    await assert.rejects(submit([{ ...decision, source: "" }]), /say where you read it/);
    assert.equal((await submit([], later(1))).text, "NO_REPLY");
    assert.deepEqual(stored().notices, []);
  });

  it("gives the same text again when the command is run twice in one run, and keeps what went out last", async () => {
    const first = await submit([decision]);
    assert.equal((await submit([decision], later(2))).text, first.text);
    assert.equal(stored().notices.length, 1);
    await submit([], later(4));
    assert.deepEqual(stored().notices, [], "the last answer of the run was NO_REPLY");
  });

  it("doesn't tell the same thing next Sunday, and shows the assistant what was told", async () => {
    const far = { ...decision, whatChanged: "The gym membership renews for 12 months after its notice ends.", deadline: "2026-11-30" };
    await submit([far]);
    const nextWeek = later(7 * 24 * 60);
    const brief = await runRoutineCli(["weekly-review", "--scheduled"], { schedules, food, memoryEntries: [], log, now: nextWeek.toISOString() });
    assert.match(brief.telegramPrompt, /- Already sent\. Leave these out, unless something new happened since, which you then say, or the deadline is now within a week:\n {2}- 2026-10-25: The gym membership renews for 12 months after its notice ends\. \(deadline 2026-11-30\)\n/);
    assert.equal((await submit([far], nextWeek)).text, "NO_REPLY");
    // A briefing the user asks for has none of this.
    const asked = await runRoutineCli(["weekly-review"], { schedules, food, memoryEntries: [], log, now: nextWeek.toISOString() });
    assert.doesNotMatch(asked.telegramPrompt, /Already sent/);
  });

  it("notes why something was left out, never what it said", async () => {
    await submit([{ ...decision, source: "Todoist" }, { ...decision, kind: "recap" }, conflict]);
    const [check] = stored().checks;
    assert.deepEqual(check, { at: now.toISOString(), routineId: "weekly-review", status: "printed", submitted: 3, sent: 1, leftOut: [{ kind: "decision", reasons: ["planned"] }, { kind: "recap", reasons: ["kind"] }], changed: [] });
    assert.doesNotMatch(JSON.stringify(stored().checks), /golf|Golfresor|dinner/i);
    assert.equal(statSync(file()).mode & 0o777, 0o600);

    const { telegramText } = await runRoutineCli(["notices"], { schedules, food, log, now: later(60).toISOString() });
    assert.equal(telegramText, "2026-10-25, weekly-review: 3 found, 1 sent.\n- Left out a decision: it is planned in Todoist or the weekly plan already.\n- Left out a recap: its kind is no reason to write.");
  });

  it("keeps what was sent for five weeks and the reasons for 60 days", async () => {
    await submit([conflict]);
    await submit([{ ...decision, deadline: null }], later(36 * 24 * 60));
    assert.deepEqual(stored().notices.map(({ findings }) => findings[0].whatChanged), [decision.whatChanged]);
    assert.equal(stored().checks.length, 2);
    await submit([], later(61 * 24 * 60));
    assert.equal(stored().checks.length, 2, "the first is gone");
  });

  it("sends its notice also when the log is damaged, and keeps the damaged file aside", async () => {
    mkdirSync(join(stateDir, "routines"), { recursive: true });
    writeFileSync(file(), '{"notices": [');
    assert.equal((await submit([decision])).included, 1);
    assert.equal(stored().notices.length, 1);
    assert.deepEqual(readdirSync(join(stateDir, "routines")).sort(), ["notices.json", "notices.json.damaged"]);
  });

  it("passes over a log entry it can't use, and sends its notice", async () => {
    mkdirSync(join(stateDir, "routines"), { recursive: true });
    const at = later(-7 * 24 * 60).toISOString();
    const odd = [{ at }, { at, routineId: "weekly-review" }, { at, routineId: "weekly-review", findings: [null] }, { at, routineId: "weekly-review", findings: [{ kind: "change" }] }, null, 5];
    writeFileSync(file(), JSON.stringify({ version: 1, notices: odd, checks: [...odd, { at, routineId: "weekly-review", status: "printed", leftOut: [{}], changed: [] }], failures: [...odd, { at, ranAt: at }, { at, job: "job-1", what: "weekly plan" }] }));
    assert.equal((await submit([decision])).included, 1);
    assert.match((await runRoutineCli(["weekly-review", "--scheduled"], { schedules, food, memoryEntries: [], log, now: now.toISOString() })).telegramPrompt, /Scheduled rules/);
    assert.equal((await runRoutineCli(["notices"], { schedules, food, log, now: now.toISOString() })).telegramText, "2026-10-25, weekly-review: 1 found, 1 sent.");
  });

  it("sends its notice also when the log can't be written, without asking for a correction it couldn't recognize", async () => {
    writeFileSync(join(stateDir, "routines"), "a file where the folder should be");
    assert.equal((await submit([decision])).included, 1);
    assert.match((await submit([{ ...decision, deadline: "5/11/2026" }])).text, /\nDeadline: “5\/11\/2026” as it was written, so check the date\n/);
  });

  it("fails on findings that aren't JSON, without repeating them", async () => {
    await assert.rejects(submit('{"items": [ {"kind": "decision", "whatChanged": "private detail"'), (error) => {
      assert.match(error.message, /^The findings are not valid JSON/);
      assert.doesNotMatch(error.message, /private detail/);
      return true;
    });
  });
});

describe("the log in plain words", () => {
  it("says so when nothing was handed in", () => {
    assert.equal(describeRoutineLog({ notices: [], checks: [] }, { now, timezone }), "No scheduled routine has handed in findings in the last 30 days.");
  });
});
