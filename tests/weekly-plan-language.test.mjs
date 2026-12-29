// The weekly plan in the user's language: everything sent is in Swedish or Finnish, what is kept is the same in every
// language, and whatever a message asks the user to say is understood. Whole weeks on a fake Todoist.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { YES_TO, readYes } from "../scripts/lib/approval-language.mjs";
import { saysItLasts } from "../scripts/lib/lasting-words.mjs";
import { saveMemory } from "../scripts/lib/memory.mjs";
import { owedApprovals } from "../scripts/lib/pending.mjs";
import { isPlainNo } from "../scripts/lib/refusal-language.mjs";
import golfTexts from "../scripts/lib/texts/golf.mjs";
import recipeTexts from "../scripts/lib/texts/recipes.mjs";
import planTexts from "../scripts/lib/texts/weekly-plan.mjs";
import { asksToCreate, namesMissing } from "../scripts/lib/weekly-plan-recovery.mjs";
import { createTodoistClient } from "../scripts/lib/todoist.mjs";
import { getTasksWithOwner } from "../scripts/lib/todoist-own.mjs";
import { inLanguage, retell } from "../scripts/lib/wording.mjs";
import { createWeek } from "./fixtures/applied-week.mjs";
import { englishIn } from "./fixtures/english-left.mjs";

const NAMES = { en: "English", sv: "svenska", fi: "suomi" };
/** What a user of each language says. */
const SAID = {
  en: { golf: "18 holes on Wednesday and Saturday. Saturday is a competition", again: "try again", missing: "create the missing ones", yes: "Approve", no: "No", lasting: "Gym three times a week from now on", ask: "Which day suits you best?" },
  sv: { golf: "18 hål på onsdag och lördag. Lördag är en tävling", again: "försök igen", missing: "skapa de som saknas", yes: "Godkänn", no: "Nej", lasting: "Gym tre gånger i veckan från och med nu", ask: "Vilken dag passar bäst?" },
  fi: { golf: "18 reikää keskiviikkona ja lauantaina. Lauantaina on kilpailu", again: "yritä uudelleen", missing: "luo puuttuvat", yes: "Hyväksyn", no: "Ei", lasting: "Sali kolme kertaa viikossa tästä lähtien", ask: "Mikä päivä sopii parhaiten?" },
};

let weeks;
beforeEach(() => {
  weeks = [];
});
afterEach(() => weeks.forEach((week) => week.cleanup()));

function weekIn(language) {
  const week = createWeek();
  weeks.push(week);
  saveMemory(join(week.stateDir, "memory.json"), { category: "tone", key: "message-language", value: NAMES[language], sensitivity: "low" }, { now: "2026-10-20T09:00:00.000Z" });
  return week;
}
const lines = (text) => text.split("\n");

