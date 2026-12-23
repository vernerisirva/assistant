/**
 * The memory store: what the user asked Hilla to remember, in one local file.
 *
 * An entry is ordinary ("low") or sensitive. Whoever writes one says which, and
 * the store checks: what reads as sensitive is, a sensitive entry stays so
 * through every update, and it is written only after the user's plain yes to
 * exactly that entry. Only `unprotectMemory` lowers one, after a yes to that alone.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbout, isSameKey, neverStoredReason, sensitiveReason } from "./memory-guard.mjs";
import { checkConsent } from "./shown-proposal.mjs";
import { withFileLockSync, writeFileAtomicSync } from "./state-file.mjs";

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
 * @param replyText the user's exact reply to the proposal they were shown, with its id in `proposal`
 * @param questions what else the user was asked (open-questions.mjs)
 * @param mustClassify an ordinary entry is saved only when the writer said it is one
 * @param dryRun only decides, and writes nothing
 * @returns `{ status: "saved", entry }`, with `unchanged` when the user already agreed to exactly this;
 *   `{ status: "approval_required", proposal, reason, replaces, problem }`: `reason` is what makes it sensitive (`health`,
 *   `money`, `account`, `feelings`, `protected` by an entry already saved, or `asked` for), `problem` why a yes that came
 *   doesn't count; `{ status: "not_approved" }`; or `{ status: "unclassified" }`
 * @throws for what is never stored
 */
export function saveMemory(memoryPath, input, { replyText, proposal, questions, mustClassify = false, dryRun = false, now = new Date().toISOString(), idGenerator = randomUUID } = {}) {
  const entryInput = normalizeMemoryInput(input);
  const never = neverStoredReason(entryInput);
  if (never) throw new Error(never);
  const run = dryRun ? (work) => work() : (work) => withFileLockSync(memoryPath, work);
  return run(() => {
    const document = readMemoryDocument(memoryPath);
    const { index, existing, reason } = decide(document.entries, entryInput);
    if (reason && entryInput.playbook) throw sensitiveMemoryError(entryInput);
    if (existing && !isOrdinary(existing) && existing.value === entryInput.value) return { status: "saved", unchanged: true, entry: existing };
    if (reason) {
      const { category, key, value } = entryInput;
      const replaces = existing ? { id: existing.id, value: existing.value, sensitivity: existing.sensitivity ?? null } : null;
      const consent = checkConsent({ scope: "memory.remember", payload: { category, key, value, replaces }, does: "save", replyText, proposal, now, questions: dryRun ? undefined : questions });
      if (consent.status === "refused") return { status: "not_approved" };
      if (consent.status === "ask") return { ...consent, status: "approval_required", reason, replaces: existing?.value ?? null };
    } else if (existing?.playbook && !entryInput.playbook) {
      if (existing.value === entryInput.value) return { status: "saved", unchanged: true, entry: existing };
      throw new Error(`${existing.category}/${existing.key} is a saved routine, and a plain memory would replace its steps. Change it with npm run --silent playbook -- update, or replace it with save --replace: they check what the user asked for.`);
    } else if (mustClassify && (input.sensitivity ?? null) === null) {
      return { status: "unclassified" };
    }

    const entry = {
      id: existing ? existing.id : idGenerator(),
      category: entryInput.category,
      key: existing ? existing.key : entryInput.key,
      value: entryInput.value,
      sensitivity: reason ? "sensitive" : "low",
      source: entryInput.source,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      // A personal playbook keeps its structured form next to the readable value;
      // scripts/lib/playbooks.mjs validates it. Plain entries have no such field.
      ...(entryInput.playbook ? { playbook: entryInput.playbook } : {}),
    };
    if (dryRun) return { status: "saved", entry };
    if (existing) document.entries[index] = entry;
    else document.entries.push(entry);
    writeMemoryDocument(memoryPath, document);
    return { status: "saved", entry };
  });
}

/** `saveMemory` for a caller with nothing to ask: returns the entry, or throws when the write needs the user's yes. */
export function rememberMemoryEntry(memoryPath, input, options = {}) {
  const result = saveMemory(memoryPath, input, options);
  if (result.status === "saved") return result.entry;
  const error = new Error("Sensitive memory requires approval: the user's plain yes to exactly this entry.");
  error.code = "MEMORY_APPROVAL";
  throw error;
}

/** Throws when a routine by this name would replace, or sit next to, a sensitive memory it is about. */
export function refuseOverSensitiveMemory(memoryPath, input) {
  if (decide(readMemoryDocument(memoryPath).entries, { ...input, sensitivity: "low", playbook: {} }).reason) throw sensitiveMemoryError(input);
}

/**
 * Makes one sensitive memory an ordinary one, after a plain yes to that alone.
 * @returns as `saveMemory`, with `unprotected` once it is done
 */
