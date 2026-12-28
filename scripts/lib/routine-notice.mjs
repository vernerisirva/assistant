/**
 * What a scheduled routine sends for its findings: each one as What changed,
 * Why it matters and Decision needed, with its deadline and source, or
 * NO_REPLY, which the Gateway's cron delivery never posts.
 *
 * Nobody asked for that message, so two mistakes count: noise, and something
 * that mattered and never came. A finding is therefore left out only for what
 * it is: planned in Todoist already, nothing the user has to do, too late,
 * sent before, or settled by them. Never for how it is written. What the assistant can put right
 * (a missing part, a source it didn't name, a date that can be two days) goes
 * back to it once (`problems`). What is still wrong after that is sent as far
 * as it goes, and the notice says what isn't known. Each reason for leaving
 * something out has a code, for the log (routine-log.mjs).
 *
 * This reads what a finding says about itself. A plan told as if it were news,
 * with a source outside Todoist, still passes: that judgement is the
 * assistant's.
 */
import { deadlineText } from "./date-words.mjs";
import { privateReason } from "./decision-record.mjs";
import { daysBetween, localDay, readDeadline } from "./notice-deadline.mjs";
import { maskCredentialShapes } from "./redact.mjs";
import { cleanLine, comparableText } from "./text-safety.mjs";
import { inLanguage, t } from "./wording.mjs";

/** What may make a scheduled routine write to the user. A plan already in Todoist is none of these. */
export const ATTENTION_KINDS = Object.freeze(["decision", "change", "deadline", "approval", "conflict", "failure", "opportunity", "risk"]);

export const NOTICE_LIMITS = Object.freeze({ items: 3, whatChanged: 300, whyItMatters: 300, decision: 240, source: 200, deadlineWords: 80 });

const PARTS = ["whatChanged", "whyItMatters", "decision"];
const KIND_NAMES = new Map([["problem", "risk"], ["warning", "risk"]]);
// What these name is planned already or needs nobody.
const NO_NEWS = /^(?:reminders?|recaps?|summar(?:y|ies)|priorit(?:y|ies)|tasks?|to-?dos?|plans?|workouts?|meals?|tips?|motivation|status|info|check-?ins?|greetings?)$/;
// The user has to have done something by the deadline: once it has passed, there is nothing left to ask. Nor is there when
// they have settled the matter. A change, a failure or a risk is news also then.
const ENDS_WITH_DEADLINE = new Set(["decision", "deadline", "approval", "opportunity"]);
// The calendar itself says whether two events still clash, and a connection whether it works. The rest stays open until it is settled.
const STAYS_OPEN = new Set([...ENDS_WITH_DEADLINE, "change", "risk"]);
// These can come from Todoist or from Hilla's own work. For any other kind that source means it is planned already.
const FROM_WITHIN = new Set(["failure", "approval", "conflict"]);
// A date further back than this is more often a wrong year than an old deadline.
const LONG_PASSED_DAYS = 60;

/**
 * @param findings `{ items: [...] }` as the assistant wrote it
 * @param sent earlier findings the user has seen: `{ day, whatChanged, deadline }`
 * @param owed what Hilla itself waits for, which is added to the findings: `{ whatChanged, whyItMatters, decision }`, or
 *   null when that isn't known
 * @param isSettled `(finding)`, whether the user has settled what it is about, or put it off (decision-match.mjs)
 * @param final the assistant has had its chance to correct this
 * @param language the one the user reads
 * @returns `text` to send; `problems`, what to correct first, as lines (empty when `final`); `included`, `dropped` with
 *   reasons, and `findings`, what the text holds, for the log, with the `decision` where that stays open until it is settled
 */
