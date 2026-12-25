# Travel & Deals Skill

Hilla's on-demand travel researcher: flights, hotels, city breaks and golf holidays, priced in full with honest labels and real links. Version 1 is research and planning only. It never books or pays, and nothing runs on a schedule.

## Files

- `agents/personal/skills/travel-deals/SKILL.md`: the workflow the personal agent follows. `npm run render:config` copies it to `.openclaw/workspace-personal/skills/travel-deals/`.
- `scripts/travel.mjs`: the helper the skill runs (`npm run --silent travel -- …`).
- `scripts/lib/travel-sources.mjs`: the two live readers, Google Flights and ECB rates.
- `scripts/lib/travel-prices.mjs`: looks a price up on the page it is cited from (`travel -- prices`), with the stock watch's page fetcher and text reader.
- `scripts/lib/travel-evidence.mjs`: the id that ties a price to what was read, and why a price is missing.
- `scripts/lib/travel-deals.mjs`: date sampling, search links, totals, labels, honesty checks and the Telegram reply.
- Capability entries: `travel.*` in `scripts/lib/capabilities.mjs`. Policy: `travelResearch` in `config/approval-policy.json`.

## How the agent finds it

OpenClaw loads skills from `<workspace>/skills`. On the Codex harness the skill list (name, description, path) reaches the model as turn-scoped developer instructions, outside the 32 KiB project-doc budget, and the model reads `SKILL.md` when a request matches. The personal prompt also has a one-line `Travel:` pointer.

Explicit invocation: Telegram commands may only use `a-z`, `0-9` and `_`, so OpenClaw registers the skill as `/travel_deals`. `/skill travel-deals` also works. A typed `/travel-deals` is not a command; it reaches the model as ordinary text.

Check discovery with the Gateway's own CLI and config:

```bash
OPENCLAW_CONFIG_PATH="$PWD/.openclaw/openclaw.json" OPENCLAW_STATE_DIR="$PWD/.openclaw/state" ~/.openclaw/bin/openclaw skills info travel-deals --agent personal
```

## Sources

