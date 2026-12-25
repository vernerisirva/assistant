// The stock watch in the user's language: what it sends by itself, in Swedish and Finnish, with the same facts at the same time as in English.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changePreferences, createPreferencesStore, renderAlsoSection, renderFallbackAlert } from "../scripts/lib/stock-alerts.mjs";
import { checkAnalysisText, compareMetric, metricLine } from "../scripts/lib/stock-analysis.mjs";
import { reportLabel } from "../scripts/lib/stock-events.mjs";
import { problemText } from "../scripts/lib/stock-http.mjs";
import { TYPE_TEXT, createStockSources } from "../scripts/lib/stock-sources.mjs";
import { LANGUAGES, inLanguage } from "../scripts/lib/wording.mjs";
import { chatRecord } from "./fixtures/chat-record.mjs";
import { englishIn } from "./fixtures/english-left.mjs";
import { EXAMPLE, OTHER, SITES, inStockWorld } from "./fixtures/stock-world.mjs";

const SAID = { en: "What happens on Saturday with my plan?", sv: "Vad händer på lördag med min plan?", fi: "Mitä lauantaina tapahtuu suunnitelmalleni?" };
const OTHERS = ["sv", "fi"];
const FEW = { every: 4 };

/** What a user of each language is sent in the same weeks. */
async function inEach(weeks, options = {}) {
  const chats = {};
  for (const [language, said] of Object.entries(SAID)) {
    await inStockWorld(options, async (world) => {
      chatRecord(world.stateDir, [[said]]);
      await weeks(world, language);
      chats[language] = world.chat;
    });
  }
  return chats;
}

/** A text without what its source wrote: headlines and links stay as they are. */
const own = (text) => text.replace(/“[^”]*”|”[^”]*”/g, "").replace(/https?:\/\/\S+/g, "");

/** The same messages at the same times, and nothing in English left in the others. */
function assertTranslated(chats) {
  for (const language of OTHERS) {
    assert.deepEqual(chats[language].map(({ at }) => at), chats.en.map(({ at }) => at), language);
    chats[language].forEach(({ text }, index) => {
      assert.deepEqual(englishIn(own(text)), [], text);
      const english = chats.en[index].text.split("\n").filter((line) => /\p{L}{3}/u.test(own(line).replace(/Example|Other|EXAM|OTHR|MFN|Cision/g, "")));
      const same = text.split("\n").filter((line) => english.includes(line));
      assert.deepEqual(same, [], text);
      assert.equal(text.split("\n").length, chats.en[index].text.split("\n").length, text);
      assert.deepEqual(text.match(/https?:\/\/\S+/g), chats.en[index].text.match(/https?:\/\/\S+/g));
    });
  }
}

const OFFICIAL = [":regulatory"];

