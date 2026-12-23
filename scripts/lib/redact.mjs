/**
 * Keeps credentials out of what a command prints, stores or sends on.
 *
 * A printed line does not stay on the screen: it ends up in an agent's
 * transcript, a Telegram message, a log or a review request. So whatever may
 * carry a credential back (a failed call, a log line, a job's name) passes
 * through here first.
 *
 * Two nets, on purpose. The values this checkout knows, from .env, the shell
 * and the OpenClaw config, are masked wherever they appear. And what has the
 * shape of a credential is masked even when the value is unknown, such as a
 * token that was replaced but still stands in an old log.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { projectPath, readJson } from "./config.mjs";
import { readEnvFile } from "./env.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MASK = "<redacted>";
/** A shorter value can't be told from any other word or number, so it isn't masked. */
const MIN_SECRET_LENGTH = 4;
/** From this length a value is masked wherever it stands, below it only as a word of its own. */
const MIN_ANYWHERE_LENGTH = 8;
const SECRET_ENV_NAME = /(TOKEN|KEY|SECRET|PASSWORD|PASSPHRASE|CREDENTIALS?)$/i;
const SECRET_CONFIG_NAME = /(token|secret|password|credential|key)$/i;
const PLACEHOLDER = /^\$\{[^}]+\}$/;

/**
 * What a credential looks like, whoever issued it. The group, where there is
 * one, holds the words before it: they stay, so the line still says what went
 * wrong. A placeholder such as `${NAME}`, `<your key>` or `sk-or-...` is left
 * alone.
 */
const SHAPES = [
  /(https:\/\/api\.telegram\.org\/(?:file\/)?bot)[^/\s"']+/gi,
  /\b\d{5,}:[A-Za-z0-9_-]{30,}/g,
  /\bsk-[A-Za-z0-9][A-Za-z0-9._-]{7,}/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b[A-Fa-f0-9]{40,}\b/g,
  /(\b(?:Bearer|Basic)\s+)(?=\S*\d|\S{20})[A-Za-z0-9._~+/=-]{8,}/gi,
  /(\b[A-Z][A-Z0-9_]{0,60}KEY=["']?)(?![$<]|[^\s"']*\.\.\.)[^\s"'&]{8,}/g,
  /(\b[\w-]{0,60}(?:token|secret|password|passphrase|api[_-]?key)=["']?)(?![$<]|[^\s"']*\.\.\.)[^\s"'&]{8,}/gi,
  /("[\w.-]*(?:token|secret|password|api_?key)\\*"\s*:\s*\\*")(?![$<])(?:[^"\\]|\\(?!")){8,}/gi,
];

/** The credentials in `env` and `config` as `[name, value]`, for example `["gateway.auth.token", "…"]`. */
export function namedCredentials({ env, config } = {}) {
  const found = Object.entries(env ?? {}).filter(([name]) => SECRET_ENV_NAME.test(name));
  collectConfigSecrets(config, found);
  return found.filter(([, value]) => typeof value === "string" && value.trim().length >= MIN_SECRET_LENGTH && !PLACEHOLDER.test(value.trim()));
}

/** The forms a program prints a value in: whole or line by line, as it is, escaped in JSON, or encoded in a URL. */
export function printedForms(value, minLength = MIN_SECRET_LENGTH) {
  const parts = [value, ...value.split(/[\r\n]+/)].map((part) => part.trim()).filter((part) => part.length >= minLength);
  return [...new Set(parts.flatMap((part) => [part, JSON.stringify(part).slice(1, -1), encodeForUrl(part)]))];
}

/** Everything private in `env` and `config`, longest first: the credentials in every printed form, and the user's Telegram id. */
export function privateValues({ env, config } = {}) {
  const values = new Set(namedCredentials({ env, config }).flatMap(([, value]) => printedForms(value)));
  const userId = telegramUserId(env);
  if (userId) values.add(userId);
  return [...values].sort((left, right) => right.length - left.length);
}

/** Masks the given values and whatever looks like a credential. */
export function redactSensitiveText(text, secrets = []) {
  let redacted = String(text ?? "");
  for (const secret of secrets) if (secret) redacted = maskValue(redacted, String(secret));
  return maskCredentialShapes(redacted);
}

/** Masks whatever is shaped like a credential, whether or not this computer knows it. */
export function maskCredentialShapes(text, mask = MASK) {
  return SHAPES.reduce((masked, shape) => masked.replace(shape, (_, before) => `${typeof before === "string" ? before : ""}${mask}`), String(text ?? ""));
}

/** A function that masks this environment's and config's credentials, and the user's Telegram id, in any text. */
export function createSecretRedactor({ env, config } = {}) {
  const userId = telegramUserId(env);
  const secrets = privateValues({ env, config }).filter((value) => value !== userId);
  return (text) => {
    const redacted = redactSensitiveText(text, secrets);
    return userId ? redacted.split(userId).join("<telegram-id>") : redacted;
  };
}

/**
 * After "a token is missing" the natural next step is to search the environment
 * or the config for its name, and that prints the value. So the error itself
 * says how to check instead.
 */
const CREDENTIAL_PROBLEM = /\b[A-Z][A-Z0-9_]*(?:TOKEN|KEY) is (?:required|not set|not configured)\b|\bunauthorized\b|\brequest failed: 40[13]\b/i;
export const CREDENTIAL_ADVICE =
  "To check a credential, run npm run doctor: it says which settings are missing, without their values. Never print .env, the environment or .openclaw/openclaw.json.";

/**
 * The last thing a failed command says. Every script in scripts/ reports
 * through this, because an error can quote whatever the failing call was given:
 * its headers, its command line, a line of the config. It never fails itself;
 * what it can't read is only not known by value.
 */
export function reportCliError(error, { root = projectRoot, prefix = "", shell = process.env, write = (line) => console.error(line) } = {}) {
  const message = error?.message ? String(error.message) : typeof error === "string" && error ? error : "Unknown error";
  // An exported value wins over the one in .env for the command itself, but either may have been printed.
  const file = attempt(() => readEnvFile(projectPath(root, ".env")), {});
  const configPath = shell.OPENCLAW_CONFIG_PATH || file.OPENCLAW_CONFIG_PATH || ".openclaw/openclaw.json";
  const config = attempt(() => readJson(projectPath(root, configPath)), {});
  const redacted = createSecretRedactor({ env: file })(createSecretRedactor({ env: { ...file, ...shell }, config })(`${prefix}${message}`));
  write(CREDENTIAL_PROBLEM.test(message) ? `${redacted}\n${CREDENTIAL_ADVICE}` : redacted);
}

function maskValue(text, value) {
  if (value.length >= MIN_ANYWHERE_LENGTH) return text.split(value).join(MASK);
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, "gu"), MASK);
}

function telegramUserId(env) {
  const id = String(env?.TELEGRAM_USER_ID ?? "").trim();
  return /^\d{5,}$/.test(id) ? id : null;
}

function collectConfigSecrets(value, found, path = "") {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (typeof child === "string") {
      if (SECRET_CONFIG_NAME.test(childPath)) found.push([childPath, child]);
    } else {
      collectConfigSecrets(child, found, childPath);
    }
  }
}

function encodeForUrl(value) {
  return attempt(() => encodeURIComponent(value), value);
}

function attempt(read, otherwise) {
  try {
    return read();
  } catch {
    return otherwise;
  }
}
