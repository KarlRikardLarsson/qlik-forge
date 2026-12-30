import type { AnchorAssertionResult, MeasureAssertionResult, ModelHealthResult } from "./checks";
import type { CopiedVariable } from "./variables";

export interface ReloadVerificationResult {
  passed: boolean;
  status: string;
  mode: "cloud" | "interactive-debug";
  errorMessage?: string;
  log: string[];
}

export interface AppVerifyResult {
  appName: string;
  appId?: string;
  sandboxAppId: string;
  sandboxAppName: string;
  sandboxSpaceId?: string;
  baselineAppId?: string;
  sandboxCleanedUp: boolean;
  sandboxKept: boolean;
  cleanupError?: string;
  scriptPushed: boolean;
  objectsBuilt: boolean;
  passed: boolean;
  reload: ReloadVerificationResult;
  modelHealth?: ModelHealthResult;
  measures: MeasureAssertionResult[];
  anchors?: AnchorAssertionResult[];
  copiedVariables?: CopiedVariable[];
  dataFilesCopied?: Array<{ name: string; sourceId: string; alreadyPresent: boolean }>;
  dataFilesSkipped?: Array<{ name: string; reason: string }>;
  evaluationErrorCount?: number;
  notCheckedCount?: number;
  checkedMeasureCount?: number;
  evalContext?: string;
  declaredChanges?: { sourcePath: string; measures: string[]; anchors: string[] };
  declaredChangesIgnored?: string;
  failures: string[];
}

export interface VerifyDataReport {
  passed: boolean;
  configPath: string;
  apps: AppVerifyResult[];
  markdown: string;
}

const LOG_TAIL_LINES = 20;

export function formatVerifySummaryMarkdown(report: Omit<VerifyDataReport, "markdown">): string {
  const sections: string[] = [];

  if (report.apps.length > 1) {
    const overall = report.passed ? "PASSED" : "FAILED";
    const passedCount = report.apps.filter((app) => app.passed).length;
    sections.push(
      `# Hypersmith Sandbox Data Verification — ${overall}\n\n` +
        `Verified ${report.apps.length} app(s): ${passedCount} passed, ${report.apps.length - passedCount} failed.`,
    );
  }

  for (const app of report.apps) {
    sections.push(formatAppSection(app));
  }

  return `${sections.join("\n\n---\n\n")}\n`;
}

