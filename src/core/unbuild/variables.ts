import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptVariableMatcher } from "../inspect/script";
import { asRecord, readString } from "../parsers/json";
import { compareNames } from "../sort";
import type { UnbuildCleanupOptions } from "../types";
import { redactSecretsInValue } from "./secrets";
import { stripTimestampFields } from "./timestamps";

const SECRET_NAME = /password|passwd|pwd|secret|token|api[-_]?key|credential/i;

/**
 * Moves the variables out of the unbuilt source, one entry per variable, sorted by name.
 * Variables set by the load script are left out: the script owns them, and their
 * values can change with every reload. Returns the names left out as possible secrets.
 */
export async function extractVariables(
  srcDir: string,
  variablesPath: string,
  script: string,
  options: UnbuildCleanupOptions,
): Promise<string[]> {
  const text = await readFile(join(srcDir, "variables.json"), "utf8").catch(() => undefined);
  if (text === undefined) {
    return [];
  }
  const parsed = text.trim() ? (JSON.parse(text) as unknown) : [];
  const setByScript = scriptVariableMatcher(script);
  const secrets: string[] = [];
  const kept: Array<{ name: string; value: unknown }> = [];
  for (const value of Array.isArray(parsed) ? parsed : []) {
    const name = readString(asRecord(value), ["qName"]);
    if (!name || setByScript(name)) {
      continue;
    }
    if (options.redactSecrets && SECRET_NAME.test(name)) {
      secrets.push(name);
      continue;
    }
    const stripped = options.stripTimestamps
      ? stripTimestampFields(value, options.timestampFields)
      : value;
    kept.push({ name, value: options.redactSecrets ? redactSecretsInValue(stripped) : stripped });
  }
  if (kept.length === 0) {
    await rm(variablesPath, { force: true });
    return secrets;
  }
  kept.sort((left, right) => compareNames(left.name, right.name));
  await writeFile(variablesPath, `${JSON.stringify(kept.map((item) => item.value), null, 2)}\n`, "utf8");
  return secrets;
}
