/**
 * The memory store: what the user asked Hilla to remember, in one local file.
 *
 * An entry is ordinary ("low") or sensitive. Whoever writes one says which, and
 * the store checks: what reads as sensitive is, a sensitive entry stays so
 * through every update, and it is written only after the user's plain yes to
 * exactly that entry. Only `unprotectMemory` lowers one, after a yes to that alone.
 *
 * An entry holds until the user says otherwise, or until its last day (memory-time.mjs).
 * Once that has passed only memory management lists it, and no write changes it.
 *
 * One about food names in `avoid` what no dish may contain (food-limits.mjs).
 *
 * What an entry is called is its category and key, however they are written (memory-names.mjs).
 *
 * The newest word counts. Under one name there is one memory that lasts, and beside it at most what holds for a while
 * or starts later. One saved under another name says in `replaces` whose place it takes: for good, or while it holds.
 * The entry it replaces isn't touched. What has become of every entry is worked out for the day someone reads it
 * (`statesOn`), so an exception ends by itself, and forgetting what replaced something brings that back.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describeFreed, mustNameFoods, readAvoid } from "./food-limits.mjs";
import { parseLanguage } from "./language-names.mjs";
import { isAbout, neverStoredReason, sensitiveReason } from "./memory-guard.mjs";
import { isSameName, nameOf } from "./memory-names.mjs";
import { kinship } from "./memory-related.mjs";
import { firstDay, isOver, lastDay, memoryDay, namesAnEnd, readFrom, readsAsLater, readsAsTemporary, readUntil, savedOn } from "./memory-time.mjs";
import { RECIPE_LANGUAGE_HELP, parseRecipeLanguage } from "./recipes.mjs";
import { checkConsent } from "./shown-proposal.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";
import { addDays } from "./weekly-plan-dates.mjs";
import { LANGUAGES } from "./wording.mjs";

export const memoryCategories = [
  "food",
  "health",
  "schedule",
  "tone",
  "golf",
  "work",
  "sleep",
  "admin",
  "general",
];

export const memorySensitivities = ["low", "sensitive"];

/** Anything but "low" is sensitive, also a class this code doesn't know. */
export const isOrdinary = (entry) => entry?.sensitivity === "low";

/**
 * Saves one memory, or says what it needs first. The decision is made and
 * carried out under one lock, against what the store holds at that moment.
 * @param input its category, key and value, with `from` and `until`, the first and the last day it holds, `avoid`, the foods
 *   it rules out, and `replaces`, the ids of the entries under other names whose place it takes
 * @param replyText the user's exact reply to the proposal they were shown, with its id in `proposal`
 * @param questions what else the user was asked (open-questions.mjs)
 * @param mustClassify an ordinary entry is saved only when the writer said it is one, one that sounds temporary, or as if it
 *   starts later, only when they said when it holds, one about food only when they said which foods to avoid, and one that
 *   may be about what is already saved only when they said whether it takes its place
 * @param dryRun only decides, and writes nothing
 * @returns `{ status: "saved", entry }`, with `unchanged` when the user already agreed to exactly this, with `beside`, the
 *   entries under its name that it doesn't change, `ended`, those under other names whose place it takes, `previous`, what
 *   it said before, `freed`, the foods that no ordinary memory rules out any more, and `others`, what else the category has
 *   that the writer hasn't seen;
 *   `{ status: "approval_required", proposal, reason, replaces, ended, problem }`: `reason` is what makes it sensitive
 *   (`health`, `money`, `account`, `feelings`, `protected` by an entry already saved, or `asked` for), `problem` why a yes
 *   that came doesn't count; `{ status: "not_approved", isNo, problem }`, see `afterRefusal`; or `{ status, undated, unstarted, foodUnsaid, holdsUntil, related }`
 *   when the writer has more to say: how private it is (`unclassified`), until when it holds (`undated`), from when
 *   (`unstarted`), which foods to avoid (`food_unsaid`), and which of the entries in `related` it takes the place of
 *   (`related`); `status` names the first of these
 * @throws for what is never stored, for days that can't be, for a language no recipe can be written in, and for an entry to
 *   replace that isn't there or needs more than this
 */
