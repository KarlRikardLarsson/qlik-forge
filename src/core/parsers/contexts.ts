import type { QlikContext } from "../types";
import { asArray, asRecord, extractJsonPayload, readBoolean, readString } from "./json";

export function parseContexts(output: string, currentName?: string): QlikContext[] {
  const json = extractJsonPayload(output);
  if (json !== undefined) {
    return parseContextsJson(json, currentName);
  }
  return parseContextsTable(output, currentName);
}

function parseContextsJson(json: unknown, currentName?: string): QlikContext[] {
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const record = json as Record<string, unknown>;
    const nested = asArray(json);
    if (nested.length === 0) {
      return Object.entries(record)
        .filter(([, value]) => value && typeof value === "object" && !Array.isArray(value))
        .map(([name, value]) => {
          const contextRecord = asRecord(value);
          if (!looksLikeContextRecord(contextRecord)) {
            return undefined;
          }
          return contextFromRecord(name, contextRecord, currentName);
        })
        .filter((item): item is QlikContext => Boolean(item));
    }
  }

  return asArray(json)
    .map((entry) => {
      if (typeof entry === "string") {
        return {
          name: entry,
          current: currentName ? entry === currentName : false,
        } satisfies QlikContext;
      }
      const record = asRecord(entry);
      const name = readString(record, ["name", "Name", "context", "id"]);
      if (!name) {
        return undefined;
      }
      return contextFromRecord(name, record, currentName);
    })
    .filter((item): item is QlikContext => Boolean(item));
}

function looksLikeContextRecord(record: Record<string, unknown> | undefined): boolean {
  if (!record) {
    return false;
  }
  return Boolean(
    readString(record, ["name", "Name", "context", "server", "Server", "url"]) ||
      readBoolean(record, ["current", "Current", "active"]) !== undefined,
  );
}

function contextFromRecord(
  name: string,
  record: Record<string, unknown> | undefined,
  currentName?: string,
): QlikContext {
  const current =
    readBoolean(record, ["current", "Current", "active", "isCurrent", "is_current"]) ??
    (currentName ? name === currentName : false);
  return {
    name,
    current,
    server: readString(record, ["server", "Server", "url", "URL"]),
    serverType: readString(record, ["serverType", "server-type", "ServerType", "type"]),
  };
}

export function parseContextsTable(output: string, currentName?: string): QlikContext[] {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.replace(/\t/g, "  "))
    .filter((line) => line.trim().length > 0);

  if (lines.length === 0) {
    return [];
  }

  const contexts: QlikContext[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (/^[\s-*]*name\b/i.test(line) || /^-+$/.test(line.trim())) {
      continue;
    }

    const marked = /^\s*\*/.test(line) || /\*\s*$/.test(line);
    const cleaned = line.replace(/^\s*\*\s*/, "").replace(/\s*\*\s*$/, "").trim();
    if (!cleaned) {
      continue;
    }

    const columns = cleaned.split(/\s{2,}|\s+\|\s+/).map((part) => part.trim()).filter(Boolean);
    const name = columns[0];
    if (!name || /^current$/i.test(name)) {
      continue;
    }

    const currentToken = columns.find((column) => /^(true|yes|\*|current)$/i.test(column));
    const current =
      marked ||
      Boolean(currentToken) ||
      (currentName ? name === currentName : false);

    contexts.push({
      name,
      current,
      server: columns.find((column) => /^https?:\/\//i.test(column)),
    });
  }

  if (contexts.length > 0 && !contexts.some((context) => context.current) && currentName) {
    return contexts.map((context) => ({
      ...context,
      current: context.name === currentName,
    }));
  }

  return contexts;
}

export function parseCurrentContextName(output: string): string | undefined {
  const json = extractJsonPayload(output);
  const record = asRecord(json);
  const fromJson = readString(record, ["name", "Name", "context"]);
  if (fromJson) {
    return fromJson;
  }
  const match = output.match(/^\s*name\s*[:=]\s*(.+)$/im) ?? output.match(/current context[:\s]+(\S+)/i);
  return match?.[1]?.trim();
}
