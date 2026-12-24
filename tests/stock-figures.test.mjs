// Every figure Hilla gives from a report stands beside its own name on the report's page, in the unit and scale it has there.
// The pages are worded and built as real Nordic releases are; the company is invented.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analysisSources, pageNumbers, pageText, sourceKey, validateAnalysis } from "../scripts/lib/stock-analysis.mjs";

const RELEASE = "https://mfn.se/a/example/interim-report-q3-2026";
const EVENT = Object.freeze({
  id: "ev-0123456789ab",
  type: "report",
  evidence: "official_disclosure",
  title: "Example AB: Delårsrapport januari–september 2026",
  report: { kind: "interim", period: "Q3", fiscalYear: 2026, correction: false },
  sources: [{ key: "mfn", name: "MFN", url: RELEASE, documents: [], role: "original" }],
});
const RECORD = Object.freeze({ id: "sw-0000aaaa", revision: 1, thesis: null, ownership: "unknown", focusAreas: [], security: { companyName: "Example AB", ticker: "EXAM B", currency: "SEK" } });

/** What is wrong with one figure of a release with that page, or null. */
function problemWith(html, { label, value, prior = null, unit = "currency", currency = "SEK", scale = unit === "currency" ? "millions" : undefined, basis = "reported" }) {
  const text = pageText(html);
  const metric = {
    id: "figure",
    name: "A figure",
    unit,
    basis,
    ...(unit === "currency" || unit === "per_share" ? { currency } : {}),
    ...(scale ? { scale } : {}),
    current: { period: "Q3 2026", value },
    prior: prior === null ? null : { period: "Q3 2025", value: prior },
    source: { url: RELEASE, label },
  };
  const result = validateAnalysis(
    { request: "rq-1a2b3c4d", importance: { level: "important", reason: "The quarterly report" }, sourcesRead: [{ url: RELEASE, read: true }], metrics: [metric], keyPoints: [], review: [] },
    { event: EVENT, record: RECORD, sources: analysisSources(EVENT), pages: new Map([[sourceKey(RELEASE), { status: "ok", text, numbers: pageNumbers(text) }]]) },
  );
  return result.ok ? null : result.problems.join(" ");
}

const BULLETS = `<h1>Delårsrapport januari&ndash;september 2026</h1><p>Siffrorna i diagrammen avser de senaste 12 månaderna.</p>
<ul><li>Nettoomsättningen ökade med 16,6 procent till 2 236 (1 917) MSEK. Den organiska tillväxten var 6,5 procent.</li>
<li>Rörelseresultatet (EBITA) uppgick till 349 (272) MSEK, motsvarande en rörelsemarginal om 15,6 (14,2) procent.</li>
<li>Resultatet per aktie uppgick till 1,16 (&minus;0,75) SEK.</li>
<li>Kassaflödet från den löpande verksamheten uppgick till &ndash;370 (293) MSEK</li>
<li>Bruttomarginalen ökade med 1,9 procentenheter till 34,3 procent.</li></ul>`;
const TABLE = `<table><tr><th>Mkr</th><th>2026</th><th>2025</th><th>&Delta;</th></tr>
<tr><td><p>Nettoomsättning</p></td><td><p>4&nbsp;360</p></td><td><p>4&nbsp;070</p></td><td><p>7%</p></td></tr>
<tr><td><p>EBIT</p></td><td><p>610</p></td><td><p>411</p></td><td><p>48%</p></td></tr>
<tr><td><p>Justerad EBIT-marginal 3</p></td><td><p>14,0%</p></td><td><p>10,1%</p></td><td><p>3,9 p.e.</p></td></tr></table>`;
const IN_THOUSANDS = `<table><tr><td>Belopp i tkr<td>2026<td>2025<tr><td>Nettoomsättning<td>4 360<td>4 070<tr><td>Resultat per aktie, kr<td>1,16<td>0,96</table>
<p>Vi satsar 10 miljoner kronor.</p>`;
const PREFORMATTED = "<pre>MEUR            7-9/2026   7-9/2025\nLiikevaihto        982,1      950,3\nLiikevoitto         88,0       91,2\n</pre>";