export function saveMemory(memoryPath, input, { replyText, proposal, questions, mustClassify = false, dryRun = false, now = new Date().toISOString(), idGenerator = randomUUID } = {}) {
  const entryInput = normalizeMemoryInput(input);
  const never = neverStoredReason(entryInput);
  if (never) throw new Error(never);
  if (isRecipeLanguage(entryInput) && !parseRecipeLanguage(entryInput.value)) throw new Error(RECIPE_LANGUAGE_HELP);
  const today = memoryDay(now);
  const until = readUntil(input.until, today);
  const from = readFrom(input.from, today, until);
  const said = readAvoid(input.avoid);
  const run = dryRun ? (work) => work() : (work) => withMemoryLock(memoryPath, work);
  return run(() => {
    const document = readMemoryDocument(memoryPath);
    const states = statesOn(document.entries, today);
    // With a proposal the user has seen it as a sensitive one, and it is stored as that or not at all.
    const { existing, beside, reason } = decide(states, { ...entryInput, ...(proposal ? { sensitivity: "sensitive" } : {}), until, from });
    const stored = existing?.stored;
    const last = existing?.last;
    const isAboutFood = mustNameFoods({ ...entryInput, playbook: entryInput.playbook ?? stored?.playbook });
    // Never dropped by a write that doesn't mention it. "None" is kept only where it could have been something.
    const avoid = said?.length === 0 && !isAboutFood ? undefined : said ?? stored?.avoid;
    const ended = readReplaces(input.replaces, states, { existing, isSensitive: Boolean(reason), isPlaybook: Boolean(entryInput.playbook) });
    const isSame =
      stored?.value === entryInput.value && last === (until ?? null) && (existing.isLater ? existing.first : null) === (from ?? null) && isDeepStrictEqual(avoid, stored.avoid) && !(ended?.length > 0);
    const foodUnsaid = mustClassify && !said && !(isSame && avoid) && (isAboutFood || avoid?.length > 0);
    if (reason && entryInput.playbook) throw sensitiveMemoryError(entryInput);
    const isRoutine = !reason && Boolean(stored?.playbook) && !entryInput.playbook;
    if (isSame && !foodUnsaid && (!isOrdinary(stored) || isRoutine)) return { status: "saved", unchanged: true, entry: asRead(existing) };
    if (isRoutine) {
      throw new Error(`${entryInput.category}/${entryInput.key} is a saved routine, and a plain memory would replace its steps. Change it with npm run --silent playbook -- update, or replace it with save --replace: they check what the user asked for.`);
    }
    const near = mustClassify && !ended && !isSame ? closeTo({ ...entryInput, avoid }, states, { existing, beside }) : { related: [], others: [] };
    if (mustClassify) {
      const isLater = readsAsLater(entryInput.value);
      const undated = until === undefined && !entryInput.playbook && Boolean(last || (isLater ? namesAnEnd(entryInput.value) : readsAsTemporary(entryInput.value)));
      const unstarted = from === undefined && !entryInput.playbook && !isSame && isLater;
      const unclassified = !reason && (input.sensitivity ?? null) === null;
      const isRelated = near.related.length > 0;
      if (undated || unstarted || unclassified || foodUnsaid || isRelated) {
        const status = unclassified ? "unclassified" : undated ? "undated" : unstarted ? "unstarted" : foodUnsaid ? "food_unsaid" : "related";
        return { status, undated, unstarted, foodUnsaid, holdsUntil: last, ...(isRelated ? { related: [...near.related, ...near.others].slice(0, MAX_SHOWN).map(asRead) } : {}) };
      }
    }
    if (reason) {
      const { category, key, value } = entryInput;
      const foods = (list) => (list?.length > 0 ? { avoid: list } : {});
      const dates = { ...(from ? { from } : {}), ...(until ? { until } : {}) };
      const replaces = existing ? { id: stored.id, value: stored.value, sensitivity: stored.sensitivity ?? null, ...(last ? { until: last } : {}), ...foods(stored.avoid) } : null;
      const ends = ended?.length > 0 ? { ends: ended.map(({ stored: { id, value: text } }) => ({ id, value: text })) } : {};
      const consent = checkConsent({ scope: "memory.remember", payload: { category, key, value, ...dates, ...foods(avoid), replaces, ...ends }, does: "save", replyText, proposal, now, questions: dryRun ? undefined : questions });
      if (consent.status === "refused") return { ...consent, status: "not_approved" };
      if (consent.status === "ask") return { ...consent, status: "approval_required", reason, replaces: existing ? { value: stored.value, until: last, ...foods(stored.avoid) } : null, ended: (ended ?? []).map(asRead) };
    }

    const id = existing ? stored.id : idGenerator();
    const replaces = [...new Set([...(stored?.replaces ?? []), ...(ended ?? []).map((state) => state.stored.id)])];
    const entry = {
      id,
      category: entryInput.category,
      key: entryInput.key,
      value: entryInput.value,
      sensitivity: reason ? "sensitive" : "low",
      source: entryInput.source,
      createdAt: existing ? stored.createdAt : now,
      updatedAt: now,
      ...(from ? { from } : {}),
      until: until ?? null,
      ...(avoid ? { avoid } : {}),
      ...(replaces.length > 0 ? { replaces } : {}),
      // A personal playbook keeps its structured form next to the readable value;
      // scripts/lib/playbooks.mjs validates it. Plain entries have no such field.
      ...(entryInput.playbook ? { playbook: entryInput.playbook } : {}),
    };
    // What it takes the place of no longer takes its own: "no fish this month", and then "fish is fine again".
    const others = document.entries.map((other) => (replaces.includes(other.id) ? withoutLinkTo(other, id) : other));
    const entries = existing ? others.with(existing.index, entry) : [...others, entry];
    const after = statesOn(entries, today);
    const nowIs = (state) => asRead(after.find(({ stored: { id: other } }) => other === state.stored.id));
    // The foods that ordinary memories ruled out, and nothing does any more once this one holds.
    const countThen = (list) => statesOn(list, from ?? today).filter(counts).map((state) => state.stored);
    const freed = describeFreed(countThen(document.entries).filter(isOrdinary).map((other) => other.avoid ?? []), countThen(entries).map((other) => other.avoid ?? []));
    const saved = {
      status: "saved",
      entry: asRead(after[existing ? existing.index : entries.length - 1]),
      ...(beside.length > 0 ? { beside: beside.map(nowIs) } : {}),
      ...(ended?.length > 0 ? { ended: ended.map(nowIs) } : {}),
      ...(existing && isOrdinary(stored) && stored.value !== entry.value ? { previous: { value: stored.value, updatedAt: stored.updatedAt } } : {}),
      ...(freed ? { freed } : {}),
      ...(near.others.length > 0 ? { others: near.others.slice(0, MAX_SHOWN).map(asRead) } : {}),
    };
    if (dryRun) return saved;
    writeMemoryDocument(memoryPath, { ...document, entries });
    return saved;
  });
}

