// Which report a headline is about: what it is called, its period and its financial year.
// The headlines are written as real Nordic companies write theirs, about made-up companies.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyDisclosure, normalizeItem, noticeDate, periodName, reportIdentity } from "../scripts/lib/stock-events.mjs";
import { mfnCalendarReport, mfnReport, parseNasdaqCompanyNews } from "../scripts/lib/stock-sources.mjs";
import { EXAMPLE, OTHER, inStockWorld } from "./fixtures/stock-world.mjs";

const at = (day) => `${day}T06:00:00.000Z`;

/** What Hilla makes of a release: from its words alone, or with a distributor's tag such as "interim:q3". */
function read(title, day, tag = null) {
  const report = tag ? mfnReport([":regulatory", "sub:report", `sub:report:${tag.split(":")[0]}`, `sub:report:${tag}`], { title, publishedAt: at(day) }) : null;
  return normalizeItem(
    { sourceKey: "s", sourceName: "S", evidence: "official_disclosure", documentId: title, title, publishedAt: at(day), ...(report ? { report } : {}) },
    { watchId: "sw-1", security: { companyName: "Example Metals AB" }, now: new Date(at(day)) },
  );
}
const summary = ({ type, report }) => (report ? [report.kind, report.period, report.fiscalYear] : [type]);

