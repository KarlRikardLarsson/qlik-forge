import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BLOCKED_SEVERITIES = new Set(["moderate", "high", "critical"]);

/**
 * Narrow, advisory-pinned exceptions for transitive dev-only advisories that
 * cannot be overridden without breaking upstream packages. Stale entries fail
 * the check so exceptions are removed as soon as upstream ships a fix.
 */
export const ALLOWED_ADVISORIES = {
  // @vscode/vsce -> cheerio@1.2.0 -> cheerio-select@2.1.0 (all latest) break with
  // "adapter.isTag is not a function" on pure-ESM domutils@4. Only runs at VSIX
  // packaging time against this repo's own README.md.
  "https://github.com/advisories/GHSA-42h4-gpjh-8xhf": "domutils",
  "https://github.com/advisories/GHSA-qx47-vpjg-465w": "domutils",
  "https://github.com/advisories/GHSA-f3vc-4w2g-4762": "domutils",
  "https://github.com/advisories/GHSA-5pwf-qwq7-cwxj": "domutils",
  "https://github.com/advisories/GHSA-pvqx-4ghw-x6gp": "domutils",
  "https://github.com/advisories/GHSA-67qx-9g9r-35qr": "domutils",
};

/**
 * Evaluates a parsed `npm audit --json` v2 report against the allowlist.
 * Returns any unallowlisted moderate/high/critical advisories and any stale allowlist keys.
 */
export function evaluateAuditReport(report, allowlist = ALLOWED_ADVISORIES) {
  const vulnerabilities = report?.vulnerabilities ?? {};
  const blocked = [];
  const seenAllowed = new Set();

  for (const entry of Object.values(vulnerabilities)) {
    const via = Array.isArray(entry?.via) ? entry.via : [];
    for (const item of via) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const severity = String(item.severity ?? "").toLowerCase();
      if (!BLOCKED_SEVERITIES.has(severity)) {
        continue;
      }
      const url = String(item.url ?? "");
      const dependency = String(item.dependency ?? entry.name ?? "unknown");
      if (url && allowlist[url] === dependency) {
        seenAllowed.add(url);
        continue;
      }
      blocked.push({
        dependency,
        severity,
        url,
        title: String(item.title ?? ""),
      });
    }
  }

  const staleAllowlist = Object.keys(allowlist).filter((url) => !seenAllowed.has(url));
  return {
    ok: blocked.length === 0 && staleAllowlist.length === 0,
    blocked,
    staleAllowlist,
  };
}

function runNpmAudit() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  try {
    return execFileSync(npm, ["audit", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (error && typeof error === "object" && "stdout" in error && typeof error.stdout === "string" && error.stdout.trim()) {
      return error.stdout;
    }
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const raw = runNpmAudit();
  const report = JSON.parse(raw);
  if (report.error) {
    console.error(`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
    process.exit(1);
  }
  const result = evaluateAuditReport(report);
  if (!result.ok) {
    for (const item of result.blocked) {
      console.error(`Unallowlisted ${item.severity} advisory in ${item.dependency}: ${item.title} (${item.url})`);
    }
    for (const url of result.staleAllowlist) {
      console.error(`Stale audit allowlist entry (advisory resolved upstream): ${url} — remove it from scripts/audit.mjs`);
    }
    process.exit(1);
  }
  const allowedCount = Object.keys(ALLOWED_ADVISORIES).length;
  console.log(`Dependency audit passed (0 unallowlisted moderate/high/critical advisories; ${allowedCount} documented upstream-blocked exceptions).`);
}
