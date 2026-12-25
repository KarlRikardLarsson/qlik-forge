import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { asRecord } from "../parsers/json";
import { sanitizeFileName } from "../layout/paths";

/** Item key to content hash, as the cloud app was when it was last downloaded or built. */
export type Baseline = Record<string, string>;

const FORGE_DIR = ".qlik-forge";

function baselinePath(workspaceRoot: string, appId: string): string {
  return join(workspaceRoot, FORGE_DIR, "baseline", `${sanitizeFileName(appId)}.json`);
}

export async function readBaseline(workspaceRoot: string, appId: string): Promise<Baseline> {
  try {
    const parsed = asRecord(JSON.parse(await readFile(baselinePath(workspaceRoot, appId), "utf8")));
    return Object.fromEntries(
      Object.entries(parsed ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

export async function writeBaseline(
  workspaceRoot: string,
  appId: string,
  baseline: Baseline,
): Promise<void> {
  const path = baselinePath(workspaceRoot, appId);
  await mkdir(join(path, ".."), { recursive: true });
  // The baseline describes this machine's last sync, so it stays out of git.
  await writeFile(join(workspaceRoot, FORGE_DIR, ".gitignore"), "baseline/\n", { flag: "wx" }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") {
        throw error;
      }
    },
  );
  await writeFile(path, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
}
