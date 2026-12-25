const SECRET_KEY_RE =
  /^(password|passwd|pwd|secret|token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|authorization)$/i;

const SECRET_VALUE_RE =
  /(password|secret|token|api[-_]?key)\s*[:=]\s*['"]?([^\s'"]+)/gi;

export function redactSecretsInValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretsInValue(item));
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key) && nested !== null && nested !== "") {
        result[key] = "";
        continue;
      }
      result[key] = redactSecretsInValue(nested);
    }
    return result;
  }
  return value;
}

export function redactSecretsInJsonText(text: string): string {
  const parsed = JSON.parse(text) as unknown;
  return `${JSON.stringify(redactSecretsInValue(parsed), null, 2)}\n`;
}

export function redactSecretsInYamlText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^(\s*(?:-\s+)?)([^:#\s][^:]*):(\s*)(.*)$/);
      if (!match) {
        return line;
      }
      const key = match[2]?.trim().replace(/^['"]|['"]$/g, "") ?? "";
      if (SECRET_KEY_RE.test(key) && match[4] && match[4] !== '""' && match[4] !== "''") {
        return `${match[1]}${match[2]}:${match[3]}""`;
      }
      return line;
    })
    .join("\n")
    .replace(/\n*$/, "\n");
}

export function containsSecretLikeValue(text: string): boolean {
  SECRET_VALUE_RE.lastIndex = 0;
  return SECRET_VALUE_RE.test(text);
}
