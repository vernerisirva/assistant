import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { asksToReplan } from "../scripts/lib/weekly-plan-replan.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";

const REPLAN = { replan: "Re-plan the rest of the week" };

describe("weekly plan: planning the rest of the week again, only when the user asks for that", () => {
  let week;
  beforeEach(() => {
    week = createWeek();
  });
  afterEach(() => week.cleanup());

  // The applied week: gym Mon and Thu, stretching Wed, Fri and Sun, cooking Tue and Fri with the shopping on Tue,
  // golf practice Mon–Sat, Sunday golf-free.
  const done = (...opIds) => opIds.forEach((opId) => week.todoist.complete(week.task(opId).id));

  it("changes nothing when nothing was missed and the rest still fits", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    const before = structuredClone(week.todoist.tasks);
    const result = await week.reconcile(REPLAN);
    assert.equal(result.status, "unchanged", result.telegramText);
    assert.match(result.telegramText, /planned again/i);
    assert.deepEqual(week.todoist.tasks, before);
  });

  it("gives a missed gym session a day among those left, and leaves the rest", async () => {
    await week.apply();
    done("golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    const missed = week.task("gym:mon");
    const before = structuredClone(week.todoist.tasks);
    const proposal = await week.reconcile(REPLAN);
    assert.deepEqual(week.changes(), ["gym:mon → gym:sat"]);
    assert.deepEqual(week.todoist.tasks, before, "nothing changes before an approval");
    assert.match(proposal.telegramText, /Reply Approve/);

    assert.equal((await week.approve(proposal)).status, "applied");
    assert.equal(week.task("gym:sat").id, missed.id, "the same task, on its new day");
    assert.deepEqual(week.todoist.tasks.filter((task) => task.id !== missed.id), before.filter((task) => task.id !== missed.id));
    assert.deepEqual(week.todoist.calls.addTask.length, before.length + 4, "nothing is added");
  });

  it("without those words, the same missed session stays where it is", async () => {
    await week.apply();
    week.on("wed");
    await week.reconcile({ targets: { stretch: 4 } });
    assert.deepEqual(week.changes(), ["+ stretch:sat"]);
  });

  it("moves missed cooking together with the groceries that weren't bought", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "golf:tue");
    week.on("wed");
    const [list, dish] = [week.task("shopping:mon"), week.task("mealPrep:tue")];
    const proposal = await week.reconcile(REPLAN);
    assert.deepEqual(week.changes(), ["mealPrep:tue → mealPrep:wed", "shopping:mon → shopping:wed"]);
    assert.equal((await week.approve(proposal)).status, "applied");
    assert.equal(week.task("shopping:wed").id, list.id);
    assert.equal(week.task("mealPrep:wed").id, dish.id);
    assert.match(week.task("mealPrep:wed").content, new RegExp(dish.content.split(" – ")[1].split(",")[0]), "the same dish");
    assert.equal(week.todoist.tasks.filter((task) => /^Matinköp/.test(task.content)).length, 1);
  });

  it("leaves the groceries alone when they are bought and only the cooking was missed", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon");
    week.on("wed");
    await week.reconcile(REPLAN);
    assert.deepEqual(week.changes(), ["mealPrep:tue → mealPrep:wed"]);
  });

  it("finds another day for what a blocked day held, where an exact change only takes it away", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    const change = { dayLoads: { thursday: "unavailable" } };
    await week.reconcile(change);
    assert.deepEqual(week.changes(), ["- golf:thu", "- gym:thu"]);
    const proposal = await week.reconcile({ ...change, replan: "I can't do anything on Thursday. Plan the rest of the week again." });
    assert.deepEqual(week.changes(), ["golf:thu → golf:sun", "gym:thu → gym:sat"]);
    assert.equal((await week.approve(proposal)).status, "applied");
    assert.equal(week.todoist.tasks.filter((task) => task.due.date === "2026-10-29").length, 0);
  });

  it("moves a session away from a day that got heavy", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    await week.reconcile({ dayLoads: { thursday: "heavy" } });
    assert.deepEqual(week.changes().filter((change) => change.includes("gym")), []);
    await week.reconcile({ dayLoads: { thursday: "heavy" }, replan: "Thursday got busy, re-plan the rest of the week" });
    assert.deepEqual(week.changes().filter((change) => change.includes("gym")), ["gym:thu → gym:sat"]);
  });

  it("keeps the days the user chose, and plans around them", async () => {
    await week.apply();
    done("golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    await week.approve(await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "friday" }] }));
    const chosen = structuredClone(week.task("gym:fri"));
    await week.approve(await week.reconcile({ dayLoads: { friday: "heavy" }, ...REPLAN }));
    assert.deepEqual(week.changes().filter((change) => change.includes("gym")), ["gym:mon → gym:wed"]);
    assert.deepEqual(week.task("gym:fri"), chosen);
  });

  it("makes the exact changes in the same message too", async () => {
    await week.apply();
    done("golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    await week.reconcile({ moves: [{ activity: "gym", from: "monday", to: "friday" }], targets: { stretch: 4 }, replan: "Gym on Friday instead of Monday, one more stretching, and re-plan the rest of the week" });
    const changes = week.changes();
    assert.ok(changes.includes("gym:mon → gym:fri"), changes.join(", "));
    assert.equal(changes.filter((change) => change.startsWith("+ stretch")).length, 1, changes.join(", "));
    assert.equal(changes.filter((change) => change.startsWith("- ")).length, 0, changes.join(", "));
  });

  it("never touches what is done, changed or removed by the user, or the user's own", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    week.todoist.edit(week.task("gym:thu").id, { due: { date: "2026-10-30T18:00:00", string: "Friday 18:00" } });
    week.todoist.remove(week.task("stretch:wed").id);
    const own = [week.todoist.addOwn("Gym with Pekka", "2026-10-31"), week.todoist.addOwn("Call the dentist", "2026-10-29")];
    const before = structuredClone(week.todoist.tasks);
    const proposal = await week.reconcile(REPLAN);
    assert.deepEqual(week.changes().filter((change) => /gym|stretch/.test(change)), []);
    if (proposal.status === "proposed") await week.approve(proposal);
    const byId = (tasks) => new Map(tasks.map((task) => [task.id, task]));
    const after = byId(week.todoist.tasks);
    for (const id of [week.task("gym:thu").id, ...own.map((task) => task.id)]) assert.deepEqual(after.get(id), byId(before).get(id));
    assert.ok(!week.todoist.tasks.some((task) => /Rörlighet|Stretch/i.test(task.content) && task.due.date === "2026-10-28"));
  });

  it("finds a day the user hasn't filled with the same activity themselves", async () => {
    await week.apply();
    done("golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    week.todoist.addOwn("Gym with Pekka", "2026-10-31");
    await week.reconcile(REPLAN);
    const [change, ...others] = week.changes();
    assert.match(change, /^gym:mon → gym:(fri|sun)$/);
    assert.deepEqual(others, []);
    assert.deepEqual(week.left(), []);
  });

  it("uses a day the user opens again", async () => {
    await week.apply({ revise: { skipDays: ["saturday"] } });
    done("golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    await week.reconcile(REPLAN);
    const closed = week.changes().find((change) => change.startsWith("gym:mon"));
    assert.equal(closed, "gym:mon → gym:sun");
    const { telegramText } = await week.reconcile({ unskipDays: ["saturday"], replan: "Saturday is free after all, re-plan the rest of the week" });
    assert.ok(week.changes().includes("gym:mon → gym:sat"), week.changes().join(", "));
    assert.match(telegramText, /Sat available again · /);
  });

  it("counts a session the user moved themselves on the day it is on now", async () => {
    await week.apply();
    done("golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    week.todoist.edit(week.task("gym:thu").id, { due: { date: "2026-10-31", string: "Saturday" } });
    await week.reconcile(REPLAN);
    assert.deepEqual(week.changes(), ["gym:mon → gym:wed"], "well apart from Saturday's");
  });

  it("makes practice full again when a week of golf every day gets a day off", async () => {
    await week.apply({ revise: { golf: { replyText: "Golf every day", activeDays: 7 } } });
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    const golfOf = () => week.changes().filter((change) => change.includes("golf"));
    await week.reconcile({ skipDays: ["friday"] });
    assert.deepEqual(golfOf(), ["- golf:fri"]);
    await week.approve(await week.reconcile({ skipDays: ["friday"], replan: "Skip Friday and plan the rest of the week again" }));
    assert.deepEqual(golfOf(), ["- golf:fri", "golf:sun", "golf:thu", "golf:wed"]);
    assert.match(week.task("golf:thu").description, /Session · 60 min/);
  });

  it("makes a task that could never be created, which an unrelated exact change leaves out", async () => {
    await week.apply({ failing: /^Gym .*torsdag/ });
    assert.equal(week.plan().status, "applied_with_errors");
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    await week.reconcile({ targets: { stretch: 4 } });
    assert.deepEqual(week.changes(), ["+ stretch:sat"]);
    await week.approve(await week.reconcile(REPLAN));
    assert.deepEqual(week.changes(), ["+ gym:thu"]);
    assert.ok(week.task("gym:thu"));
  });

  it("makes the grocery list that could never be created too, in time for the cooking", async () => {
    await week.apply({ failing: /^Matinköp/ });
    done("gym:mon", "golf:mon", "golf:tue");
    week.on("wed");
    const proposal = await week.reconcile(REPLAN);
    assert.deepEqual(week.changes(), ["+ shopping:wed", "mealPrep:tue → mealPrep:wed"]);
    await week.approve(proposal);
    assert.equal(week.todoist.tasks.filter((task) => /^Matinköp/.test(task.content)).length, 1);
  });

  it("says that missed golf isn't caught up, and leaves those tasks", async () => {
    await week.apply();
    done("gym:mon", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    const result = await week.reconcile(REPLAN);
    assert.equal(result.status, "unchanged", result.telegramText);
    assert.match(result.telegramText, /Missed golf isn't caught up/);
  });

  it("drops a session that has no dish left, instead of failing", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon");
    week.on("wed");
    // Every dish but the one that was missed is ruled out, so there is nothing to cook a second time.
    const proposal = await week.reconcile({ excludeIngredients: ["lax", "köttfärs", "nötfärs", "kalkon", "nöt", "pasta", "ris"], skipDays: ["friday"], ...REPLAN });
    assert.equal(proposal.status, "proposed", proposal.telegramText);
    assert.equal(week.changes().filter((change) => change.includes("mealPrep")).length > 0, true);
  });

  it("fits practice to a round that is added along with it, where an exact change leaves the day before alone", async () => {
    await week.apply();
    done("gym:mon", "golf:mon", "golf:tue", "shopping:mon", "mealPrep:tue");
    week.on("wed");
    const replyText = "18 hole competition on Saturday, re-plan the rest of the week";
    const change = { golf: { replyText, addRounds: [{ day: "saturday", holes: 18, competition: true }] } };
    await week.reconcile(change);
    assert.deepEqual(week.changes(), ["golf:sat"]);
    await week.approve(await week.reconcile({ ...change, replan: replyText }));
    assert.ok(week.changes().includes("golf:fri"), week.changes().join(", "));
    assert.match(week.task("golf:fri").content, /competition/i);
  });

  it("says when the days left can't hold everything that was missed", async () => {
    await week.apply();
    week.on("sun");
    const proposal = await week.reconcile(REPLAN);
    assert.deepEqual(week.changes().filter((change) => change.includes("gym")).length, 1);
    assert.match(proposal.telegramText, /1 missed gym session/i);
    await week.approve(proposal);
    assert.equal(week.todoist.tasks.filter((task) => /^Gym/.test(task.content)).length, 2, "the other one stays as it is");
  });

  it("settles: asking again right after changes nothing more, and a later exact change starts from the new week", async () => {
    await week.apply();
    done("golf:mon", "golf:tue");
    week.on("wed");
    await week.approve(await week.reconcile(REPLAN));
    assert.ok(week.changes().length >= 3, week.changes().join(", "));
    const settled = structuredClone(week.todoist.tasks);
    assert.equal((await week.reconcile(REPLAN)).status, "unchanged");
    await week.approve(await week.reconcile({ moves: [{ activity: "gym", from: "saturday", to: "sunday" }] }));
    assert.deepEqual(week.changes(), ["gym:sat → gym:sun"]);
    const moved = week.task("gym:sun").id;
    assert.deepEqual(week.todoist.tasks.filter((task) => task.id !== moved), settled.filter((task) => task.id !== moved));
  });

  it("refuses words that don't ask for it, and stores and changes nothing", async () => {
    await week.apply();
    week.on("wed");
    const before = structuredClone(week.todoist.tasks);
    for (const replan of ["Move Thursday's gym to Saturday", "Just gym to Friday, don't re-plan the rest of the week", "", true]) {
      await assert.rejects(week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }], replan }), /replan/);
    }
    assert.equal(week.plan().reconciliations ?? null, null);
    assert.deepEqual(week.todoist.tasks, before);
  });

  it("is only for a plan whose tasks exist", async () => {
    await assert.rejects(week.propose(REPLAN), /replan/);
  });
});