describe("the stock watch in Swedish and Finnish", { timeout: 90_000 }, () => {
  it("alerts to the same things at the same times", async () => {
    const chats = await inEach(async (world) => {
      world.follow(EXAMPLE, { ownership: "owns" });
      world.follow(OTHER, { thesis: { statement: "Margins will improve as revenue scales." } });
      world.releases.mfn.push(
        { id: "warn", title: "Example AB issues a profit warning", at: "2026-12-15T07:30:00Z" },
        { id: "rights", title: "Example AB resolves on a rights issue of approximately SEK 500 million", at: "2026-12-16T09:30:00Z" },
        { id: "date1", title: "Example AB: The year-end report 2026 will be published on 12 February 2027", at: "2026-12-17T10:30:00Z" },
        { id: "date2", title: "Example AB changes the date of its year-end report 2026 to 19 February 2027", at: "2026-12-18T10:30:00Z" },
      );
      world.notices.main.push(
        { id: "halt", company: "Example AB", title: "Example AB: Trading halt", at: "2026-12-16T12:10:00Z" },
        { id: "resume", company: "Example AB", title: "Example AB: Trading resumes", at: "2026-12-16T17:10:00Z" },
      );
      world.releases.cision.push({ id: "q3", title: "Other AB interim report January-September 2026", at: "2026-12-15T06:30:00Z" });
      await world.runsUntil("2026-12-18T16:30:00Z", FEW);
    });
    assert.equal(chats.en.length, 6);
    assertTranslated(chats);
    assert.equal(
      chats.sv[0].text,
      `**Example AB (EXAM B) — vinstvarning (brådskande)**
Officiellt meddelande, 15 december kl. 08.30, via MFN.
Rubrik: ”Example AB issues a profit warning”
Jag har inte analyserat det (analysen blev inte klar), så det här är bara rubriken; detaljerna finns i meddelandet: https://mfn.se/a/example/warn
Nästa steg: Läs bolagets förklaring och jämför den med utsikterna i den senaste rapporten.`,
    );
    assert.equal(
      chats.fi[2].text,
      `**Example AB (EXAM B) — merkintäoikeusanti (kiireellinen)**
Virallinen tiedote, 16.12. klo 10.30, lähde: MFN; löytyi vasta tarkistustauon jälkeen.
Otsikko: ”Example AB resolves on a rights issue of approximately SEK 500 million”
En ole analysoinut sitä (analyysi ei valmistunut), joten tässä on vain otsikko; yksityiskohdat ovat tiedotteessa: https://mfn.se/a/example/rights
Olet kertonut omistavasi osakkeita, joten tämä voi koskea sinua; virallisista ehdoista selviää, kuka on oikeutettu ja miten.
Merkintä, merkintäoikeuksien myynti ja tarjouksen hyväksyminen hoituvat pankkisi tai välittäjäsi kautta; en koskaan tee niitä puolestasi.
Seuraava askel: Käy viralliset ehdot läpi pian, ennen ilmoitettuja määräaikoja.`,
    );
    assert.match(chats.sv[1].text, /— rapport för Q3 2026 publicerad\*\*[\s\S]*\nNästa steg: Gå igenom rapporten innan du bestämmer om din tes behöver ändras\.$/);
    assert.match(chats.sv.map(({ text }) => text).join("\n"), /, 16 december kl\. 13\.10, via Nasdaqs börsmeddelanden[.;]/);
    assert.match(chats.sv.at(-1).text, /\nNytt datum: bokslutskommuniké 2026 kommer den 19 februari 2027 i stället för den 12 februari 2027\.\n/);
    assert.match(chats.fi.at(-1).text, /\nUusi päivä: tilinpäätöstiedote 2026 tulee 19\.2\.2027 eikä 12\.2\.2027\.\n/);
  });

  it("tells of a report that hasn't come, and one that may be it", async () => {
    const chats = await inEach(async (world) => {
      world.calendar = [["2026-12-16", "07:30", "Kvartalsrapport 2026-Q3"]];
      world.follow(EXAMPLE);
      world.follow(OTHER);
      world.releases.cision.push(
        { id: "11", title: "Other AB publishes its interim report Q3 2026 on 16 December 2026", at: "2026-12-14T12:00:00Z" },
        { id: "13", title: "Continued volume growth in a dynamic market", at: "2026-12-16T06:30:00Z" },
      );
      await world.runsUntil("2026-12-18T09:30:00Z", FEW);
    });
    assert.equal(chats.en.length, 2);
    assertTranslated(chats);
    assert.equal(
      chats.sv[0].text.replace(/: https:\S+$/, ""),
      "**Other AB (OTHR) — rapport för Q3 2026 saknas**\nBolaget angav den 16 december som datum, och jag har inte hittat den. Det kan vara ”Continued volume growth in a dynamic market”, som bolaget publicerade den 16 december",
    );
    assert.equal(
      chats.fi[1].text,
      `**Example AB (EXAM B) — osavuosikatsaus Q3 2026 puuttuu**
MFN:n tuloskalenteri ilmoitti päiväksi 16.12., enkä ole löytänyt sitä. Se voi olla myöhässä tai julkaistu paikassa, josta en etsi. Jatkan etsimistä ja kerron, jos löydän sen.
Täältä voit katsoa: https://mfn.se/all/a/example`,
    );
  });

  it("tells of its sources: what doesn't work, what still doesn't, and what works again", async () => {
    const chats = await inEach(async (world) => {
      world.follow(EXAMPLE);
      world.follow(OTHER);
      await world.runsUntil("2026-12-15T10:30:00Z", FEW);
      world.broken.set(SITES.mfn, 500);
      world.broken.set(SITES.cision, "timeout");
      world.broken.set(SITES.notices, (url) => (url.pathname.endsWith("firstNorthNotices") ? null : 503));
      await world.runsUntil("2026-12-25T10:30:00Z", FEW);
      world.broken.clear();
      world.releases.mfn.push(...Array.from({ length: 31 }, (_, index) => ({ id: `n${index}`, title: `Example AB: invitation ${index}`, at: new Date(Date.parse("2026-12-24T08:00:00Z") + index * 60_000).toISOString(), tags: [] })));
      await world.runsUntil("2026-12-26T10:30:00Z", FEW);
    });
    assertTranslated(chats);
    const [began, lasts, ...again] = chats.sv.map(({ text }) => text);
    const over = again.join("\n\n");
    assert.match(began, /^\*\*Aktiebevakningen: 3 källor fungerar inte\*\*\n/);
    assert.match(began, /\n- Nasdaqs börsmeddelanden: går bara delvis att läsa sedan tis 15 december kl\. \d\d\.07, eftersom listan för huvudmarknaden, där meddelandena om aktien kommer, inte gick att läsa \(HTTP 503\)\. Jag kan missa handelsstopp och avnoteringar för Example AB och Other AB\.\n/);
    assert.match(began, /\n- MFN: fungerar inte sedan tis 15 december kl\. \d\d\.07, eftersom webbplatsen är ur funktion \(HTTP 500\)\. Jag kan missa rapporter och andra meddelanden från Example AB\.\n/);
    assert.match(lasts, /\n- Cision: problem sedan tis 15 december kl\. \d\d\.07, eftersom jag inte når den\. Den kanske inte kommer tillbaka av sig själv, så leta själv efter rapporter och andra meddelanden från Other AB: https:\S+\n/);
    assert.match(over, /\*\*Aktiebevakningen: en källa fungerar igen\*\*\nNasdaqs börsmeddelanden: listan går/);
    assert.match(over, /\n- MFN: listan går inte tillräckligt långt tillbaka, så jag har inte sett vad som kom ut mellan tis 15 december kl\. \d\d\.07 och tors 24 december kl\. 09\.01\. Leta själv efter rapporter och andra meddelanden från Example AB från den tiden: https:\S+\n/);
    assert.match(chats.fi[1].text, /\n- Cision: ongelmia ti 15\.12\. klo \d\d\.07 alkaen, koska en saa siihen yhteyttä\. Se ei välttämättä palaa itsestään, joten etsi itse raportteja ja muita tiedotteita \(Other AB\): https:\S+\n/);
    assert.match(chats.fi.at(-1).text, /\n- Cision: olen käynyt läpi sen, mitä julkaistiin, kun se ei toiminut\./);
  });

  it("sums up the ordinary news, with the next report and what couldn't be checked", async () => {
    const chats = await inEach(async (world) => {
      changePreferences({ store: createPreferencesStore({ stateDir: world.stateDir }), input: { digest: "daily" }, now: world.now(), today: "2026-12-14" });
      world.follow(EXAMPLE, { monitoring: { generalNews: true } });
      world.follow({ ...OTHER, identifiers: {} }, { notificationLevel: "all" });
      await world.run();
      world.releases.mfn.push(...["annual general meeting", "extraordinary general meeting"].map((meeting, index) => ({ id: `m${index}`, title: `Example AB: Notice of ${meeting}`, at: `2026-12-15T0${index + 8}:30:00Z` })));
      world.news.push({ id: "n1", title: "Example AB said to open an office", at: "2026-12-15T09:40:00Z" });
      world.notices.main.push({ id: "agm", company: "Other AB", title: "Other AB: Notice of annual general meeting", at: "2026-12-15T10:10:00Z" });
      await world.runsUntil("2026-12-15T12:30:00Z");
      world.broken.set(SITES.news, 500);
      await world.runsUntil("2026-12-15T16:30:00Z");
      const asked = (await world.stocks(["digest"])).telegramText;
      await world.runsUntil("2026-12-15T18:30:00Z");
      const [sent, preview] = [world.texts().at(-1), asked].map((text) => text.split("\n").slice(1));
      assert.deepEqual(preview, sent, "the same when the user asks for it, but for the day in its title");
    });
    assertTranslated(chats);
    const [also, digest] = chats.sv.map(({ text }) => text);
    assert.match(also, /^\*\*Mer om dina aktier\*\*\n- 15 december · Other AB \(OTHR\) · bolagsstämma: ”Other AB: Notice of annual general meeting” https:/);
    assert.match(digest, /^\*\*Dina aktier: 15 december\*\*\n\nExample AB \(EXAM B\)\n/);
    assert.match(digest, /\n- 15 december · nyhet \(ett påstående, inte bekräftat av bolaget\): ”Example AB said to open an office” https:/);
    assert.match(digest, /\nNästa rapport: helåret 2026 den 12 februari, uppskattat, inte bekräftat\.\nInte helt kontrollerat: Nyheter \(sökning i Bing News\)\.$/);
    assert.match(chats.fi[1].text, /^\*\*Osakkeesi: 15\.12\.\*\*\n[\s\S]*\nSeuraava raportti: koko vuosi 2026, 12\.2\., arvio, ei vahvistettu\.\nEi täysin tarkistettu: Uutiset \(haku Bing Newsista\)\.$/);
  });

  it("lists what it found late, and says what it can't read", async () => {
    const chats = await inEach(async (world) => {
      world.follow(EXAMPLE);
      const id = world.follow(OTHER);
      await world.runsUntil("2026-12-14T12:30:00Z", FEW);
      world.releases.mfn.push({ id: "late", title: "Example AB acquires Target Oy", at: "2026-12-15T07:30:00Z" });
      world.at("2026-12-20T09:07:00.000Z");
      writeFileSync(join(world.stateDir, "stock-watch/watchlist", `${id}.json`), "{");
      await world.run();
    });
    assertTranslated(chats);
    assert.match(chats.sv[0].text, /\*\*Hittat sent\*\*\nDe här kom ut flera dagar innan jag hittade dem, .*\n- 15 december · Example AB \(EXAM B\) · förvärv: ”Example AB acquires Target Oy”/);
    assert.match(chats.sv[0].text, /\n\nEn anteckning om en bevakad aktie gick inte att läsa, så jag aviserar inte om den\. Be mig kontrollera aktiebevakningen\.$/);
    assert.match(chats.fi[0].text, /\*\*Löytyi myöhään\*\*\n[\s\S]*\n\nYhtä osakeseurannan muistiinpanoa ei voitu lukea, joten en ilmoita sen osakkeesta mitään\./);
  });

  it("tells the end of its permission, and sends late what didn't arrive", async () => {
    const chats = await inEach(
      async (world) => {
        world.follow(EXAMPLE);
        world.telegram = false;
        world.releases.mfn.push({ id: "warn", title: "Example AB issues a profit warning", at: "2026-12-15T07:30:00Z" });
        await world.runsUntil("2026-12-15T12:30:00Z", FEW);
        world.telegram = true;
        await world.runsUntil("2026-12-28T12:30:00Z", FEW);
      },
      { policy: { stockMonitoring: { enabled: true, authorizedUntil: "2026-12-27" } } },
    );
    assertTranslated(chats);
    const sv = chats.sv.map(({ text }) => text).join("\n\n");
    assert.match(sv, /Skickat sent: det här var klart tisdag 15 december kl\. 09\.07\.\n+\*\*Example AB \(EXAM B\) — vinstvarning \(brådskande\)\*\*/);
    assert.match(sv, /\*\*Aktieaviseringarna upphör snart\*\*/);
    assert.match(sv, /\*\*Aktieaviseringarna har upphört\*\*/);
  });
});

