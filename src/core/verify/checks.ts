import {
  isSyntheticName,
  type DataModelMetadata,
  type DataModelTable,
} from "../parsers/dataModel";
import type { EvalValue } from "../parsers/eval";
import type { MeasureAssertionConfig, ModelHealthConfig } from "./config";

export interface ModelHealthCheckItem {
  id: "synthetic-keys" | "circular-loops" | "non-empty-tables" | "expected-tables";
  label: string;
  passed: boolean;
  details: string;
}

export interface ModelHealthResult {
  passed: boolean;
  checks: ModelHealthCheckItem[];
  tables: DataModelTable[];
  syntheticKeys: string[];
  circularLoopTables: string[];
  emptyTables: string[];
  missingExpectedTables: string[];
  totalRows: number;
}

export type MeasureStatus = "PASS" | "FAIL" | "MATCH_NA" | "EVAL_ERROR";

export interface MeasureAssertionResult {
  name: string;
  expression: string;
  passed: boolean;
  status: MeasureStatus;
  sandboxValue: number | null;
  sandboxText?: string;
  baselineValue?: number | null;
  baselineText?: string;
  deltaAbs?: number | null;
  deltaPct?: number | null;
  rules: string[];
  failures: string[];
}

export function evaluateModelHealth(
  metadata: DataModelMetadata,
  config: ModelHealthConfig,
): ModelHealthResult {
  const tables = metadata.tables;
  const userTables = tables.filter((table) => !table.isSystem && !table.isSynthetic && !isSyntheticName(table.name));
  const totalRows = userTables.reduce((sum, table) => sum + Math.max(0, table.rowCount), 0);

  const syntheticKeySet = new Set<string>();
  for (const table of tables) {
    if (table.isSynthetic || isSyntheticName(table.name)) {
      syntheticKeySet.add(table.name);
    }
  }
  for (const field of metadata.fields) {
    if (field.isSynthetic || isSyntheticName(field.name)) {
      syntheticKeySet.add(field.name);
    }
  }
  const syntheticKeys = [...syntheticKeySet].sort();

  const looseTables = tables.filter((table) => table.isLoose).map((table) => table.name);
  const graphCycleTables = detectCircularLoopTables(metadata);
  const circularLoopTables = [...new Set([...looseTables, ...graphCycleTables])].sort();

  const emptyTables = userTables
    .filter((table) => table.rowCount <= 0)
    .map((table) => table.name)
    .sort();

  const tableNameSet = new Set(tables.map((table) => table.name));
  const missingExpectedTables = config.expectedTables.filter((expected) => !tableNameSet.has(expected));

  const checks: ModelHealthCheckItem[] = [];

  if (config.forbidSyntheticKeys) {
    const passed = syntheticKeys.length === 0;
    checks.push({
      id: "synthetic-keys",
      label: "Synthetic keys (`$Syn`)",
      passed,
      details: passed ? "None" : `Found: ${syntheticKeys.join(", ")}`,
    });
  }

  if (config.forbidCircularLoops) {
    const passed = circularLoopTables.length === 0;
    checks.push({
      id: "circular-loops",
      label: "Circular loops",
      passed,
      details: passed ? "None" : `Detected involving: ${circularLoopTables.join(", ")}`,
    });
  }

  if (config.requireNonEmptyTables) {
    const noTables = userTables.length === 0;
    const passed = !noTables && emptyTables.length === 0;
    let details: string;
    if (noTables) {
      details = "No user tables found in reloaded data model";
    } else if (emptyTables.length > 0) {
      details = `Empty tables (0 rows): ${emptyTables.join(", ")}`;
    } else {
      details = `${userTables.length}/${userTables.length} tables non-empty (${formatInteger(totalRows)} total rows)`;
    }
    checks.push({
      id: "non-empty-tables",
      label: "Non-empty tables",
      passed,
      details,
    });
  }

  if (config.expectedTables.length > 0) {
    const passed = missingExpectedTables.length === 0;
    checks.push({
      id: "expected-tables",
      label: "Expected tables",
      passed,
      details: passed
        ? `All ${config.expectedTables.length} expected table(s) present`
        : `Missing: ${missingExpectedTables.join(", ")}`,
    });
  }

  return {
    passed: checks.every((check) => check.passed),
    checks,
    tables,
    syntheticKeys,
    circularLoopTables,
    emptyTables,
    missingExpectedTables,
    totalRows,
  };
}

