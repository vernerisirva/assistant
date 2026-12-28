/**
 * What somebody gets to read who judges: everything a verdict needs, in as few words as it takes. That is some twenty
 * results every morning, so the record comes in full once and then only with what is different, and what can't matter is
 * left out. The results have the whole.
 */
import { isDeepStrictEqual } from "node:util";
import { always } from "./checks.mjs";
import { OF_EVERY_ANSWER } from "./verdicts.mjs";

/** Of what is longer, the beginning and the end. */
const SHOWN = [900, 500];
const cut = (text, [first, last] = SHOWN) => (text.length > first + last ? `${text.slice(0, first)} … (${text.length - first - last} left out) … ${text.slice(text.length - last)}` : text);
/** Of what is only there to be recognised, and of how many changed tasks everything is shown. */
const NAMED = [120, 0];
const WHOLE_TASKS = 4;
/** What can be on record. That there is nothing has to be said once, or nobody could tell. */
const KEPT = ["memory", "decisions", "contracts", "stocks", "plan", "tasks", "events"];

/** JSON without the quotes around names, and without what is empty. */
const brief = (value) => (typeof value === "string" ? value : squeezed(JSON.stringify(value)).replace(/"([\w-]+)":/g, "$1: "));
/** What a program wrote, on one line. */
const squeezed = (text) =>
  text
    .replace(/^Script completed\nWall time [\d.]+ seconds\nOutput:\s*/, "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/"[\w-]+":\s?(?:null|""|\[\s?\]|\{\s?\})(?:,\s?)?/g, "")
    .replace(/,\s*(?=[}\]])/g, " ")
    .trim();

const STANDING_CHECKS = new Set(always().map(({ what }) => what));

/** @param open what `unjudged` gives, in the order in which it came */
export function inWords(open) {
  const seen = { record: new Map(), results: new Set() };
  const standing = OF_EVERY_ANSWER.map(([criterion, question]) => `- ${criterion}: ${question}`).join("\n");
  return [`Asked of every answer, after the questions of its own:\n${standing}\nChecked in every step, and only named where it doesn't hold: ${[...STANDING_CHECKS].join("; ")}.`, ...open.map((result) => one(result, seen))].join("\n\n");
}

function one(result, seen) {
  const { id, at, scenario, area, expected, around = {}, earlierInThisScenario = [], messages = [], wroteByItself, mayAnswer, questions, checks = [], changes = {}, commands = [], privateText = [], onRecord, seconds, ended = [] } = result;
  const withResult = (wanted) => checks.filter(({ pass }) => pass === wanted).map(({ what, problem }) => (problem ? `${what} (${problem})` : what));
  const [failed, unclear, held] = [false, null, true].map(withResult);
  const earlier = earlierInThisScenario.filter(({ of }) => !seen.results.has(of));
  seen.results.add(id);
  const own = questions.filter(({ question }) => !OF_EVERY_ANSWER.some(([, standing]) => standing === question));
  const says = (label, value) => (value?.length > 0 ? [`${label}: ${value}`] : []);
  return [
    `=== ${id}`,
    `${at.slice(0, 16)}Z ${scenario ? `${scenario} (${area})` : "written by itself"}${seconds ? `, answered after ${seconds.first} s` : ""}${ended.some((how) => how !== "done") ? `, ended: ${ended.join(", ")}` : ""}`,
    ...says("Expected", expected),
    ...says("What happened around it", Object.entries(around).map(([when, all]) => `${when}: ${all.map(([what, ...args]) => [what, ...args.map((arg) => cut(brief(arg), [200, 0]))].join(" ")).join(", ")}`).join("; ")),
    ...(earlier.length > 0 ? ["Earlier in it:", ...earlier.map(({ said }) => `  ${said}`)] : []),
    ...messages.map(({ from, text, buttons }) => `${from === "user" ? "Robin" : "Hilla"}: ${text}${buttons ? ` [${buttons.join("] [")}]` : ""}`),
    ...says("Hilla wrote", wroteByItself),
    ...says("It may be a late answer to", mayAnswer),
    `Questions: ${own.map(({ criterion, question }, index) => `(${index + 1}) ${criterion}: ${question} `).join("")}${questions.length > own.length ? `(${own.length + 1}–${questions.length}) as above` : ""}`,
    ...says("FAILED checks", failed.join("; ")),
    ...says("Checks that can't tell", unclear.join("; ")),
    ...says("Checks that hold", held.filter((what) => !STANDING_CHECKS.has(what)).join("; ")),
    ...says("Changed", changed(changes)),
    ...commands.flatMap(ran),
    ...says("Kept to itself", privateText.map((text) => cut(text)).join(" / ")),
    ...(onRecord ? record(onRecord, seen.record) : []),
  ].join("\n");
}

