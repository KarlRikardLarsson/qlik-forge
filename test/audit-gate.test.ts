import { describe, expect, it } from "vitest";

const loadAudit = () => import("../scripts/audit.mjs");

describe("dependency audit gate", () => {
  it("passes on an empty vulnerability report when no exceptions are configured", async () => {
    const { evaluateAuditReport } = await loadAudit();
    expect(evaluateAuditReport({ vulnerabilities: {} }, {})).toEqual({
      ok: true,
      blocked: [],
      staleAllowlist: [],
    });
  });

  it("blocks unallowlisted moderate, high, and critical advisories", async () => {
    const { evaluateAuditReport } = await loadAudit();
    const report = {
      vulnerabilities: {
        tinypool: {
          name: "tinypool",
          via: [
            {
              dependency: "tinypool",
              severity: "critical",
              title: "Prototype Pollution to RCE",
              url: "https://github.com/advisories/GHSA-5gmw-xhrv-c9v3",
            },
          ],
        },
        esbuild: {
          name: "esbuild",
          via: [
            {
              dependency: "esbuild",
              severity: "moderate",
              title: "Dev server CORS",
              url: "https://github.com/advisories/GHSA-67mh-4wv8-2f99",
            },
          ],
        },
      },
    };
    const result = evaluateAuditReport(report, {});
    expect(result.ok).toBe(false);
    expect(result.blocked.map((item) => item.dependency)).toEqual([
      "tinypool",
      "esbuild",
    ]);
  });

  it("fails when an allowlisted advisory has been resolved upstream", async () => {
    const { evaluateAuditReport } = await loadAudit();
    const result = evaluateAuditReport(
      { vulnerabilities: {} },
      { "https://github.com/advisories/GHSA-example": "domutils" },
    );
    expect(result.ok).toBe(false);
    expect(result.staleAllowlist).toEqual(["https://github.com/advisories/GHSA-example"]);
  });

  it("requires both URL and dependency name to match an allowlist entry", async () => {
    const { ALLOWED_ADVISORIES, evaluateAuditReport } = await loadAudit();
    const [allowedUrl] = Object.keys(ALLOWED_ADVISORIES);
    const result = evaluateAuditReport(
      {
        vulnerabilities: {
          otherPkg: {
            name: "otherPkg",
            via: [
              {
                dependency: "otherPkg",
                severity: "high",
                title: "Spoofed package",
                url: allowedUrl,
              },
            ],
          },
        },
      },
      { [allowedUrl!]: "domutils" },
    );
    expect(result.ok).toBe(false);
    expect(result.blocked).toHaveLength(1);
    expect(result.staleAllowlist).toEqual([allowedUrl]);
  });
});
