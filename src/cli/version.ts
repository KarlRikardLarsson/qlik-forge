import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readCliVersion(): string {
  const candidates = [
    join(__dirname, "..", "package.json"),
    join(__dirname, "..", "..", "package.json"),
    join(process.cwd(), "package.json"),
  ];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { name?: string; version?: string };
      if (parsed.name === "qlik-forge" && parsed.version) {
        return parsed.version;
      }
    } catch {
      // Try the next candidate.
    }
  }
  return "0.0.0";
}