/** How many other memories a writer is shown at most. */
const MAX_SHOWN = 12;

/** `saveMemory` for a caller with nothing to ask: returns the entry, or throws when the write needs the user's yes. */
export function rememberMemoryEntry(memoryPath, input, options = {}) {
  const result = saveMemory(memoryPath, input, options);
  if (result.status === "saved") return result.entry;
  const error = new Error("Sensitive memory requires approval: the user's plain yes to exactly this entry.");
  error.code = "MEMORY_APPROVAL";
  throw error;
}

/**
 * What a routine by this name would replace, or null.
 * @throws when it would replace, or sit next to, a sensitive memory it is about
 */
export function memoryBehindPlaybook(memoryPath, input, { now } = {}) {
  const { existing, reason } = decide(statesOn(readMemoryDocument(memoryPath).entries, memoryDay(now)), { ...input, ...nameOf(input), sensitivity: "low", playbook: {} });
  if (reason) throw sensitiveMemoryError(input);
  return existing?.stored ?? null;
}

/**
 * Makes one sensitive memory an ordinary one, after a plain yes to that alone.
 * @returns as `saveMemory`, with `unprotected` once it is done
 */
export function unprotectMemory(memoryPath, id, { replyText, proposal, questions, now = new Date().toISOString() } = {}) {
  if (!String(id ?? "").trim()) throw new Error("Memory id is required.");
  return withMemoryLock(memoryPath, () => {
    const document = readMemoryDocument(memoryPath);
    const today = memoryDay(now);
    const state = statesOn(document.entries, today).find(({ stored }) => stored.id === id);
    if (!state) throw new Error(`Memory not found: ${id}`);
    if (isOrdinary(state.stored)) return { status: "saved", unchanged: true, entry: asRead(state) };
    const { category, key, value } = named(state.stored);
    const consent = checkConsent({ scope: "memory.unprotect", payload: { id, category, key, value }, replyText, proposal, now, questions });
    if (consent.status === "refused") return { ...consent, status: "not_approved" };
    if (consent.status === "ask") return { ...consent, status: "approval_required", entry: asRead(state) };
    document.entries[state.index] = { ...named(state.stored), sensitivity: "low", updatedAt: now };
    writeMemoryDocument(memoryPath, document);
    return { status: "saved", unprotected: true, entry: asRead(statesOn(document.entries, today)[state.index]) };
  });
}

