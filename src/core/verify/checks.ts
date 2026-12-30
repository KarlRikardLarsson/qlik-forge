import {
  isSyntheticName,
  type DataModelMetadata,
  type DataModelTable,
} from "../parsers/dataModel";
import { isEmptyEval, isObjectIdText, type EvalValue } from "../parsers/eval";
import type { AnchorAssertionConfig, MeasureAssertionConfig, ModelHealthConfig } from "./config";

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

export type MeasureStatus = "PASS" | "FAIL" | "NOT_CHECKED" | "EVAL_ERROR" | "EXPECTED_CHANGE";

export interface MeasureRowResult {
  dimensionValue: string;
  sandboxValue: number | null;
  baselineValue?: number | null;
  deltaAbs?: number | null;
  deltaPct?: number | null;
  status: MeasureStatus;
  failures: string[];
}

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
  dimension?: string;
  rows?: MeasureRowResult[];
  notCheckedReason?: string;
}

export interface AnchorAssertionResult {
  name: string;
  kind: AnchorAssertionConfig["kind"];
  expression: string;
  passed: boolean;
  status: "PASS" | "FAIL" | "EVAL_ERROR" | "EXPECTED_CHANGE";
  sandboxValue: number | null;
  baselineValue?: number | null;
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
  options: { failOnNotChecked?: boolean; notCheckedReason?: string } = {},
): MeasureAssertionResult {
  const rules = describeMeasureRules(config);
  const failures: string[] = [];

  const sandboxEvalError = evaluationErrorOf(sandbox);
  const baselineEvalError = baseline ? evaluationErrorOf(baseline) : undefined;
  if (sandboxEvalError || baselineEvalError) {
    if (sandboxEvalError) {
      failures.push(`Evaluation error: ${sandboxEvalError}`);
    }
    if (baselineEvalError) {
      failures.push(`Evaluation error: ${baselineEvalError}`);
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
  const bothEmpty =
    baseline !== undefined && isEmptyEval(sandbox) && isEmptyEval(baseline);

  if (bothEmpty) {
    const fail = Boolean(options.failOnNotChecked);
    const reason =
      options.notCheckedReason ??
      "Measure was empty in both baseline and sandbox (need context).";
    return {
      name: config.name,
      expression: config.expression,
      passed: !fail,
      status: "NOT_CHECKED",
      sandboxValue: null,
      sandboxText: sandbox.text ?? "n/a",
      baselineValue: null,
      baselineText: baseline?.text ?? "n/a",
      deltaAbs: null,
      deltaPct: null,
      rules,
      failures: fail ? [reason] : [],
      notCheckedReason: reason,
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

function evaluationErrorOf(value: EvalValue): string | undefined {
  if (value.evaluationError) {
    return value.evaluationError;
  }
  if (isObjectIdText(value.text)) {
    return `Engine returned object id "${value.text}" instead of a cell value.`;
  }
  return undefined;
}

export function evaluateAnchorAssertion(
  config: AnchorAssertionConfig,
  sandbox: EvalValue,
  baseline?: EvalValue,
): AnchorAssertionResult {
  const expression =
    config.expression ??
    (config.kind === "rowCount" ? `NoOfRows('${config.table}')` : `Sum([${config.field}])`);
  const rules = describeMeasureRules({
    name: config.name,
    expression,
    ...(config.tolerancePct !== undefined ? { tolerancePct: config.tolerancePct } : {}),
    ...(config.toleranceAbs !== undefined ? { toleranceAbs: config.toleranceAbs } : {}),
  });
  const measure = evaluateMeasureAssertion(
    {
      name: config.name,
      expression,
      ...(config.tolerancePct !== undefined ? { tolerancePct: config.tolerancePct } : { tolerancePct: 0 }),
      ...(config.toleranceAbs !== undefined ? { toleranceAbs: config.toleranceAbs } : {}),
    },
    sandbox,
    baseline,
  );
  const empty = measure.status === "NOT_CHECKED" || sandbox.numeric === null;
  const failures = empty
    ? [sandbox.evaluationError ?? sandbox.error ?? "Anchor did not produce a real number."]
    : measure.failures;
  const status: AnchorAssertionResult["status"] =
    measure.status === "EVAL_ERROR" || empty ? (measure.status === "EVAL_ERROR" ? "EVAL_ERROR" : "FAIL") : measure.passed ? "PASS" : "FAIL";
  return {
    name: config.name,
    kind: config.kind,
    expression,
    passed: status === "PASS",
    status,
    sandboxValue: sandbox.numeric,
    ...(baseline !== undefined
      ? {
          baselineValue: baseline.numeric,
          deltaAbs: measure.deltaAbs ?? null,
          deltaPct: measure.deltaPct ?? null,
        }
      : {}),
    rules,
    failures: status === "PASS" ? [] : failures,
  };
}

export function evaluateDimensionRows(
  config: MeasureAssertionConfig,
  sandboxRows: Array<{ dimension?: string; value: EvalValue }>,
  baselineRows: Array<{ dimension?: string; value: EvalValue }> | undefined,
  options: { failOnNotChecked?: boolean; cap: number; notCheckedReason?: string } ,
): MeasureAssertionResult {
  if (sandboxRows.length > options.cap || (baselineRows && baselineRows.length > options.cap)) {
    return {
      name: config.name,
      expression: config.expression,
      passed: false,
      status: "FAIL",
      sandboxValue: null,
      rules: describeMeasureRules(config),
      failures: [`Dimension "${config.dimension}" exceeded the cap of ${options.cap} values.`],
      ...(config.dimension ? { dimension: config.dimension } : {}),
    };
  }

  const keys = new Set<string>();
  for (const row of sandboxRows) {
    keys.add(row.dimension ?? "");
  }
  for (const row of baselineRows ?? []) {
    keys.add(row.dimension ?? "");
  }

  const rows: MeasureRowResult[] = [];
  const failures: string[] = [];
  for (const key of [...keys].sort()) {
    const sandbox = sandboxRows.find((row) => (row.dimension ?? "") === key)?.value ?? {
      numeric: null,
      text: "-",
    };
    const baseline = baselineRows
      ? (baselineRows.find((row) => (row.dimension ?? "") === key)?.value ?? { numeric: null, text: "-" })
      : undefined;
    const compared = evaluateMeasureAssertion(config, sandbox, baseline, options);
    rows.push({
      dimensionValue: key,
      sandboxValue: compared.sandboxValue,
      ...(compared.baselineValue !== undefined ? { baselineValue: compared.baselineValue } : {}),
      ...(compared.deltaAbs !== undefined ? { deltaAbs: compared.deltaAbs } : {}),
      ...(compared.deltaPct !== undefined ? { deltaPct: compared.deltaPct } : {}),
      status: compared.status,
      failures: compared.failures,
    });
    for (const reason of compared.failures) {
      failures.push(`${key || "(blank)"}: ${reason}`);
    }
  }

  const checked = rows.filter((row) => row.status !== "NOT_CHECKED");
  const status: MeasureStatus = rows.some((row) => row.status === "EVAL_ERROR")
    ? "EVAL_ERROR"
    : failures.length > 0
      ? "FAIL"
      : checked.length === 0
        ? "NOT_CHECKED"
        : "PASS";

  return {
    name: config.name,
    expression: config.expression,
    passed: status === "PASS" || (status === "NOT_CHECKED" && !options.failOnNotChecked),
    status,
    sandboxValue: null,
    rules: describeMeasureRules(config),
    failures,
    ...(config.dimension ? { dimension: config.dimension } : {}),
    rows,
    ...(status === "NOT_CHECKED"
      ? {
          notCheckedReason:
            options.notCheckedReason ??
            "Measure was empty in both baseline and sandbox (need context).",
        }
      : {}),
  };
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