export function buildRoutineNotice(routineId, findings, { timezone, now = new Date(), sent = [], owed = null, isSettled = () => false, final = false, language }) {
  if (!findings || typeof findings !== "object" || !Array.isArray(findings.items)) {
    throw new Error('Findings must be a JSON object like {"items": []}.');
  }

  const context = { now, timezone, today: localDay(now.getTime(), timezone), owed, sent, isSettled, final };
  const checked = findings.items.map((raw, index) => ({ index, ...checkFinding(raw, context) }));
  const problems = checked.filter(({ leftOut, fixes }) => !leftOut && fixes.length > 0);

  // What Hilla itself waits for is known here, so it doesn't depend on the assistant noticing it.
  const included = (owed ?? [])
    .map((entry) => ({ ...entry, kind: "approval", source: "", deadline: null, outside: false, reasons: [] }))
    .filter((item) => !repeatOf(item, { ...context, included: [] }));
  const dropped = [];
  for (const { index, item, leftOut, fixes } of checked) {
    const reason = leftOut ?? (fixes.length > 0 && !canGo(item) ? fixes[0] : null) ?? repeatOf(item, { ...context, included });
    if (reason) dropped.push({ index, kind: item?.kind ?? null, reasons: [reason.code], problems: [reason.text] });
    else included.push({ ...item, reasons: fixes.map(({ code }) => code) });
  }

  return {
    routineId,
    text: included.length > 0 ? inLanguage(language, () => noticeText(included)) : "NO_REPLY",
    included: included.length,
    dropped,
    problems: final ? [] : problems.map(({ index, item, fixes }) => `Finding ${index + 1}${item?.kind ? ` (${item.kind})` : ""}: ${fixes.map(({ text }) => text).join("; ")}.`),
    findings: included.map(({ kind, whatChanged, deadline, decision, outside, reasons }) => ({ kind, whatChanged, deadline: deadline?.day ?? null, decision: outside && staysOpen({ kind, whatChanged, decision }) ? decision : "", reasons })),
  };
}

/** What a finding holds, and either why it is left out (`leftOut`) or what the assistant should correct in it (`fixes`). */
function checkFinding(raw, { now, timezone, today, owed, isSettled, final }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { item: null, leftOut: null, fixes: [problem("shape", "not an object")] };

  const written = String(raw.kind ?? "").trim().toLowerCase();
  const text = (field) => maskCredentialShapes(cleanLine([raw[field]].flat().filter((part) => ["string", "number"].includes(typeof part)).join("; "), { markup: true }));
  const item = { kind: KIND_NAMES.get(written) ?? written, whatChanged: text("whatChanged"), whyItMatters: text("whyItMatters"), decision: text("decision"), source: text("source"), deadline: null, outside: false };
  const fixes = [];
  const fix = (code, words) => fixes.push(problem(code, words));
  const leftOut = (code, words) => ({ item, leftOut: problem(code, words), fixes });
  const known = ATTENTION_KINDS.includes(item.kind);
  const kinds = `kind must be ${ATTENTION_KINDS.join(", ")}: a planned task, workout, meal or recap is not news`;
  if (NO_NEWS.test(item.kind)) return leftOut("kind", kinds);
  if (!known) fix("kind", `${kinds}, so leave it out`);

  // Planned sessions stay in Todoist, and how Hilla writes is not for it to ask: those words go, the finding stays.
  const cut = [];
  for (const field of PARTS) {
    const kept = withoutExercises(item[field]);
    if (kept !== item[field]) cut.push("exercises");
    item[field] = kept;
  }
  const asked = withoutOwnMessages(item.decision);
  if (asked !== item.decision) cut.push("own-messages");
  item.decision = asked;
  const nothingNeeded = NOTHING_NEEDED.test(item.decision);
  if (nothingNeeded) item.decision = "";

  item.outside = item.source !== "" && !isOwnSource(item.source);
  const own = item.source ? !item.outside : NAMES_OWN.test(item.whatChanged);
  if (known && own && !FROM_WITHIN.has(item.kind)) return leftOut("planned", "it is in Todoist or the weekly plan, which the user follows directly");
  if (nothingNeeded && item.kind !== "change") return leftOut("nothing-needed", "it asks nothing of the user");
  if (item.kind === "approval" && own && owed) return leftOut("added-here", "what Hilla itself waits for is added without you");
  if (cut.length > 0 && !item.outside && (!item.whatChanged || !item.decision)) {
    return cut.includes("own-messages")
      ? leftOut("own-messages", "a question about Hilla's own messages: the user can ask for changes any time")
      : leftOut("exercises", "an exercise prescription: planned sessions stay in Todoist");
  }

  if (!item.whatChanged) fix("what", "whatChanged is missing");
  if (!item.whyItMatters) fix("why", "whyItMatters is missing");
  if (!item.decision && !nothingNeeded) {
    fix("decision", cut.length > 0 ? "decision held only an exercise list or a question about Hilla's own messages, which are left out: say the choice itself" : "decision is missing");
  }
  for (const field of [...PARTS, "source"]) {
    if (item[field].length <= NOTICE_LIMITS[field]) continue;
    fix("length", `${field} is longer than ${NOTICE_LIMITS[field]} characters`);
    item[field] = shortened(item[field], NOTICE_LIMITS[field]);
  }
  if (!item.source && item.kind === "approval" && owed) fix("source", "say who waits for it (source); what Hilla itself waits for is added without you");
  if (!item.source && !["failure", "approval"].includes(item.kind)) fix("source", "say where you read it (source), or leave the finding out");

  const given = typeof raw.deadline === "string" && NO_DATE.test(raw.deadline.trim()) ? null : (raw.deadline ?? null);
  if (given !== null) {
    const deadline = readDeadline(given, { now, timezone });
    if (deadline) item.deadline = { ...deadline, passed: deadline.endsAt <= now.getTime() };
    else {
      const words = shortened(cleanLine(typeof given === "object" ? (given.dateTime ?? given.date ?? "") : given, { markup: true }), NOTICE_LIMITS.deadlineWords);
      if (words) item.deadline = { words };
      fix("deadline", `“${words}” is no date that can be read for certain: write YYYY-MM-DD or YYYY-MM-DD HH:mm, or leave the deadline out when you can't check it`);
    }
  } else if (item.kind === "deadline") {
    fix("deadline", "a deadline needs its verified date");
  }
  if (item.deadline?.passed && ENDS_WITH_DEADLINE.has(item.kind)) {
    if (final || daysBetween(item.deadline.day, today) <= LONG_PASSED_DAYS) return leftOut("passed", "the deadline has passed");
    fix("deadline", `${deadlineText(item.deadline)} passed long ago: check the year, or leave the finding out`);
  }
  if (ENDS_WITH_DEADLINE.has(item.kind) && isSettled({ whatChanged: item.whatChanged, decision: item.decision, deadline: item.deadline?.day ?? null })) return leftOut("settled", "the user has settled this or put it off");
  return { item, leftOut: null, fixes };
}

