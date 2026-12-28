import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { FORBIDDEN_SRC_FILES } from "../layout/paths";
import { mapParallel, PARALLEL_FILES } from "../parallel";
import { cleanJson, cleanYaml } from "./clean";

export interface CleanupReport {
  filesRewritten: string[];
  filesRemoved: string[];
}

/** Removes files that must not be in git, and cleans the rest. */
export async function cleanupUnbuiltApp(directory: string): Promise<CleanupReport> {
  const filesRemoved = (await listFiles(directory)).filter((file) =>
    (FORBIDDEN_SRC_FILES as readonly string[]).includes(basename(file).toLowerCase()),
  );
  await Promise.all(filesRemoved.map((file) => rm(file, { force: true })));
  const { filesRewritten } = await rewriteCleanFiles(directory);
  return { filesRewritten, filesRemoved };
}

/** Strips volatile fields and secrets, and writes JSON with the indentation of a download. */
export async function rewriteCleanFiles(
  directory: string,
): Promise<{ filesRewritten: string[]; invalidFiles: string[] }> {
  const filesRewritten: string[] = [];
  const invalidFiles: string[] = [];
  const files = (await listFiles(directory)).filter((file) => /\.(json|ya?ml)$/i.test(file));
  await mapParallel(files, PARALLEL_FILES, async (file) => {
    const original = await readFile(file, "utf8");
    let next: string;
    try {
      next = /\.json$/i.test(file)
        ? `${JSON.stringify(cleanJson(JSON.parse(original)), null, 2)}\n`
        : cleanYaml(original);
    } catch {
      invalidFiles.push(file);
      return;
    }
    if (next !== original.replace(/\r\n/g, "\n")) {
      await writeFile(file, next, "utf8");
      filesRewritten.push(file);
    }
  });
  return { filesRewritten: filesRewritten.sort(), invalidFiles: invalidFiles.sort() };
}

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? listFiles(path) : entry.isFile() ? [path] : [];
    }),
  );
  return nested.flat();
}
