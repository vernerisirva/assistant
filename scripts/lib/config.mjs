import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export function readJson(path) {
  return parseJsonText(readFileSync(path, "utf8"), path);
}

/** JSON.parse quotes the text around a mistake, and in the runtime config that can be a token. This names only the place. */
export function parseJsonText(text, path) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const place = /line \d+ column \d+/.exec(error.message)?.[0];
    throw new Error(`${path} is not valid JSON${place ? ` (${place})` : ""}.`);
  }
}

export function projectPath(projectRoot, relativePath) {
  return resolve(projectRoot, relativePath);
}

export function safeOpenClawPath(projectRoot, relativePath, envName) {
  const invalidPathError = new Error(`${envName} must be a relative path under .openclaw/`);

  if (typeof relativePath !== "string" || relativePath.trim().length === 0) {
    throw invalidPathError;
  }

  const pathSegments = relativePath.split(/[\\/]+/).filter((segment) => segment && segment !== ".");
  if (isAbsolute(relativePath) || pathSegments[0] !== ".openclaw" || pathSegments.includes("..")) {
    throw invalidPathError;
  }

  const outputPath = resolve(projectRoot, relativePath);
  const generatedRoot = resolve(projectRoot, ".openclaw");
  const relativeOutput = relative(generatedRoot, outputPath);

  if (relativeOutput === "" || relativeOutput === ".." || relativeOutput.startsWith(`..${sep}`) || isAbsolute(relativeOutput)) {
    throw invalidPathError;
  }

  return outputPath;
}

export function safeGeneratedPath(projectRoot, relativePath) {
  return safeOpenClawPath(projectRoot, relativePath, "OPENCLAW_CONFIG_PATH");
}
