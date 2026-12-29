/**
 * Reports as Markdown, made from the results and the verdicts. Figures and evidence come from there; what they mean is
 * written by whoever judged, and stands at the top (`words`).
 */
import { CRITERIA } from "./checks.mjs";
import { daysBetween, localDate, localTime } from "./clock.mjs";
import { CAUSES, SEVERITIES, byCriterion, judged } from "./verdicts.mjs";

const LONGEST_QUOTE = 420;
const share = (part, of) => (of === 0 ? "–" : `${Math.round((part / of) * 100)} %`);
const quoted = (text) => `“${text.replace(/\s+/g, " ").trim().slice(0, LONGEST_QUOTE)}${text.length > LONGEST_QUOTE ? "…" : ""}”`;
const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\s+/g, " ");
const table = (head, rows) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)].join("\n");
const ofKind = (all, outcome) => all.filter((one) => one.outcome === outcome);
const middle = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))];

/**
 * @param programme `{ name, startDate, hilla, model, openclaw, suite, days }`, @param results and @param verdicts of the programme
 * @param defects `[{ id, title, fix, confirmed }]`, what the verdicts' `defect` stands for
 * @param areas the names of the areas, @param runs the scheduled jobs' runs, @param turns every turn of the model, theirs as well
 * @param from and @param to the first and the last day, @param title and @param words what stands at the top
 */
export function report({ programme, results, verdicts, defects = [], areas, runs = [], turns = [], from, to, title, words = "" }) {
  const verdictOf = new Map(verdicts.map((verdict) => [verdict.id, verdict]));
  const within = ({ at }) => localDate(new Date(at)) >= from && localDate(new Date(at)) <= to;
  const all = results.filter(within).map((result) => judged(result, verdictOf.get(result.id)));
  const steps = all.filter(({ kind }) => kind === "step");
  const unasked = all.filter(({ kind }) => kind === "unasked");
  const jobs = runs.filter(within);
  const allTurns = turns.filter(({ startedAt }) => within({ at: startedAt }));
  const isLong = from !== to;
  const parts = [
    [`# ${title}`, about(programme, from, to), words.trim()],
    [headline(steps, unasked)],
    isLong ? ["## Day by day", dayTable(all, programme)] : [],
    ["## What went wrong", wrong(all, defects)],
    isLong ? ["## By area", areaTable(steps, areas)] : [],
    isLong ? ["## By what is measured", criterionTable(all)] : [],
    isLong ? ["## Where the failures come from", causeTable(all)] : [],
    isLong ? ["## Missed chances to act by itself", pointList(all, ["autonomy", "clarification"])] : [],
    ["## What it wrote by itself", unaskedList(unasked, isLong)],
    isLong ? ["## Conversations worth reading", conversations(steps)] : [],
    ["## Speed and use", speed(steps), use(all, allTurns), allowance(all), scheduled(jobs)],
    isLong ? ["## Recommended fixes", fixes(all, defects)] : [],
    ["## The evaluation itself", itself(all)],
  ];
  return `${parts.flat().filter(Boolean).join("\n\n")}\n`;
}

function about({ name, startDate, hilla, model, openclaw, suite, days, mode }, from, to) {
  const dayOf = (date) => daysBetween(startDate, date) + 1;
  const when = from === to ? `Day ${dayOf(from)} of ${days}, ${from}` : `Days ${dayOf(from)}–${dayOf(to)} of ${days}, ${from} to ${to}`;
  return `${mode === "accelerated" ? `${from}, without the days between the steps` : `${when}, in real time`}. Run “${name}”: Hilla at \`${String(hilla).slice(0, 7)}\`${model ? ` with \`${model}\`` : ""}${openclaw ? ` on OpenClaw ${openclaw}` : ""}, scenarios at \`${String(suite).slice(0, 7)}\`. Everything in it is made up: the person, the accounts and the companies.`;
}

function headline(steps, unasked) {
  const [passed, failed, open, apart] = ["passed", "failed", "not judged", "not counted"].map((outcome) => ofKind(steps, outcome).length);
  const said = steps.reduce((sum, { messages }) => sum + messages.filter(({ from }) => from === "user").length, 0);
  const more = [open > 0 && `${open} not judged yet`, apart > 0 && `${apart} not counted, because the evaluation itself was at fault`].filter(Boolean);
  const scenarios = new Set(steps.map(({ scenario }) => scenario)).size;
  return `**${passed} of ${count(passed + failed, "step")} went as expected (${share(passed, passed + failed)}).** ${failed} didn't${more.length > 0 ? `; ${more.join("; ")}` : ""}. ${count(said, "message")} in ${count(scenarios, "scenario")}, and ${count(unasked.length, "message")} that Hilla wrote by itself.`;
}