/**
 * What has become of every entry on a day, in the order they are stored.
 * - `over`: its last day has passed, or something that lasts took its place (`endedBy`), whatever has replaced that since.
 * - `pausedBy`: something that has a last day takes its place until then.
 * - `isLater`: its first day is still to come. `endsBefore` is the day something that lasts begins to take its place.
 */
function statesOn(entries, day) {
  const states = entries.map((stored, index) => {
    const first = firstDay(stored);
    return { stored, index, name: nameOf(stored), first, last: lastDay(stored), isLater: first !== null && first > day, since: first ?? savedOn(stored) ?? "" };
  });
  for (const state of states) {
    state.replacers = states.filter((other) => takesPlaceOf(other, state));
    const lasting = state.replacers.filter(({ last }) => !last);
    state.endedBy = lasting.find(({ isLater }) => !isLater) ?? null;
    state.endsBefore = lasting.filter(({ isLater }) => isLater).map(({ first }) => first).toSorted()[0] ?? null;
    state.over = state.endedBy !== null || isOver(state.stored, day);
  }
  for (const state of states) {
    const holding = state.replacers.filter(({ last, isLater, over }) => last && !isLater && !over);
    state.pausedBy = state.over ? null : holding.toSorted((left, right) => right.last.localeCompare(left.last))[0] ?? null;
  }
  return states;
}

const counts = (state) => !state.over && !state.pausedBy && !state.isLater;

/**
 * Whether one entry counts instead of another while it holds: it says so, or it goes by the same name and comes first. The
 * name alone is not enough between a sensitive one and an ordinary one, which would end or hide what the user protected, nor
 * for a note that holds for a while beside a routine.
 */
const takesPlaceOf = (one, other) =>
  one !== other &&
  (Boolean(one.stored.replaces?.includes(other.stored.id)) ||
    (isSameName(one.name, other.name) &&
      !other.stored.replaces?.includes(one.stored.id) &&
      isOrdinary(one.stored) === isOrdinary(other.stored) &&
      !(one.last && other.stored.playbook) &&
      comesFirst(one, other)));