function formatAppSection(app: AppVerifyResult): string {
  const lines: string[] = [];
  const status = app.passed ? "PASSED" : "FAILED";
  lines.push(`## Hypersmith Data Verification: ${escapeCell(app.appName)} — ${status}`);
  lines.push("");

  const cleanupNote = app.sandboxKept
    ? "kept (`--keep-sandbox`)"
    : app.sandboxCleanedUp
      ? "deleted after run"
      : `cleanup failed${app.cleanupError ? `: ${app.cleanupError}` : ""}`;
  const spaceNote = app.sandboxSpaceId ? ` in space \`${app.sandboxSpaceId}\`` : " in personal space";
  lines.push(`- **Sandbox app:** \`${app.sandboxAppName}\` (\`${app.sandboxAppId}\`)${spaceNote} — ${cleanupNote}`);
  if (app.baselineAppId) {
    lines.push(`- **Baseline app:** \`${app.baselineAppId}\``);
  } else {
    lines.push("- **Baseline app:** none configured (baseline drift checks skipped)");
  }
  lines.push(
    `- **Reload:** ${app.reload.status}${app.reload.errorMessage ? ` — ${app.reload.errorMessage}` : ""}`,
  );
  if (app.dataFilesCopied && app.dataFilesCopied.length > 0) {
    const copied = app.dataFilesCopied
      .map((file) => `${file.name}${file.alreadyPresent ? " (already present)" : ""}`)
      .join(", ");
    lines.push(`- **DataFiles copied:** ${copied}`);
  }
  if (app.dataFilesSkipped && app.dataFilesSkipped.length > 0) {
    const skipped = app.dataFilesSkipped
      .map((file) => `${file.name} (${file.reason})`)
      .join(", ");
    lines.push(`- **DataFiles skipped:** ${skipped}`);
  }
  if ((app.evaluationErrorCount ?? 0) > 0) {
    const count = app.evaluationErrorCount ?? 0;
    lines.push(`- **Evaluation errors:** ${count} evaluation error${count === 1 ? "" : "s"}`);
  }
  if (app.copiedVariables && app.copiedVariables.length > 0) {
    const names = app.copiedVariables.map((variable) => variable.name).join(", ");
    const source = app.copiedVariables[0]?.source === "src" ? "src/" : "baseline app";
    lines.push(`- **Variables copied:** ${names} (from ${source})`);
  }
  if (app.measures.length > 0) {
    const checked = app.checkedMeasureCount ?? app.measures.filter((measure) => measure.status !== "NOT_CHECKED").length;
    const notChecked = app.notCheckedCount ?? app.measures.filter((measure) => measure.status === "NOT_CHECKED").length;
    lines.push(
      `- **KPI checks:** Checked ${checked} / ${app.measures.length} measures, ${notChecked} not checked (need context)`,
    );
    if (app.evalContext) {
      lines.push(`- **KPI context:** ${escapeCell(app.evalContext)}`);
    }
  }
  if (app.declaredChangesIgnored) {
    lines.push(`- **Declared changes:** ignored — ${escapeCell(app.declaredChangesIgnored)}`);
  } else if (app.declaredChanges) {
    const names = [...app.declaredChanges.measures, ...app.declaredChanges.anchors];
    lines.push(
      `- **Declared changes:** ${names.length} name(s) from \`${escapeCell(app.declaredChanges.sourcePath)}\``,
    );
  }

  if (!app.reload.passed && app.reload.log.length > 0) {
    const tail = app.reload.log.slice(-LOG_TAIL_LINES).join("\n");
    lines.push("");
    lines.push("<details>");
    lines.push(`<summary>Reload log (last ${Math.min(app.reload.log.length, LOG_TAIL_LINES)} lines)</summary>`);
    lines.push("");
    lines.push("```text");
    lines.push(tail);
    lines.push("```");
    lines.push("");
    lines.push("</details>");
  }

  if (app.modelHealth) {
    lines.push("");
    lines.push("### Model Health");
    lines.push("");
    if (app.modelHealth.checks.length > 0) {
      lines.push("| Check | Status | Details |");
      lines.push("| --- | --- | --- |");
      for (const check of app.modelHealth.checks) {
        lines.push(
          `| ${check.label} | ${check.passed ? "PASS" : "FAIL"} | ${escapeCell(check.details)} |`,
        );
      }
    } else {
      lines.push("_All model health checks disabled in config._");
    }

    if (app.modelHealth.tables.length > 0) {
      lines.push("");
      lines.push("### Tables");
      lines.push("");
      lines.push("| Table | Rows | Fields | Keys | Flags |");
      lines.push("| --- | ---: | ---: | ---: | --- |");
      for (const table of app.modelHealth.tables) {
        const flags = [
          table.isSynthetic ? "synthetic" : undefined,
          table.isLoose ? "loose/circular" : undefined,
          table.isSystem && !table.isSynthetic ? "system" : undefined,
          !table.isSystem && !table.isSynthetic && table.rowCount <= 0 ? "empty" : undefined,
        ]
          .filter(Boolean)
          .join(", ");
        lines.push(
          `| ${escapeCell(table.name)} | ${table.rowCount.toLocaleString("en-US")} | ${table.fieldCount} | ${table.keyFieldCount} | ${flags || "—"} |`,
        );
      }
    }
  }

  if (app.anchors && app.anchors.length > 0) {
    lines.push("");
    lines.push("### Anchors");
    lines.push("");
    lines.push("| Anchor | Expression | Baseline | Sandbox | Delta | Delta % | Rules | Status |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | --- | --- |");
    for (const anchor of app.anchors) {
      const baselineDisplay = formatOptionalNumber(anchor.baselineValue, undefined, Boolean(app.baselineAppId));
      const sandboxDisplay = formatValue(anchor.sandboxValue);
      const deltaAbsDisplay = formatSignedOptional(anchor.deltaAbs);
      const deltaPctDisplay = formatDeltaPct({
        ...anchor,
        passed: anchor.passed,
        sandboxValue: anchor.sandboxValue,
        rules: anchor.rules,
        failures: anchor.failures,
        status: anchor.status === "PASS" ? "PASS" : anchor.status === "EVAL_ERROR" ? "EVAL_ERROR" : "FAIL",
      });
      const ruleDisplay = anchor.rules.length > 0 ? escapeCell(anchor.rules.join(", ")) : "info";
      const statusDisplay =
        anchor.status === "EVAL_ERROR"
          ? `EVAL_ERROR (${escapeCell(anchor.failures.join(" "))})`
          : anchor.status === "EXPECTED_CHANGE"
            ? "EXPECTED CHANGE"
            : anchor.passed
              ? "PASS"
              : `FAIL (${escapeCell(anchor.failures.join(" "))})`;
      lines.push(
        `| ${escapeCell(anchor.name)} | \`${escapeCodeCell(anchor.expression)}\` | ${baselineDisplay} | ${sandboxDisplay} | ${deltaAbsDisplay} | ${deltaPctDisplay} | ${ruleDisplay} | ${statusDisplay} |`,
      );
    }
  }

  if (app.measures.length > 0) {
    lines.push("");
    lines.push("### KPI / Measure Comparison");
    lines.push("");
    lines.push("| Measure | Expression | Baseline | Sandbox | Delta | Delta % | Rules | Status |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | --- | --- |");
    for (const measure of app.measures) {
      const baselineDisplay = formatOptionalNumber(measure.baselineValue, measure.baselineText, Boolean(app.baselineAppId));
      const sandboxDisplay = formatValue(measure.sandboxValue, measure.sandboxText);
      const deltaAbsDisplay = formatSignedOptional(measure.deltaAbs);
      const deltaPctDisplay = formatDeltaPct(measure);
      const ruleDisplay = measure.rules.length > 0 ? escapeCell(measure.rules.join(", ")) : "info";
      const statusDisplay =
        measure.status === "NOT_CHECKED"
          ? `NOT_CHECKED (${escapeCell(measure.notCheckedReason ?? "need context")})`
          : measure.status === "EVAL_ERROR"
            ? `EVAL_ERROR (${escapeCell(measure.failures.join(" "))})`
            : measure.status === "EXPECTED_CHANGE"
              ? "EXPECTED CHANGE"
              : measure.passed
                ? "PASS"
                : `FAIL (${escapeCell(measure.failures.join(" "))})`;
      lines.push(
        `| ${escapeCell(measure.name)} | \`${escapeCodeCell(measure.expression)}\` | ${baselineDisplay} | ${sandboxDisplay} | ${deltaAbsDisplay} | ${deltaPctDisplay} | ${ruleDisplay} | ${statusDisplay} |`,
      );
    }
  }

  const expectedMeasures = app.measures.filter((measure) => measure.status === "EXPECTED_CHANGE");
  const expectedAnchors = (app.anchors ?? []).filter((anchor) => anchor.status === "EXPECTED_CHANGE");
  if (expectedMeasures.length > 0 || expectedAnchors.length > 0) {
    lines.push("");
    lines.push("### Declared changes");
    lines.push("");
    lines.push("| Kind | Name | Baseline | Sandbox | Delta | Delta % |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: |");
    for (const anchor of expectedAnchors) {
      lines.push(
        `| Anchor | ${escapeCell(anchor.name)} | ${formatOptionalNumber(anchor.baselineValue, undefined, Boolean(app.baselineAppId))} | ${formatValue(anchor.sandboxValue)} | ${formatSignedOptional(anchor.deltaAbs)} | ${formatDeltaPct({ ...anchor, passed: true, rules: anchor.rules, failures: [], status: "PASS" })} |`,
      );
    }
    for (const measure of expectedMeasures) {
      lines.push(
        `| Measure | ${escapeCell(measure.name)} | ${formatOptionalNumber(measure.baselineValue, measure.baselineText, Boolean(app.baselineAppId))} | ${formatValue(measure.sandboxValue, measure.sandboxText)} | ${formatSignedOptional(measure.deltaAbs)} | ${formatDeltaPct(measure)} |`,
      );
    }
  }

  if (app.failures.length > 0) {
    lines.push("");
    lines.push("### Failures");
    lines.push("");
    for (const failure of app.failures) {
      lines.push(`- ${failure}`);
    }
  }

  return lines.join("\n");
}