/** Whether it is an open decision until it is settled. What is private isn't kept track of without the user's yes. */
const staysOpen = ({ kind, whatChanged, decision }) => STAYS_OPEN.has(kind) && !privateReason(whatChanged, decision);

const problem = (code, text) => ({ code, text });

/** After its one correction: whether there is enough to send. A kind that isn't one of ours needs all of the rest. */
const canGo = (item) => Boolean(item?.whatChanged && (ATTENTION_KINDS.includes(item.kind) ? item.decision || item.outside : item.decision && item.outside));

// --- What was sent before ---------------------------------------------------------

/**
 * The same thing told again, in this notice or an earlier one. A deadline may come back once, in its last week, and a
 * failure or an approval that is still open in a later week. Only the same words count here, because one other word
 * ("Anna", "cancelled") can be the news. New wordings are the assistant's to see: it is shown what was sent (routine.mjs).
 */
function repeatOf(item, { included, sent, today }) {
  if (included.some((other) => isSame(item, { whatChanged: other.whatChanged, deadline: other.deadline?.day ?? null }))) return problem("repeat", "the same finding twice");
  const last = sent.filter((earlier) => isSame(item, earlier)).map(({ day }) => day).sort().at(-1);
  if (!last || last === today) return last ? problem("repeat", "sent earlier today") : null;
  const stillOpen = ["failure", "approval"].includes(item.kind) && daysBetween(last, today) >= 6;
  const left = item.deadline?.day ? daysBetween(today, item.deadline.day) : null;
  const lastWeek = left !== null && left >= 0 && left <= 7 && daysBetween(last, item.deadline.day) > 7;
  return stillOpen || lastWeek ? null : problem("repeat", `sent on ${last}`);
}

/** The same words and numbers, whatever their order, and no other deadline than before. */
function isSame(item, other) {
  const deadline = item.deadline?.day ?? null;
  return (deadline === null || deadline === other.deadline) && wordsOf(item.whatChanged) === wordsOf(other.whatChanged);
}

const SMALL_WORDS = new Set(
  "a an the and or to of in on at for with from by is are was were has have had been be it its this that now still your you en ett den det de och eller att i på för med från av är var har hade varit nu ännu fortfarande din ditt dina du on ovat oli ja tai nyt yhä vielä sinun".split(" ").map(comparableText),
);
const wordsOf = (text) => [...new Set(comparableText(text).split(/[^\p{L}\p{N}]+/u))].filter((entry) => entry && !SMALL_WORDS.has(entry)).sort().join(" ");

// --- The text -----------------------------------------------------------------------