const REPORT_URL = "https://mfn.se/a/example/q3";
const REPORT_HTML = `<html><body><h1>Example AB: Interim report January–September 2026</h1>
<p>Third quarter: net sales increased by 8% to SEK 1 234,5 m (1 143,0). Operating margin 12,0% (16,0).</p>
<p>Outlook: organic growth of 5–7% for 2026 is maintained.</p></body></html>`;

/** What an analysis turn submits, with every text it writes in the user's language. */
const ANALYSES = {
  sv: {
    names: ["Nettoomsättning", "Rörelsemarginal"],
    importance: "Kvartalsrapporten visar högre försäljning men lägre marginal",
    keyPoints: ["Försäljningen växte medan rörelsemarginalen sjönk", "Bolaget behåller sina utsikter för året"],
    thesis: "Marginalen sjönk trots att försäljningen växte, tvärtemot antagandet att den stiger med omsättningen",
    review: ["Bolagets förklaring till den lägre marginalen", "Kassaflödets utveckling"],
    limitations: ["Balansräkningen gick inte att läsa."],
  },
  fi: {
    names: ["Liikevaihto", "Liikevoittomarginaali"],
    importance: "Osavuosikatsaus näyttää myynnin kasvaneen ja marginaalin kaventuneen",
    keyPoints: ["Myynti kasvoi, mutta liikevoittomarginaali kapeni", "Yhtiö pitää näkymänsä ennallaan"],
    thesis: "Marginaali kapeni, vaikka myynti kasvoi, vastoin oletusta, että se paranee liikevaihdon kasvaessa",
    review: ["Yhtiön selitys marginaalin laskulle", "Kassavirran kehitys"],
    limitations: ["Tasetta ei voitu lukea."],
  },
};

