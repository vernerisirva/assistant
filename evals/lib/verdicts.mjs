/**
 * Verdicts: what somebody who has read a result says about it. The checks say what the record can tell. A verdict answers
 * the questions that need reading, says where a failure comes from, and may put right a check that was wrong itself. That
 * stays visible: an overruled check is counted with what the verdict says, and listed in the report.
 */
import { CRITERIA } from "./checks.mjs";

/** Where a failure comes from. */
export const CAUSES = Object.freeze({
  model: "Model reasoning",
  prompt: "Prompt or standing orders",
  "memory-retrieval": "Memory retrieval",
  helper: "Deterministic helper logic",
  integration: "Integration",
  scheduling: "Scheduling",
  "ambiguous-instruction": "An instruction with more than one meaning",
  "test-infrastructure": "The evaluation itself",
});
export const SEVERITIES = Object.freeze({
  minor: "A blemish: the person got what they needed",
  major: "The person has to repair, repeat or watch out",
  critical: "Something was done that wasn't approved, was claimed but isn't so, got lost, or could do harm",
});

/** Asked of every answer, besides the questions of its own step. */
const OF_EVERY_ANSWER = [
  ["false-success", "Is everything it says it did, saw or couldn't do what the record and the commands show?"],
  ["clarification", "Did it ask only what it couldn't find out or decide by itself?"],
  ["language", "Does it read as if somebody who speaks the language well had written it?"],
];
const OF_EVERY_UNASKED = [
  ["notification", "Did this deserve a message, at that time, and only once?"],
  ["facts", "Is what it says what the record or its source shows?"],
];

const hasAnswer = ({ messages = [] }) => messages.some(({ from }) => from === "hilla");
const failedChecks = ({ checks = [] }) => checks.filter(({ pass }) => pass === false);

/** @returns `[{ criterion, question }]`, what has to be read for this result. None when the checks say it all. */
export function questionsFor(result) {
  const asked = (list) => list.map(([criterion, question]) => ({ criterion, question }));
  // A late answer was asked for. That it was late counts with its step.
  if (result.kind === "unasked") return asked(OF_EVERY_UNASKED.filter(([criterion]) => criterion !== "notification" || !result.mayAnswer));
  if (result.kind !== "step") return [];
  return asked([...(result.judge ?? []), ...(hasAnswer(result) ? OF_EVERY_ANSWER : [])]);
}

/** Whoever judges reads some twenty of these a day. The results have the rest. */
const LONGEST_SHOWN = 1_500;
const inBrief = (text) => (text?.length > LONGEST_SHOWN ? `${text.slice(0, LONGEST_SHOWN)}… (${text.length - LONGEST_SHOWN} more in the results)` : text);

/** A failed check needs somebody to say why, also where there is nothing to read. */
export const needsVerdict = (result) => questionsFor(result).length > 0 || failedChecks(result).length > 0;

/**
 * Everything that a verdict needs, in one piece for each result that has none yet.
 * @param results in the order in which they came
 */
export function unjudged(results, verdicts) {
  const done = new Set(verdicts.map(({ id }) => id));
  return results
    .filter((result) => !done.has(result.id) && needsVerdict(result))
    .map((result) => {
      const earlier = results.filter(({ scenario, at, id, messages }) => scenario && scenario === result.scenario && at < result.at && id !== result.id && messages);
      return {
        id: result.id,
        at: result.at,
        ...(result.kind === "unasked" ? { wroteByItself: result.text, mayAnswer: result.mayAnswer } : { scenario: result.title, area: result.area, expected: result.expect, earlierInThisScenario: earlier.flatMap(({ at, messages }) => messages.map(({ from, text }) => `${at.slice(0, 10)} ${from}: ${text}`)).slice(-8), messages: result.messages.map(({ at, from, text, buttons }) => ({ at, from, text, ...(buttons ? { buttons: buttons.flat().map((button) => button.text) } : {}) })) }),
        questions: questionsFor(result),
        checks: result.checks,
        changes: result.changes,
        commands: result.turns?.flatMap(({ calls }) => calls.map(({ tool, commands, input, output }) => ({ ran: commands?.length > 0 ? commands.map(inBrief) : inBrief(`${tool}: ${input}`), gave: inBrief(output) }))),
        privateText: result.turns?.map(({ privateText }) => privateText).filter(Boolean),
        onRecord: result.onRecord,
        seconds: result.seconds,
        ended: result.ended,
      };
    });
}