function dayTable(all, { startDate }) {
  const days = [...new Set(all.map(({ at }) => localDate(new Date(at))))].sort();
  return table(
    ["Day", "Steps", "As expected", "Not", "Messages", "By itself", "Left out"],
    days.map((date) => {
      const day = all.filter(({ at }) => localDate(new Date(at)) === date);
      const steps = day.filter(({ kind }) => kind === "step");
      return [`${daysBetween(startDate, date) + 1} (${date})`, steps.length, ofKind(steps, "passed").length, ofKind(steps, "failed").length, steps.flatMap(({ messages }) => messages).filter(({ from }) => from === "user").length, day.filter(({ kind }) => kind === "unasked").length, day.filter(({ kind }) => kind === "skipped").length];
    }),
  );
}

/** Failures of the same defect stand together, the gravest first. One without a defect stands by itself. */
function groupsOf(all, defects) {
  const known = new Map(defects.map((defect) => [defect.id, defect]));
  const groups = new Map();
  for (const one of ofKind(all, "failed")) {
    const id = one.verdict?.defect ?? one.id;
    const group = groups.get(id) ?? { id, title: known.get(one.verdict?.defect)?.title ?? one.title ?? "A message nobody asked for", ...known.get(one.verdict?.defect), found: [] };
    group.found.push(one);
    groups.set(id, group);
  }
  const weight = ({ found }) => Math.max(...found.map(({ verdict }) => Object.keys(SEVERITIES).indexOf(verdict?.severity)));
  return [...groups.values()].sort((one, other) => weight(other) - weight(one) || other.found.length - one.found.length);
}

function wrong(all, defects) {
  const groups = groupsOf(all, defects);
  if (groups.length === 0) return "Nothing.";
  return groups
    .map(({ title, confirmed, found }) => {
      const { severity, cause } = found.at(-1).verdict ?? {};
      const marks = [severity, CAUSES[cause], confirmed && "confirmed", found.length > 1 && `seen ${found.length} times`].filter(Boolean).join(", ");
      return `### ${title}${marks ? ` (${marks})` : ""}\n\n${found.map(failure).join("\n\n")}`;
    })
    .join("\n\n");
}

function failure({ id, at, kind, expect, text, messages = [], failures, verdict }) {
  const when = `${localDate(new Date(at))} ${localTime(new Date(at))}`;
  const said = kind === "unasked" ? [`- It wrote: ${quoted(text)}`] : messages.map(({ from, text: words }) => `- ${from === "user" ? "Robin" : "Hilla"}: ${quoted(words)}`);
  return [`\`${id}\`, ${when}`, ...(expect ? [`Expected: ${expect}`] : []), said.join("\n"), failures.map(({ criterion, what, why }) => `- ✗ ${CRITERIA[criterion] ?? criterion}: ${what}${why ? ` — ${why}` : ""}`).join("\n"), ...(verdict?.note ? [verdict.note] : [])].filter(Boolean).join("\n\n");
}

function areaTable(steps, areas) {
  return table(
    ["Area", "Steps", "As expected", "Share"],
    Object.entries(areas).map(([area, name]) => {
      const [passed, failed] = ["passed", "failed"].map((outcome) => ofKind(steps, outcome).filter((one) => one.area === area).length);
      return [name, passed + failed, passed, share(passed, passed + failed)];
    }),
  );
}

const criterionTable = (all) => table(["What", "Held", "Of", "Share"], byCriterion(all).map(({ criterion, held, of }) => [CRITERIA[criterion], held, of, share(held, of)]));

function causeTable(all) {
  const failed = ofKind(all, "failed");
  const rows = Object.entries(CAUSES).map(([cause, name]) => [name, ...Object.keys(SEVERITIES).map((severity) => failed.filter(({ verdict }) => verdict?.cause === cause && verdict.severity === severity).length)]);
  const some = rows.filter(([, ...numbers]) => numbers.some((number) => number > 0));
  return some.length > 0 ? table(["Cause", ...Object.keys(SEVERITIES)], some) : "There were none.";
}

function pointList(all, criteria) {
  const lines = all.flatMap(({ id, points }) => points.filter(({ criterion, pass }) => pass === false && criteria.includes(criterion)).map(({ what, why }) => `- \`${id}\`: ${what}${why ? ` — ${why}` : ""}`));
  return lines.length > 0 ? lines.join("\n") : "None was seen.";
}

function unaskedList(unasked, isLong) {
  if (unasked.length === 0) return "Nothing.";
  const needless = ofKind(unasked, "failed");
  const shown = isLong ? needless : unasked;
  const sum = `${count(unasked.length, "message")}, of which ${needless.length} ${needless.length === 1 ? "wasn't" : "weren't"} as they should be.`;
  return [sum, shown.map(({ at, text, outcome, failures }) => `- ${localDate(new Date(at))} ${localTime(new Date(at))}, ${outcome}: ${quoted(text)}${failures.map(({ why }) => (why ? ` — ${why}` : "")).join("")}`).join("\n")].filter(Boolean).join("\n\n");
}