const analysisIn = (language) => {
  const { names, importance, keyPoints, thesis, review, limitations } = ANALYSES[language];
  return {
    importance: { level: "important", reason: importance },
    sourcesRead: [{ url: REPORT_URL, read: true }],
    metrics: [
      { id: "net_sales", name: names[0], unit: "currency", basis: "reported", currency: "SEK", scale: "millions", current: { period: "Q3 2026", value: 1234.5 }, prior: { period: "Q3 2025", value: 1143.0 }, source: { url: REPORT_URL, label: "Net sales" } },
      { id: "operating_margin", name: names[1], unit: "percent", basis: "reported", current: { period: "Q3 2026", value: 12.0 }, prior: { period: "Q3 2025", value: 16.0 }, source: { url: REPORT_URL, label: "Operating margin" } },
    ],
    guidance: { status: "maintained", text: "Organic growth of 5–7% for 2026", source: { url: REPORT_URL, location: "outlook" } },
    keyPoints,
    thesisImpact: { outcome: "weakens", reason: thesis, metricIds: ["operating_margin"] },
    review,
    limitations,
  };
};

const REPORTS = {
  sv: `**Example AB (EXAM B) — rapport för Q3 2026 publicerad**
Officiellt meddelande, 15 december kl. 08.30, via MFN.

Nyckeltal (som rapporterade, om inget annat anges):
- Nettoomsättning, Q3 2026: 1 234,5 milj. SEK (Q3 2025: 1 143 milj. SEK), +8,0 %
- Rörelsemarginal, Q3 2026: 12 % (Q3 2025: 16 %), −4,0 procentenheter
Utsikter: oförändrade. ”Organic growth of 5–7% for 2026”

Det som sticker ut:
- Försäljningen växte medan rörelsemarginalen sjönk
- Bolaget behåller sina utsikter för året

Varför det spelar roll: Kvartalsrapporten visar högre försäljning men lägre marginal

Din tes: Försvagas. Marginalen sjönk trots att försäljningen växte, tvärtemot antagandet att den stiger med omsättningen
Din sparade tes är oförändrad tills du själv ändrar den.

Värt att gå igenom:
1. Bolagets förklaring till den lägre marginalen
2. Kassaflödets utveckling

Nästa steg: Gå igenom rapporten innan du bestämmer om din tes behöver ändras.
Ingår inte: Balansräkningen gick inte att läsa.

Källor:
- Meddelande (rapport för Q3 2026): https://mfn.se/a/example/q3`,
  fi: `**Example AB (EXAM B) — osavuosikatsaus Q3 2026 julkaistu**
Virallinen tiedote, 15.12. klo 08.30, lähde: MFN.

Tunnusluvut (raportoituina, ellei toisin mainita):
- Liikevaihto, Q3 2026: 1 234,5 milj. SEK (Q3 2025: 1 143 milj. SEK), +8,0 %
- Liikevoittomarginaali, Q3 2026: 12 % (Q3 2025: 16 %), −4,0 prosenttiyksikköä
Näkymät: ennallaan. ”Organic growth of 5–7% for 2026”

Huomionarvoista:
- Myynti kasvoi, mutta liikevoittomarginaali kapeni
- Yhtiö pitää näkymänsä ennallaan

Miksi sillä on väliä: Osavuosikatsaus näyttää myynnin kasvaneen ja marginaalin kaventuneen

Sijoitusteesisi: Heikkenee. Marginaali kapeni, vaikka myynti kasvoi, vastoin oletusta, että se paranee liikevaihdon kasvaessa
Tallennettu sijoitusteesisi pysyy ennallaan, ellet itse muuta sitä.

Kannattaa käydä läpi:
1. Yhtiön selitys marginaalin laskulle
2. Kassavirran kehitys

Seuraava askel: Käy raportti läpi, ennen kuin päätät, pitääkö sijoitusteesiäsi muuttaa.
Ei mukana: Tasetta ei voitu lukea.

Lähteet:
- Tiedote (osavuosikatsaus Q3 2026): https://mfn.se/a/example/q3`,
};

