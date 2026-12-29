/**
 * The language to write to the user in, where no model does the writing: the one they have asked for
 * (tone/message-language in memory), or else the one of their latest message in the chat.
 *
 * A reply that could be in more than one, such as "ok" or a name, leaves the word to the message before it. Whatever
 * can't be read never keeps a message from going out: it goes out in English.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { conversationsOf, written } from "./chat-record.mjs";
import { savedMessageLanguage } from "./memory.mjs";
import { LANGUAGES } from "./wording.mjs";

const CHAT = "agent:personal:main";
// A session starts afresh now and then. One of the last few has a message to go by.
const SESSIONS_READ = 5;
/** The words a message needs in a language, and how many more than in the next one. A letter only one of them has is half a word. */
const ENOUGH = 1;
const LEAD = 0.5;

// Words that hardly a message is without, and those that planning is about.
const WORDS = Object.fromEntries(
  Object.entries({
    en: `a about add after again all also am an and any are as at be because before but buy by call can cancel change check could create day
      days delete did do does don't every find first for from get give go good have hello hey how i i'd i'll i'm if in instead is it it's just
      keep last like make me more move much my need next no not now of on only or our out please put remove remind see she should show skip so
      some stop tell than thanks thank that the their them then there these they thing this those to today tomorrow too up us want was way we
      week weekend were what what's when where which who why will with without work would yesterday you your
      monday tuesday wednesday thursday friday saturday sunday january february march may june july october december`,
    sv: `aldrig alla allt alltid andra att av avbryt bara behöver berätta bli blir boka bort bra både byt byta där de den denna det detta dig din
      dina ditt du efter eller en ett finns flytta få får för första från gör göra ha hade han handla har hej hela henne här hitta hos hur i idag
      igen imorgon in inga ingen inget innan inte ja jag kan kanske kl klockan kolla kommer kunde kväll köp lägg lägga lite mellan men mer mig
      min mina mitt mot mycket måste ner ni nu nya nytt när någon något några nästa och också om oss på påminn ring sen ser sig sin ska skapa
      skulle sluta som spela spelar så ta tack till under upp ut utan vad var vara varför vecka veckan vem vi vid vilka vilken vilket vill visa
      är ändra över varje
      måndag tisdag onsdag torsdag fredag lördag söndag januari februari mars maj juni juli augusti oktober`,
    fi: `aamulla ei eikä eilen emme en ennen ensi eli että etsi hei he huomenna hyvä hyvältä hyvää illalla ilman itse ja jo joka jokainen joku
      joo jos joten jälkeen jätä kaikki kanssa kello kerro keskiviikkona kiitos klo koko koska kuin kuinka kun kyllä käännä lisää lopeta luo me
      meidän mikä miksi milloin minkä minulla minulle minun minut minä missä miten mitkä mitä moi moni montako muista muistuta muu mulla mulle
      mun mutta muuta myös mä nyt näytä näyttää ne niin no nuo nämä ole olen oli olla olet on onko osta ota pelaan peru pidä pitää poista puuttuu
      saa se sekä sen seuraava seuraavan siihen siirrä siitä sinun sinä sitten sitä soita sulla sun sä tai tarkista tarvitsen tee teen tehdä tule
      tulee tuo tällä tämä tämän tänään tässä tää uusi vaan vaihda vaikka vain vai varaa vielä viikko viikolla viikon viikonloppu voi voinko
      voisitko voit voitko välillä ylihuomenna
      maanantaina tiistaina torstaina perjantaina lauantaina sunnuntaina maanantai tiistai keskiviikko torstai perjantai lauantai sunnuntai`,
  }).map(([language, words]) => [language, new Set(words.split(/\s+/))]),
);
const LETTERS = { sv: /å/, fi: /aa|ii|uu|yy|ää|öö|yö|[tn]k[oö]$/ };