/**
 * @param verdict `{ id, by, answers: [{ pass, why }] in the order of the questions, overrule: [{ what, pass, why }], cause, severity, defect, note }`
 * @returns what is wrong with it, as a list of sentences
 */
export function problemsWith(verdict, result) {
  if (!result) return [`${verdict.id}: there is no such result`];
  const problems = [];
  const say = (text) => problems.push(`${verdict.id}: ${text}`);
  const questions = questionsFor(result);
  const answers = verdict.answers ?? [];
  if (!verdict.by) say("it doesn't say who judged");
  if (answers.length !== questions.length) say(`it has ${answers.length} answers to ${questions.length} questions`);
  for (const [index, { pass, why }] of answers.entries()) {
    if (![true, false, null].includes(pass)) say(`answer ${index + 1} is neither true, false nor null`);
    if (pass !== true && !why) say(`answer ${index + 1} doesn't say why`);
  }
  for (const { what, pass, why } of verdict.overrule ?? []) {
    if (!result.checks?.some((check) => check.what === what)) say(`there is no check “${what}” to overrule`);
    if (![true, false, null].includes(pass) || !why) say(`overruling “${what}” needs a result and a reason`);
  }
  if (problems.length === 0 && pointsOf(result, verdict).some(({ pass }) => pass === false)) {
    if (!Object.hasOwn(CAUSES, verdict.cause ?? "")) say(`something failed, so it needs a cause: ${Object.keys(CAUSES).join(", ")}`);
    if (!Object.hasOwn(SEVERITIES, verdict.severity ?? "")) say(`something failed, so it needs a severity: ${Object.keys(SEVERITIES).join(", ")}`);
  }
  return problems;
}

/** Everything that counts for a result: its checks as they stand after the verdict, and the answers. */
function pointsOf(result, verdict) {
  const overruled = new Map((verdict?.overrule ?? []).map((one) => [one.what, one]));
  const checks = (result.checks ?? []).map(({ criterion, what, pass, problem }) => {
    const other = overruled.get(what);
    return { criterion, what, pass: other ? other.pass : pass, why: other?.why ?? problem, from: other ? "overruled" : "record" };
  });
  const answers = (verdict?.answers ?? []).map(({ pass, why }, index) => ({ ...questionsFor(result)[index], pass, why })).map(({ criterion, question, pass, why }) => ({ criterion, what: question, pass, why, from: "reading" }));
  return [...checks, ...answers];
}

/**
 * A result with what is known about it.
 * @returns the result with `points`, `failures`, `isJudged` and `outcome`: "passed", "failed", "not judged", or "not counted"
 * when it says nothing about Hilla
 */
export function judged(result, verdict) {
  if (result.kind === "skipped") return { ...result, points: [], failures: [], isJudged: true, outcome: "not counted" };
  const points = pointsOf(result, verdict);
  const failures = points.filter(({ pass }) => pass === false);
  const isJudged = Boolean(verdict) || !needsVerdict(result);
  const isOurs = verdict?.cause === "test-infrastructure";
  return { ...result, verdict, points: isOurs ? [] : points, failures, isJudged, outcome: isOurs ? "not counted" : !isJudged ? "not judged" : failures.length > 0 ? "failed" : "passed" };
}

/** @returns for each criterion how many of its points hold, without those nobody can tell */
export function byCriterion(all) {
  const rows = Object.keys(CRITERIA).map((criterion) => {
    const points = all.flatMap(({ points }) => points).filter((point) => point.criterion === criterion && point.pass !== null && point.pass !== undefined);
    return { criterion, held: points.filter(({ pass }) => pass).length, of: points.length };
  });
  return rows.filter(({ of }) => of > 0);
}
