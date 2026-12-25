import type { QlikContext } from "../types";

/** Reads the table from `qlik context ls`, which has no JSON output. An asterisk marks the current context. */
export function parseContexts(output: string): QlikContext[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [, marker, row = ""] = /^\s*(\*\s+)?(.*?)\s*$/.exec(line) ?? [];
    const columns = row.split(/\s{2,}|\t+/);
    const [name] = columns;
    if (!name || name.toLowerCase() === "name") {
      return [];
    }
    return [
      {
        name,
        current: Boolean(marker) || columns.includes("*"),
        server: columns.find((column) => /^https?:\/\//i.test(column)),
      },
    ];
  });
}