describe("A report's headline", () => {
  it("is known as one by the many names companies give it", () => {
    for (const [title, day, ...expected] of [
      ["Example Third-quarter report 2026", "2026-10-22", "interim", "Q3", 2026],
      ["First-quarter results 2026", "2026-04-22", "interim", "Q1", 2026],
      ["Example reports third quarter results 2026", "2026-10-15", "interim", "Q3", 2026],
      ["Example Q3 results 2026: Positioned to capture growing demand", "2026-10-23", "interim", "Q3", 2026],
      ["Example Q3 2025 results: Delivering sustained growth", "2025-10-24", "interim", "Q3", 2025],
      ["Report for Q2 2026", "2026-07-22", "interim", "Q2", 2026],
      ["Example Q3 results 2026: full-year outlook raised", "2026-10-22", "interim", "Q3", 2026],
      ["Interim report Q3 2026: new factory ahead of schedule, date for opening set", "2026-10-22", "interim", "Q3", 2026],
      ["Example is pleased to announce its third quarter results 2026", "2026-10-22", "interim", "Q3", 2026],
      ["Example continues to report strong growth: interim report Q3 2026", "2026-10-22", "interim", "Q3", 2026],
      ["Example Nine-month report 2026", "2026-09-24", "interim", "Q3", 2026],
      ["Example Three-month report 2026", "2026-03-26", "interim", "Q1", 2026],
      ["Example Six-month report 2026", "2026-06-25", "half_year", "H1", 2026],
      ["Niomånadersrapport 2026", "2026-10-22", "interim", "Q3", 2026],
      ["Half-year results 2026 and decision on mid-year dividend", "2026-07-16", "half_year", "H1", 2026],
      ["Example’s Half Year Financial Review January–June 2026", "2026-07-24", "half_year", "H1", 2026],
      ["Example’s Half-year financial review 1 January – 30 June 2026", "2026-08-06", "half_year", "H1", 2026],
      ["Example’s Interim Review January 1 – September 30, 2026: Strong orders received", "2026-10-28", "interim", "Q3", 2026],
      ["Example Plc: Interim statement January-March 2026", "2026-05-13", "interim", "Q1", 2026],
      ["Example Oyj: Johdon osavuotinen selvitys tammi-syyskuu 2026", "2026-10-29", "interim", "Q3", 2026],
      ["Example’s Year-End Release 2025", "2026-02-03", "year_end", "FY", 2025],
      ["Bokslutsrapport, 1 januari – 31 december 2025", "2026-02-06", "year_end", "FY", 2025],
      ["Example publishes Annual & Sustainability Report 2025", "2026-04-01", "annual", "FY", 2025],
      ["Example publicerar års- & hållbarhetsredovisning 2025", "2026-04-01", "annual", "FY", 2025],
      ["NAMN AB (publ), Delårsrapport 3, 2026", "2026-11-17", "interim", "Q3", 2026],
      ["Kvartalsrapport 3 2026", "2026-10-22", "interim", "Q3", 2026],
      // A headline that is nothing but a period.
      ["Second quarter, August–October 2026/27", "2026-11-25", "interim", "Q2", 2027],
      ["Tredje kvartalet, november–januari 2025/26", "2026-03-05", "interim", "Q3", 2026],
      ["Example Metals AB (publ) Fourth quarter and full year 2025", "2026-02-03", "interim", "Q4", 2025],
      ["Example Metals Q3 2026: Solid performance across mines and smelters", "2026-10-29", "interim", "Q3", 2026],
      ["Example Metals’ Q1 2026: Solid performance despite a fire, outlook unchanged", "2026-04-28", "interim", "Q1", 2026],
      ["Example Metals' tredje kvartal 2026: Stabilt resultat", "2026-10-29", "interim", "Q3", 2026],
    ]) assert.deepEqual(summary(read(title, day)), expected, title);
  });

  it("isn't mistaken for a notice of a coming report because it gives its period in days", () => {
    for (const [title, day, ...expected] of [
      ["Example Oyj osavuosikatsaus 1.1.–30.9.2026", "2026-11-05", "interim", "Q3", 2026],
      ["Example Oyj osavuosikatsaus 1.1.2026–31.3.2026", "2026-05-07", "interim", "Q1", 2026],
      ["Example Oyj puolivuosikatsaus 1.1.-30.6.2026: Kannattavuus parani", "2026-07-16", "half_year", "H1", 2026],
      ["Example Oyj tilinpäätöstiedote 1.1.2025–31.12.2025", "2026-02-10", "year_end", "FY", 2025],
      ["Examplen osavuosikatsaus 1. tammikuuta – 30. syyskuuta 2026", "2026-10-29", "interim", "Q3", 2026],
      ["Osavuosikatsaus 1–9/2026", "2026-10-29", "interim", "Q3", 2026],
      ["Example presents outstanding operational results for Q1-Q3/2026", "2026-11-06", "interim", "Q3", 2026],
      ["Example's results for H1/2026", "2026-08-12", "interim", "H1", 2026],
      ["Delårsrapport för perioden den 1 januari – 30 september 2026", "2026-10-22", "interim", "Q3", 2026],
      ["Interim Report January, 1 – September 30, 2025", "2025-10-16", "interim", "Q3", 2025],
      ["Interim report, January 1 - September 30, 2026", "2026-10-22", "interim", "Q3", 2026],
      ["Interim report 28 July 2025–26 October 2025", "2025-11-20", "interim", null, 2025],
      ["Osavuosikatsaus tammi–syyskuulta 2026", "2026-10-28", "interim", "Q3", 2026],
      ["Example Oyj:n tammi-syyskuun 2026 osavuosikatsaus", "2026-10-28", "interim", "Q3", 2026],
    ]) assert.deepEqual(summary(read(title, day)), expected, title);
    for (const title of [
      "Example Oyj julkaisee osavuosikatsauksen 1.1.–30.9.2026 perjantaina 23.10.2026",
      "Kutsu Example Oyj:n osavuosikatsauksen 1.1.–30.9.2026 julkistustilaisuuteen",
      "Invitation to the presentation of Example’s third-quarter results 2026",
      "Example to report third quarter results on 23 October",
      "Example to announce third quarter 2026 results next week",
      "Example schedules third quarter 2026 results release",
      "Example's Interim Report for the fourth quarter will be presented on June 5",
      "Example Metals Q3 2026: Invitation to conference call",
    ]) assert.equal(classifyDisclosure(title).type, "report_notice", title);
    assert.equal(noticeDate("Example Oyj julkaisee osavuosikatsauksen 1.1.–30.9.2026 perjantaina 23.10.2026"), "2026-10-23");
  });

  it("isn't seen where a release only mentions results", () => {
    for (const title of [
      "Example AB raises its full-year results forecast",
      "Example presents positive six-month results from its phase 2 study",
      "Example announces final results of its voluntary tender offer",
      "Report from Example’s Annual General Meeting 2026",
      "Report of payments to government agencies in 2025",
      "Example: Remuneration Report 2025",
      "Example's financial reporting in 2027",
      "Strong operating profit in the fourth quarter 2025",
      "Example Metals mine visit Q3 2026: Photos",
      "Example Metals Q3: Two new mines",
      "Preliminary result of Example Corporation’s rights issue of B shares",
      "Preliminary result of the subsequent offer period of Sample Ltd’s public cash tender offer for Example",
    ]) assert.notEqual(read(title, "2026-10-22").type, "report", title);
  });

  it("isn't seen in preliminary figures, which come before the report", () => {
    for (const title of ["Example AB: Preliminary results for the third quarter 2026", "Preliminary Q3 results 2026", "Example AB: Preliminära siffror för tredje kvartalet 2026", "Alustavia tietoja Example Oyj:n kolmannen neljänneksen tuloksesta", "Example Metals Q3 2026: Preliminary figures below last year"]) {
      assert.deepEqual([read(title, "2026-10-05").type, read(title, "2026-10-05").prefilter], ["preliminary_results", "important"], title);
    }
    assert.equal(classifyDisclosure("Example lowers its guidance for 2026 and provides preliminary information on the third quarter").type, "profit_warning");
    assert.equal(classifyDisclosure("Preliminary result of Example’s rights issue").type, "rights_issue");
  });
});