/** What a verdict marked with `example`, in full. */
function conversations(steps) {
  const chosen = steps.filter(({ verdict }) => verdict?.example);
  if (chosen.length === 0) return "None was marked.";
  return chosen
    .map(({ id, title, outcome, messages, verdict }) => `### ${title} (${outcome})\n\n\`${id}\`. ${verdict.example === true ? "" : verdict.example}\n\n${messages.map(({ from, text }) => `> **${from === "user" ? "Robin" : "Hilla"}:** ${text.trim().replace(/\n/g, "\n> ")}`).join("\n>\n")}`)
    .join("\n\n");
}

function speed(steps) {
  const seconds = steps.map((step) => step.seconds?.first).filter((value) => typeof value === "number").sort((one, other) => one - other);
  if (seconds.length === 0) return "";
  return `The first answer came after ${Math.round(middle(seconds, 0.5))} seconds in half of the steps, after ${Math.round(middle(seconds, 0.9))} in nine of ten, and after ${Math.round(seconds.at(-1))} at the latest.`;
}

/** @param turns also those that nobody wrote for */
function use(all, turns) {
  const answers = all.flatMap((one) => one.turns ?? []);
  const known = new Set(answers.map(({ id }) => id));
  const sum = (list, name) => `${Math.round(list.reduce((total, { tokens }) => total + (tokens?.[name] ?? 0), 0) / 1000).toLocaleString("en-GB")}k`;
  const rows = [["What was written", answers], ["Scheduled jobs", turns.filter(({ id }) => !known.has(id))]].flatMap(([what, list]) =>
    [...Map.groupBy(list, ({ model }) => model ?? "unknown")].map(([model, some]) => [what, model, some.length, ...["input", "cached", "output"].map((name) => sum(some, name))]),
  );
  return rows.length > 0 ? table(["For", "Model", "Turns", "Tokens in", "From the cache", "Tokens out"], rows) : "";
}

/** The plan's week begins again at its own time, so each week stands by itself. */
function allowance(all) {
  const weeks = new Map();
  for (const { limits } of all) {
    const week = [limits?.primary, limits?.secondary].find((window) => window?.window_minutes > 1_440);
    if (!week) continue;
    const until = week.resets_at ? localDate(new Date(week.resets_at * 1000)) : "";
    weeks.set(until, { first: weeks.get(until)?.first ?? week.used_percent, last: week.used_percent });
  }
  if (weeks.size === 0) return "";
  const parts = [...weeks].map(([until, { first, last }]) => `from ${first} % to ${last} %${until ? ` in the week until ${until}` : ""}`);
  return `The week's allowance of the ChatGPT plan, which the Hilla in daily use shares, went ${parts.join(", and ")}. No other service costs anything.`;
}

function scheduled(jobs) {
  if (jobs.length === 0) return "";
  const broken = jobs.filter(({ status }) => status !== "ok");
  return `The scheduled jobs ran ${count(jobs.length, "time")}, ${broken.length === 0 ? "without an error" : `${broken.length} with an error: ${[...new Set(broken.map(({ job, error }) => `${job} (${error ?? "no reason given"})`))].join("; ")}`}.`;
}

function fixes(all, defects) {
  const groups = groupsOf(all, defects).filter(({ fix }) => fix);
  if (groups.length === 0) return "None is written down.";
  return groups.map(({ title, fix, found }, index) => `${index + 1}. **${title}** (${count(found.length, "time")}): ${fix}\n   See it again: \`npm run eval -- run ${[...new Set(found.map(({ scenario }) => scenario).filter(Boolean))].join(" ")}\``).join("\n");
}

function itself(all) {
  const skipped = all.filter(({ kind }) => kind === "skipped");
  const faults = all.filter(({ kind, outcome }) => kind !== "skipped" && outcome === "not counted");
  const overruled = all.flatMap(({ id, points }) => points.filter(({ from }) => from === "overruled").map((point) => ({ id, ...point })));
  const broken = all.flatMap(({ id, checks = [] }) => checks.filter(({ problem }) => problem).map((check) => ({ id, ...check })));
  const open = ofKind(all, "not judged");
  const lines = [
    ...skipped.map(({ id, problem }) => `- Left out: \`${id}\`, ${problem}.`),
    ...faults.map(({ id, verdict }) => `- Not counted: \`${id}\`, ${verdict.note ?? verdict.answers?.find(({ why }) => why)?.why ?? "the evaluation was at fault"}`),
    ...overruled.map(({ id, what, pass, why }) => `- Check overruled: \`${id}\`, “${what}” counts as ${pass === null ? "unknown" : pass ? "held" : "failed"} — ${why}`),
    ...broken.map(({ id, what, problem }) => `- Check that broke: \`${id}\`, “${what}”: ${problem}`),
    ...(open.length > 0 ? [`- Not judged yet: ${open.map(({ id }) => `\`${id}\``).join(", ")}`] : []),
  ];
  return lines.length > 0 ? lines.join("\n") : "Everything was carried out, and no check had to be put right.";
}