export function unprotectMemory(memoryPath, id, { replyText, proposal, questions, now = new Date().toISOString() } = {}) {
  if (!String(id ?? "").trim()) throw new Error("Memory id is required.");
  return withFileLockSync(memoryPath, () => {
    const document = readMemoryDocument(memoryPath);
    const index = document.entries.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error(`Memory not found: ${id}`);
    const existing = document.entries[index];
    if (isOrdinary(existing)) return { status: "saved", unchanged: true, entry: existing };
    const { category, key, value } = existing;
    const consent = checkConsent({ scope: "memory.unprotect", payload: { id, category, key, value }, replyText, proposal, now, questions });
    if (consent.status === "refused") return { status: "not_approved" };
    if (consent.status === "ask") return { ...consent, status: "approval_required", entry: existing };
    const entry = { ...existing, sensitivity: "low", updatedAt: now };
    document.entries[index] = entry;
    writeMemoryDocument(memoryPath, document);
    return { status: "saved", unprotected: true, entry };
  });
}

/** Which entry a write changes, and why it needs the user's yes, if it does. */
function decide(entries, input) {
  const exact = entries.findIndex((entry) => entry.category === input.category && entry.key === input.key);
  const index = exact >= 0 ? exact : entries.findIndex((entry) => entry.category === input.category && !isOrdinary(entry) && isSameKey(entry.key, input.key));
  const existing = index >= 0 ? entries[index] : null;
  const isProtected = (existing && !isOrdinary(existing)) || entries.some((entry) => !isOrdinary(entry) && isAbout(entry, input));
  const found = input.playbook ? null : sensitiveReason(input);
  const reason = found ?? (isProtected ? "protected" : input.sensitivity !== "low" ? "asked" : null);
  return { index, existing, reason };
}

function sensitiveMemoryError({ category, key }) {
  const error = new Error(`${category}/${key} is about something already saved as a sensitive memory, which playbooks never show or replace. Use another name.`);
  error.code = "SENSITIVE_MEMORY";
  return error;
}

/** All entries, sorted; one whose class is missing or unknown is returned as sensitive, so every reader leaves it out. */
export function listMemoryEntries(memoryPath, { category } = {}) {
  const requestedCategory = category ? normalizeCategory(category) : null;
  return readMemoryDocument(memoryPath).entries
    .filter((entry) => !requestedCategory || entry.category === requestedCategory)
    .map((entry) => (isOrdinary(entry) ? entry : { ...entry, sensitivity: "sensitive" }))
    .toSorted((left, right) =>
      `${left.category}/${left.key}`.localeCompare(`${right.category}/${right.key}`),
    );
}

export function forgetMemoryEntry(memoryPath, id) {
  if (!id?.trim()) {
    throw new Error("Memory id is required.");
  }

  return withFileLockSync(memoryPath, () => {
    const document = readMemoryDocument(memoryPath);
    const index = document.entries.findIndex((entry) => entry.id === id);
    if (index < 0) {
      throw new Error(`Memory not found: ${id}`);
    }

    const [entry] = document.entries.splice(index, 1);
    writeMemoryDocument(memoryPath, document);
    return { forgotten: true, entry };
  });
}

/** What the user is shown before a sensitive memory is stored, changed, or made an ordinary one. */
export function buildMemoryApprovalPrompt(input = {}, { replaces = null, unprotect = false } = {}) {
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
  return {
    agent: "personal",
    action: "remember-sensitive-preference",
    target,
    stores: value,
    ...(replaces === null ? {} : { replaces }),
    expectedEffect: "Store this sensitive memory locally for future personalization.",
    risk: "Sensitive personal information may be reused in future assistant responses until forgotten.",
    approvalOptions: [
      "Reply approve, ok, that's ok, yes do it, or go ahead to remember it.",
      "Reply no, stop, or cancel to avoid storing it.",
    ],
  };
}

export function readMemoryDocument(memoryPath) {
  if (!existsSync(memoryPath)) {
    return { version: 1, entries: [] };
  }

  const document = JSON.parse(readFileSync(memoryPath, "utf8"));
  if (document.version !== 1 || !Array.isArray(document.entries)) {
    throw new Error("Unsupported memory file format.");
  }
  return document;
}

/**
 * Replaces the memory file atomically, readable only by its owner: a write that
 * fails part-way leaves the previous memories intact. Callers that read, change
 * and write hold the store's lock (withFileLockSync).
 */
export function writeMemoryDocument(memoryPath, document) {
  writeFileAtomicSync(memoryPath, `${JSON.stringify(document, null, 2)}\n`);
}

function normalizeMemoryInput(input = {}) {
  const category = normalizeCategory(input.category);
  const key = normalizeText(input.key, "Memory key is required.").toLowerCase();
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