describe("A report's financial year", () => {
  it("is the one it is about, not any other the headline names", () => {
    for (const [title, day, year] of [
      ["Bokslutskommuniké 2026 – styrelsen föreslår utdelning 2027", "2027-02-09", 2026],
      ["Year-end report 2026: outlook for 2027", "2027-02-09", 2026],
      ["Tilinpäätöstiedote 2026: tulosohjeistus vuodelle 2027", "2027-02-04", 2026],
      ["Strategy 2030: Interim report Q3 2026", "2026-10-22", 2026],
      ["Interim report January–September, sales up 12% on 2025", "2026-10-22", 2026],
      ["Interim report third quarter: strong growth versus 2025", "2026-10-22", 2026],
      ["Example Oyj:n vuoden 2026 kolmannen neljänneksen osavuosikatsaus", "2026-10-28", 2026],
      ["Annual report and sustainability report 2024 published", "2025-07-10", 2024],
    ]) assert.equal(read(title, day).report?.fiscalYear, year, title);
  });

  it("comes from the day it was published when the headline names none", () => {
    for (const [title, day, name] of [
      ["Delårsrapport – tredje kvartalet", "2026-10-11", "Q3 2026"],
      ["Interim Financial Report Q4", "2026-01-16", "Q4 2025"],
      ["Example publishes the annual report and sustainability report", "2026-03-30", "FY 2025"],
      ["Interim report January–December", "2026-02-05", "FY 2025"],
      // Too late or too early for the calendar year's quarter: a split financial year.
      ["Example’s six-month interim report: Strong performance", "2026-11-27", "H1 2026/27"],
      ["Interim report first quarter", "2026-08-27", "Q1 2026/27"],
      ["Interim report third quarter", "2026-02-06", "Q3 2025/26"],
      ["Bokslutskommuniké 202526", "2026-05-19", "FY 2025/26"],
    ]) {
      const { report, publishedAt } = read(title, day);
      assert.equal(periodName(report, publishedAt), name, title);
    }
    assert.equal(read("Interim management statement", "2025-04-23").report.period, null, "a quarter is never guessed");
  });

  it("is the same whether the headline says it in months, a quarter or two years, or a distributor's tag says it", () => {
    for (const [title, day, tag, name] of [
      ["Example Interim Report 1 April - 30 September 2026", "2026-10-23", "interim:q2", "2026/27"],
      ["Example Interim Report Q2 2026/27", "2026-10-23", "interim:q2", "2026/27"],
      ["Interim Report Q2 1 April - 30 September 2026", "2026-10-23", "interim:q2", "2026/27"],
      ["Example Interim Report 1 April - 31 December 2025", "2026-02-06", "interim:q3", "2025/26"],
      ["Example Year-end Report 2025/26", "2026-05-19", "interim:q4", "2025/26"],
      ["Example's Year-end Report 1 April 2025–31 March 2026", "2026-05-13", "interim:q4", "2025/26"],
      ["Bokslutskommuniké Maj–april 2025/26", "2026-05-28", "interim:q4", "2025/26"],
      ["Interim report Q1 1 April - 30 June 2026", "2026-07-16", "interim:q1", "2026/27"],
      ["Example interim report Q2 2026/27, Aug – Oct", "2026-12-10", "interim:q2", "2026/27"],
      ["Example Annual Report for 2025/26 available", "2026-07-03", "annual", "2025/26"],
      ["Bokslutskommuniké 2025", "2026-02-09", "interim:q4", "2025"],
      ["Interim Report 3, 2026", "2026-11-17", "interim:q3", "2026"],
      ["Example Nine-month report 2026", "2026-09-24", "interim:q3", "2026"],
    ]) {
      const [words, tagged] = [read(title, day), read(title, day, tag)];
      assert.equal(reportIdentity(words.report), reportIdentity(tagged.report), title);
      assert.equal(periodName(words.report, words.publishedAt).split(" ")[1], name, title);
    }
  });

  it("is read from an exchange's category and a distributor's calendar too", () => {
    const entry = { disclosureId: 1, company: "Example AB", headline: "Example AB: Q3", cnsCategory: "Interim report (Q1 and Q3)", published: "2026-10-22T05:30:00", language: "en", messageUrl: null };
    assert.deepEqual(parseNasdaqCompanyNews(JSON.stringify({ results: { item: [entry] } }), { companyName: "Example AB" })[0].report, { kind: "interim", period: "Q3", fiscalYear: 2026 });
    assert.deepEqual(mfnCalendarReport("Kvartalsrapport 2025-26-Q3"), { kind: "interim", fiscalYear: 2026, period: "Q3" });
    assert.deepEqual(mfnCalendarReport("Bokslutskommuniké 2025-26"), { kind: "year_end", fiscalYear: 2026, period: "FY" });
    assert.equal(periodName(mfnCalendarReport("Kvartalsrapport 2027-Q2"), "2026-10-23"), "Q2 2026/27");
  });
});