/**
 * Detects structural circular references in the Qlik Table <-> Key Field bipartite graph.
 *
 * In Qlik's Associative Engine:
 * - Multiple tables sharing the SAME single key field form a star (tree in the bipartite graph), NOT a loop.
 * - Two tables sharing two key fields form a 2-table 4-cycle, which Qlik turns into a synthetic key (`$Syn`).
 * - A simple cycle visiting 3 or more distinct user tables via distinct key fields is a circular loop.
 */
function detectCircularLoopTables(metadata: DataModelMetadata): string[] {
  const userTableNames = new Set(
    metadata.tables
      .filter((table) => !table.isSystem && !table.isSynthetic && !isSyntheticName(table.name))
      .map((table) => table.name),
  );

  // Build bipartite adjacency list: "T:<tableName>" <-> "F:<fieldName>"
  const adj = new Map<string, string[]>();
  const addEdge = (a: string, b: string): void => {
    let listA = adj.get(a);
    if (!listA) {
      listA = [];
      adj.set(a, listA);
    }
    if (!listA.includes(b)) {
      listA.push(b);
    }
    let listB = adj.get(b);
    if (!listB) {
      listB = [];
      adj.set(b, listB);
    }
    if (!listB.includes(a)) {
      listB.push(a);
    }
  };

  for (const field of metadata.fields) {
    if (field.isSystem || field.isSynthetic || isSyntheticName(field.name)) {
      continue;
    }
    const tables = [...new Set(field.srcTables)].filter((name) =>
      userTableNames.size > 0 ? userTableNames.has(name) : !isSyntheticName(name),
    );
    if (tables.length < 2) {
      continue;
    }
    const fieldNode = `F:${field.name}`;
    for (const table of tables) {
      addEdge(`T:${table}`, fieldNode);
    }
  }

  const loopTables = new Set<string>();
  const tableNodes = [...adj.keys()].filter((node) => node.startsWith("T:"));

  // For each table node, find any simple cycle back to it containing >= 3 distinct tables.
  for (const start of tableNodes) {
    const visited = new Set<string>([start]);
    const path: string[] = [start];

    const dfs = (current: string, parent: string | undefined): boolean => {
      for (const neighbor of adj.get(current) ?? []) {
        if (neighbor === parent) {
          continue;
        }
        if (neighbor === start) {
          const tablesInCycle = path.filter((node) => node.startsWith("T:"));
          if (tablesInCycle.length >= 3) {
            for (const tableNode of tablesInCycle) {
              loopTables.add(tableNode.slice(2));
            }
            return true;
          }
          continue;
        }
        if (visited.has(neighbor)) {
          continue;
        }
        visited.add(neighbor);
        path.push(neighbor);
        const found = dfs(neighbor, current);
        path.pop();
        visited.delete(neighbor);
        if (found) {
          return true;
        }
      }
      return false;
    };

    dfs(start, undefined);
  }

  return [...loopTables].sort();
}

