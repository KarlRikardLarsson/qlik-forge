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
import { QLIK_API_KEY_PAYLOAD, qlikApiKeyJwt } from "./fixtures/qlikApiKey.cjs";

describe("Qlik API keys", () => {
  it("opens the tenant profile API keys page", () => {
    expect(apiKeysPageUrl("https://tenant.example/")).toBe("https://tenant.example/settings/api-keys");
  });

  it("recognises a Qlik API key JWT on the clipboard", () => {
    const key = qlikApiKeyJwt();
    expect(looksLikeQlikApiKey(key)).toBe(true);
    expect(apiKeyFromText(`  ${key}  `)).toBe(key);
    expect(looksLikeQlikApiKey("admin-key")).toBe(false);
    expect(apiKeyFromText("not a key")).toBeUndefined();
  });

  it("accepts a real Qlik API key payload and rejects other clipboard text", () => {
    const key = qlikApiKeyJwt();
    const withoutAudience = qlikApiKeyJwt({ aud: undefined });
    const withoutExpiry = qlikApiKeyJwt({ exp: undefined });
    expect(QLIK_API_KEY_PAYLOAD).toEqual({
      aud: "qlik.api",
      iss: "qlik.api/api-keys",
      sub: "user-1",
      subType: "user",
      tenantId: "tenant-1",
      jti: "key-1",
      exp: 2_000_000_000,
    });
    expect(plausibleQlikApiKey(`  ${key}  `)).toBe(key);
    expect(plausibleQlikApiKey(withoutAudience)).toBe(withoutAudience);
    expect(plausibleQlikApiKey(withoutExpiry)).toBe(withoutExpiry);
    expect(plausibleQlikApiKey("admin-key")).toBeUndefined();
    expect(plausibleQlikApiKey("eyJhbGciOiJub25lIn0.not-json.sig")).toBeUndefined();
  });

  it("reads the expiry from the JWT without verifying it", () => {
    const expires = jwtExpiry(qlikApiKeyJwt({ exp: 1_800_000_000 }));
    expect(expires?.toISOString()).toBe(new Date(1_800_000_000 * 1000).toISOString());
    expect(daysUntil(new Date("2026-01-08T00:00:00Z"), new Date("2026-01-01T00:00:00Z"))).toBe(7);
    expect(jwtExpiry("not-a-jwt")).toBeUndefined();
  });

  it("reads the stored key from qlik-cli contexts.yml and never needs another store", async () => {
    const key = qlikApiKeyJwt({ exp: 1_900_000_000 });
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
