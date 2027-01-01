import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** A plain summary of the measure, dimension, sheet, and load script files that changed. */
export async function describeReviewChanges(root: string, files: string[]): Promise<{ title: string; body: string }> {
  const lines: string[] = [];
  const apps = new Set<string>();
  for (const file of files) {
    const app = appName(file);
    if (app) {
      apps.add(app);
    }
    const line = await describeFile(root, file);
    if (line) {
      lines.push(line);
    }
  }
  const names = [...apps];
  const title = names.length === 1 ? `Update ${names[0]}` : names.length > 1 ? `Update ${names.join(", ")}` : "Update this app";
  const body = [
    "Please review these changes.",
    "",
    ...(lines.length > 0 ? lines.map((line) => `- ${line}`) : ["- Files in this folder changed."]),
  ].join("\n");
  return { title, body };
}

function appName(file: string): string | undefined {
  const parts = file.split(/[\\/]/);
  if (parts[0] === "apps" && parts[1]) {
    return parts[1];
  }
  if (parts[0] === "qlik cloud" && parts[1]?.endsWith(".app.qvs")) {
    return parts[1].slice(0, -".app.qvs".length);
  }
  return undefined;
}

async function describeFile(root: string, file: string): Promise<string | undefined> {
  const app = appName(file);
  if (!app) {
    return undefined;
  }
  if (file.endsWith(".app.qvs")) {
    return `${app}: the load script changed.`;
  }
  if (file.endsWith("measures.json")) {
    return `${app}: measures changed${await titles(root, file, "measure")}.`;
  }
  if (file.endsWith("dimensions.json")) {
    return `${app}: dimensions changed${await titles(root, file, "dimension")}.`;
  }
  if (file.includes("/objects/") || file.includes("\\objects\\")) {
    return `${app}: the sheet or chart ${basename(file, ".json")} changed.`;
  }
  return `${app}: ${basename(file)} changed.`;
}

async function titles(root: string, file: string, kind: string): Promise<string> {
  try {
    const parsed = JSON.parse(await readFile(join(root, file), "utf8")) as unknown;
    const items = Array.isArray(parsed) ? parsed : [];
    const names = items
      .map((item) => (item && typeof item === "object" && "qMetaDef" in item ? titleOf(item) : undefined))
      .filter((name): name is string => Boolean(name))
      .slice(0, 6);
    return names.length > 0 ? ` (${names.join(", ")})` : "";
  } catch {
    return kind ? "" : "";
  }
}

function titleOf(item: object): string | undefined {
  const meta = (item as { qMetaDef?: { title?: unknown } }).qMetaDef;
  return typeof meta?.title === "string" ? meta.title : undefined;
}