describe("A figure of a report", () => {
  it("counts when it stands beside its own name, in a sentence or a row of a table", () => {
    for (const [html, figure] of [
      [BULLETS, { label: "Nettoomsättningen", value: 2236, prior: 1917 }],
      [BULLETS, { label: "nettoomsättning", value: 2236 }],
      [BULLETS, { label: "Rörelseresultatet (EBITA)", value: 349, prior: 272 }],
      [BULLETS, { label: "rörelsemarginal", value: 15.6, prior: 14.2, unit: "percent" }],
      [BULLETS, { label: "Resultatet per aktie", value: 1.16, prior: -0.75, unit: "per_share" }],
      [BULLETS, { label: "Kassaflödet från den löpande verksamheten", value: -370, prior: 293 }],
      [BULLETS, { label: "Bruttomarginalen", value: 34.3, unit: "percent" }],
      [TABLE, { label: "Nettoomsättning", value: 4360, prior: 4070 }],
      [TABLE, { label: "EBIT", value: 610, prior: 411 }],
      [TABLE, { label: "Justerad EBIT-marginal", value: 14, prior: 10.1, unit: "percent", basis: "adjusted" }],
      [PREFORMATTED, { label: "Liikevaihto", value: 982.1, prior: 950.3, currency: "EUR" }],
      ["<p>MSEK 1,234 (1,143) in net sales was the best third quarter so far.</p>", { label: "net sales", value: 1234, prior: 1143 }],
      ["<p>Net sales, SEK m<br>1,234.5<br></p><p>Net sales amounted to approx. SEK 1,234.5 million.</p>", { label: "Net sales", value: 1234.5 }],
      ["<div><span>Liikevoitto-%</span><span>8,9</span></div>", { label: "Liikevoitto-%", value: 8.9, unit: "percent" }],
      ["<p>Netto&shy;om&#8203;sättning 4&nbsp;360 Mkr</p>", { label: "Nettoomsättning", value: 4360 }],
      ["<table><tr><td>Mkr</td><td>Kv 2</td><td>Jan-jun</td></tr><tr><td>EBIT<sup>1</sup></td><td>610</td><td>1&nbsp;005</td><td>609</td></tr></table>", { label: "EBIT1", value: 1005, prior: 609 }],
      ["<p>Omsætningen steg til 1.234 mio. kr. (1.143 mio. kr.)</p>", { label: "Omsætningen", value: 1234, prior: 1143, currency: "DKK" }],
      ["<p>Omsætningen steg til 1.234 mio. DKK (1.143)</p>", { label: "Omsætningen", value: 1234, prior: 1143, currency: "DKK" }],
      ["<table><tr><td>1 000 EUR<td>7-9/2026<tr><td>Liikevaihto<td>2 236<td>1 917</table><p>Tavoitteena on 10 miljoonan euron liikevaihto.</p>", { label: "Liikevaihto", value: 2236, prior: 1917, scale: "thousands", currency: "EUR" }],
      ["<p>EBIT 610, justerat EBIT 649 Mkr</p>", { label: "EBIT", value: 610 }],
      ["<p>Justerat EBITA var 120 Mkr och EBIT 100 Mkr</p>", { label: "EBIT", value: 100 }],
      ["<p>SEK million 88 in comparable operating profit</p>", { label: "operating profit", value: 88, basis: "adjusted" }],
      ["<p>EBIT 610, justerat EBIT 649 Mkr</p>", { label: "EBIT", value: 649, basis: "adjusted" }],
      ["<p>EBIT och justerat EBIT uppgick till 610 respektive 649 Mkr</p>", { label: "EBIT", value: 610 }],
      ["<p>Justerat rörelseresultat uppgick till 340 (270) Mkr, motsvarande en rörelsemarginal om 15,5 (14,5) procent.</p><p>Justerad rörelsemarginal 15,5 procent</p>", { label: "rörelsemarginal", value: 15.5, prior: 14.5, unit: "percent", basis: "adjusted" }],
      ["<h2>Justerade nyckeltal</h2><table><tr><td>EBITA, Mkr<td>649<td>500</table>", { label: "EBITA", value: 649, prior: 500, basis: "adjusted" }],
      ["<p>Jämförelsestörande poster uppgick till 35 Mkr</p>", { label: "Jämförelsestörande poster", value: 35 }],
      ["<p>Net sales rose from SEK 1,143 to SEK 1,234 million.</p>", { label: "Net sales", value: 1234, prior: 1143 }],
      ["<p>Nettoomsättningen uppgick till SEK 1 234 567</p>", { label: "Nettoomsättningen", value: 1234567, scale: "units" }],
      ["<p>Omsättningen växte med 16,6 procent, varav organiskt 6,5 procent.</p>", { label: "Omsättningen", value: 6.5, unit: "percent", basis: "organic" }],
      ["<p>SEKm 1,234 in net sales</p>", { label: "net sales", value: 1234 }],
      ["<p>The purchase price was USD 5 million (SEK 52 million).</p>", { label: "purchase price", value: 52 }],
      [IN_THOUSANDS, { label: "Nettoomsättning", value: 4360, prior: 4070, scale: "thousands" }],
      [IN_THOUSANDS, { label: "Resultat per aktie", value: 1.16, prior: 0.96, unit: "per_share" }],
      ["<table><tr><td>Belopp i kronor<td>2026<td>2025<tr><td>Nettoomsättning<td>4 360 000<td>4 070 000</table><p>Vi satsar 10 Mkr.</p>", { label: "Nettoomsättning", value: 4360000, prior: 4070000, scale: "units" }],
      ["<p>Antalet anställda var 1 250 (1 180)</p>", { label: "Antalet anställda", value: 1250, prior: 1180, unit: "count", scale: "units" }],
      ["<p>Antal aktier, tusental: 5 200</p>", { label: "Antal aktier", value: 5200, unit: "count", scale: "thousands" }],
      ["<p>Vi hade 5,2 miljoner kunder.</p>", { label: "kunder", value: 5.2, unit: "count", scale: "millions" }],
    ]) assert.equal(problemWith(html, figure), null, `${figure.label} ${figure.value}`);
  });

  it("doesn't count when the page has it somewhere else", () => {
    for (const [html, figure] of [
      [BULLETS, { label: "rörelsemarginal", value: 12, unit: "percent" }],
      [BULLETS, { label: "rörelsemarginal", value: 349 }],
      [BULLETS, { label: "Nettoomsättningen", value: 349 }],
      [BULLETS, { label: "Nettoomsättningen", value: 2236, prior: 272 }],
      [BULLETS.replace("motsvarande en", "en ökning med 28,3 procent och en"), { label: "rörelsemarginal", value: 28.3, unit: "percent" }],
      [`<p>Nettoomsättningen ökade. ${"Ord ".repeat(60)}2 236 MSEK</p>`, { label: "Nettoomsättningen", value: 2236 }],
      [`<p>Nettoomsättningen ökade ${"ord ".repeat(47)}1 234 567 MSEK</p>`, { label: "Nettoomsättningen", value: 1234 }],
      [BULLETS, { label: "Nettoomsättningen", value: 6.5, unit: "percent" }],
      ["<p>EBITDA uppgick till 500 MSEK</p><p>EBIT ökade med 5 MSEK</p>", { label: "EBIT", value: 500 }],
      [PREFORMATTED, { label: "Liikevaihto", value: 88 }],
      [TABLE, { label: "Nettoomsättning", value: 610 }],
      ["<table><tr><td>Mkr<td>2026</table><p>Nettoomsättningen ökade</p><p>Orderingången var 2 236 Mkr</p>", { label: "Nettoomsättningen", value: 2236 }],
      [TABLE, { label: "EBIT", value: 4360 }],
    ]) assert.match(problemWith(html, figure) ?? "accepted", /\.value: [\d.]+ isn't beside “.+” on the cited page/, `${figure.label} ${figure.value}`);
    assert.match(problemWith(BULLETS, { label: "Orderingång", value: 2236 }), /source\.label: “Orderingång” isn't on the cited page/);
  });

  it("doesn't count as something else than the page says it is", () => {
    for (const [figure, wrong] of [
      [{ label: "Nettoomsättningen", value: 16.6 }, /16\.6 .*in percent/],
      [{ label: "Rörelseresultatet (EBITA)", value: 349, unit: "percent" }, /349 .*as an amount/],
      [{ label: "Bruttomarginalen", value: 1.9, unit: "percent" }, /1\.9 .*in percentage points/],
      [{ label: "Nettoomsättningen", value: 2236, scale: "thousands" }, /scale: the page gives 2236 in millions, not in thousands/],
      [{ label: "diagrammen", value: 12, unit: "count", scale: "units" }, /12 .*as a length of time/],
      [{ label: "Resultatet per aktie", value: 1.16, unit: "percent" }, /1\.16 .*as an amount/],
    ]) assert.match(problemWith(BULLETS, figure) ?? "accepted", wrong, `${figure.label} ${figure.value}`);
    assert.match(problemWith("<p>Bolagsstämma: Nettoomsättning september 2026, datum 28 oktober</p>", { label: "Nettoomsättning", value: 2026 }) ?? "accepted", /2026 as a date/);
    assert.match(problemWith("<p>Liikevaihto 30. syyskuuta</p>", { label: "Liikevaihto", value: 30 }) ?? "accepted", /30 as a date/);
    assert.match(problemWith("<p>Nettoomsättning, datum 28 oktober</p>", { label: "Nettoomsättning", value: 28 }) ?? "accepted", /28 as a date/);
    assert.match(problemWith("<p>Net sales in TSEK 2,236 and in millions of SEK</p>", { label: "Net sales", value: 2236 }) ?? "accepted", /the page gives 2236 in thousands, not in millions/);
    assert.match(problemWith("<p>Liikevoitto-% 8,9 (9,1)</p>", { label: "Liikevoitto", value: 8.9 }) ?? "accepted", /8\.9 in percent/);
    assert.match(problemWith(TABLE, { label: "Nettoomsättning", value: 4360, prior: 4070, scale: "thousands" }) ?? "accepted", /scale: the page gives 4360 in millions, not in thousands/);
    assert.match(problemWith(TABLE, { label: "Nettoomsättning", value: 4360, scale: "units" }) ?? "accepted", /scale: the page gives 4360 in millions, not in units/);
    for (const year of [2026, 2025]) assert.match(problemWith("<table><tr><td>EBITA, Mkr<td>2026<td>2025<tr><td>Nordic<td>610<td>411</table>", { label: "EBITA", value: year }) ?? "accepted", new RegExp(`${year} as a date`));
    assert.match(problemWith("<table><tr><td>SEK million<td>2026<td>2025<tr><td>Net sales<td>4,360<td>4,070</table>", { label: "Net sales", value: 4360, scale: "units" }) ?? "accepted", /scale: the page gives 4360 in millions, not in units/);
    assert.match(problemWith(IN_THOUSANDS, { label: "Nettoomsättning", value: 4360 }) ?? "accepted", /scale: the page gives 4360 in thousands, not in millions/);
    assert.match(problemWith("<p>Utdelningen uppgår till 5 miljoner kronor.</p>", { label: "Utdelningen", value: 5, unit: "per_share" }) ?? "accepted", /scale: the page gives 5 in millions, not in units/);
    assert.match(problemWith("<p>Nettolåneskuld, justerad, uppgick till 220 MSEK</p>", { label: "Nettolåneskuld", value: 220 }) ?? "accepted", /basis: the page calls 220 an adjusted figure/);
    assert.match(problemWith(TABLE, { label: "EBIT-marginal", value: 14, unit: "percent" }) ?? "accepted", /basis: the page calls 14 an adjusted figure/);
    assert.match(problemWith(TABLE, { label: "Justerad EBIT-marginal", value: 14, unit: "percent" }) ?? "accepted", /basis: the page calls 14 an adjusted figure; say adjusted/);
    assert.match(problemWith("<p>EBIT 610, justerat EBIT 649 Mkr</p>", { label: "EBIT", value: 649 }) ?? "accepted", /basis: the page calls 649 an adjusted figure/);
    assert.match(problemWith("<p>Rörelseresultatet exklusive jämförelsestörande poster uppgick till 120 Mkr</p>", { label: "Rörelseresultatet", value: 120 }) ?? "accepted", /basis: the page calls 120 an adjusted figure/);
    assert.match(problemWith("<p>EBIT 610, justerat EBIT 649 Mkr</p>", { label: "EBIT", value: 610, basis: "adjusted" }) ?? "accepted", /basis: the page doesn't call 610 adjusted/);
    for (const basis of ["adjusted", "organic"]) assert.match(problemWith("<p>Operating margin 12%</p>", { label: "Operating margin", value: 12, unit: "percent", basis }) ?? "accepted", new RegExp(`basis: the page doesn't call 12 ${basis}`));
    assert.match(problemWith("<p>Net sales SEK 1,234</p>", { label: "Net sales", value: 1234 }) ?? "accepted", /scale: the page gives 1234 in units, not in millions/);
    assert.match(problemWith("<p>Net sales per employee was SEK 1,234.</p><p>Net sales amounted to SEK 5 million.</p>", { label: "Net sales per employee", value: 1234 }) ?? "accepted", /scale: the page gives 1234 in units, not in millions/);
    assert.match(problemWith("<p>Net sales were 1,234.</p>", { label: "Net sales", value: 1234 }) ?? "accepted", /scale: the page gives 1234 without a scale, not in millions/);
    assert.match(problemWith("<p>Net sales were 1,234 million.</p>", { label: "Net sales", value: 1234 }) ?? "accepted", /currency: the page gives 1234 without a currency, not in SEK/);
    assert.match(problemWith("<p>Net sales amounted to EUR 1,234 million, and the dividend is SEK 2.</p>", { label: "Net sales", value: 1234 }) ?? "accepted", /currency: the page gives 1234 in EUR, not in SEK/);
    assert.match(problemWith("<p>The purchase price was USD 5 million (SEK 52 million).</p>", { label: "purchase price", value: 5 }) ?? "accepted", /currency: the page gives 5 in USD, not in SEK/);
    assert.match(problemWith("<p>Kunderna köpte för 5,2 miljoner kronor.</p>", { label: "Kunderna", value: 5.2, unit: "count", scale: "millions" }) ?? "accepted", /5\.2 as an amount/);
    assert.match(problemWith("<p>Antal aktier, tusental: 5 200</p>", { label: "Antal aktier", value: 5200, unit: "count", scale: "millions" }) ?? "accepted", /scale: the page gives 5200 in thousands, not in millions/);
    for (const [basis, other] of [["adjusted", "Adjusted EBITDA 10 MSEK."], ["organic", "Organic growth was 5%."]]) {
      assert.match(problemWith(`<p>Net sales 100 MSEK.</p><p>${other}</p>`, { label: "Net sales", value: 100, basis }) ?? "accepted", new RegExp(`basis: the page doesn't call 100 ${basis}`));
    }
    assert.match(problemWith(BULLETS, { label: "Kassaflödet från den löpande verksamheten", value: 370 }) ?? "accepted", /only as negative/);
    assert.match(problemWith(BULLETS, { label: "Resultatet per aktie", value: 1.16, prior: 0.75, unit: "per_share" }) ?? "accepted", /prior\.value: the page shows 0\.75 only as negative/);
  });

  it("needs the figure's own name, not a unit, a period or where it stands", () => {
    for (const label of ["MSEK", "Mkr", "procent", "%", "12", "Q3 2026", "tredje kvartalet", "januari–september", "miljoner kronor"]) {
      assert.match(problemWith(`${BULLETS}<p>Tredje kvartalet, januari–september, Q3 2026: 2 236 Mkr, miljoner kronor</p>`, { label, value: 2236 }) ?? "accepted", /source\.label: give the page's own words/, label);
    }
    assert.match(problemWith(BULLETS, { label: undefined, value: 2236 }), /source\.label: give the page's own words/);
  });

  it("is read only from what a reader sees, however the page is built", () => {
    const hidden = `<!-- Nettoomsättning 999 --><script>if (a<b) { x("Nettoomsättning 888"); }</script><style>p{width:777px}</style><p title="a<b">Nettoomsättning, Mkr 4&nbsp;360</p><script>Nettoomsättning 666`;
    assert.equal(problemWith(hidden, { label: "Nettoomsättning", value: 4360 }), null);
    for (const value of [999, 888, 777, 666]) assert.match(problemWith(hidden, { label: "Nettoomsättning", value }) ?? "accepted", /isn't beside/, String(value));
  });

  it("is read in no time from a page made to be slow", () => {
    for (const piece of ["<", "<a", "<!--", "<tr>", "<script>", "<p>1 ", "Nettoomsättning ", "1 ", "(", "nettoomsättning 1 234,5 ("]) {
      const html = piece.repeat(Math.ceil(100_000 / piece.length));
      const started = performance.now();
      problemWith(html, { label: "Nettoomsättning", value: 4360 });
      assert.ok(performance.now() - started < 1000, `${JSON.stringify(piece)}: ${Math.round(performance.now() - started)} ms`);
    }
  });
});