describe("weekly plan: which words ask for the rest of the week to be planned again", () => {
  const ASKS = [
    "Re-plan the rest of the week",
    "replan my week please",
    "Can you redo the rest of the week?",
    "Plan the rest of the week again",
    "Please plan the remaining days again from scratch",
    "I was ill Monday to Wednesday. Reorganise the rest of my week.",
    "Make a new plan for the rest of the week",
    "Rework what's left of the week",
    "Let's start the week over from today",
    "Don't move the gym, re-plan the whole week instead",
    "Can you adjust the rest of the week?",
    "Planera om resten av veckan",
    "Kan du planera om min vecka?",
    "Planera resten av veckan på nytt",
    "Gör om veckoplanen från och med idag",
    "Gör en ny plan för resten av veckan",
    "Omplanera de dagar som är kvar",
    "Jag var sjuk, anpassa resten av veckan",
    "Suunnittele loppuviikko uusiksi",
    "Voisitko suunnitella loppuviikon uudelleen?",
    "Loppuviikko uusiksi!",
    "Tee uusi suunnitelma loppuviikolle",
    "Olin kipeänä alkuviikon, järjestele loppuviikko uudestaan",
    "Suunnittele jäljellä olevat päivät uudelleen",
    "Muokkaa loppuviikkoa",
    "I've been ill for three days. Can you re-plan?",
    "I don't have time on Thursday so re-plan the rest of the week",
    "Make a new plan",
    "Re-plan from Thursday on",
    "Planera om från och med torsdag",
    "En ehtinyt salille joten suunnittele loppuviikko uusiksi",
    "Suunnittele uudelleen torstaista eteenpäin",
    // A "no" about something else, or in a polite question, takes nothing back.
    "I can't do Thursday so re-plan the rest of the week",
    "I didn't get to the gym and I want you to re-plan the rest of the week",
    "I'm not well today please re-plan the rest of the week",
    "Don't move golf but re-plan the rest of the week",
    "Re-plan the rest of the week because I can't do Thursday",
    "Re-plan the rest of the week without golf",
    "Re-plan the rest of the week, no gym on Friday",
    "Why don't you re-plan the rest of the week?",
    "I want the rest of the week re-planned",
    "Jag kan inte på torsdag så planera om resten av veckan",
    "Jag hann inte till gymmet och vill att du planerar om resten av veckan",
    "Planera om resten av veckan utan golf",
    "Kan du inte planera om resten av veckan?",
    "Gör en ny plan för veckan",
    "En pääse torstaina joten suunnittele loppuviikko uusiksi",
    "En päässyt eilen ja haluan että suunnittelet loppuviikon uusiksi",
    "Suunnittele loppuviikko uusiksi ilman golfia",
    "Etkö voisi suunnitella loppuviikon uusiksi?",
  ];
  for (const text of ASKS) it(`asks: ${text}`, () => assert.equal(asksToReplan(text), true));

  const DOESNT = [
    "Move Thursday's gym to Saturday",
    "Reschedule Thursday's gym to later this week",
    "Redo Thursday's gym session",
    "Don't re-plan the rest of the week, just move the gym",
    "Move gym to Friday without replanning the week",
    "Keep the rest of the week as it is",
    "Gym on Friday, and leave the rest of the week alone",
    "Skip Friday this week",
    "Golf every day this week",
    "I'll do Monday's gym again on Friday",
    "Flytta gymmet till fredag",
    "Planera inte om resten av veckan, flytta bara gymmet",
    "Resten av veckan är bra som den är",
    "Flytta gymmet utan att planera om veckan",
    "Ingen omplanering av veckan, tack",
    "Siirrä sali perjantaille",
    "Älä suunnittele loppuviikkoa uusiksi, siirrä vain sali",
    "Pidä loppuviikko ennallaan",
    "Siirrä sali perjantaille ilman että suunnittelet viikkoa uudelleen",
    "Tee torstain sali uudelleen perjantaina",
    "Re-plan Thursday",
    "Make a new plan for Thursday",
    "Planera om torsdagen",
    "Re-plan golf for the rest of the week",
    "I don't think you need to re-plan the week",
    "No need to redo the week",
    "Viikon alusta asti olen ollut kipeä",
    "Same week again",
    // However the "no" is put, and whatever stands between it and the planning.
    "I don't think we should really re-plan the rest of the week",
    "I do not want us to re-plan the week",
    "I don't think it makes sense to re-plan the rest of the week",
    "I would prefer not to have the rest of the week planned again",
    "You don't have to go and re-plan the rest of the week for that",
    "It isn't necessary to re-plan the rest of the week",
    "We shouldn't re-plan the rest of the week",
    "I wouldn't re-plan the rest of the week",
    "Please avoid re-planning the rest of the week",
    "Stop re-planning the rest of the week",
    "Nobody asked you to re-plan the rest of the week",
    "Hardly worth re-planning the rest of the week",
    "The rest of the week should not be planned again",
    "The rest of the week doesn't need re-planning",
    "Re-planning the rest of the week isn't necessary",
    "Re-planning the rest of the week is not what I want",
    "Re-plan the rest of the week? No, just move the gym",
    "Why did you re-plan the rest of the week?",
    "You re-planned the rest of the week yesterday",
    "Jag tycker inte att vi ska planera om resten av veckan",
    "Jag vill inte att du planerar om resten av veckan",
    "Det är inte nödvändigt att planera om resten av veckan",
    "Resten av veckan behöver inte planeras om",
    "Omplanering av veckan behövs inte",
    "Låt bli att planera om resten av veckan",
    "Undvik att planera om resten av veckan",
    "Du planerade om resten av veckan igår",
    "En halua että suunnittelet loppuviikon uusiksi",
    "Ei meidän kannata suunnitella loppuviikkoa uusiksi",
    "Ei ole mitään syytä suunnitella loppuviikkoa uudelleen",
    "En usko että loppuviikko pitäisi suunnitella uusiksi",
    "Emme halua suunnitella loppuviikkoa uusiksi",
    "Loppuviikkoa ei pidä suunnitella uudelleen",
    "Loppuviikon suunnittelu uusiksi ei ole tarpeen",
    "Vältä suunnittelemasta loppuviikkoa uusiksi",
    "Suunnittelit loppuviikon jo uusiksi",
    "",
  ];
  for (const text of DOESNT) it(`doesn't: ${text || "(empty)"}`, () => assert.equal(asksToReplan(text), false));
});
