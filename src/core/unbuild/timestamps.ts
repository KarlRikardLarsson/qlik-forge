const JSON_EXTENSIONS = new Set([".json"]);
const YAML_EXTENSIONS = new Set([".yml", ".yaml"]);

export function isStructuredDataFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return [...JSON_EXTENSIONS, ...YAML_EXTENSIONS].some((ext) => lower.endsWith(ext));
}

export function stripTimestampFields(
  value: unknown,
  fields: Iterable<string>,
): unknown {
  const fieldSet = fields instanceof Set ? fields : new Set(fields);
  return stripValue(value, fieldSet);
}

function stripValue(value: unknown, fields: Set<string>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripValue(item, fields));
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (fields.has(key)) {
        continue;
      }
      result[key] = stripValue(nested, fields);
    }
    return result;
  }
  return value;
}

export function stripTimestampFieldsFromJsonText(
  text: string,
  fields: Iterable<string>,
): string {
  const parsed = JSON.parse(text) as unknown;
  const stripped = stripTimestampFields(parsed, fields);
  return `${JSON.stringify(stripped, null, 2)}\n`;
}

export function stripTimestampFieldsFromYamlText(
  text: string,
  fields: Iterable<string>,
): string {
  const fieldSet = fields instanceof Set ? fields : new Set(fields);
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];

  for (const line of lines) {
    const match = line.match(/^(\s*)(?:-\s+)?([^:#\s][^:]*):(?:\s|$)/);
    const key = match?.[2]?.trim().replace(/^['"]|['"]$/g, "");
    if (key && fieldSet.has(key)) {
      continue;
    }
    kept.push(line);
  }

  const normalized = kept.join("\n").replace(/\n*$/, "\n");
  return normalized;
}

export function stableStringifyJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