/** The language a text is in, "en", "sv" or "fi", or null when it doesn't say. */
export function languageOf(text) {
  const own = String(text ?? "")
    .normalize("NFC")
    // What someone else has written or a command, not the user's own words.
    .replace(/https?:\/\/\S+|```[^]*?(?:```|$)|^\s*(?:>|\[).*$|(?<!\S)\/\w+|“[^”]*”|”[^”]*”|"[^"]*"|«[^»]*»/gmu, " ")
    .toLowerCase()
    .replaceAll("’", "'");
  // A question about a longer text comes before it.
  const [opening = ""] = own.split(/\n\s*\n/).filter((part) => part.trim());
  return clearest(opening) ?? clearest(own);
}

function clearest(text) {
  const words = text.match(/\p{L}+(?:'\p{L}+)*/gu) ?? [];
  const score = Object.fromEntries(Object.keys(LANGUAGES).map((language) => [language, 0]));
  for (const word of words) {
    const known = Object.keys(LANGUAGES).filter((language) => WORDS[language].has(word) || WORDS[language].has(word.replace(/'s$/, "")));
    for (const language of known) score[language] += 1;
    if (known.length > 0) continue;
    for (const [language, letters] of Object.entries(LETTERS)) if (letters.test(word)) score[language] += 0.5;
  }
  const [[first, most], [, next]] = Object.entries(score).toSorted(([, left], [, right]) => right - left);
  return most >= ENOUGH && most - next >= LEAD ? first : null;
}

/** What the user has written in the chat, the newest first. What OpenClaw writes there itself is in brackets. */
function* ownMessages(stateDir) {
  const database = conversationsOf(stateDir, "personal");
  if (database) {
    for (const { text } of written(database)) if (!/^\s*\[/.test(text)) yield text;
    return;
  }
  const dir = join(stateDir, "agents/personal/sessions");
  const chat = JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8"))[CHAT];
  if (!chat) return;
  const ids = new Set([chat.sessionId, ...(chat.usageFamilySessionIds ?? [])]);
  // One that was started afresh is kept as "<id>.jsonl.reset.<time>".
  const records = readdirSync(dir)
    .filter((name) => /^[^.]+\.jsonl(?:\.reset\.|$)/.test(name) && ids.has(name.split(".")[0]))
    .map((name) => ({ file: join(dir, name), at: statSync(join(dir, name)).mtimeMs }))
    .toSorted((left, right) => right.at - left.at);
  for (const { file } of records.slice(0, SESSIONS_READ)) {
    for (const line of readFileSync(file, "utf8").split("\n").toReversed()) {
      if (!line.includes('"user"')) continue;
      const text = messageIn(line);
      if (text && !/^\s*\[/.test(text)) yield text;
    }
  }
}

function messageIn(line) {
  try {
    const { message } = JSON.parse(line);
    if (message?.role !== "user") return null;
    return typeof message.content === "string" ? message.content : message.content.map(({ text }) => text ?? "").join("\n");
  } catch {
    // The last line of a file that is being written, or an entry of another kind.
    return null;
  }
}

/**
 * @param stateDir OpenClaw's, with the record of the chat
 * @returns `{ language, from }`: "en", "sv" or "fi", and whether that is what the user has asked for ("memory"), the language of
 *   the chat ("chat") or neither ("default"), with `problem` when what they have said couldn't be read
 */
export function readUserLanguage({ stateDir, memoryPath }) {
  let problem;
  try {
    const language = savedMessageLanguage(memoryPath);
    if (language) return { language, from: "memory" };
  } catch (error) {
    problem = error.message;
  }
  try {
    for (const text of ownMessages(stateDir)) {
      const language = languageOf(text);
      if (language) return { language, from: "chat", ...(problem ? { problem } : {}) };
    }
  } catch (error) {
    problem ??= error.message;
  }
  return { language: "en", from: "default", ...(problem ? { problem } : {}) };
}

/** The language to write to the user in: "en", "sv" or "fi". */
export const userLanguage = (sources) => readUserLanguage(sources).language;