/** Of two entries with one name: the one with a last day, then the one that began last, then the one saved last. */
function comesFirst(one, other) {
  if (Boolean(one.last) !== Boolean(other.last)) return Boolean(one.last);
  const [left, right] = [one, other].map(({ since, stored, index }) => [since, String(stored.updatedAt ?? ""), String(index).padStart(6, "0")].join(" "));
  return left > right;
}

/**
 * Which entry a write changes, which ones under the same name it leaves alone (`beside`), and why it needs the user's yes,
 * if it does. What holds for a while never replaces what lasts, so that counts again afterwards, and what starts later
 * changes nothing that holds until then. What the writer says lasts does replace what held for a while, unless a lasting
 * entry has the name too, or it is a routine.
 */
function decide(states, input) {
  const same = states.filter((state) => !state.over && isSameName(state.name, input));
  const begun = same.filter(({ isLater }) => !isLater);
  const lasting = begun.find(({ last }) => !last);
  const temporary = begun.find(({ last }) => last);
  // Two that start later are one only when they hold at the same time: not a trip in March and one in May.
  const later = same.find(({ isLater, first, last }) => isLater && input.from <= (last ?? input.from) && first <= (input.until ?? first));
  const existing = (input.from ? later : input.until ? temporary : lasting ?? (input.playbook ? null : temporary)) ?? null;
  const isProtected = (existing && !isOrdinary(existing.stored)) || states.some(({ stored }) => !isOrdinary(stored) && isAbout(named(stored), input));
  const found = input.playbook ? null : sensitiveReason(input);
  const reason = found ?? (isProtected ? "protected" : input.sensitivity !== "low" ? "asked" : null);
  return { existing, beside: same.filter((state) => state !== existing), reason };
}

/**
 * The entries a writer says that this one takes the place of, by their ids; undefined when they said nothing about it.
 * @throws for one that isn't there, and for one that needs more than this: a sensitive one, or a routine
 */
function readReplaces(replaces, states, { existing, isSensitive, isPlaybook }) {
  if (replaces === undefined || isPlaybook) return undefined;
  const ids = replaces === null || replaces === "none" ? [] : [replaces].flat();
  return [...new Set(ids)]
    .map((id) => {
      const state = states.find(({ stored }) => stored.id === id);
      if (!state) throw new Error(`No memory has the id "${id}". "replaces" is the list of the ids of what this takes the place of, or "none".`);
      const name = `${state.name.category}/${state.name.key}`;
      if (state.stored.playbook) throw new Error(`${name} is a saved routine, and a memory can't take its place. Change it with npm run --silent playbook, which checks what the user asked for.`);
      if (!isOrdinary(state.stored) && !isSensitive) throw new Error(`${name} is a sensitive memory, and an ordinary one can't take its place. Save the change under that name, which asks for the user's yes, or run this again with "sensitivity": "sensitive".`);
      return state;
    })
    .filter((state) => state !== existing && !state.over);
}

/**
 * What the writer should look at before this is saved: `related`, the ordinary memories that may be about the same thing,
 * and `others`, what else its category has. Sensitive ones are in neither: a list of them is for the user who asks for it.
 */
function closeTo(input, states, { existing, beside }) {
  const shown = states.filter((state) => !state.over && isOrdinary(state.stored) && !state.stored.playbook && state !== existing && !beside.includes(state));
  // What has taken the place of something with this name is about it, whatever words it has.
  const sameName = states.filter((state) => isSameName(state.name, input)).map(({ stored: { id } }) => id);
  const tookItsPlace = (state) => sameName.some((id) => state.stored.replaces?.includes(id));
  const ranked = shown
    .map((state) => ({ state, kinship: (tookItsPlace(state) ? 100 : 0) + kinship({ ...state.stored, ...state.name }, input) }))
    .toSorted((left, right) => right.kinship - left.kinship || String(right.state.stored.updatedAt ?? "").localeCompare(String(left.state.stored.updatedAt ?? "")));
  return {
    related: ranked.filter((entry) => entry.kinship > 0).map(({ state }) => state),
    others: ranked.filter((entry) => entry.kinship === 0 && entry.state.name.category === input.category).map(({ state }) => state),
  };
}

