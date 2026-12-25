import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { FORBIDDEN_SRC_FILES } from "../layout/paths";
import type { UnbuildCleanupOptions } from "../types";
import { DEFAULT_TIMESTAMP_FIELDS } from "../types";
import { redactSecretsInJsonText, redactSecretsInYamlText } from "./secrets";
import {
  isStructuredDataFile,
  stripTimestampFieldsFromJsonText,
  stripTimestampFieldsFromYamlText,
} from "./timestamps";

export interface CleanupReport {
  filesRewritten: string[];
  filesRemoved: string[];
}

export const DEFAULT_CLEANUP_OPTIONS: UnbuildCleanupOptions = {
  stripTimestamps: true,
  timestampFields: [...DEFAULT_TIMESTAMP_FIELDS],
  redactSecrets: true,
};

export async function cleanupUnbuiltApp(
  directory: string,
  options: UnbuildCleanupOptions = DEFAULT_CLEANUP_OPTIONS,
): Promise<CleanupReport> {
  const report: CleanupReport = { filesRewritten: [], filesRemoved: [] };

  const filesBefore = await listFilesRecursive(directory);
  for (const filePath of filesBefore) {
    if ((FORBIDDEN_SRC_FILES as readonly string[]).includes(basename(filePath).toLowerCase())) {
      await removeIfExists(filePath, report);
    }
  }

  const { filesRewritten } = await rewriteCleanFiles(directory, options);
  report.filesRewritten.push(...filesRewritten);
  return report;
}

/** Strips volatile fields and secrets, and writes JSON with the indentation of a download. */
export async function rewriteCleanFiles(
  directory: string,
  options: UnbuildCleanupOptions = DEFAULT_CLEANUP_OPTIONS,
): Promise<{ filesRewritten: string[]; invalidFiles: string[] }> {
  const filesRewritten: string[] = [];
  const invalidFiles: string[] = [];
  const files = await listFilesRecursive(directory);
  for (const filePath of files) {
    if (!isStructuredDataFile(filePath)) {
      continue;
    }
    const original = await readFile(filePath, "utf8");
    let next = original;
    const isJson = filePath.toLowerCase().endsWith(".json");

    try {
      if (options.stripTimestamps) {
        next = isJson
          ? stripTimestampFieldsFromJsonText(next, options.timestampFields)
          : stripTimestampFieldsFromYamlText(next, options.timestampFields);
      } else if (isJson) {
        next = `${JSON.stringify(JSON.parse(next) as unknown, null, 2)}\n`;
      }

      if (options.redactSecrets) {
        next = isJson ? redactSecretsInJsonText(next) : redactSecretsInYamlText(next);
      }
    } catch {
      invalidFiles.push(filePath);
      continue;
    }

    const normalizedOriginal = original.replace(/\r\n/g, "\n");
    if (next !== normalizedOriginal) {
      await writeFile(filePath, next, "utf8");
      filesRewritten.push(filePath);
    }
  }

  return { filesRewritten, invalidFiles };
}

async function removeIfExists(filePath: string, report: CleanupReport): Promise<void> {
  try {
    await stat(filePath);
    await rm(filePath);
    report.filesRemoved.push(filePath);
  } catch {
    // File is already absent.
  }
}

async function listFilesRecursive(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files.sort();
}