describe("an analysis in Swedish and Finnish", () => {
  const withSpaces = (text) => text.replaceAll("\u00a0", " ");

  for (const language of OTHERS) {
    it(`is written, checked and shown in ${LANGUAGES[language]}`, () =>
      inStockWorld({}, async (world) => {
        chatRecord(world.stateDir, [[SAID[language]]]);
        world.follow(EXAMPLE, { thesis: { statement: "Margins will improve as revenue scales." } });
        await world.run();
        world.releases.mfn.push({ id: "q3", title: "Example AB: Interim report January–September 2026", at: "2026-12-15T07:30:00Z", tags: OFFICIAL });
        world.broken.set(SITES.mfnPages, (url) => (url.pathname === "/a/example/q3" ? { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: REPORT_HTML } : null));
        let brief;
        let sent;
        const runAgent = async ({ requestId }) => {
          brief = await world.stocks(["analysis-brief", "--request", requestId]);
          sent = await world.stocks(["analysis-submit", "--json-stdin"], { request: requestId, ...analysisIn(language) });
          return { ok: true, error: null };
        };
        await world.run("2026-12-15T08:07:00.000Z", { runAgent });
        assert.ok(brief.rules.some((rule) => rule.includes(`Write them in ${LANGUAGES[language]}, in plain words`)), brief.rules.join("\n"));
        assert.equal(sent.status, "stored", JSON.stringify(sent));
        assert.equal(withSpaces(world.texts()[0]), REPORTS[language]);
        const [event] = (await world.stocks(["events", "--days", "1"])).events;
        const kept = await world.stocks(["analysis", "--event", event.id]);
        assert.equal(withSpaces(kept.telegramText), REPORTS[language]);
        const asked = await world.stocks(["analysis-submit", "--json-stdin"], { eventId: event.id, ...analysisIn(language) });
        assert.equal(withSpaces(asked.telegramText), REPORTS[language], "also when the user asks for it");
      }));
  }

  it("may say what a company reports in either language, and never what to do with the shares", () => {
    for (const language of OTHERS) {
      const { importance, keyPoints, thesis, review, limitations } = ANALYSES[language];
      for (const text of [importance, thesis, ...keyPoints, ...review, ...limitations]) assert.equal(checkAnalysisText(text, { max: 200 }).problem, undefined, text);
    }
    for (const text of ["Nu är det läge att köpa aktien", "Aktien är undervärderad efter rapporten", "Nyt kannattaa ostaa osaketta", "Osake on aliarvostettu raportin jälkeen", "Resultatet var bättre än väntat", "Tulos ylitti analyytikoiden odotukset"]) assert.ok(checkAnalysisText(text, { max: 200 }).problem, text);
  });
});