- Flights: `travel -- flights` makes one GET per route and date to Google Flights' public results page (`/travel/flights?q=…`, which Google's robots.txt allows). The page lists current fares for exact dates and party size, taxes and required fees included. The request sends the same browser User-Agent as OpenClaw's `web_fetch`, because Google serves non-browser clients an "unsupported browser" page. A fare is kept only if its date, trip type and the page's passenger count match the request. A consent, captcha or other redirect stops the run with nothing retried. There are at most 8 lookups per run, 1.5 seconds apart.
- No flights, or none seen: `no_results` only when the page itself says it has no flights, for this very search. A page that is still loading, worded in a new way, or not a results page is `unreadable`; flights without prices are `no_price`; fares on the page that couldn't be read are counted beside the ones that were. Google asks some visitors for a check first. Hilla doesn't answer it: the lookup is `blocked`, and the reply says that this doesn't mean there are no flights.
- Round trips: that page lists departing flights only. Each fare is "From N … round trip total": the outbound flight plus the cheapest return Google pairs with it. Google names the return only after a flight is selected, on `/travel/flights/search` and `/travel/flights/booking`, which robots.txt disallows, so Hilla never sees it. In a check on 16 Oct 2026, the cheapest returns on offer were a 9 to 21 hour layover (airBaltic via Riga), or another airline on a separate ticket (Ryanair out, Norwegian back), and other returns cost up to 1,000 SEK more. So a round-trip cost line carries `"returnFlight": "not_seen"`, and compare shows it as "listed (return flight not seen)", never as a verified trip. Two `--one-way` lookups, one each way, name both flights; compare adds them as two separate tickets.
- Exchange rates: the ECB's daily euro reference rates, fetched by `travel -- compare` when its input says `"fx": "ecb"` (or shown with `travel -- fx`), so no rate is typed by the model. Converted prices are marked approximate.
- Hotels, packages, green fees, bag fees, transfers and climate: the agent's own web search and page reading. `travel -- prices` then reads each page once more and looks for the amount and its currency beside the page's own words for it, on the same line or in the lines of prices right below. It reads public https pages only (never an address on the user's own network), without cookies, follows robots.txt, and retries nothing. Most of these prices are `indicative`. Hotel metasearch pages (Google Hotels, Kayak, Momondo) disallow automated access or need JavaScript, so hotel prices are rarely `verified`.
- No paid travel APIs, no accounts, no browser automation.

## Schedules and convenience

- **Flight data:** each flights cost line carries `flight`, the one flight Google listed: local times at each airport, Google's own duration, stops, layover minutes, and Google's "overnight" and "Separate tickets" marks. Hilla never works a duration out from two clocks, because airports differ in time zone. A round-trip listing's `flight` is its outbound flight. Its return is shown as "Return flight details not verified." and is never filled in.
- **Who may supply it:** `compare` accepts `flight` only on a fare whose Google Flights link it can read. The route and departure date must match that link.
- **Per option, the reply shows:**
  - a **Flights** line: each known flight, and separate tickets "yes" (two bookings, or a marked connection) or "unknown" (a listing);
  - a **Travel** line with the facts worth weighing:
    - early starts (before 07:00, or the user's `preferences.departAfter`);
    - late arrivals (from 22:00 at the destination, or the user's `arriveBefore`), and next-day arrivals;
    - layovers of 3 h or more, or overnight ones;
    - separate-ticket connections;
    - when to be at the airport for a morning flight home;
    - car-hire desk or drop-off hours to check;
    - full days at the destination, the usable hours of the arrival day and the last day (08:00–22:00, less what the airports and a known transfer take, only for flights that are known), and the airport transfer time (with its source, or "not checked");
  - for golf trips, a **Golf days** line. It says whether a round may fit on the arrival day and the last day:
    - "may fit" only when the flight, both `travelTimes` and sourced `golf.daylight` are known;
    - "no round" when even the best case leaves no room (an early flight home always does);
    - otherwise "not checked";
    - and, when both are known, how many golf days there are at most.
  - Golf days assume about 4 h 30 min per round, 2 h at the airport before a flight and 30 min to leave it after landing; the reply says so. Tee times stay unchecked.
  - Each sourced drive time is used both ways, and airport to course is counted via the accommodation. That is never shorter than the direct drive, so a "may fit" stays conservative.
  - A stop Google's label doesn't describe shows as "layover not listed", never as a short connection.
- **Recommendations:** when the recommended option costs more, the note lists what its schedule gives, and only from facts both options have: fewer stops, a later flight home, an earlier landing, more full days, a round where the other has none. No score is computed. Below it the reply names the cheapest option with every price verified, which can be another one, or says that none has.
- **Compatibility:** inputs without `flight`, `travelTimes`, `preferences` or structured daylight work as before, and their replies are unchanged.

## Price labels

`verified` means a concrete price for these dates and this party that the helper read itself, with stated inclusions, source and time. Such a line carries `evidence`, an id made from what was read: price, page, time, dates, party and, for a fare, its flight. `travel -- compare` refuses a verified price without it, and any line changed after it was read, so a mistyped or remembered number can't pass for a read one. (The id catches slips. It isn't a signature.) For a page price, "for these dates and this party" means that the page names both on the price's own line, nearest above it or right below it, with no other dates, years, people or rooms there, and that the same words have no other price beside them. Everything less is `indicative`. What the price includes is the agent's own reading. A Google round trip is a verified listing with an unseen return, so an option built on one is at best "partly indicative". `indicative` covers "from" prices, snippets and season rates. A "from" price is marked as a starting price, and the total resting on it shows as "≥". `estimate` is a stated calculation. `unavailable` means no trustworthy price, and the reply says why when the helper knows: none listed, listed without a price, or a page that couldn't be read. `travel -- compare` also refuses input that would make a number untrue: an exchange rate the helper didn't fetch, a verified label without evidence (for flights: a page that does not confirm the dates, party and that taxes are included), a Google round trip without its `returnFlight` caveat, a Google fare used for another search or flown the wrong way, a flight paid for twice, an unknown cost counted as zero, a stay with no word on hotel taxes, a room price charged per person, a per-person "two sharing" price for a solo traveller without a supplement, a forecast for a trip more than ten days ahead, a saving between two different trips, or prices, savings, availability claims, links or instruction-like page text in free text.

## Limits

- Google Flights is a third-party page, not an API. If its markup changes, lookups come back `unreadable` and the agent falls back to indicative research and search links. When Google asks for a visitor check, flight prices stay unknown until it stops asking.
- Many price pages load their prices in a browser or refuse automated reading. The helper then says so, and a price the agent saw there stays `indicative`.
- Google says its prices come from partners' latest data, refreshed within 24 hours, and should be checked with the provider before booking. A listed fare is evidence of what Google showed, not a held or bookable quote. The airline may also charge in another currency (airBaltic in EUR), so the SEK amount is Google's conversion.
- A round trip's return flight is never seen, and nor is its booking page. A one-way fare whose flight is known is the closest Hilla gets to a complete itinerary.
- Bag rules, hotel prices and package prices come from what pages show at the time. Nothing is held, and prices can change before booking.
- Tee-time availability is never claimed unless the agent saw times on a booking page, and even then nothing is reserved.
