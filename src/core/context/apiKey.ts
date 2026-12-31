import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** Warn when a new key lasts less than this. */
export const SHORT_KEY_DAYS = 90;
/** Remind when the current key expires within this. */
export const RENEW_WITHIN_DAYS = 7;

const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;

/** The profile page where a person generates an API key. */
export function apiKeysPageUrl(tenantUrl: string): string {
  return `${new URL(tenantUrl).origin}/settings/api-keys`;
}

/** A Qlik API key JWT in `text`, or undefined. */
export function apiKeyFromText(text: string): string | undefined {
  return JWT.exec(text.trim())?.[0];
}

export function looksLikeQlikApiKey(text: string): boolean {
  return apiKeyFromText(text) !== undefined;
}

/**
 * A pasted or copied value that can be a Qlik API key for `tenantUrl`.
 * The token must be a JWT with an `exp` claim. When it also names an audience,
 * that audience must be this tenant.
 */
export function plausibleQlikApiKey(text: string, tenantUrl: string): string | undefined {
  const key = apiKeyFromText(text);
  if (!key || !jwtExpiry(key)) {
    return undefined;
  }
  const audience = jwtAudience(key);
  if (audience !== undefined && !audienceMatchesTenant(audience, tenantUrl)) {
    return undefined;
  }
  return key;
}

function jwtAudience(token: string): unknown {
  const payload = token.split(".")[1];
  if (!payload) {
    return undefined;
  }
  try {
    return (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { aud?: unknown }).aud;
  } catch {
    return undefined;
  }
}

function audienceMatchesTenant(audience: unknown, tenantUrl: string): boolean {
  let host: string;
  try {
    host = new URL(tenantUrl).host.toLowerCase();
  } catch {
    return false;
  }
  const values = Array.isArray(audience) ? audience : [audience];
  return values.some((value) => {
    if (typeof value !== "string" || !value.trim()) {
      return false;
    }
    try {
      return new URL(value).host.toLowerCase() === host;
    } catch {
      return value.trim().toLowerCase() === host;
    }
  });
}

/** The JWT `exp` claim, without verifying the signature. */
export function jwtExpiry(token: string): Date | undefined {
  const payload = token.split(".")[1];
  if (!payload) {
    return undefined;
  }
  try {
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp?: unknown };
    return typeof json.exp === "number" ? new Date(json.exp * 1000) : undefined;
  } catch {
    return undefined;
  }
}

export function daysUntil(when: Date, now = new Date()): number {
  return Math.ceil((when.getTime() - now.getTime()) / 86_400_000);
}

export function qlikContextsFile(home = process.env.QLIK_CLI_USER_HOME_DIR || join(homedir(), ".qlik")): string {
  return join(home, "contexts.yml");
}

/**
 * The API key that qlik-cli stored for `contextName`. Never log the return value.
 * Reads `~/.qlik/contexts.yml`, which is where qlik-cli keeps contexts.
 */
export async function readStoredApiKey(
  contextName: string,
  file = qlikContextsFile(),
): Promise<string | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  return apiKeyInContextsYaml(text, contextName);
}

/** Pulls one context's Bearer token out of qlik-cli's contexts.yml. */
export function apiKeyInContextsYaml(yaml: string, contextName: string): string | undefined {
  const lines = yaml.split(/\r?\n/);
  let inContexts = false;
  let current: string | undefined;
  let indent = -1;
  for (const line of lines) {
    if (/^contexts:\s*$/.test(line)) {
      inContexts = true;
      continue;
    }
    if (!inContexts) {
      continue;
    }
    const named = /^(\s+)([^:#]+):\s*$/.exec(line);
    if (named && (indent < 0 || named[1]!.length <= indent)) {
      indent = named[1]!.length;
      current = named[2]!.trim();
      continue;
    }
    if (current !== contextName) {
      continue;
    }
    const bearer = /Authorization:\s*Bearer\s+(\S+)/i.exec(line);
    if (bearer?.[1]) {
      return bearer[1];
    }
    const apiKey = /^\s+api-key:\s*(\S+)/.exec(line);
    if (apiKey?.[1]) {
      return apiKey[1];
    }
  }
  return undefined;
}

export function isUnauthorizedError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthorized|token.*(expired|invalid)|api.?key.*(expired|invalid)/i.test(text);
}