/** An entry that no longer takes the place of another. */
function withoutLinkTo(entry, id) {
  if (!entry.replaces?.includes(id)) return entry;
  const { replaces, ...rest } = entry;
  const kept = replaces.filter((other) => other !== id);
  return kept.length > 0 ? { ...rest, replaces: kept } : rest;
}

export const isRecipeLanguage = ({ category, key }) => category === "food" && key === "recipe-language";

/** An entry under the name it has today. One without a letter or digit in its key keeps that. */
function named(entry) {
  const name = nameOf(entry);
  return name.key ? { ...entry, ...name } : entry;
}

/**
 * An entry as the store hands it out. One whose class is missing or unknown is sensitive. `from` is there while its first day
 * is to come, `until` when it has a last day, also when that is because something begins to take its place, and
 * `pausedUntil` while something else counts instead. What does that is named only when it isn't sensitive.
 */
function asRead({ stored, isLater, first, last, endsBefore, over, endedBy, pausedBy }) {
  const { from, until, replaces, ...entry } = named(stored);
  const ends = [last, endsBefore && addDays(endsBefore, -1)].filter(Boolean).toSorted()[0];
  const nameIn = (state) => (state && isOrdinary(state.stored) ? `${state.name.category}/${state.name.key}` : null);
  return {
    ...entry,
    sensitivity: isOrdinary(stored) ? "low" : "sensitive",
    ...(isLater ? { from: first } : {}),
    ...(ends ? { until: ends } : {}),
    ...(pausedBy ? { pausedUntil: pausedBy.last, ...(nameIn(pausedBy) ? { pausedBy: nameIn(pausedBy) } : {}) } : {}),
    ...(over ? { over: true, ...(nameIn(endedBy) ? { replacedBy: nameIn(endedBy) } : {}) } : {}),
  };
}

function sensitiveMemoryError({ category, key }) {
  const error = new Error(`${category}/${key} is about something already saved as a sensitive memory, which playbooks never show or replace. Use another name.`);
  error.code = "SENSITIVE_MEMORY";
  return error;
}

/**
 * The entries that count or will, sorted by name, each with its dates; of those with one name the one that counts is first.
 * For whoever can tell what the dates mean. Code that takes what it finds asks for `memoriesOn` a day.
 * @param includeOver also those that no longer count, marked `over`: for memory management only
 */
export function listMemoryEntries(memoryPath, { category, now, includeOver = false } = {}) {
  return entriesOn(memoryPath, memoryDay(now), category).filter((entry) => includeOver || !entry.over);
}

/** The entries that count on a day: not those that are over, that something else counts instead of, or that start later. */
export function memoriesOn(memoryPath, day, { category } = {}) {
  return entriesOn(memoryPath, day, category).filter((entry) => !entry.over && !entry.pausedUntil && !entry.from);
}

