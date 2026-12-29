// The language Hilla writes to the user in where no model does the writing: the one they asked for, or the one of the chat.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nameOf } from "../scripts/lib/memory-names.mjs";
import { savedMessageLanguage } from "../scripts/lib/memory.mjs";
import { languageOf, readUserLanguage, userLanguage } from "../scripts/lib/user-language.mjs";
import { chatDatabase, chatRecord } from "./fixtures/chat-record.mjs";

describe("the language of a message", () => {
  const said = {
    en: [
      "Move the gym to Thursday", "Add milk", "Keep it", "Create it", "18 holes Wednesday", "What's waiting on me?", "No salmon this week", "skip friday", "remind me to call dad tomorrow at 9", "Looks good",
      "Any new mail from the bank?", "Change Tuesday's workout to legs", "Buy a gift for Anna", "don’t", "Thanks!", "Is the gym open on Sunday?", "Book club on Thursday 19:00", "find me a flight to Malaga in March for two",
    ],
    sv: [
      "Flytta gymmet till torsdag", "Lägg till mjölk", "Behåll det", "Skapa den", "18 hål på onsdag", "Vad väntar på mig?", "Ingen lax den här veckan", "hoppa över fredag", "påminn mig att ringa pappa imorgon kl 9", "Ser bra ut",
      "Något nytt mejl från banken?", "Ändra tisdagens pass till ben", "Köp en present till Anna", "Är gymmet öppet på söndag?", "Tack!", "byt middag på tisdag till pasta", "avbryt planen", "hitta en flygresa till Malaga i mars för två",
    ],
    fi: [
      "Siirrä sali torstaille", "Lisää maito", "Pidä se", "Luo se", "18 reikää keskiviikkona", "Mikä odottaa minua?", "Ei lohta tällä viikolla", "jätä perjantai väliin", "muistuta mua soittamaan isälle huomenna klo 9", "Näyttää hyvältä",
      "Onko uutta postia pankilta?", "Vaihda tiistain treeni jaloille", "Osta lahja Annalle", "Onko sali auki sunnuntaina?", "Kiitos!", "vaihda tiistain ruoka pastaan", "peru suunnitelma", "etsi lento Malagaan maaliskuussa kahdelle",
    ],
  };
  for (const [language, texts] of Object.entries(said)) {
    it(`is ${{ en: "English", sv: "Swedish", fi: "Finnish" }[language]}, also in a few words`, () => {
      for (const text of texts) assert.equal(languageOf(text), language, text);
    });
  }

  it("isn't known from a word that could be in more than one, or a name", () => {
    for (const text of ["ok", "OK!", "ja", "Ja, ja!", "no", "on", "yes", "Volvo", "Malaga", "Åland", "Skåne", "Aalto", "/new", "/stop", "18", "2", "👍", "", " ", undefined]) assert.equal(languageOf(text), null, String(text));
  });

  it("is that of the user's own words, not of what they quote, link to, paste or run", () => {
    assert.equal(languageOf('Översätt till engelska: "Good morning to all of you"'), "sv");
    assert.equal(languageOf("Käännä englanniksi: ”Good morning to all of you”"), "fi");
    assert.equal(languageOf("Kan du kolla https://www.example.com/what-is-this-and-how-to-use-it åt mig?"), "sv");
    assert.equal(languageOf("/travel_deals mitä maksaa lento Roomaan huomenna"), "fi");
    assert.equal(languageOf("Vad svarar jag på det här?\n\nDear customer, your order is on its way and will be with you on Tuesday. Thank you for shopping with us."), "sv");
    assert.equal(languageOf("[media attached: what is this and where is it from.pdf]\nVad står det här?"), "sv");
    // Nothing before it says anything, so the longer text does.
    assert.equal(languageOf("Volvo\n\nVad händer med den nu?"), "sv");
  });
});

