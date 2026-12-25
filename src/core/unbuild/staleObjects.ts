import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export interface ObjectSnapshot {
  files: Map<string, number>;
  startedAtMs: number;
}

export async function snapshotObjects(objectsDir: string): Promise<ObjectSnapshot> {
  return {
    files: await listObjectMtimes(objectsDir),
    startedAtMs: Date.now(),
  };
}

export async function removeStaleObjects(
  objectsDir: string,
  snapshot: ObjectSnapshot,
): Promise<string[]> {
  const removed: string[] = [];
  const current = await listObjectMtimes(objectsDir);
  for (const [fileName, previousMtime] of snapshot.files) {
    const currentMtime = current.get(fileName);
    if (currentMtime === undefined) {
      continue;
    }
    const rewritten = currentMtime > previousMtime || currentMtime >= snapshot.startedAtMs;
    if (!rewritten) {
      await rm(join(objectsDir, fileName));
      removed.push(fileName);
    }
  }
  return removed.sort();
}

async function listObjectMtimes(objectsDir: string): Promise<Map<string, number>> {
  const files = new Map<string, number>();
  let entries;
  try {
    entries = await readdir(objectsDir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const info = await stat(join(objectsDir, entry.name));
    files.set(entry.name, info.mtimeMs);
  }
  return files;
}