describe("a plan in Swedish and Finnish", () => {
  it("is all in that language, from the headings to when its tasks are made", async () => {
    const shown = {};
    for (const language of ["sv", "fi"]) shown[language] = (await weekIn(language).ask({})).telegramText;
    const has = (language, expected) => expected.forEach((line) => assert.ok(lines(shown[language]).includes(line), `${line}\n\n${shown[language]}`));
    has("sv", [
      "Nästa veckas plan · 26 oktober–1 november · v1",
      "Golf · 6 golfdagar, 1 vilodag",
      "Långsiktig riktning: tävlingsprestation",
      "Speldagar: inte angivna än, så varje golfdag är träning och inte en runda (standardval)",
      "Tis — Puttning · 45 min · test under press",
      "Lör — Träning på banan · 9 hål",
      "Sön — Vila",
      "Gym 2 · Stretching 3 · Matlagning 2",
      "Mån — Handla · Gym (Helkropp A)",
      "• Kyckling med ris och grönsaker ×3 (lagas tis)",
      "Inköp (mån)",
      "2. Vad vill du fokusera på i din golfträning?",
      "Du behöver inte svara: jag skapar 14 uppgifter i Todoist lördag 24 oktober kl. 21.15.",
    ]);
    has("fi", [
      "Ensi viikon suunnitelma · 26.10.–1.11. · v1",
      "Golf · 6 golfpäivää, 1 lepopäivä",
      "Pelipäivät: ei vielä kerrottu, joten jokainen golfpäivä on harjoitus eikä kierros (oletus)",
      "Ti — Puttaus · 45 min · paineharjoitus",
      "La — Harjoittelu kentällä · 9 reikää",
      "Su — Lepo",
      "Kuntosali 2 · Venyttely 3 · Ruoanlaitto 2",
      "Ma — Ostokset · Kuntosali (Helkropp A)",
      "• Kyckling med ris och grönsaker ×3 (valmistus ti)",
      "Ostokset (ma)",
      "2. Mihin haluat keskittyä golfharjoittelussasi?",
      "Sinun ei tarvitse vastata: luon 14 tehtävää Todoistiin lauantaina 24.10. klo 21.15.",
    ]);
  });

  // Every message of a week in which everything happens that a message can be about.
  for (const language of ["sv", "fi"]) {
    it(`leaves no English in ${language === "sv" ? "Swedish" : "Finnish"}, whatever happens to it`, async () => {
      const said = SAID[language];
      const told = [];
      const tell = (result) => {
        const text = typeof result === "string" ? result : result.telegramText;
        assert.ok(text, JSON.stringify(result));
        assert.deepEqual(englishIn(text), [], text);
        told.push(text);
        return result;
      };

      // Shown, changed, put on hold, kept, made, and changed once more.
      const made = weekIn(language);
      tell(await made.ask({}));
      tell(await made.revise(1, { golf: { replyText: said.golf, addRounds: [{ day: "wednesday", holes: 18 }, { day: "saturday", holes: 18, competition: true }] } }));
      tell(await made.revise(2, { targets: { gym: 4 }, excludeIngredients: ["lax"] }));
      tell(await made.revise(3, { targets: { gym: 4 } }));
      tell(await made.revise(3, { ask: said.ask, skipDays: ["friday"] }));
      tell(await made.show());
      tell(await made.keep(3));
      tell(await made.accept("OK", 3));
      tell(await made.show());
      made.on("tue");
      const declined = tell(await made.reconcile({ moves: [{ activity: "stretch", from: "friday", to: "thursday" }] }));
      tell(await made.approve(declined, said.no));
      assert.ok(tell(await made.approve(declined, said.yes)).telegramText.includes(language === "sv" ? "(du sa nej till det)" : "(kieltäydyit siitä)"));
      const stale = tell(await made.reconcile({ skipDays: ["friday"] }));
      made.todoist.edit(made.task("mealPrep:fri").id, { content: "Egen titel" });
      tell(await made.approve(stale, said.yes));
      const approved = tell(await made.reconcile({ skipDays: ["friday"] }));
      for (const owed of owedApprovals({ stateDir: made.stateDir, now: new Date("2026-10-27T18:00:00.000Z"), language })) Object.values(owed).forEach(tell);
      assert.equal(tell(await made.approve(approved, said.yes)).status, "applied");
      tell(await made.approve(approved, said.yes));
      const cut = tell(await made.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "saturday" }] }));
      made.todoist.failing.add(made.task("gym:thu").id);
      assert.ok(tell(await made.approve(cut, said.yes)).telegramText.includes(language === "sv" ? ": Todoist svarade med ett fel: 500 Internal error" : ": Todoist palautti virheen: 500 Internal error"));

      // Something nobody thought of, every time the plan is due.
      const odd = weekIn(language);
      await odd.ask({});
      odd.todoist.getTasks = async () => [{ project_id: "inbox", get content() { throw new TypeError("task.content"); } }];
      const checks = [];
      for (let check = 0; check < 8; check += 1) checks.push((await odd.at(new Date(Date.parse("2026-10-24T19:15:30.000Z") + check * 15 * 60_000).toISOString()).applyDue()).text);
      assert.deepEqual(checks.slice(0, 7), Array(7).fill("NO_REPLY"));
      assert.match(tell(checks[7]), language === "sv" ? /^Orsak: Det gick fel vid 8 försök: /m : /^Syy: Se meni vikaan 8 yrityksellä: /m);

      // Not made, and made once the user says so.
      const failed = weekIn(language);
      tell(await failed.fail());
      failed.at("2026-10-25T10:00:00.000Z").down();
      tell(await failed.accept(said.again, 1));
      failed.up();
      assert.equal(tell(await failed.accept(said.again, 1)).status, "applied");

      // Made in part.
      const partly = weekIn(language);
      await partly.apply({ failing: /^Gym|Matinköp/ });
      tell(await partly.show());
      partly.at("2026-10-25T10:00:00.000Z");
      for (const owed of owedApprovals({ stateDir: partly.stateDir, now: new Date("2026-10-25T18:00:00.000Z"), language })) Object.values(owed).forEach(tell);
      assert.equal(tell(await partly.accept(said.missing, 1)).status, "applied");

      // On hold when its time comes, and cancelled.
      const held = weekIn(language);
      await held.ask({});
      await held.revise(1, { ask: said.ask, targets: { gym: 3 } });
      held.at("2026-10-24T19:15:30.000Z");
      tell((await held.applyDue()).text);
      tell(await held.cancel());

      // What should last, and what may.
      const usual = weekIn(language);
      await usual.ask({});
      tell(await usual.revise(1, { usual: { replyText: said.lasting, gym: 3 } }));
      await usual.accept("OK", 2);
      usual.on("tue");
      tell(await usual.reconcile({ usual: { replyText: said.lasting, gym: 3 } }));

      assert.ok(told.length > 30, String(told.length));
      const all = told.join("\n");
      const expected =
        language === "sv"
          ? ["Ändringar: Golf: + 18 hål ons · Golf: + tävling lör (18 hål)", "Bara för den här planen: gym 4. Det vanliga är fortfarande gym 2; säg ”från och med nu” om det ska ändras.", "Svara Godkänn om exakt de här ändringarna ska göras, eller Nej om uppgifterna ska vara som de är.", "Orsak: Todoist gick inte att nå efter 8 försök: ingen anslutning", "Orsak: Todoist svarade med ett fel: 500 Internal error", "Risk: ändrade uppgifter får ny titel, nya detaljer eller nytt datum, och de borttagna uppgifterna raderas."]
          : ["Muutokset: Golf: + 18 reikää ke · Golf: + kilpailu la (18 reikää)", "Vain tähän suunnitelmaan: kuntosali 4. Tavallinen määrä on edelleen kuntosali 2; sano ”tästä lähtien”, jos se muuttuu.", "Vastaa Hyväksyn, jos juuri nämä muutokset tehdään, tai Ei, jos tehtävät jäävät ennalleen.", "Syy: Todoistiin ei saatu yhteyttä 8 yrityksen jälkeen: ei yhteyttä", "Syy: Todoist palautti virheen: 500 Internal error", "Riski: muutetut tehtävät saavat uuden otsikon, uudet tiedot tai uuden päivän, ja poistettavat tehtävät häviävät Todoistista."];
      for (const line of expected) assert.ok(all.includes(line), line);
    });
  }

  it("says why Todoist couldn't be read, whatever the reason", async () => {
    const json = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
    const reasonOf = async (answers, options) => {
      try {
        await getTasksWithOwner(createTodoistClient({ token: "test-token", fetchImpl: async (url) => answers(new URL(url).pathname.split("/").at(-1)), ...options }));
      } catch (error) {
        return error.message;
      }
      return assert.fail("it could be read");
    };
    const page = (results, next = null) => json({ results, next_cursor: next });
    const reasons = [];
    for (const [answers, options] of [
      [() => json({}, 503)],
      [(what) => (what === "tasks" ? page([{ id: "1", project_id: "p" }], "more") : page([]))],
      [(what) => (what === "projects" ? page([{ id: "p", is_shared: false }], "more") : page([{ id: "1", project_id: "p" }]))],
      [(what) => (what === "projects" ? json({ results: null }) : page([{ id: "1", project_id: "p" }]))],
      [(what) => page(what === "tasks" ? [{ id: "1", project_id: "p" }] : [{ id: "other" }])],
      [(what) => (what === "user" ? json({}) : page([{ id: "1", project_id: "p", responsible_uid: "7" }]))],
      [() => page([]), { token: "" }],
      [() => page([]), { token: "two words" }],
    ]) reasons.push(await reasonOf(answers, options));
    assert.equal(new Set(reasons).size, reasons.length, reasons.join("\n"));
    for (const reason of [...reasons, "fetch failed", "Todoist did not return a task list.", "Todoist didn't answer within 15 seconds.", "Todoist returned an unreadable page of tasks, so the task list is incomplete."]) {
      for (const language of ["sv", "fi"]) {
        const told = inLanguage(language, () => retell(reason));
        assert.notEqual(told, reason, "no translation");
        assert.deepEqual(englishIn(told.replace(/: 503 .*/, "")), [], told);
      }
    }
  });

  it("is the same plan and the same tasks as in English", async () => {
    const kept = {};
    for (const language of ["en", "sv", "fi"]) {
      const week = weekIn(language);
      const said = SAID[language];
      await week.ask({});
      // The same words of the user's in each, since they are kept.
      await week.revise(1, { golf: { replyText: SAID.en.golf, addRounds: [{ day: "wednesday", holes: 18 }, { day: "saturday", holes: 18, competition: true }] }, targets: { gym: 3 }, excludeIngredients: ["lax"] });
      await week.revise(2, { ask: "Which day?", skipDays: ["friday"] });
      await week.keep(2);
      await week.accept("OK", 2);
      week.on("tue");
      const proposal = await week.reconcile({ moves: [{ activity: "gym", from: "thursday", to: "friday" }] });
      assert.equal((await week.approve(proposal, said.yes)).status, "applied");
      kept[language] = JSON.parse(JSON.stringify({ plan: week.plan(), tasks: week.todoist.tasks }).replaceAll(week.stateDir, ""));
    }
    // Which yes it was is the only difference.
    const withoutReply = (value) => JSON.parse(JSON.stringify(value).replaceAll(/"(?:Godkänn|Hyväksyn|Approve)"/g, '"yes"'));
    assert.deepEqual(withoutReply(kept.sv), withoutReply(kept.en));
    assert.deepEqual(withoutReply(kept.fi), withoutReply(kept.en));
  });

  it("keeps the words of the user and of the assistant as they were written", async () => {
    const theirs = { question: "Is Friday free?", notes: ["No travel this week", "Added a rest day after the race"], golf: { replyText: "Focus on no three-putts and bunkers", focus: ["No three-putts", "Bunkers"] } };
    for (const language of ["sv", "fi"]) {
      const week = weekIn(language);
      const { telegramText } = await week.ask(theirs);
      const [note, question] = language === "sv" ? ["Obs", "Fråga"] : ["Huom", "Kysymys"];
      for (const line of [`${note}: No travel this week`, `${note}: Added a rest day after the race`, `${question}: Is Friday free?`]) assert.ok(lines(telegramText).includes(line), `${line}\n${telegramText}`);
      assert.match(telegramText, /: 1\. No three-putts · 2\. Bunkers$/m);
      assert.match(telegramText, / — No three-putts · /);
      const asked = await week.revise(1, { ask: "No gym on Friday?", targets: { gym: 3 } });
      assert.ok(lines(asked.telegramText).includes("No gym on Friday?"), asked.telegramText);
    }
  });

  it("tells the Saturday job which language to write its question and notes in", async () => {
    for (const [language, name] of [["sv", "Swedish"], ["fi", "Finnish"], ["en", "English"]]) assert.equal((await weekIn(language).at("2026-10-24T07:00:00.000Z").status()).writeQuestionAndNotesIn, name);
  });
});