function formatValue(value: number | null | undefined, text?: string): string {
  if (value === null || value === undefined) {
    const trimmed = text?.trim();
    if (!trimmed || trimmed === "-" || /^n\/a$/i.test(trimmed)) {
      return "n/a";
    }
    return escapeCell(trimmed);
  }
  return formatNum(value);
}

function formatOptionalNumber(value: number | null | undefined, text: string | undefined, hasBaseline: boolean): string {
  if (!hasBaseline) {
    return "—";
  }
  return formatValue(value, text);
}

function formatSignedOptional(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNum(value)}`;
}

function formatDeltaPct(measure: MeasureAssertionResult): string {
  if (measure.baselineValue === undefined) {
    return "—";
  }
  if (measure.baselineValue === 0 && measure.sandboxValue !== null && measure.sandboxValue !== 0) {
    return "∞";
  }
  if (measure.deltaPct === null || measure.deltaPct === undefined) {
    return "—";
  }
  const sign = measure.deltaPct > 0 ? "+" : "";
  return `${sign}${measure.deltaPct.toFixed(2)}%`;
}

function formatNum(value: number): string {
  if (Number.isInteger(value)) {
    return value.toLocaleString("en-US");
  }
  return Number(value.toFixed(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function escapeCodeCell(value: string): string {
  return escapeCell(value).replace(/`/g, "'");
}