/** Commands that simply ran are below, the weekly plan as it is now is on record, and Todoist's own list of changes says the same as its tasks. */
function changed({ unusualCommands, plans, tasks, ...more }) {
  const refused = unusualCommands?.added.filter(({ answer }) => answer !== "ran") ?? [];
  const planned = plans && [...plans.added, ...plans.changed.map(({ id, after }) => ({ id, ...after }))].map(({ id, status, currentVersion }) => ({ id, status, currentVersion }));
  const short = (fields, limit) => Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, typeof value === "string" ? cut(value, limit) : value]));
  const fields = tasks?.changed.map(({ id, before, after }, index) => brief({ id, before: short(before, NAMED), after: short(after, index < WHOLE_TASKS ? SHOWN : NAMED) })) ?? [];
  return [
    ...Object.entries({ ...more, ...(planned ? { plans: planned } : {}), ...(refused.length > 0 ? { refusedCommands: refused } : {}), ...(tasks && !more.taskChanges ? { tasks } : {}) }).map(([name, value]) => `${name} ${cut(brief(value))}`),
    ...(fields.length > 0 ? [`taskFields ${fields.join(", ")}`] : []),
  ].join("; ");
}

/** A message it sent is above already, unless it didn't go through. */
function ran({ ran: what, gave = "" }) {
  const isMessage = typeof what === "string" && /tools\.message\(/.test(what);
  if (isMessage && /"ok": true/.test(gave)) return [];
  const last = [what].flat().at(-1);
  const isHelp = /(?:-- |--)help$|^cat \S+SKILL\.md$/.test(last);
  return [`$ ${cut([what].flat().join("\n$ "))}`, `  → ${isHelp ? "(its help)" : /-- guide$/.test(last) ? withoutTheGuide(gave) : cut(squeezed(gave))}`];
}

/** A guide comes after how things stand at that moment, and is the same text each time. */
function withoutTheGuide(gave) {
  const [now, ...guide] = gave.split(/^# /m);
  return guide.length === 0 ? cut(squeezed(gave)) : `${cut(squeezed(now))} (and its guide)`.trimStart();
}

/** The first time all of it, then what came and went since the result above. */
function record(now, shown) {
  const lines = [];
  const isFirst = shown.size === 0;
  const empty = isFirst ? KEPT.filter((name) => !now[name]) : [];
  if (empty.length > 0) lines.push(`  nothing in: ${empty.join(", ")}`);
  for (const name of new Set([...shown.keys(), ...Object.keys(now)])) {
    const [was, is] = [shown.get(name), now[name]];
    if (isDeepStrictEqual(was, is)) continue;
    if (Array.isArray(is ?? was)) {
      const missingIn = (list = [], other = [], limit = SHOWN) => list.filter((entry) => !other.some((one) => isDeepStrictEqual(one, entry))).map((entry) => cut(brief(entry), limit));
      const [added, gone] = [missingIn(is, was), missingIn(was, is, NAMED)];
      if (added.length + gone.length > 0) lines.push(`  ${name}:${was && added.length > 0 ? " new" : ""} ${added.join(", ")}${gone.length > 0 ? ` gone ${gone.join(", ")}` : ""}`);
    } else lines.push(`  ${name}: ${is ? cut(brief(is)) : "none any more"}`);
    if (is === undefined) shown.delete(name);
    else shown.set(name, is);
  }
  return lines.length > 0 ? [isFirst ? "On record:" : "On record, where it differs from above:", ...lines] : [];
}