describe("the user's language", () => {
  let stateDir;
  let memoryPath;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "hilla-language-"));
    memoryPath = join(stateDir, "memory/preferences.json");
  });
  afterEach(() => rmSync(stateDir, { recursive: true, force: true }));

  const read = () => readUserLanguage({ stateDir, memoryPath });
  const remember = (entries) => {
    mkdirSync(join(stateDir, "memory"), { recursive: true });
    const saved = entries.map((entry, index) => ({ id: `m-${index}`, sensitivity: "low", source: "telegram", createdAt: "2026-12-01T08:00:00.000Z", updatedAt: "2026-12-01T08:00:00.000Z", ...entry }));
    writeFileSync(memoryPath, JSON.stringify({ version: 1, entries: saved }));
  };

  it("is the one they wrote in last, whatever Hilla answered", () => {
    chatRecord(stateDir, [["What's on tomorrow?", { hilla: "Nothing is planned." }, "Vad händer på lördag då?", { hilla: "Nothing is planned on Saturday either, and the weather will be good." }]]);
    assert.deepEqual(read(), { language: "sv", from: "chat" });
    assert.equal(userLanguage({ stateDir, memoryPath }), "sv");
  });

  it("is what an earlier message says when the last one doesn't", () => {
    chatRecord(stateDir, [["Mitä huomenna on?", "ok", "👍", "[OpenClaw heartbeat poll]", "[cron:1 Morning] What needs the user's attention today?"]]);
    assert.equal(read().language, "fi");
  });

  it("goes on when the chat starts afresh", () => {
    chatRecord(stateDir, [["What's on tomorrow?"], ["Vad händer på lördag?"], ["ok"], ["[OpenClaw heartbeat poll]"]]);
    assert.equal(read().language, "sv");
  });

  it("isn't what was said in another conversation than the chat", () => {
    chatRecord(stateDir, [["Vad händer på lördag?"]], { key: "agent:personal:check-1" });
    assert.deepEqual(read(), { language: "en", from: "default" });
    chatRecord(stateDir, [["Vad händer på lördag?"]]);
    const line = (text) => JSON.stringify({ type: "message", message: { role: "user", content: text } });
    writeFileSync(join(stateDir, "agents/personal/sessions/99999999-0000-4000-8000-000000000000.jsonl"), line("Mitä lauantaina tapahtuu?"));
    assert.equal(read().language, "sv");
  });

  it("isn't that of what others put into the chat: a scheduled prompt, or a program's answer", () => {
    const answer = JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "I will send it to the user now." }, { type: "toolCall", arguments: { to: "user" } }] } });
    chatRecord(stateDir, [["Vad händer på lördag?", { raw: answer }, "[cron:1 Morning]\nWhat needs the user's attention today?\nTell them in a few words."]]);
    assert.equal(read().language, "sv");
  });

  it("reads a message in parts, and passes over a line that is being written", () => {
    const parts = JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "Mikä tämä on?" }, { type: "image" }] } });
    chatRecord(stateDir, [["What is it?", { raw: parts }, { raw: '{"type":"message","message":{"role":"user","content":"What was th' }]]);
    assert.equal(read().language, "fi");
  });

  it("is found in OpenClaw's database too, where its files are gone", () => {
    const at = Date.UTC(2026, 11, 29, 12);
    chatDatabase(stateDir, [
      { at, text: "What's on tomorrow?" },
      { at: at + 1000, text: "Vad händer på lördag?", packed: true },
      { at: at + 2000, text: "ok" },
      { at: at + 3000, text: "I will send it to the user now.", role: "assistant" },
      { at: at + 4000, text: "[cron:1 Morning] What needs the user's attention today?" },
      { at: at + 5000, text: "What needs the user's attention today?", mark: {} },
    ]);
    assert.deepEqual(read(), { language: "sv", from: "chat" });
    rmSync(join(stateDir, "agents"), { recursive: true });
    chatDatabase(stateDir, []);
    assert.deepEqual(read(), { language: "en", from: "default" });
  });

  it("is first of all the one they asked for, while that holds", () => {
    chatRecord(stateDir, [["Vad händer på lördag?"]]);
    remember([{ category: "tone", key: "message-language", value: "Finnish, please" }]);
    assert.deepEqual(read(), { language: "fi", from: "memory" });
    remember([{ category: "tone", key: "message-language", value: "skriv på finska, en kort ton" }]);
    assert.deepEqual(read(), { language: "fi", from: "memory" });
    remember([{ category: "tone", key: "message-language", value: "English", until: "2026-12-02" }]);
    assert.deepEqual(read(), { language: "sv", from: "chat" });
    remember([{ category: "food", key: "recipe-language", value: "Finnish" }]);
    assert.deepEqual(read(), { language: "sv", from: "chat" });
  });

  it("is that of the chat when they asked for one that only the assistant writes, for two, or for anything but one", () => {
    chatRecord(stateDir, [["Vad händer på lördag?"]]);
    for (const value of ["German", "Finnish or English", "not Finnish", "short and friendly"]) {
      remember([{ category: "tone", key: "message-language", value }]);
      assert.equal(savedMessageLanguage(memoryPath), null, value);
      assert.deepEqual(read(), { language: "sv", from: "chat" }, value);
    }
  });

  it("is English when nothing can be read, and says what the trouble was", () => {
    const { problem, ...rest } = read();
    assert.deepEqual(rest, { language: "en", from: "default" });
    assert.match(problem, /sessions\.json/);
    chatRecord(stateDir, [["Vad händer på lördag?"]]);
    mkdirSync(join(stateDir, "memory"));
    writeFileSync(memoryPath, "{");
    const broken = read();
    assert.deepEqual([broken.language, broken.from], ["sv", "chat"]);
    assert.ok(broken.problem);
  });
});

describe("the memory that says which language", () => {
  it("has one name, whatever it is called", () => {
    const called = [
      "tone language", "tone preferred language", "tone språk", "tone kieli", "tone message_language", "general message-language", "tone reply language", "tone language of replies", "general language for messages", "tone chat-language",
      "tone svarsspråk", "tone meddelandespråk", "general språk i svaren", "tone språk i chatten", "tone vastauskieli", "tone viestien kieli", "general keskustelukieli",
    ];
    for (const name of called) {
      const [category, ...key] = name.split(" ");
      assert.deepEqual(nameOf({ category, key: key.join(" ") }), { category: "tone", key: "message-language" }, name);
    }
    for (const [name, is] of [["tone language of recipes", "food/recipe-language"], ["general language", "general/language"], ["work programming language", "work/programming-language"], ["tone message length", "tone/message-length"], ["general learning finnish language", "general/learning-finnish-language"]]) {
      const [category, ...key] = name.split(" ");
      assert.equal(Object.values(nameOf({ category, key: key.join(" ") })).join("/"), is, name);
    }
  });
});