/** The most important three in full, any others in a line each. */
function noticeText(items) {
  const full = items.slice(0, NOTICE_LIMITS.items).map((item) =>
    [
      t`What changed: ${item.whatChanged}`,
      item.whyItMatters && t`Why it matters: ${item.whyItMatters}`,
      item.decision && t`Decision needed: ${item.decision}`,
      deadlineLine(item),
      item.source ? t`Source: ${item.source}` : item.reasons.includes("source") && t`Source: not given, so check it first`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const rest = items.slice(NOTICE_LIMITS.items).map((item) => {
    const deadline = deadlineLine(item);
    return `- ${item.whatChanged}${deadline ? ` ${deadline}.` : ""}`;
  });
  return [...full, ...(rest.length > 0 ? [[t`Also:`, ...rest].join("\n")] : [])].join("\n\n");
}

function deadlineLine({ kind, deadline }) {
  if (!deadline) return kind === "deadline" ? t`Deadline: not known, so check it` : null;
  if (deadline.words) return t`Deadline: “${deadline.words}” as it was written, so check the date`;
  return deadline.passed ? t`Deadline: ${deadlineText(deadline)} (passed)` : t`Deadline: ${deadlineText(deadline)}`;
}

/** The text, or as many of its words as fit. */
export function shortened(text, limit) {
  if (text.length <= limit) return text;
  const start = text.slice(0, limit - 1).replace(/\p{Cs}$/u, "");
  return `${/\s/.test(start) ? start.replace(/\s+\S*$/u, "") : start}…`;
}

// --- Words that don't belong in a notice -----------------------------------------------

const words = (...lists) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${lists.join("|")})(?![\\p{L}\\p{N}])`, "iu");
const EXERCISE = words(
  "squats?|deadlifts?|lunges?|(?:bench|shoulder|leg|chest|overhead) press(?:es)?|press-?ups?|push-?ups?|pull-?ups?|sit-?ups?|(?:barbell|dumbbell|cable|seated|bent-over) rows?|planks?|burpees?|(?:biceps|leg|hamstring) curls?|crunches|stretch(?:es|ing)?",
  "knäböj\\p{L}*|marklyft\\p{L}*|utfall(?:ssteg)?|(?:bänk|axel|ben|bröst|hantel|militär)press\\p{L}*|\\p{L}*rodd|plankan?|armhävning\\p{L}*|tåhävning\\p{L}*|situps|bäckenlyft\\p{L}*|\\p{L}*stretch|töjning\\p{L}*",
  "\\p{L}*kyyk\\p{L}*|maastaveto\\p{L}*|maastaved\\p{L}*|\\p{L}*punner\\p{L}*|leuanve\\p{L}*|\\p{L}*soutu\\p{L}*|lankku\\p{L}*|vatsarutist\\p{L}*|\\p{L}*venyty\\p{L}*",
);
const REPS = "(?:reps?|repetitions?|repetition(?:er)?|toistoa?)(?!\\p{L})";
const SETS = "\\d+ ?(?:sets?|sarjaa?|omgångar|rounds?)";
// "3 × 8", "3x10", "3 sets of 8", "3 set à 10", "12 reps", "45 sek per sida, 2 omgångar": beside the name of an exercise.
const AMOUNT = new RegExp(`(?:\\d+|${SETS}) ?(?:[×x*]|of|à) ?\\d+|\\d+ ?${REPS}|\\d+ ?(?:s|sec|sek|seconds?|sekunder|sekuntia)(?!\\p{L})[^.!?]*(?:per (?:side|sida|puoli)|omgångar|rounds|kierrosta)`, "iu");
// Sets and repetitions together need no name: "hip thrust 3 x 12 reps".
const SETS_AND_REPS = new RegExp(`(?:\\d+|${SETS}) ?(?:[×x*]|of|à) ?\\d+ ?${REPS}|${SETS}[^.!?]*\\d+ ?${REPS}`, "iu");
// Beside an exercise list, these are part of it: "Warm-up 8 min.", "2 reps in reserve."
const OF_A_SESSION = new RegExp(`^(?=.*\\d ?min)(?:\\S+ ){0,3}\\S+$|\\d ?${REPS}`, "iu");
const isExercise = (text) => SETS_AND_REPS.test(text) || (AMOUNT.test(text) && EXERCISE.test(text));

/**
 * The text without an exercise list. "Move it to Wednesday: squats 3 × 8, rest 2 min." keeps what stands before the
 * list. An amount alone is none: "12 x 39,90 EUR" and a "2 x 2 scramble" name no exercise.
 */
function withoutExercises(text) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  if (!sentences.some(isExercise)) return text;
  const numbered = startOfNumberedList(sentences);
  return sentences
    .slice(0, numbered + 1)
    .flatMap((sentence, index) => {
      const [, before, list] = /^(.*?)(?:: | ?\()(.*)$/.exec(sentence) ?? [null, "", sentence];
      if (index !== numbered && !isExercise(sentence) && !OF_A_SESSION.test(list)) return [sentence];
      return before && !EXERCISE.test(before) && !AMOUNT.test(before) ? [`${before}.`] : [];
    })
    .join(" ");
}

/** Which sentence leads into a session copied from its task ("… warm-up 1."): all that follows is its exercises and how to do them. */
function startOfNumberedList(sentences) {
  const at = (number, from) => sentences.findIndex((sentence, index) => index >= from && new RegExp(`(?:^|\\s)${number}\\.$`).test(sentence));
  const first = at(1, 0);
  const second = first < 0 ? -1 : at(2, first + 1);
  return second > 0 && [first, second].every((index) => AMOUNT.test(sentences[index + 1] ?? "")) ? first : sentences.length;
}

const OWN_MESSAGES = words(
  "check-?ins?|(?:weekly |daily )?(?:reviews?|briefs?)|nudges?|messages?|reminders?|notifications?",
  "genomgång(?:ar|en|arna)?|meddelanden?a?|påminnelser?(?:na)?|notiser?(?:na)?|\\p{L}*översikt(?:er|en)?",
  "viest(?:ejä|ien|it|iä)|muistutu(?:ksia|sten|kset|sta)|katsau(?:ksia|sten|kset|sta)|ilmoitu(?:ksia|sten|kset|sta)",
);
const MANNER = words(
  "timing|times?|tone|detail\\p{L}*|frequency|less often|more often|these|future|shorter|longer",
  "tid(?:punkt(?:en)?|en)?|ton(?:en)?|detaljnivån?|mer sällan|oftare|dessa|framtida|kortare|längre",
  "ajankohta\\p{L}*|sävy\\p{L}*|harvemmin|useammin|näitä|näiden|tulevien|tulevia|lyhyempiä|pidempiä",
);

/** The text without a question about how or when Hilla writes: the user says that when they want to. */
function withoutOwnMessages(text) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((sentence) => !(sentence.trimEnd().endsWith("?") && OWN_MESSAGES.test(sentence) && MANNER.test(sentence)));
  return kept.length === sentences.length ? text : kept.join(" ").trim();
}

// The whole decision, not a part of it: "No action needed if you keep it, otherwise cancel" is a choice.
const NOTHING_NEEDED =
  /^(?:none|n\/?a|-+|no(?: further)? (?:action|decision|change)s?(?: is| are)?(?: needed| required)?|nothing(?: (?:to do|to decide|needed|is needed|needs to be done|for you to do))?|(?:ingen|inga) (?:åtgärd(?:er)?|beslut)(?: (?:behövs|krävs))?|inget(?: (?:att göra|behövs|behöver göras|beslut(?: behövs)?))?|ei (?:toimenpiteitä|päätettävää|tarvita (?:mitään|toimia)|mitään(?: tehtävää)?|vaadi (?:mitään|toimia))|mitään ei tarvi(?:tse tehdä|ta))(?: (?:right now|now|from you|just nu|nyt|från dig|sinulta))?[.!]?$/iu;

const NO_DATE = /^(?:|-+|none|null|no|n\/?a|unknown|ingen|inget|okänt?|ei|ei tiedossa)$/iu;

// Todoist, the weekly plan and Hilla's own lists. A source that names anything else too, such as an email, is outside.
const OWN_NAMES = /todoist\p{L}*|weekly[ -]?plan\p{L}*|veckoplan\p{L}*|viikkosuunnitelma\p{L}*|hilla(?:['’]?s|n)?(?!\p{L})|npm run[\w: -]*|pending(?!\p{L})/giu;
const OWN_WORDS =
  /(?<!\p{L})(?:the|my|your|own|a|in|on|of|and|for|this|next|week|weeks|api|app|tasks?|project|list|status|today|tomorrow|i|och|min|din|uppgift(?:er|en|erna)?|projektet?|veckan?|idag|ja|oma|omat|tehtävät?|viikon?|projekti|lista|jan(?:uary|uari)?|feb(?:ruary|ruari)?|mar(?:ch|s)?|apr(?:il)?|may|maj|june?|juni|july?|juli|aug(?:ust|usti)?|sep(?:tember)?|o[ck]t(?:ober)?|nov(?:ember)?|dec(?:ember)?|\p{L}+kuuta|sun|mon|tue|wed|thu|fri|sat)(?!\p{L})/giu;
const NAMES_OWN = /todoist|weekly plan|veckoplan|viikkosuunnitelma/iu;

function isOwnSource(source) {
  const rest = source.replace(OWN_NAMES, " ");
  return rest !== source && !/\p{L}/u.test(rest.replace(OWN_WORDS, " "));
}
