export const EXPECTED_JOURNEYS = [
  "cli",
  "browse",
  "setup",
  "connected",
  "yourself",
  "download",
  "build",
  "sandbox",
  "verify-data",
  "first-run",
  "colleague",
];

function escapeCell(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function formatDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) {
    return "—";
  }
  return `${seconds.toFixed(1)}s`;
}

function formatTimings(timings) {
  if (!timings || typeof timings !== "object") {
    return "—";
  }
  const entries = Object.entries(timings).filter(([, ms]) => typeof ms === "number" && Number.isFinite(ms));
  if (entries.length === 0) {
    return "—";
  }
  return entries
    .map(([label, ms]) => `${escapeCell(label)}: ${(ms / 1000).toFixed(1)}s`)
    .join("; ");
}

function firstRunNotes(entry) {
  const metrics = entry?.firstRun;
  if (!metrics) {
    return "—";
  }
  const deadEnds = Array.isArray(metrics.deadEnds) ? metrics.deadEnds.length : 0;
  return escapeCell(
    `stepsAfterCli ${metrics.stepsAfterCli}, promptsAfterCli ${metrics.promptsAfterCli}, ${metrics.msToFirstBuild} ms, ${deadEnds} dead ends`,
  );
}

function firstErrorLine(error) {
  if (!error) {
    return "—";
  }
  const first = String(error).split(/\r?\n/).find((line) => line.trim().length > 0) ?? "Failed";
  const clipped = first.length > 140 ? `${first.slice(0, 137)}...` : first;
  return escapeCell(clipped);
}

/**
 * Formats a Markdown scorecard from verify.mjs results.json entries.
 */
export function formatScorecard(results, options = {}) {
  const list = Array.isArray(results) ? results : [];
  const total = list.length;
  const passed = list.filter((entry) => entry?.passed === true).length;
  const failed = total - passed;
  const allPassed = total > 0 && failed === 0;
  const statusLabel = total === 0 ? "FAIL (no journey results recorded)" : allPassed ? `PASS (${passed}/${total} journeys passed)` : `FAIL (${passed}/${total} journeys passed, ${failed} failed)`;

  const meta = [`**Result:** ${statusLabel}`];
  if (typeof options.wallSeconds === "number" && Number.isFinite(options.wallSeconds)) {
    meta.push(`**Wall time:** ${options.wallSeconds.toFixed(1)}s`);
  }
  if (options.latencyMs !== undefined && options.latencyMs !== null && String(options.latencyMs) !== "") {
    meta.push(`**Simulated latency:** ${escapeCell(options.latencyMs)}ms`);
  }

  const lines = [
    "## Hypersmith E2E Eval Scorecard",
    "",
    meta.join(" · "),
    "",
  ];

  if (total === 0) {
    lines.push("No `results.json` entries were produced. Check the workflow logs (doctor check or VSIX packaging may have failed before journeys started).");
    lines.push("");
    return `${lines.join("\n")}\n`;
  }

  lines.push("| Journey | Status | Duration | Key Timings | Notes |");
  lines.push("| --- | --- | --- | --- | --- |");

  for (const entry of list) {
    const name = `\`${escapeCell(entry.name)}\``;
    const status = entry.passed ? "PASS" : "FAIL";
    const duration = formatDuration(entry.seconds);
    const timings = formatTimings(entry.timings);
    const notes = entry.passed ? firstRunNotes(entry) : firstErrorLine(entry.error);
    lines.push(`| ${name} | ${status} | ${duration} | ${timings} | ${notes} |`);
  }

  const failures = list.filter((entry) => !entry.passed);
  if (failures.length > 0) {
    const stepTails = options.stepTails ?? {};
    lines.push("");
    lines.push("### Failure Details");
    for (const entry of failures) {
      lines.push("");
      lines.push(`<details><summary><code>${escapeCell(entry.name)}</code> failure log</summary>`);
      lines.push("");
      if (entry.error) {
        lines.push("```text");
        lines.push(String(entry.error).trimEnd());
        lines.push("```");
      }
      const tail = stepTails[entry.name];
      if (tail) {
        lines.push("");
        lines.push("Last recorded steps:");
        lines.push("");
        lines.push("```text");
        lines.push(String(tail).trimEnd());
        lines.push("```");
      }
      lines.push("");
      lines.push("</details>");
    }
  }

  lines.push("");
  return `${lines.join("\n")}\n`;
}