function entriesOn(memoryPath, day, category) {
  const requested = category ? normalizeCategory(category) : null;
  const rank = (entry) => (entry.over ? 3 : entry.from ? 2 : entry.pausedUntil ? 1 : 0);
  return statesOn(readMemoryDocument(memoryPath).entries, day)
    .map(asRead)
    .filter((entry) => !requested || entry.category === requested)
    .toSorted((left, right) => `${left.category}/${left.key}`.localeCompare(`${right.category}/${right.key}`) || rank(left) - rank(right) || String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
}

/**
 * The saved language of recipes that counts on a day, "sv" or "fi", or null.
 * @throws when the memory file can't be read
 */
export function savedRecipeLanguage(memoryPath, { day = memoryDay() } = {}) {
  return parseRecipeLanguage(memoriesOn(memoryPath, day).find((entry) => isRecipeLanguage(entry) && isOrdinary(entry))?.value);
}

/**
 * The language the user has asked to be written to in, "en", "sv" or "fi", or null: one saved as anything else is for the
 * assistant, who writes other languages too.
 * @throws when the memory file can't be read
 */
export function savedMessageLanguage(memoryPath, { day = memoryDay() } = {}) {
  const saved = memoriesOn(memoryPath, day, { category: "tone" }).find((entry) => entry.key === "message-language" && isOrdinary(entry));
  return parseLanguage(saved?.value, Object.keys(LANGUAGES));
}

/** Deletes one memory. @returns it, and in `countsAgain` what it had taken the place of */
export function forgetMemoryEntry(memoryPath, id, { now } = {}) {
  if (!id?.trim()) {
    throw new Error("Memory id is required.");
  }

  return withMemoryLock(memoryPath, () => {
    const document = readMemoryDocument(memoryPath);
    const today = memoryDay(now);
    const states = statesOn(document.entries, today);
    const state = states.find(({ stored }) => stored.id === id);
    if (!state) throw new Error(`Memory not found: ${id}`);

    // What has replaced it goes on standing for what it had replaced: "likes fish", then "no fish", then "fish on Fridays".
    const heir = state.last ? null : state.endedBy;
    const entry = state.stored;
    const entries = document.entries
      .map((other) => (other === heir?.stored && entry.replaces ? { ...other, replaces: [...new Set([...(other.replaces ?? []), ...entry.replaces])] } : other))
      .filter((other) => other !== entry)
      .map((other) => withoutLinkTo(other, id));
    const counted = new Set(states.filter(counts).map(({ stored }) => stored.id));
    const countsAgain = statesOn(entries, today).filter((other) => counts(other) && !counted.has(other.stored.id)).map(asRead);
    writeMemoryDocument(memoryPath, { ...document, entries });
    return { forgotten: true, entry: named(entry), ...(countsAgain.length > 0 ? { countsAgain } : {}) };
  });
}

/** What the user is shown before a sensitive memory is stored, changed, or made an ordinary one. */
export function buildMemoryApprovalPrompt(input = {}, { replaces = null, ended = [], unprotect = false, now } = {}) {
  const { category, key, value } = normalizeMemoryInput(input);
  const target = `${category}/${key}`;
  if (unprotect) {
    return {
      agent: "personal",
      action: "unprotect-sensitive-memory",
      target,
      stores: value,
      expectedEffect: "Treat this sensitive memory as an ordinary preference from now on.",
      risk: "Lists, routines and scheduled messages will show and use it like any other preference.",
      approvalOptions: ["Reply approve, ok, that's ok, yes do it, or go ahead to make it an ordinary memory.", "Reply no, stop, or cancel to keep it protected."],
    };
  }
  const until = readUntil(input.until, memoryDay(now));
  const from = readFrom(input.from, memoryDay(now), until);
  const avoid = readAvoid(input.avoid) ?? [];
  return {
    agent: "personal",
    action: "remember-sensitive-preference",
    target,
    stores: value,
    ...(from ? { from } : {}),
    ...(until ? { until } : {}),
    ...(avoid.length > 0 ? { avoid } : {}),
    ...(ended.length > 0 ? { takesPlaceOf: ended.map((entry) => ({ id: entry.id, target: `${entry.category}/${entry.key}`, value: entry.value, ...(entry.avoid?.length > 0 ? { avoid: entry.avoid } : {}) })) } : {}),
    ...(replaces === null ? {} : { replaces: replaces.value, ...(replaces.until ? { replacesUntil: replaces.until } : {}), ...(replaces.avoid ? { replacesAvoid: replaces.avoid } : {}) }),
    expectedEffect: "Store this sensitive memory locally for future personalization.",
    risk: "Sensitive personal information may be reused in future assistant responses until forgotten.",
    approvalOptions: [
      "Reply approve, ok, that's ok, yes do it, or go ahead to remember it.",
      "Reply no, stop, or cancel to avoid storing it.",
    ],
  };
}

/**
 * What the memory file holds.
 * @throws with code `MEMORY_UNREADABLE` when it is damaged or this code doesn't know its format. Then nothing is changed in
 *   it either: a write would lose what may still be saved from it
 */
export function readMemoryDocument(memoryPath) {
  const unreadable = (why) => {
    const error = new Error(`The memory file (${basename(memoryPath)}) can't be read: ${why}. Nothing in it was changed. Tell the user: it has to be repaired or put back from a backup by hand, and until then nothing can be remembered, listed or forgotten.`);
    error.code = "MEMORY_UNREADABLE";
    return error;
  };
  let text;
  try {
    text = readFileSync(memoryPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, entries: [] };
    throw unreadable(`it can't be opened (${error.code})`);
  }
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    throw unreadable(text.trim() === "" ? "it is empty" : "it is damaged or cut off");
  }
  if (document?.version !== 1 || !Array.isArray(document.entries)) throw unreadable("this is not a format it is known to have");
  const damaged = document.entries.findIndex((entry) => !["id", "category", "key", "value"].every((field) => typeof entry?.[field] === "string"));
  if (damaged >= 0) throw unreadable(`entry ${damaged + 1} of ${document.entries.length} is damaged`);
  return document;
}

