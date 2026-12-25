/**
 * What stands behind a travel price.
 *
 * A price is called verified only when the helper read it itself: a fare from
 * the flights command, or an amount the prices command found beside its name
 * on the page it is cited from (travel-prices.mjs). Such a line carries
 * `evidence`, an id made from the price, its page, its time and whatever else
 * was read. A number that was mistyped, moved to another page or never read
 * doesn't fit its id any more, and compare refuses it. The id shows a slip.
 * It is no protection against a program that wants to forge one.
 *
 * And what wasn't read is not "none": a search that says it has no results, a
 * page without a price and a page that can't be read are told apart (`CAUSES`).
 */
import { createHash } from "node:crypto";

/** Why there is no price. Without one of these, none was found. */
export const CAUSES = Object.freeze({
  no_results: "none listed for this search",
  no_price: "listed without a price",
  unreadable: "its page couldn't be read, which doesn't mean there is none",
});

const FARE = ["item", "label", "status", "cause", "amount", "currency", "per", "source", "checkedAt", "forDates", "forParty", "includes", "excludes", "returnFlight", "flight"];
const PAGE_PRICE = ["status", "cause", "amount", "currency", "source", "checkedAt", "from"];

/** What was read, as an id: `fare-…` for all of a line from the flights command, `page-…` for a price found on a page. */
function evidenceOf(kind, line) {
  // The dates and the party of a price on a page are its own only when the page gives them, which is what verified says.
  const facts = kind === "fare" ? FARE : [...PAGE_PRICE, ...(line.status === "verified" ? ["forDates", "forParty"] : [])];
  const read = Object.fromEntries(facts.map((name) => [name, name === "checkedAt" ? instant(line[name]) : line[name]]));
  return `${kind}-${createHash("sha256").update(canonicalJson(read)).digest("hex").slice(0, 16)}`;
}

/** A line as the helper read it, with the id that says so. */
export const withEvidence = (line, kind = "fare") => ({ ...line, evidence: evidenceOf(kind, line) });

/** Whether a line is still what the helper read: `"fare"` or `"page"`, `null` without evidence, `false` when it doesn't fit. */
export function evidenceKind(line) {
  if (line.evidence === undefined) return null;
  const kind = /^(fare|page)-[0-9a-f]{16}$/.exec(line.evidence)?.[1];
  return kind && evidenceOf(kind, line) === line.evidence ? kind : false;
}

const instant = (value) => (Number.isNaN(Date.parse(value ?? "")) ? null : new Date(value).toISOString());

/** The same JSON for the same content, whatever the order of its keys; what is missing, null and false all say "no". */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value || value === 0 ? value : null);
  const fields = Object.keys(value).filter((key) => value[key] || value[key] === 0).sort();
  return `{${fields.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}
