import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  apiKeyFromText,
  apiKeyInContextsYaml,
  apiKeysPageUrl,
  daysUntil,
  isUnauthorizedError,
  jwtExpiry,
  looksLikeQlikApiKey,
  plausibleQlikApiKey,
  readStoredApiKey,
} from "../src/core/context/apiKey";

function jwt(exp: number, aud?: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp, sub: "user-1", ...(aud ? { aud } : {}) })).toString("base64url");
  return `${header}.${payload}.sig`;
}

describe("Qlik API keys", () => {
  it("opens the tenant profile API keys page", () => {
    expect(apiKeysPageUrl("https://tenant.example/")).toBe("https://tenant.example/settings/api-keys");
  });

  it("recognises a Qlik API key JWT on the clipboard", () => {
    const key = jwt(2_000_000_000);
    expect(looksLikeQlikApiKey(key)).toBe(true);
    expect(apiKeyFromText(`  ${key}  `)).toBe(key);
    expect(looksLikeQlikApiKey("admin-key")).toBe(false);
    expect(apiKeyFromText("not a key")).toBeUndefined();
  });

  it("accepts a tenant API key and rejects other clipboard text", () => {
    const tenant = "https://tenant.example";
    const key = jwt(2_000_000_000);
    const otherTenant = jwt(2_000_000_000, "https://other.example");
    const matching = jwt(2_000_000_000, "https://tenant.example/api");
    expect(plausibleQlikApiKey(`  ${key}  `, tenant)).toBe(key);
    expect(plausibleQlikApiKey(matching, tenant)).toBe(matching);
    expect(plausibleQlikApiKey(otherTenant, tenant)).toBeUndefined();
    expect(plausibleQlikApiKey("admin-key", tenant)).toBeUndefined();
    expect(plausibleQlikApiKey("eyJhbGciOiJub25lIn0.e30.sig", tenant)).toBeUndefined();
  });

  it("reads the expiry from the JWT without verifying it", () => {
    const expires = jwtExpiry(jwt(1_800_000_000));
    expect(expires?.toISOString()).toBe(new Date(1_800_000_000 * 1000).toISOString());
    expect(daysUntil(new Date("2026-01-08T00:00:00Z"), new Date("2026-01-01T00:00:00Z"))).toBe(7);
    expect(jwtExpiry("not-a-jwt")).toBeUndefined();
  });

  it("reads the stored key from qlik-cli contexts.yml and never needs another store", async () => {
    const key = jwt(1_900_000_000);
    const yaml = `current-context: demo
contexts:
    demo:
        headers:
            Authorization: Bearer ${key}
        server: https://tenant.example
    other:
        headers:
            Authorization: Bearer other-key
        server: https://other.example
`;
    expect(apiKeyInContextsYaml(yaml, "demo")).toBe(key);
    expect(apiKeyInContextsYaml(yaml, "missing")).toBeUndefined();

    const dir = await mkdtemp(join(tmpdir(), "hypersmith-contexts-"));
    const file = join(dir, "contexts.yml");
    await writeFile(file, yaml);
    expect(await readStoredApiKey("demo", file)).toBe(key);
    expect(await readStoredApiKey("demo", join(dir, "missing.yml"))).toBeUndefined();
  });

  it("treats 401 responses as a reason to renew", () => {
    expect(isUnauthorizedError(new Error("qlik user me failed: 401 Unauthorized"))).toBe(true);
    expect(isUnauthorizedError(new Error("network down"))).toBe(false);
  });
});
