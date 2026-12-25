// The texts Hilla sends without a model, in English, Swedish and Finnish (wording.mjs, texts/).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dayText, daysText, deadlineText, momentText, onClock, timeText } from "../scripts/lib/date-words.mjs";
import { TEXTS } from "../scripts/lib/texts/index.mjs";
import { LANGUAGES, capital, currentLanguage, inLanguage, retell, t } from "../scripts/lib/wording.mjs";
import { taggedTexts } from "./fixtures/tagged-texts.mjs";

const sourcesIn = (dir) => readdirSync(dir).filter((name) => name.endsWith(".mjs") && name !== "wording.mjs").map((name) => `${dir}/${name}`);
const TAGGED = new Map([...sourcesIn("scripts"), ...sourcesIn("scripts/lib")].flatMap((file) => taggedTexts(readFileSync(file, "utf8")).map((key) => [key, file])));
const filledIn = (text) => (text.match(/\{\d+\}/g) ?? []).toSorted();

describe("every text the code has for the user", () => {
  it("is there in Swedish and in Finnish, and no translation is left without its text", () => {
    assert.ok(TAGGED.size > 200, `found ${TAGGED.size}`);
    assert.deepEqual([...TAGGED.keys()].filter((key) => !Object.hasOwn(TEXTS, key)), [], "without a translation");
    assert.deepEqual(Object.keys(TEXTS).filter((key) => !TAGGED.has(key)), [], "no longer used");
  });

  it("says the same things in each: what is filled in, its lines and how it ends", () => {
    for (const [key, texts] of Object.entries(TEXTS)) {
      assert.equal(texts.length, 2, key);
      for (const text of texts) {
        assert.deepEqual(filledIn(text), filledIn(key), `${key} → ${text}`);
        assert.equal(text.split("\n").length, key.split("\n").length, `${key} → ${text}`);
        assert.equal(/[.?!:]$/.exec(text)?.[0], /[.?!:]$/.exec(key)?.[0], `${key} → ${text}`);
        assert.equal(text, text.normalize("NFC").trim(), key);
        assert.doesNotMatch(text, /[“"]/, `the quotation marks of Swedish and Finnish are ”…”: ${text}`);
      }
    }
  });

  it("finds the texts in the code, also one within another", () => {
    assert.deepEqual(taggedTexts("say(t`It ends ${day(`${a}-${b}`, { c: \"}\" })}, ${soon ? t`today` : 'then}'}.`); // don`t`"), ["It ends {0}, {1}.", "today"]);
    assert.deepEqual(taggedTexts("t`a \\`b\\` ${c}\\n\\u202f–`"), ["a `b` {0}\n\u202f–"]);
    assert.deepEqual(taggedTexts("`don't` + format`x` + other.t`y`"), []);
  });
});

describe("a text for the user", () => {
  const said = (language) => inLanguage(language, () => t`Your discount ends ${dayText("2027-03-01")}, ${t`in ${30} days`}.`);

  it("is in the language of now, in English when that is another", () => {
    assert.equal(said("en"), "Your discount ends 1 Mar 2027, in 30 days.");
    assert.equal(said("sv"), "Din rabatt upphör 1 mars 2027, om 30 dagar.");
    assert.equal(said("fi"), "Alennuksesi päättyy 1.3.2027, 30 päivän päästä.");
    for (const other of ["de", undefined, null, "constructor"]) assert.equal(said(other), said("en"), String(other));
    assert.equal(currentLanguage(), "en");
    assert.deepEqual(Object.keys(LANGUAGES), ["en", "sv", "fi"]);
  });

  it("keeps its language to itself, also while others are written", async () => {
    const later = (language, ms) =>
      inLanguage(language, async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return t`tomorrow`;
      });
    assert.deepEqual(await Promise.all([later("sv", 6), later("fi", 2), later("en", 4)]), ["imorgon", "huomenna", "tomorrow"]);
    assert.equal(inLanguage("sv", () => `${t`today`} ${inLanguage("fi", () => t`today`)} ${t`today`}`), "idag tänään idag");
  });

  it("stays English when it has no translation, rather than say nothing", () => {
    assert.equal(inLanguage("sv", () => t`Nobody has translated ${"this"}.`), "Nobody has translated this.");
  });

  it("ends in one period when what is filled in ends in one", () => {
    assert.equal(inLanguage("fi", () => t`Decide before ${dayText("2027-03-01", { withYear: false })}.`), "Päätä ennen 1.3.");
    assert.equal(inLanguage("sv", () => t`Limits: ${"priset gäller t.o.m. mars m.m."}.`), "Begränsningar: priset gäller t.o.m. mars m.m.");
    assert.equal(t`Limits: ${"wait..."}.`, "Limits: wait...");
  });

  it("begins with a capital, whatever comes first", () => {
    assert.equal(capital("veckogenomgången blev inte av"), "Veckogenomgången blev inte av");
    assert.equal(capital("ålder"), "Ålder");
    assert.equal(capital(""), "");
  });
});

describe("a day and a time", () => {
  const each = (say) => Object.keys(LANGUAGES).map((language) => inLanguage(language, say));

  it("are written as people write them", () => {
    assert.deepEqual(each(() => dayText("2027-03-01")), ["1 Mar 2027", "1 mars 2027", "1.3.2027"]);
    assert.deepEqual(each(() => dayText("2026-12-09", { withYear: false })), ["9 Dec", "9 december", "9.12."]);
    assert.deepEqual(each(() => daysText("2026-12-28", "2027-01-03")), ["28 Dec–3 Jan", "28 december–3 januari", "28.12.–3.1."]);
    assert.deepEqual(each(() => momentText("2026-12-26T08:05:00Z", { timezone: "Europe/Stockholm" })), ["09:05 on Saturday 26 Dec", "lördag 26 december kl. 09.05", "lauantaina 26.12. klo 09.05"]);
  });

  it("are in English when the language is none of ours", () => {
    const say = () => [momentText("2026-12-26T08:05:00Z", { timezone: "Europe/Stockholm" }), deadlineText({ day: "2026-12-31", time: "12:00" })];
    for (const other of ["de", undefined, "constructor"]) assert.deepEqual(inLanguage(other, say), say(), String(other));
  });

  it("are written short in a deadline", () => {
    assert.deepEqual(each(() => deadlineText({ day: "2026-12-31", time: "09:30" })), ["Thu 31 Dec 2026, 09:30", "tors 31 december 2026 kl. 09.30", "to 31.12.2026 klo 09.30"]);
    assert.deepEqual(each(() => deadlineText({ day: "2027-01-03", time: null })), ["Sun 3 Jan 2027", "sön 3 januari 2027", "su 3.1.2027"]);
  });

  it("are written short in a note of when something came", () => {
    const at = "2026-12-14T10:07:00Z";
    assert.deepEqual(each(() => timeText(at, { timezone: "Europe/Stockholm" })), ["14 Dec, 11:07", "14 december kl. 11.07", "14.12. klo 11.07"]);
    assert.deepEqual(each(() => timeText(at, { timezone: "Europe/Stockholm", withWeekday: true })), ["Mon 14 Dec, 11:07", "mån 14 december kl. 11.07", "ma 14.12. klo 11.07"]);
    assert.deepEqual(each(() => deadlineText({ day: "2026-12-31", time: null }, { withYear: false })), ["Thu 31 Dec", "tors 31 december", "to 31.12."]);
  });

  it("are the user's own day and hour", () => {
    assert.deepEqual(each(() => momentText("2026-06-30T22:30:00Z", { timezone: "Europe/Stockholm" })), ["00:30 on Wednesday 1 Jul", "onsdag 1 juli kl. 00.30", "keskiviikkona 1.7. klo 00.30"]);
    assert.deepEqual(each(() => timeText("2026-06-30T22:30:00Z", { timezone: "Europe/Stockholm" })), ["1 Jul, 00:30", "1 juli kl. 00.30", "1.7. klo 00.30"]);
    assert.deepEqual(onClock("2026-12-31T23:05:00Z", { timezone: "Europe/Stockholm" }), { day: "2027-01-01", time: "00:05" });
  });
});

describe("a text that was stored in English", () => {
  it("is told in the language of now, with the texts in it", () => {
    const reason = t`the price after the discount ends isn't known`;
    assert.equal(inLanguage("sv", () => retell(reason)), "priset efter rabatten är inte känt");
    assert.equal(inLanguage("fi", () => retell("deductible not confirmed")), "ei vahvistettu: omavastuu");
    assert.equal(inLanguage("sv", () => retell("30 days' notice, not checked against the terms")), "30 dagars uppsägningstid, inte kontrollerad mot villkoren");
    assert.equal(inLanguage("en", () => retell(reason)), reason);
  });

  it("is the most exact of the texts that could have made it", () => {
    assert.equal(inLanguage("sv", () => retell("cover or service not confirmed")), "skydd eller innehåll inte bekräftat");
  });

  it("stays as it is when no text of ours made it", () => {
    for (const text of ["Gäller bara i Uppsala", "roadside help", "", "The Farmhouse, 2 nights"]) assert.equal(inLanguage("sv", () => retell(text)), text);
    assert.equal(inLanguage("sv", () => retell(null)), null);
    assert.equal(inLanguage("sv", () => retell(undefined)), undefined);
  });
});