describe("the words of the stock watch", () => {
  const each = (say) => Object.keys(LANGUAGES).map((language) => inLanguage(language, say).replaceAll("\u00a0", " "));
  const metric = (over) => ({ name: "EBITA", basis: "reported", unit: "currency", currency: "EUR", scale: "millions", current: { period: "FY 2026", value: 1250.25 }, ...over });

  it("write figures as each language does", () => {
    assert.deepEqual(each(() => metricLine(metric())), ["EBITA, FY 2026: EUR 1 250.25m", "EBITA, helåret 2026: 1 250,25 milj. EUR", "EBITA, koko vuosi 2026: 1 250,25 milj. EUR"]);
    assert.deepEqual(each(() => metricLine(metric({ basis: "adjusted", scale: "billions", current: { period: "9M 2026", value: -2.5 } }))), ["EBITA (adjusted), 9M 2026: EUR −2.5bn", "EBITA (justerat), nio månader 2026: −2,5 mdr EUR", "EBITA (oikaistu), yhdeksän kuukautta 2026: −2,5 mrd. EUR"]);
    assert.deepEqual(each(() => metricLine(metric({ name: "Cars", unit: "count", scale: "thousands", current: { period: "Q3 2026", value: 180.5 } }))), ["Cars, Q3 2026: 180.5k", "Cars, Q3 2026: 180,5 tusen", "Cars, Q3 2026: 180,5 tuhatta"]);
    assert.deepEqual(each(() => metricLine(metric({ name: "EPS", unit: "per_share", scale: undefined, current: { period: "Q3 2026", value: 2.15 } }))), ["EPS, Q3 2026: EUR 2.15", "EPS, Q3 2026: 2,15 EUR", "EPS, Q3 2026: 2,15 EUR"]);
    assert.deepEqual(each(() => metricLine(metric({ name: "Net debt", current: { period: "30 September 2026", value: 40 } }))), ["Net debt, 30 Sep 2026: EUR 40m", "Net debt, 30 september 2026: 40 milj. EUR", "Net debt, 30.9.2026: 40 milj. EUR"]);
  });

  it("compare two figures, and say when they aren't alike, also when that was worked out in English", () => {
    const pair = (period, before, value = 5) => metric({ current: { period: "Q3 2026", value }, prior: { period, value: before } });
    const change = (figure) => each(() => metricLine(figure)).map((line) => line.replace(/^.*?\), /, ""));
    assert.deepEqual(change(pair("Q3 2025", 4)), ["+25.0%", "+25,0 %", "+25,0 %"]);
    assert.deepEqual(change({ ...pair("Q3 2025", 5.5), unit: "percent" }), ["−0.5 percentage points", "−0,5 procentenheter", "−0,5 prosenttiyksikköä"]);
    assert.deepEqual([change(pair("Q3 2025", -3)), change(pair("Q3 2025", -3, -4)), change(pair("Q3 2025", -3, -3))], [["up", "upp", "nousi"], ["down", "ner", "laski"], ["unchanged", "oförändrat", "ennallaan"]]);
    const unlike = ["+25.0% (not the same period a year earlier)", "+25,0 % (inte samma period ett år tidigare)", "+25,0 % (ei sama kausi vuotta aiemmin)"];
    assert.deepEqual(change(pair("Q2 2026", 4)), unlike);
    assert.deepEqual(change({ ...pair("Q2 2026", 4), comparison: compareMetric(pair("Q2 2026", 4)) }), unlike);
    assert.deepEqual(change(pair("H1 2025", 4)), ["+25.0% (different kinds of period)", "+25,0 % (olika slags perioder)", "+25,0 % (erilaiset kaudet)"]);
  });

  it("leave out a basis the figure's own name has", () => {
    for (const [name, basis] of [["Justerat EBITA", "adjusted"], ["Oikaistu EBITA", "adjusted"], ["Vertailukelpoinen liikevoitto", "adjusted"], ["Organisk tillväxt", "organic"], ["Orgaaninen kasvu", "organic"]]) {
      assert.match(metricLine(metric({ name, basis })), new RegExp(`^${name}, FY 2026`));
    }
  });

  it("name each kind of report", () => {
    const names = (report) => each(() => reportLabel({ report, publishedAt: "2027-02-12T07:00:00Z" }));
    assert.deepEqual(names({ kind: "year_end", fiscalYear: 2026, period: "Q4" }), ["year-end report 2026", "bokslutskommuniké 2026", "tilinpäätöstiedote 2026"]);
    assert.deepEqual(names({ kind: "annual", fiscalYear: 2026 }), ["annual report 2026", "årsredovisning 2026", "vuosikertomus 2026"]);
    assert.deepEqual(names({ kind: "half_year", fiscalYear: 2026, period: "H1", correction: true }), ["corrected half-year report 2026", "rättad halvårsrapport 2026", "korjattu puolivuosikatsaus 2026"]);
    assert.deepEqual(names({ kind: "earnings_release", fiscalYear: 2026, period: "FY" }), ["FY 2026 results", "resultatrapport för helåret 2026", "tulosraportti koko vuosi 2026"]);
    assert.deepEqual(names({ kind: "business_review", fiscalYear: 2026, period: "9M" }), ["9M 2026 business review", "affärsöversikt för nio månader 2026", "liiketoimintakatsaus yhdeksän kuukautta 2026"]);
    // A release that names no year.
    assert.deepEqual(names({ kind: "annual" }), ["annual report", "årsredovisning", "vuosikertomus"]);
    assert.deepEqual(names({ kind: "half_year", correction: true }), ["corrected half-year report", "rättad halvårsrapport", "korjattu puolivuosikatsaus"]);
    assert.deepEqual(names({ kind: "interim" }), ["report", "rapport", "raportti"]);
    assert.deepEqual(names(null), ["report", "rapport", "raportti"]);
  });

  it("head and advise on every kind of event", () => {
    const record = { security: EXAMPLE, ownership: "does_not_own", thesis: null };
    const alert = (type) => ({ type, title: "Rubriken", evidence: "official_disclosure", publishedAt: "2026-12-15T07:30:00Z", report: null, sources: [{ role: "original", name: "MFN", url: "https://mfn.se/a/example/x" }] });
    const headingIn = (text) => /— (.+?)(?: \([^()]*\))?\*\*$/m.exec(text)[1];
    for (const type of Object.keys(TYPE_TEXT)) {
      const [en, ...others] = each(() => renderFallbackAlert({ record, event: alert(type), level: "critical", reason: "budget" }));
      for (const text of others) {
        assert.deepEqual(englishIn(own(text)), [], text);
        assert.notEqual(headingIn(text), headingIn(en), text);
        for (const [index, line] of text.split("\n").entries()) assert.notEqual(line, en.split("\n")[index], text);
      }
    }
  });

  it("name what the watch noted itself, and keep a headline as the source wrote it, whatever it reads like", () => {
    const record = { security: EXAMPLE, ownership: "unknown", thesis: null };
    const listed = (event) => each(() => renderAlsoSection([{ record, event: { evidence: "company_release", publishedAt: "2026-12-15T07:30:00Z", report: null, ...event, sources: [{ role: "original", ...event.source }] } }])).map((text) => text.split(" · ").at(-1));
    assert.deepEqual(listed({ type: "report_date_changed", title: "Report date moved: Q3 2026 report from 2026-10-23 to 2026-10-28", source: { name: "MFN" } }), [
      "report date moved: “Report date moved: Q3 2026 report from 2026-10-23 to 2026-10-28”",
      "rapportdatum flyttat: ”Rapportdatum flyttat: rapport för Q3 2026 från 2026-10-23 till 2026-10-28”",
      "raportin päivä siirtynyt: ”Raportin päivä siirtyi: osavuosikatsaus Q3 2026 (oli 2026-10-23, nyt 2026-10-28)”",
    ]);
    assert.deepEqual(listed({ type: "report", title: "Annual report 2026", source: { name: "MFN" } }), ["report: “Annual report 2026”", "rapport: ”Annual report 2026”", "raportti: ”Annual report 2026”"]);
    assert.deepEqual(listed({ type: "report", title: "annual report 2026", source: { name: "MFN" } }).slice(1), ["rapport: ”annual report 2026”", "raportti: ”annual report 2026”"]);
    assert.deepEqual(listed({ type: "news", evidence: "news", title: "Trading halt", publishedAt: null, source: { name: "Bing News", publisher: "The Example Times" } }), [
      "news, The Example Times (a claim, not confirmed by the company): “Trading halt”",
      "nyhet, The Example Times (ett påstående, inte bekräftat av bolaget): ”Trading halt”",
      "uutinen, The Example Times (väite, jota yhtiö ei ole vahvistanut): ”Trading halt”",
    ]);
  });

  it("say what is wrong with a source", () => {
    const said = {
      "The source refused the request (HTTP 403).": ["it refuses my requests (HTTP 403)", "den avvisar mina förfrågningar (HTTP 403)", "se torjuu pyyntöni (HTTP 403)"],
      "Not found (HTTP 410).": ["the page is gone (HTTP 410)", "sidan är borta (HTTP 410)", "sivu on poistunut (HTTP 410)"],
      "The source asked to slow down (HTTP 429).": ["it says I ask too often (HTTP 429)", "den säger att jag frågar för ofta (HTTP 429)", "se sanoo minun kysyvän liian usein (HTTP 429)"],
      "The source is unavailable (HTTP 503).": ["the site is out of order (HTTP 503)", "webbplatsen är ur funktion (HTTP 503)", "sivusto on epäkunnossa (HTTP 503)"],
      "HTTP 418.": ["it doesn't answer as it should (HTTP 418)", "den inte svarar som den ska (HTTP 418)", "se ei vastaa niin kuin pitäisi (HTTP 418)"],
      "Timed out.": ["it doesn't answer in time", "den inte svarar i tid", "se ei vastaa ajoissa"],
      "Request failed: ECONNRESET": ["I can't reach it", "jag inte når den", "en saa siihen yhteyttä"],
      "MFN returned something that is not its feed.": ["it gives something I can't read", "den ger något som jag inte kan läsa", "se antaa jotain, mitä en pysty lukemaan"],
      "MFN's company page could not be read.": ["it gives something I can't read", "den ger något som jag inte kan läsa", "se antaa jotain, mitä en pysty lukemaan"],
      "mfn.se/robots.txt does not allow this page.": ["it no longer lets a program read that page", "den inte längre låter ett program läsa sidan", "se ei enää anna ohjelman lukea sivua"],
      "mfn.se/robots.txt could not be read, so the site is not checked.": [
        "its rules for programs can't be read, and I don't check a site without them",
        "dess regler för program inte går att läsa, och utan dem läser jag inte en webbplats",
        "sen ohjelmia koskevia sääntöjä ei voi lukea, enkä lue sivustoa ilman niitä",
      ],
      "MFN's feed for that id belongs to another company; check the MFN id.": [
        "what I had as the company's page there is gone or belongs to another company",
        "det jag hade som bolagets sida där är borta eller tillhör ett annat bolag",
        "se, mitä pidin yhtiön sivuna siellä, on poistunut tai kuuluu toiselle yhtiölle",
      ],
      "Too many redirects.": ["the check ends with “Too many redirects”", "kontrollen slutar med ”Too many redirects”", "tarkistus päättyy viestiin ”Too many redirects”"],
    };
    for (const [reason, texts] of Object.entries(said)) assert.deepEqual(each(() => problemText(reason)), texts, reason);
    for (const [, reason] of readFileSync("scripts/lib/stock-sources.mjs", "utf8").matchAll(/reason: "((?:MFN|That MFN|That Cision|Nasdaq|Cision|GlobeNewswire|EDGAR|Euroland|Bing|The forum)[^"]+)"/g)) {
      assert.doesNotMatch(problemText(reason), /the check ends with/, reason);
    }
  });

  it("name every source and what it holds", () => {
    const names = (language) => inLanguage(language, () => createStockSources({ env: {} }).flatMap(({ atRisk }) => (atRisk ? [atRisk("X")] : [])));
    for (const language of OTHERS) assert.deepEqual(names(language).filter((text, index) => text === names("en")[index] || englishIn(text).length > 0), [], language);
  });

  it("head the check after a deployment", () =>
    inStockWorld({}, async (world) => {
      chatRecord(world.stateDir, [[SAID.sv]]);
      world.releases.mfn.push({ id: "warn", title: "Example AB issues a profit warning", at: "2026-12-13T07:30:00Z" });
      const { text } = await world.stocks(["selftest", "--deliver", "--json-stdin"], { security: EXAMPLE, match: "profit warning" });
      assert.match(text, /^Test av aktieaviseringarna: [^\n]+\n\n\*\*Example AB \(EXAM B\) — vinstvarning \(brådskande\)\*\*\n/);
    }));

  it("keep what is stored in English", () =>
    inStockWorld({}, async (world) => {
      chatRecord(world.stateDir, [[SAID.sv]]);
      world.calendar = [["2026-12-16", "07:30", "Kvartalsrapport 2026-Q3"]];
      const id = world.follow(EXAMPLE);
      await world.runsUntil("2026-12-19T12:30:00Z", FEW);
      const { events } = world.state(id);
      assert.deepEqual(events.filter(({ type }) => type === "report_missing").map(({ title }) => title), ["Q3 2026 report, due 2026-12-16"]);
    }));
});