export function evaluateMeasureAssertion(
  config: MeasureAssertionConfig,
  sandbox: EvalValue,
  baseline?: EvalValue,
): MeasureAssertionResult {
  const rules = describeMeasureRules(config);
  const failures: string[] = [];

  if (sandbox.evaluationError || baseline?.evaluationError) {
    if (sandbox.evaluationError) {
      failures.push(`Evaluation error: ${sandbox.evaluationError}`);
    }
    if (baseline?.evaluationError) {
      failures.push(`Evaluation error: ${baseline.evaluationError}`);
    }
    return {
      name: config.name,
      expression: config.expression,
      passed: false,
      status: "EVAL_ERROR",
      sandboxValue: sandbox.numeric,
      sandboxText: sandbox.text,
      ...(baseline !== undefined
        ? {
            baselineValue: baseline.numeric,
            baselineText: baseline.text,
            deltaAbs: null,
            deltaPct: null,
          }
        : {}),
      rules,
      failures,
    };
  }

  const sandboxValue = sandbox.numeric;
  const identicalNa =
    baseline !== undefined &&
    sandboxValue === null &&
    baseline.numeric === null &&
    sameNaText(sandbox, baseline);

  if (identicalNa) {
    return {
      name: config.name,
      expression: config.expression,
      passed: true,
      status: "MATCH_NA",
      sandboxValue: null,
      sandboxText: sandbox.text ?? "n/a",
      baselineValue: null,
      baselineText: baseline?.text ?? "n/a",
      deltaAbs: null,
      deltaPct: null,
      rules,
      failures: [],
    };
  }

  if (sandboxValue === null) {
    failures.push(sandbox.error ?? "Sandbox expression did not evaluate to a finite number.");
  }

  if (sandboxValue !== null) {
    if (config.min !== undefined && sandboxValue < config.min) {
      failures.push(`Sandbox value ${formatNumber(sandboxValue)} is below min (${formatNumber(config.min)}).`);
    }
    if (config.max !== undefined && sandboxValue > config.max) {
      failures.push(`Sandbox value ${formatNumber(sandboxValue)} exceeds max (${formatNumber(config.max)}).`);
    }
  }

  let baselineValue: number | null | undefined;
  let baselineText: string | undefined;
  let deltaAbs: number | null | undefined;
  let deltaPct: number | null | undefined;

  if (baseline !== undefined) {
    baselineValue = baseline.numeric;
    baselineText = baseline.text;

    if (baselineValue === null) {
      failures.push(baseline.error ?? "Baseline expression did not evaluate to a finite number.");
    } else if (sandboxValue !== null) {
      deltaAbs = sandboxValue - baselineValue;
      if (baselineValue === 0) {
        deltaPct = sandboxValue === 0 ? 0 : null;
      } else {
        deltaPct = (deltaAbs / Math.abs(baselineValue)) * 100;
      }

      if (config.toleranceAbs !== undefined && Math.abs(deltaAbs) > config.toleranceAbs) {
        failures.push(
          `Absolute drift ${formatSignedNumber(deltaAbs)} exceeds toleranceAbs (±${formatNumber(config.toleranceAbs)}).`,
        );
      }

      if (config.tolerancePct !== undefined) {
        if (deltaPct === null) {
          failures.push(
            `Baseline is 0 while sandbox is ${formatNumber(sandboxValue)} (infinite % drift exceeds tolerancePct ±${formatNumber(config.tolerancePct)}%).`,
          );
        } else if (Math.abs(deltaPct) > config.tolerancePct) {
          failures.push(
            `Percent drift ${formatSignedPercent(deltaPct)} exceeds tolerancePct (±${formatNumber(config.tolerancePct)}%).`,
          );
        }
      }
    }
  }

  return {
    name: config.name,
    expression: config.expression,
    passed: failures.length === 0,
    status: failures.length === 0 ? "PASS" : "FAIL",
    sandboxValue,
    sandboxText: sandbox.text,
    ...(baseline !== undefined
      ? {
          baselineValue,
          baselineText,
          deltaAbs: deltaAbs ?? null,
          deltaPct: deltaPct ?? null,
        }
      : {}),
    rules,
    failures,
  };
}

function sameNaText(left: EvalValue, right: EvalValue): boolean {
  const normalize = (value: EvalValue): string => {
    const text = (value.text ?? "").trim();
    if (!text || text === "-" || /^n\/a$/i.test(text) || /^null$/i.test(text) || /^nan$/i.test(text)) {
      return "n/a";
    }
    return text;
  };
  return normalize(left) === normalize(right);
}

function describeMeasureRules(config: MeasureAssertionConfig): string[] {
  const rules: string[] = [];
  if (config.tolerancePct !== undefined) {
    rules.push(`±${formatNumber(config.tolerancePct)}%`);
  }
  if (config.toleranceAbs !== undefined) {
    rules.push(`±${formatNumber(config.toleranceAbs)}`);
  }
  if (config.min !== undefined) {
    rules.push(`>= ${formatNumber(config.min)}`);
  }
  if (config.max !== undefined) {
    rules.push(`<= ${formatNumber(config.max)}`);
  }
  return rules;
}

function formatInteger(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function formatNumber(value: number): string {
  if (Number.isInteger(value)) {
    return value.toLocaleString("en-US");
  }
  return Number(value.toFixed(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

function formatSignedNumber(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNumber(value)}`;
}

function formatSignedPercent(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}
