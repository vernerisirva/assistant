import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deadlineText } from "../scripts/lib/date-words.mjs";
import { readDeadline } from "../scripts/lib/notice-deadline.mjs";

const timezone = "Europe/Stockholm";
// Sunday 27 December 2026, 19:00 in Stockholm.
const now = new Date("2026-12-27T18:00:00Z");
const read = (value, at = now) => {
  const deadline = readDeadline(value, { now: at, timezone });
  return deadline && deadlineText(deadline);
};
const each = (expected, values, at) => {
  for (const value of values) assert.equal(read(value, at), expected, JSON.stringify(value));
};

describe("a deadline in the forms people and programs write", () => {
  it("reads a day", () => {
    each("Thu 31 Dec 2026", ["2026-12-31", "2026/12/31", "2026.12.31", "20261231", "31.12.2026", "31.12.26", "31. 12. 2026", "31/12/2026", "12/31/2026", "31-12-2026", { date: "2026-12-31" }]);
    each("Thu 31 Dec 2026", ["31 Dec 2026", "31 december 2026", "31. joulukuuta 2026", "31st of December 2026", "31 dec. 2026.", "Dec 31, 2026", "December 31 2026", "Thu 31 Dec 2026", "torsdag den 31 december 2026", "torstaina 31.12.2026"]);
    each("Thu 31 Dec 2026", ["by 31 Dec 2026", "senast den 31 december 2026", "31.12.2026 mennessä", "no later than 2026-12-31", "viimeistään 31.12.2026"]);
    each("Fri 1 Jan 2027", ["1/1/2027"]);
  });

  it("reads a day and a time", () => {
    each("Thu 31 Dec 2026, 12:00", ["2026-12-31 12:00", "2026-12-31T12:00", "2026-12-31T12:00:00", "31.12.2026 klo 12", "31.12.2026 klo 12.00", "31 december 2026 kl. 12.00", "31 Dec 2026 at 12:00", "Dec 31, 2026, 12 pm", "2026-12-31, 12:00"]);
    each("Thu 31 Dec 2026, 17:30", ["2026-12-31 17:30", "31 Dec 2026 5:30 pm", "31.12.2026 17.30"]);
    each("Thu 31 Dec 2026", ["2026-12-31 24:00"]);
  });

  it("puts a time with its own time zone on the user's clock, also when that is another day", () => {
    each("Thu 31 Dec 2026, 12:00", ["2026-12-31T12:00:00+01:00", "2026-12-31T11:00:00Z", "2026-12-31T11:00:00.000Z", "20261231T110000Z", "2026-12-31T13:00:00+02:00", "2026-12-31T06:00:00-05:00", "2026-12-31 13:00 EET", "2026-12-31 11:00 UTC", "2026-12-31 13:00 GMT+2", "2026-12-31T12:00:00+01:00[Europe/Stockholm]", { dateTime: "2026-12-31T12:00:00+01:00", timeZone: "Europe/Stockholm" }]);
    each("Thu 31 Dec 2026, 12:00", [Date.parse("2026-12-31T11:00:00Z"), Date.parse("2026-12-31T11:00:00Z") / 1000]);
    each("Fri 1 Jan 2027, 00:30", ["2026-12-31T23:30:00Z"]);
    each("Fri 2 Jul 2027, 00:30", ["2027-07-01T22:30:00Z"]);
  });

  it("takes a date without its year as the one closest to today, so one that just passed stays passed", () => {
    each("Thu 31 Dec 2026", ["31.12.", "31 Dec", "31/12", "31 december", "torstaina 31.12."]);
    each("Tue 5 Jan 2027", ["5.1.", "5 Jan", "5th of January"]);
    each("Sun 20 Dec 2026", ["20.12.", "20 december"]);
    each("Thu 31 Dec 2026, 12:00", ["31.12. klo 12", "31 Dec, 12:00"]);
  });

  it("reads the month names of all three languages, whole and short", () => {
    const names = [
      ["Jan", "january", "januari", "tammikuuta", "tammi"], ["Feb", "february", "februari", "helmikuuta"], ["Mar", "march", "mars", "maaliskuuta"], ["Apr", "april", "huhtikuuta"],
      ["May", "maj", "toukokuuta"], ["Jun", "june", "juni", "kesäkuuta"], ["Jul", "july", "juli", "heinäkuuta"], ["Aug", "august", "augusti", "elokuuta"],
      ["Sep", "sept", "september", "syyskuuta"], ["Oct", "okt", "october", "oktober", "lokakuuta"], ["Nov", "november", "marraskuuta"], ["Dec", "december", "joulukuuta"],
    ];
    names.forEach(([month, ...others], index) => {
      const expected = deadlineText({ day: `2027-${String(index + 1).padStart(2, "0")}-09`, time: null });
      each(expected, [month, ...others].map((name) => `9 ${name} 2027`));
    });
  });
});

describe("a deadline that isn't certain", () => {
  it("is not guessed", () => {
    each(null, ["5/1/2027", "1/5/2027", "Friday", "tomorrow", "huomenna", "end of January", "nästa vecka", "before 31 Dec 2026", "2026-12-31 before noon", "31.12.2026 12", "12:00", "2026", "soon", "", null, undefined, true, 42, {}, []]);
  });

  it("is not read from a day or a time that doesn't exist, or a weekday that doesn't fit", () => {
    each(null, ["2026-02-30", "2027-02-29", "31.11.2026", "2026-13-01", "0/0/2026", "2026-12-31 25:00", "2026-12-31 12:75", "31 Dec 2026 13 pm", "Fri 31 Dec 2026", "perjantaina 31.12.2026", "9 foo 2026", "2199-01-01"]);
  });
});

describe("when a deadline has passed", () => {
  const passed = (value, at) => readDeadline(value, { now: new Date(at), timezone }).endsAt <= Date.parse(at);

  it("counts a day until the user's midnight", () => {
    assert.equal(passed("2026-12-31", "2026-12-31T22:59:00Z"), false);
    assert.equal(passed("2026-12-31", "2026-12-31T23:00:00Z"), true);
    // In summer the user's midnight is two hours before UTC's.
    assert.equal(passed("2027-07-01", "2027-07-01T21:59:00Z"), false);
    assert.equal(passed("2027-07-01", "2027-07-01T22:00:00Z"), true);
  });

  it("counts the day a clock changes on in full", () => {
    assert.equal(passed("2026-10-25", "2026-10-25T22:59:00Z"), false);
    assert.equal(passed("2026-10-25", "2026-10-25T23:00:00Z"), true);
    assert.equal(passed("2027-03-28", "2027-03-28T21:59:00Z"), false);
    assert.equal(passed("2027-03-28", "2027-03-28T22:00:00Z"), true);
  });

  it("waits for the second of an hour that comes twice", () => {
    // On 25 October 2026 the clock shows 02:30 at 00:30 and again at 01:30 UTC.
    assert.equal(passed("2026-10-25 02:30", "2026-10-25T00:45:00Z"), false);
    assert.equal(passed("2026-10-25 02:30", "2026-10-25T01:30:00Z"), true);
    assert.equal(read("2026-10-25T00:30:00Z"), "Sun 25 Oct 2026, 02:30");
  });

  it("moves a time the clock skips to the one an hour later", () => {
    assert.equal(read("2027-03-28 02:30"), "Sun 28 Mar 2027, 03:30");
    assert.equal(passed("2027-03-28 02:30", "2027-03-28T01:29:00Z"), false);
    assert.equal(passed("2027-03-28 02:30", "2027-03-28T01:30:00Z"), true);
  });
});
