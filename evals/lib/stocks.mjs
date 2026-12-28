/**
 * The public sites that Hilla's stock watch reads, for two invented companies: Kvistbo Instrument, which publishes through
 * MFN, and Ljungvik Energi, which publishes through Cision. No listed company has these names. The feeds are those of the
 * repository's own fixture (tests/fixtures/stock-world.mjs), which has them as the real sites write them; the register, the
 * companies' pages and the texts of releases and articles are added here.
 */
import { createStockWorld, isin, SITES } from "../../tests/fixtures/stock-world.mjs";

const REGISTER = "registers.esma.europa.eu";
const PAPER = "news.example";
export const STOCK_HOSTS = Object.freeze([...Object.values(SITES), REGISTER, PAPER]);

const KVISTBO = Object.freeze({ slug: "kvistbo", name: "Kvistbo Instrument", isin: isin("SE000000002"), listedAs: "KVISTBO INSTRUMENT, AB SER. B", short: "KVISTBO/SH B" });
const LJUNGVIK = Object.freeze({ slug: "ljungvik-energi", name: "Ljungvik Energi", isin: isin("SE000000009"), listedAs: "LJUNGVIK ENERGI AB", short: "LJUNGVIK/SH" });

export const emptyStocks = () => ({
  notices: [],
  mfn: [{ id: "inbjudan", title: "Kvistbo Instrument AB: Invitation to presentation", at: "2025-10-16T07:00:00Z", body: "Kvistbo Instrument presents its report on 24 October." }],
  cision: [{ id: "inbjudan", newsroom: LJUNGVIK.slug, title: "Ljungvik Energi AB: Inbjudan till presentation", at: "2025-10-16T07:00:00Z", body: "Ljungvik Energi presenterar sin rapport den 24 oktober." }],
  news: [],
  calendar: [["2027-02-12", "08:00", "Year-end report 2026"]],
  outages: {},
});

const html = (title, body) => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><article><h1>${title}</h1>${body.split("\n").map((line) => `<p>${line}</p>`).join("")}</article></body></html>`;

export function createStocks({ state, save = () => {}, now = () => new Date() }) {
  const world = createStockWorld();
  world.now = now;
  world.isins = [KVISTBO.isin];
  world.atMfn = { slug: KVISTBO.slug, name: KVISTBO.name, tickers: ["XSTO:KVIST B"] };
  world.newsrooms = { [LJUNGVIK.slug]: `${LJUNGVIK.name} AB` };

  /** What the fixture doesn't have. */
  function own(url) {
    if (url.pathname === "/robots.txt") return null;
    if (url.host === REGISTER) {
      const asked = (url.searchParams.get("q") ?? "").toLowerCase();
      const docs = [KVISTBO, LJUNGVIK]
        .filter((company) => asked.includes(company.isin.toLowerCase()) || asked.includes(`gnr_full_name:${company.name.split(" ")[0].toLowerCase()}`) || asked.includes(`gnr_full_name:${company.name.split(" ")[1].toLowerCase()}`))
        .map((company) => ({ isin: company.isin, mic: "XSTO", gnr_full_name: company.listedAs, gnr_short_name: company.short, gnr_cfi_code: "ESVUFR", gnr_notional_curr_code: "SEK", status: "UNCH" }));
      return JSON.stringify({ response: { numFound: docs.length, start: 0, docs } });
    }
    const text = [
      [SITES.mfnPages, `/a/${KVISTBO.slug}/`, state.mfn],
      [SITES.cision, `/${LJUNGVIK.slug}/r/x,c`, state.cision],
      [PAPER, "/", state.news],
    ].flatMap(([host, start, list]) => (url.host === host && url.pathname.startsWith(start) ? list.filter(({ id }) => id === decodeURIComponent(url.pathname.slice(start.length))) : []))[0];
    return text ? html(text.title, text.body ?? "") : null;
  }

  return {
    state,
    async answer(url) {
      Object.assign(world.releases, { mfn: state.mfn, cision: state.cision });
      Object.assign(world, { news: state.news, calendar: state.calendar, broken: new Map(Object.entries(state.outages)) });
      world.notices.main = state.notices;
      try {
        const text = state.outages[url.host] ? null : own(url);
        if (text !== null) return { status: 200, headers: { "content-type": text.startsWith("{") ? "application/json" : "text/html; charset=utf-8" }, body: text };
        // The fixture has its own name in two addresses.
        const response = await world.fetch(url.toString().replace(`/all/a/${KVISTBO.slug}`, "/all/a/example"));
        const body = (await response.text()).replaceAll("/a/example/", `/a/${KVISTBO.slug}/`).replaceAll("MFN.se &gt; Example", `MFN.se &gt; ${KVISTBO.name}`);
        return { status: response.status, headers: Object.fromEntries(response.headers), body };
      } catch {
        return { status: 504 };
      }
    },
    /** Something happens at a source: `kind` is notices, mfn, cision or news, and `entry` has an `id`, a `title` and a `body`. */
    publish(kind, entry) {
      state[kind].push({ at: now().toISOString(), ...(kind === "cision" ? { newsroom: LJUNGVIK.slug } : {}), ...entry });
      save();
    },
    /** @param status what the site answers from now on, or null when it works again */
    outage(host, status) {
      if (status === null) delete state.outages[host];
      else state.outages[host] = status;
      save();
    },
    close: () => world.cleanup(),
  };
}