const locked = new Set();

/** Runs `work` while holding the store's lock. What it calls may hold it too: a change that reads first, checks and then saves is one. */
export function withMemoryLock(memoryPath, work) {
  if (locked.has(memoryPath)) return work();
  return withFileLockSync(memoryPath, () => {
    locked.add(memoryPath);
    try {
      return work();
    } finally {
      locked.delete(memoryPath);
    }
  });
}

/**
 * Replaces the memory file atomically, readable only by its owner: a write that
 * fails part-way leaves the previous memories intact. Callers that read, change
 * and write hold the store's lock (withMemoryLock).
 */
export function writeMemoryDocument(memoryPath, document) {
  writeFileAtomicSync(memoryPath, `${JSON.stringify(document, null, 2)}\n`);
}

function normalizeMemoryInput(input = {}) {
  const { category, key } = nameOf({ category: normalizeCategory(input.category), key: normalizeText(input.key, "Memory key is required.") });
  if (!key) throw new Error("A memory key needs a letter or a digit.");
  const value = normalizeText(input.value, "Memory value is required.");
  const sensitivity = normalizeSensitivity(input.sensitivity ?? "low");
  const source = normalizeOptionalText(input.source) ?? "manual";
  const playbook = input.playbook ?? null;
  if (playbook !== null && (typeof playbook !== "object" || Array.isArray(playbook))) {
    throw new Error("Memory playbook must be an object.");
  }
  if (playbook && sensitivity !== "low") {
    throw new Error("A playbook is low-risk memory; sensitive details use the sensitive-memory flow.");
  }

  return { category, key, value, sensitivity, source, playbook };
}

function normalizeCategory(category) {
  const normalized = normalizeText(category, "Memory category is required.").toLowerCase();
  if (!memoryCategories.includes(normalized)) {
    throw new Error(`Memory category must be one of: ${memoryCategories.join(", ")}`);
  }
  return normalized;
}

function normalizeSensitivity(sensitivity) {
  const normalized = normalizeText(sensitivity, "Memory sensitivity is required.").toLowerCase();
  if (!memorySensitivities.includes(normalized)) {
    throw new Error(`Memory sensitivity must be one of: ${memorySensitivities.join(", ")}`);
  }
  return normalized;
}

function normalizeText(value, errorMessage) {
  const text = normalizeOptionalText(value);
  if (!text) {
    throw new Error(errorMessage);
  }
  return text;
}

function normalizeOptionalText(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}
