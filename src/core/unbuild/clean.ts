/** Changes on every download, whoever edits the app. */
const VOLATILE = new Set([
  "createdDate",
  "modifiedDate",
  "publishTime",
  "lastReloadTime",
  "qLastReloadTime",
  "qSavedInProductVersion",
  "modifiedByUserId",
  "createdByUserId",
  "qFileTime",
]);
const SECRET_KEY =
  /^(password|passwd|pwd|secret|token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|authorization)$/i;

/** A copy of JSON data without volatile fields, and with the values of secrets blanked. */
export function cleanJson(value: unknown, sortKeys = false): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cleanJson(item, sortKeys));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const entries = Object.entries(value).filter(([key]) => !VOLATILE.has(key));
  if (sortKeys) {
    entries.sort(([left], [right]) => (left < right ? -1 : 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, nested] of entries) {
    result[key] = nested !== null && nested !== "" && SECRET_KEY.test(key) ? "" : cleanJson(nested, sortKeys);
  }
  return result;
}

/** Cleans YAML line by line, which keeps comments and formatting. */
export function cleanYaml(text: string): string {
  const lines = text.split(/\r?\n/).flatMap((line) => {
    const [, start = "", name = "", space = "", value = ""] =
      /^(\s*(?:-\s+)?)([^:#\s][^:]*):(?=\s|$)(\s*)(.*)$/.exec(line) ?? [];
    const key = name.trim().replace(/^['"]|['"]$/g, "");
    if (VOLATILE.has(key)) {
      return [];
    }
    return [value && value !== '""' && value !== "''" && SECRET_KEY.test(key) ? `${start}${name}:${space}""` : line];
  });
  return lines.join("\n").replace(/\n*$/, "\n");
}