describe("What the user is told of a report", { timeout: 60_000 }, () => {
  const BOTH = { ...EXAMPLE, identifiers: { ...EXAMPLE.identifiers, cisionSlug: "example-ab" } };
  const withNewsroom = (world, ...releases) => {
    world.newsrooms["example-ab"] = "Example AB";
    world.releases.cision.push({ id: "standing", title: "Example AB: invitation", at: "2026-06-16T07:00:00Z", newsroom: "example-ab" }, ...releases.map((release) => ({ newsroom: "example-ab", ...release })));
  };

  it("comes once, however its channels name the period, with the financial year as the company has it", async () =>
    inStockWorld({}, async (world) => {
      world.follow(BOTH);
      withNewsroom(world, { id: "2", title: "Example AB interim report August–October 2026", at: "2026-12-15T07:00:20Z" });
      world.releases.mfn.push({ id: "q2", title: "Second quarter, August–October 2026/27", at: "2026-12-15T07:00:00Z", tags: [":regulatory", "sub:report:interim:q2"] });
      await world.runsUntil("2026-12-16T09:30:00Z");
      assert.equal(world.chat.length, 1, JSON.stringify(world.texts()));
      assert.match(world.chat[0].text, /Q2 2026\/27 report published/);
    }));

  it("comes for each of two reports a company publishes at the same time", async () =>
    inStockWorld({ start: "2027-03-15T08:07:00.100Z" }, async (world) => {
      const id = world.follow(BOTH, { since: "2027-03-10T08:00:00.000Z" });
      withNewsroom(world, { id: "3", title: "Example AB annual report 2026", at: "2027-03-16T07:00:20Z" });
      world.releases.mfn.push({ id: "q4", title: "Bokslutskommuniké 2026", at: "2027-03-16T07:00:00Z", tags: [":regulatory", "sub:report:interim:q4"], lang: "sv" }, { id: "fy", title: "Example AB annual report 2026", at: "2027-03-16T07:00:00Z", tags: [":regulatory", "sub:report:annual"] });
      await world.runsUntil("2027-03-16T12:30:00Z");
      assert.deepEqual(world.state(id).events.filter(({ type }) => type === "report").map(({ report }) => reportIdentity(report)).sort(), ["annual:2026:Q4", "results:2026:Q4"]);
    }));

  it("isn't lost because its headline names last year", async () =>
    inStockWorld({ start: "2025-10-20T08:07:00.100Z" }, async (world) => {
      world.follow(OTHER, { since: "2025-10-16T08:00:00.000Z" });
      await world.run();
      world.releases.cision.push({ id: "11", title: "Other AB: Interim report January–September 2025", at: "2025-10-22T06:00:00Z" });
      await world.runsUntil("2025-10-22T12:30:00Z", { every: 2 });
      assert.equal(world.chat.length, 1);
      // The company forgot to change the year.
      world.releases.cision.push({ id: "12", title: "Other AB: Interim report January–September 2025", at: "2026-10-22T06:00:00Z" });
      for (const hour of ["06", "07", "08", "09"]) await world.run(`2026-10-22T${hour}:07:00.100Z`);
      assert.equal(world.chat.length, 2);
    }));

  it("comes for the report as well after its preliminary figures", async () =>
    inStockWorld({}, async (world) => {
      world.follow(OTHER);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.releases.cision.push({ id: "21", title: "Other AB: Preliminary results for the second quarter 2026/27", at: "2026-12-14T10:00:00Z" });
      await world.runsUntil("2026-12-14T14:30:00Z");
      world.releases.cision.push({ id: "22", title: "Other AB second-quarter report 2026/27", at: "2026-12-17T07:00:00Z" });
      await world.runsUntil("2026-12-17T12:30:00Z");
      assert.deepEqual(world.texts().map((text) => /— (.+?)\*\*/.exec(text)[1]), ["preliminary figures", "Q2 2026/27 report published"]);
    }));

  it("comes for the report as well when what came before it only looked like it", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      await world.runsUntil("2026-12-14T09:30:00Z");
      const tags = [":regulatory"];
      world.releases.mfn.push({ id: "a", title: "Example AB: thoughts before the third quarter results 2026/27", at: "2026-12-14T10:00:00Z", tags });
      await world.runsUntil("2026-12-14T14:30:00Z");
      world.releases.mfn.push({ id: "b", title: "Example AB interim report Q3 2026/27", at: "2026-12-17T07:00:00Z", tags }, { id: "c", title: "Example AB delårsrapport Q3 2026/27", at: "2026-12-17T07:00:00Z", tags, lang: "sv" });
      await world.runsUntil("2026-12-18T12:30:00Z");
      assert.match(world.texts().at(-1), /interim report Q3 2026\/27/);
      assert.equal(world.chat.length, 2);
      assert.equal(world.state(id).events.length, 2);
    }));

  it("comes once for a report whose translation follows the next day, though the source names no language", async () => {
    for (const [title, messages] of [["Other AB: Delårsrapport augusti–oktober 2026", 1], ["Other Oyj: Osavuosikatsaus elo–lokakuu 2026", 1], ["Other AB: Interim report August–October 2026, updated", 2]]) {
      await inStockWorld({}, async (world) => {
        world.follow(OTHER);
        await world.runsUntil("2026-12-14T09:30:00Z");
        world.releases.cision.push({ id: "41", title: "Other AB: Interim report August–October 2026", at: "2026-12-15T07:00:00Z" }, { id: "42", title, at: "2026-12-16T08:00:00Z" });
        await world.runsUntil("2026-12-16T14:30:00Z");
        assert.equal(world.chat.length, messages, title);
      });
    }
  });

  it("comes for a Finnish company's report that gives its period in days", async () =>
    inStockWorld({}, async (world) => {
      world.follow(OTHER);
      await world.runsUntil("2026-12-14T09:30:00Z");
      world.releases.cision.push({ id: "31", title: "Other Oyj osavuosikatsaus 1.8.–31.10.2026", at: "2026-12-15T07:00:00Z" });
      await world.runsUntil("2026-12-15T12:30:00Z");
      assert.equal(world.chat.length, 1);
      assert.match(world.chat[0].text, /report published/);
    }));

  it("leaves the calendar with the report that comes next", async () =>
    inStockWorld({}, async (world) => {
      const id = world.follow(EXAMPLE);
      world.calendar = [["2026-12-15", "08:00", "Kvartalsrapport 2027-Q2"], ["2027-03-10", "08:00", "Kvartalsrapport 2027-Q3"]];
      await world.runsUntil("2026-12-14T09:30:00Z");
      assert.match((await world.stocks(["calendar", "--id", id])).telegramText, /interim report \(Q2 2026\/27\) on 15 Dec 2026/);
      world.releases.mfn.push({ id: "q2", title: "Example interim report 1 May – 31 October 2026", at: "2026-12-15T07:00:00Z", tags: [":regulatory", "sub:report:interim:q2"] });
      await world.runsUntil("2026-12-15T09:30:00Z");
      const { telegramText } = await world.stocks(["calendar", "--id", id]);
      assert.match(telegramText, /interim report \(Q3 2026\/27\) on 10 Mar 2027/);
      assert.doesNotMatch(telegramText, /Q2/);
    }));
});