describe("what a message asks the user to say", () => {
  const guide = readFileSync("agents/personal/guides/weekly-plan.md", "utf8");
  const inGuide = (phrase) => guide.includes(`\`${phrase}\``);
  const change = (reply) => readYes(reply, YES_TO.change) !== null;
  // The English of each phrase, and what has to understand it.
  const UNDERSTOOD = {
    "from now on": (phrase) => ["Gym 3 ", "Stretching 5 "].every((start) => saysItLasts(`${start}${phrase}`)),
    "only this time": (phrase) => !saysItLasts(`Gym 3 ${phrase}`) && !saysItLasts(`Gym 3 from now on? No, ${phrase}`),
    "create the missing ones": namesMissing,
    "try again": asksToCreate,
    "Keep the plan": inGuide,
    "Skip this week": inGuide,
  };
  // Said about a dish or a number, which the assistant maps to a change: it has to name the dish or the number.
  const ABOUT = /\{\d+\}/;
  const quoted = (text) => [...text.matchAll(/[“”"]([^“”"]+)[”"]/g)].map(([, phrase]) => phrase);
  const texts = Object.entries({ ...planTexts, ...golfTexts, ...recipeTexts });

  it("is understood in each language", () => {
    const seen = new Set();
    for (const [english, [sv, fi]] of texts) {
      // "Keep the plan" and "Skip this week" have no quotation marks in English.
      const plain = ["Keep the plan", "Skip this week"].filter((phrase) => english.includes(phrase));
      const asked = [...plain, ...quoted(english).filter((phrase) => !/^\{\d+\}$/.test(phrase) && phrase !== "To taste" && phrase !== "to taste")];
      for (const [index, text] of [sv, fi].entries()) {
        const own = quoted(text).filter((phrase) => !/^\{\d+\}$/.test(phrase) && !/^(?:efter smak|maun mukaan)$/i.test(phrase));
        assert.equal(own.length, asked.length, `${english}\n${text}`);
        if (asked.some((phrase) => ABOUT.test(phrase))) {
          assert.deepEqual(own.map((phrase) => ABOUT.exec(phrase)?.[0]), asked.map((phrase) => ABOUT.exec(phrase)?.[0]), text);
          continue;
        }
        // In the order of the English, wherever that has both.
        const order = asked.toSorted((left, right) => english.indexOf(left) - english.indexOf(right));
        for (const [at, phrase] of own.entries()) {
          const understands = UNDERSTOOD[order[at]];
          assert.ok(understands, `nothing here reads “${order[at]}”: ${english}`);
          assert.ok(understands(phrase), `${["Swedish", "Finnish"][index]} “${phrase}” isn't understood as “${order[at]}”`);
          seen.add(order[at]);
        }
      }
      for (const phrase of asked) if (UNDERSTOOD[phrase]) assert.ok(UNDERSTOOD[phrase](phrase), phrase);
    }
    assert.deepEqual([...seen].sort(), Object.keys(UNDERSTOOD).sort());
  });

  it("is a plain yes or no where it asks for an approval", () => {
    const approvals = texts.filter(([english]) => /^Reply Approve /.test(english));
    assert.equal(approvals.length, 3);
    for (const [english, [sv, fi]] of approvals) {
      for (const [text, pattern] of [[english, /^Reply (\p{L}+) .*, or (\p{L}+) /u], [sv, /^Svara (\p{L}+) .*, eller (\p{L}+) /u], [fi, /^Vastaa (\p{L}+), .*, tai (\p{L}+), /u]]) {
        const [, yes, no] = pattern.exec(text);
        assert.ok(change(yes), `${yes} in ${text}`);
        assert.ok(isPlainNo(no) && !change(no), `${no} in ${text}`);
      }
    }
    // It asks for an OK in each of them, too.
    for (const [english, translations] of texts.filter(([key]) => /\bOK\b/.test(key))) for (const text of translations) assert.match(text, /\bOK\b/, english);
  });
});
