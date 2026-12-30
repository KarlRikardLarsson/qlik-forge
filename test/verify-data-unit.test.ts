import { cp, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VerifyConfigError } from "../src/core/errors";
import { parseDataModelMetadata } from "../src/core/parsers/dataModel";
import { parseEvalOutput } from "../src/core/parsers/eval";
import { evaluateMeasureAssertion, evaluateModelHealth } from "../src/core/verify/checks";
import {
  DEFAULT_MODEL_HEALTH,
  loadVerifyConfig,
  parseVerifyConfig,
  VERIFY_CONFIG_FILE,
} from "../src/core/verify/config";
import {
  DEFAULT_TOLERANCE_PCT,
  initVerifyConfig,
  parseAppMeasuresOutput,
  sanitizeMeasures,
  VerifyConfigExistsError,
} from "../src/core/verify/init";
import { verifySandboxData } from "../src/core/verify/sandboxVerify";
import { formatVerifySummaryMarkdown } from "../src/core/verify/summary";
import { FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createWorkspace(verifyConfig: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-unit-"));
  temps.push(root);
  const src = join(root, "apps", "Sales", "src");
  await mkdir(src, { recursive: true });
  await mkdir(join(root, "qlik cloud"), { recursive: true });
  await mkdir(join(root, ".hypersmith"), { recursive: true });
  await cp(fixtureDir, src, { recursive: true });
  await unlink(join(src, "script.qvs")).catch(() => undefined);
  await unlink(join(src, "variables.json")).catch(() => undefined);
  await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "Orders:\nLOAD 1 AS OrderID AUTOGENERATE 10;\n", "utf8");
  await writeFile(
    join(root, ".hypersmith", "manifest.json"),
    `${JSON.stringify({
      version: 1,
      defaults: { autoPublish: false },
      apps: [
        {
          appId: "live-app-1",
          appName: "Sales",
          srcPath: "apps/Sales/src",
          scriptPath: "qlik cloud/Sales.app.qvs",
        },
      ],
    })}\n`,
    "utf8",
  );
  await writeFile(join(root, VERIFY_CONFIG_FILE), `${JSON.stringify(verifyConfig, null, 2)}\n`, "utf8");
  return root;
}

describe("verification config parsing", () => {
  it("parses single-app config and applies strict modelHealth defaults", () => {
    const loaded = parseVerifyConfig(
      JSON.stringify({
        app: "Sales",
        measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 1.5, min: 0 }],
      }),
    );
    expect(loaded.apps).toHaveLength(1);
    expect(loaded.apps[0]).toMatchObject({
      app: "Sales",
      reloadTimeoutSec: 300,
      partial: false,
      modelHealth: {
        forbidSyntheticKeys: true,
        forbidCircularLoops: true,
        requireNonEmptyTables: true,
        expectedTables: [],
      },
      measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 1.5, min: 0 }],
      failOnNotChecked: false,
      anchors: [],
    });
  });

  it("parses dimension, selections, anchors, and failOnNotChecked", () => {
    const loaded = parseVerifyConfig(
      JSON.stringify({
        failOnNotChecked: true,
        anchors: [{ name: "Orders rows", kind: "rowCount", table: "Orders", tolerancePct: 0 }],
        measures: [
          {
            name: "Revenue",
            expression: "Sum(Revenue)",
            dimension: "Year",
            dimensionCap: 10,
            selections: { Region: ["North"] },
          },
        ],
      }),
    );
    expect(loaded.apps[0]).toMatchObject({
      failOnNotChecked: true,
      anchors: [{ name: "Orders rows", kind: "rowCount", table: "Orders", tolerancePct: 0 }],
      measures: [
        {
          name: "Revenue",
          expression: "Sum(Revenue)",
          dimension: "Year",
          dimensionCap: 10,
          selections: { Region: ["North"] },
        },
      ],
    });
  });

  it("parses multi-app config inheriting top-level defaults", () => {
    const loaded = parseVerifyConfig(
      JSON.stringify({
        reloadTimeoutSec: 180,
        sandboxSpaceId: "space-default",
        modelHealth: { forbidSyntheticKeys: true, requireNonEmptyTables: false },
        apps: [
          {
            app: "Sales",
            modelHealth: { expectedTables: ["Orders"] },
            measures: [{ name: "Orders", expression: "Count(OrderID)", min: 1 }],
          },
          {
            app: "Finance",
            sandboxSpaceId: "space-fin",
            partial: true,
            debugLimit: 500,
          },
        ],
      }),
    );
    expect(loaded.apps).toHaveLength(2);
    expect(loaded.apps[0]).toMatchObject({
      app: "Sales",
      sandboxSpaceId: "space-default",
      reloadTimeoutSec: 180,
      modelHealth: {
        forbidSyntheticKeys: true,
        forbidCircularLoops: true,
        requireNonEmptyTables: false,
        expectedTables: ["Orders"],
      },
    });
    expect(loaded.apps[1]).toMatchObject({
      app: "Finance",
      sandboxSpaceId: "space-fin",
      partial: true,
      debugLimit: 500,
    });
  });

  it("rejects invalid JSON and invalid schema values with VerifyConfigError", async () => {
    expect(() => parseVerifyConfig("{broken")).toThrow(VerifyConfigError);
    expect(() => parseVerifyConfig("[]")).toThrow(VerifyConfigError);
    expect(() => parseVerifyConfig(JSON.stringify({ apps: [] }))).toThrow(VerifyConfigError);
    expect(() => parseVerifyConfig(JSON.stringify({ reloadTimeoutSec: 0 }))).toThrow(VerifyConfigError);
    expect(() => parseVerifyConfig(JSON.stringify({ debugLimit: 1.5 }))).toThrow(VerifyConfigError);
    expect(() =>
      parseVerifyConfig(JSON.stringify({ measures: [{ name: "", expression: "1" }] })),
    ).toThrow(VerifyConfigError);
    expect(() =>
      parseVerifyConfig(JSON.stringify({ measures: [{ name: "Rev", expression: "Sum(x)", tolerancePct: -1 }] })),
    ).toThrow(VerifyConfigError);
    expect(() =>
      parseVerifyConfig(JSON.stringify({ measures: [{ name: "Rev", expression: "Sum(x)", min: 10, max: 5 }] })),
    ).toThrow(VerifyConfigError);
    expect(() =>
      parseVerifyConfig(JSON.stringify({ measures: [{ name: "Rev", expression: "Sum(x)", selections: { Year: "2026" } }] })),
    ).toThrow(VerifyConfigError);
    expect(() => parseVerifyConfig(JSON.stringify({ anchors: [{ name: "Rows", kind: "rowCount" }] }))).toThrow(
      VerifyConfigError,
    );
    expect(() => parseVerifyConfig(JSON.stringify({ failOnNotChecked: "yes" }))).toThrow(VerifyConfigError);

    const root = await mkdtemp(join(tmpdir(), "hypersmith-missing-cfg-"));
    temps.push(root);
    await expect(loadVerifyConfig(root)).rejects.toBeInstanceOf(VerifyConfigError);
  });
});

describe("data model metadata and eval parsers", () => {
  it("parses Qlik Cloud REST app data metadata output", () => {
    const metadata = parseDataModelMetadata(
      JSON.stringify({
        tables: [
          { name: "Orders", no_of_rows: 1000, no_of_fields: 6, no_of_key_fields: 2, is_system: false, is_loose: false },
          { name: "$Syn 1 Table", no_of_rows: 50, no_of_fields: 3, no_of_key_fields: 2, is_system: true, is_loose: false },
        ],
        fields: [
          { name: "CustomerID", src_tables: ["Orders", "Customers"], is_system: false },
          { name: "$Syn 1", src_tables: ["Orders", "Customers"], is_system: true },
        ],
      }),
    );
    expect(metadata).toEqual({
      tables: [
        { name: "Orders", rowCount: 1000, fieldCount: 6, keyFieldCount: 2, isSystem: false, isSynthetic: false, isLoose: false },
        { name: "$Syn 1 Table", rowCount: 50, fieldCount: 3, keyFieldCount: 2, isSystem: true, isSynthetic: true, isLoose: false },
      ],
      fields: [
        { name: "CustomerID", srcTables: ["Orders", "Customers"], isSystem: false, isSynthetic: false, tags: [] },
        { name: "$Syn 1", srcTables: ["Orders", "Customers"], isSystem: true, isSynthetic: true, tags: [] },
      ],
    });
  });

  it("parses Qlik Engine qtr/qk format from qlik app meta", () => {
    const metadata = parseDataModelMetadata(
      JSON.stringify({
        qtr: [
          { qName: "A", qNoOfRows: 10, qNoOfFields: 2, qNoOfKeyFields: 2, qLoose: true, qIsSynthetic: false, qIsSystem: false },
        ],
        qk: [{ qKeyFields: ["K1"], qTables: ["A", "B"] }],
      }),
    );
    expect(metadata?.tables[0]).toMatchObject({ name: "A", rowCount: 10, isLoose: true });
    expect(metadata?.fields[0]).toMatchObject({ name: "K1", srcTables: ["A", "B"] });
  });

  it("parses qlik app eval JSON arrays, hypercubes, formatted numbers, and plain text", () => {
    expect(parseEvalOutput('[{"Sum(Revenue)": 12345.67}]', "Sum(Revenue)")).toEqual({
      numeric: 12345.67,
      text: "12345.67",
    });
    expect(
      parseEvalOutput(
        JSON.stringify({
          qHyperCube: { qDataPages: [{ qMatrix: [[{ qText: "$1,234.50", qNum: 1234.5 }]] }] },
        }),
      ),
    ).toEqual({ numeric: 1234.5, text: "$1,234.50" });
    expect(parseEvalOutput('[{"Count(ID)": "1,250"}]', "Count(ID)")).toEqual({
      numeric: 1250,
      text: "1,250",
    });
    expect(parseEvalOutput("Sum(Sales)\n----------\n420.5\n")).toEqual({
      numeric: 420.5,
      text: "420.5",
    });
    expect(parseEvalOutput('[{"Sum(Bad)": "-"}]', "Sum(Bad)").numeric).toBeNull();
    expect(parseEvalOutput('[{"Sum(Bad)": "NaN"}]', "Sum(Bad)").numeric).toBeNull();
    expect(parseEvalOutput("").numeric).toBeNull();
    expect(
      parseEvalOutput(
        JSON.stringify({
          qHyperCube: { qDataPages: [{ qMatrix: [[{ qIsNull: true }]] }] },
        }),
      ),
    ).toEqual({ numeric: null, text: "-" });
    expect(
      parseEvalOutput(
        JSON.stringify({
          qHyperCube: { qDataPages: [{ qMatrix: [[{ qNum: null, qText: null }]] }] },
        }),
      ),
    ).toEqual({ numeric: null, text: "-" });
    expect(
      parseEvalOutput(
        JSON.stringify({
          qHyperCube: { qDataPages: [{ qMatrix: [[{ qNum: "NaN" }]] }] },
        }),
      ),
    ).toEqual({ numeric: null, text: "-" });
  });

  it("reads the hypercube cell value and never a session object id", () => {
    const guid = "e6fa1028-dc8a-49af-8699-296ea4541b9f";
    expect(
      parseEvalOutput(
        JSON.stringify({
          qLayout: {
            qInfo: { qId: guid, qType: "hypersmith-kpi" },
            qHyperCube: { qDataPages: [{ qMatrix: [[{ qText: "1,234.50", qNum: 1234.5 }]] }] },
          },
        }),
      ),
    ).toEqual({ numeric: 1234.5, text: "1,234.50" });

    const leaked = parseEvalOutput(
      JSON.stringify({
        qLayout: {
          qInfo: { qId: guid, qType: "hypersmith-kpi" },
          qHyperCube: { qSize: { qcx: 1, qcy: 0 }, qDataPages: [] },
        },
      }),
    );
    expect(leaked.numeric).toBeNull();
    expect(leaked.text).not.toBe(guid);
    expect(leaked.evaluationError ?? leaked.error ?? "").toMatch(/hypercube|object id|proper value|EVAL_ERROR/i);
  });
});

describe("model health evaluation", () => {
  it("passes on a clean star schema (including 3 tables sharing one key)", () => {
    const result = evaluateModelHealth(
      {
        tables: [
          { name: "Orders", rowCount: 1000, fieldCount: 6, keyFieldCount: 2, isSystem: false, isSynthetic: false, isLoose: false },
          { name: "Customers", rowCount: 200, fieldCount: 4, keyFieldCount: 1, isSystem: false, isSynthetic: false, isLoose: false },
          { name: "Targets", rowCount: 50, fieldCount: 3, keyFieldCount: 1, isSystem: false, isSynthetic: false, isLoose: false },
        ],
        fields: [
          // 3 tables sharing the exact same key field is a valid hub/star, NOT a circular loop.
          { name: "CustomerID", srcTables: ["Orders", "Customers", "Targets"], isSystem: false, isSynthetic: false },
        ],
      },
      { ...DEFAULT_MODEL_HEALTH, expectedTables: ["Orders", "Customers"] },
    );
    expect(result.passed).toBe(true);
    expect(result.syntheticKeys).toEqual([]);
    expect(result.circularLoopTables).toEqual([]);
    expect(result.emptyTables).toEqual([]);
    expect(result.missingExpectedTables).toEqual([]);
    expect(result.totalRows).toBe(1250);
  });

  it("detects synthetic keys ($Syn table and field), empty tables, missing expected tables, and circular loops", () => {
    const metadata = {
      tables: [
        { name: "Orders", rowCount: 500, fieldCount: 5, keyFieldCount: 2, isSystem: false, isSynthetic: false, isLoose: false },
        { name: "EmptyDim", rowCount: 0, fieldCount: 2, keyFieldCount: 1, isSystem: false, isSynthetic: false, isLoose: false },
        { name: "LoopTable", rowCount: 10, fieldCount: 2, keyFieldCount: 2, isSystem: false, isSynthetic: false, isLoose: true },
        { name: "$Syn 1 Table", rowCount: 20, fieldCount: 2, keyFieldCount: 2, isSystem: true, isSynthetic: true, isLoose: false },
      ],
      fields: [
        { name: "$Syn 1", srcTables: ["Orders", "EmptyDim"], isSystem: true, isSynthetic: true },
      ],
    };

    const strict = evaluateModelHealth(metadata, {
      forbidSyntheticKeys: true,
      forbidCircularLoops: true,
      requireNonEmptyTables: true,
      expectedTables: ["Orders", "Calendar"],
    });
    expect(strict.passed).toBe(false);
    expect(strict.syntheticKeys).toEqual(["$Syn 1", "$Syn 1 Table"]);
    expect(strict.circularLoopTables).toEqual(["LoopTable"]);
    expect(strict.emptyTables).toEqual(["EmptyDim"]);
    expect(strict.missingExpectedTables).toEqual(["Calendar"]);
    expect(strict.checks.every((check) => !check.passed)).toBe(true);

    const relaxed = evaluateModelHealth(metadata, {
      forbidSyntheticKeys: false,
      forbidCircularLoops: false,
      requireNonEmptyTables: false,
      expectedTables: ["Orders"],
    });
    expect(relaxed.passed).toBe(true);
  });

  it("detects structural 3-table circular reference even without isLoose flag", () => {
    const result = evaluateModelHealth(
      {
        tables: [
          { name: "A", rowCount: 10, fieldCount: 2, keyFieldCount: 2, isSystem: false, isSynthetic: false, isLoose: false },
          { name: "B", rowCount: 10, fieldCount: 2, keyFieldCount: 2, isSystem: false, isSynthetic: false, isLoose: false },
          { name: "C", rowCount: 10, fieldCount: 2, keyFieldCount: 2, isSystem: false, isSynthetic: false, isLoose: false },
        ],
        fields: [
          { name: "K1", srcTables: ["A", "B"], isSystem: false, isSynthetic: false },
          { name: "K2", srcTables: ["B", "C"], isSystem: false, isSynthetic: false },
          { name: "K3", srcTables: ["C", "A"], isSystem: false, isSynthetic: false },
        ],
      },
      DEFAULT_MODEL_HEALTH,
    );
    expect(result.passed).toBe(false);
    expect(result.circularLoopTables).toEqual(["A", "B", "C"]);
  });

  it("fails requireNonEmptyTables when there are zero user tables", () => {
    const result = evaluateModelHealth({ tables: [], fields: [] }, DEFAULT_MODEL_HEALTH);
    expect(result.passed).toBe(false);
    expect(result.checks.find((c) => c.id === "non-empty-tables")?.details).toContain("No user tables");
  });
});

describe("KPI diff and tolerance evaluation", () => {
  it("passes when within tolerancePct, toleranceAbs, and min/max bounds", () => {
    const res = evaluateMeasureAssertion(
      { name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 1.0, toleranceAbs: 1000, min: 0, max: 200000 },
      { numeric: 100500, text: "100500" },
      { numeric: 100000, text: "100000" },
    );
    expect(res.passed).toBe(true);
    expect(res.deltaAbs).toBe(500);
    expect(res.deltaPct).toBeCloseTo(0.5, 5);
  });

  it("fails on percent drift, absolute drift, and min/max bounds", () => {
    const pctFail = evaluateMeasureAssertion(
      { name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 1.0 },
      { numeric: 105000 },
      { numeric: 100000 },
    );
    expect(pctFail.passed).toBe(false);
    expect(pctFail.failures[0]).toContain("tolerancePct");

    const absFail = evaluateMeasureAssertion(
      { name: "Orders", expression: "Count(ID)", toleranceAbs: 10 },
      { numeric: 985 },
      { numeric: 1000 },
    );
    expect(absFail.passed).toBe(false);
    expect(absFail.failures[0]).toContain("toleranceAbs");

    const boundsFail = evaluateMeasureAssertion(
      { name: "Margin", expression: "Avg(Margin)", min: 0.1, max: 0.5 },
      { numeric: 0.05 },
    );
    expect(boundsFail.passed).toBe(false);
    expect(boundsFail.failures[0]).toContain("below min");

    const maxFail = evaluateMeasureAssertion(
      { name: "Margin", expression: "Avg(Margin)", max: 0.5 },
      { numeric: 0.75 },
    );
    expect(maxFail.passed).toBe(false);
    expect(maxFail.failures[0]).toContain("exceeds max");
  });

  it("handles zero baseline cleanly (0 -> 0 passes, 0 -> non-zero fails tolerancePct)", () => {
    const zeroToZero = evaluateMeasureAssertion(
      { name: "Errors", expression: "Count(ErrorID)", tolerancePct: 1 },
      { numeric: 0 },
      { numeric: 0 },
    );
    expect(zeroToZero.passed).toBe(true);
    expect(zeroToZero.deltaPct).toBe(0);

    const zeroToNonZero = evaluateMeasureAssertion(
      { name: "Errors", expression: "Count(ErrorID)", tolerancePct: 1 },
      { numeric: 5 },
      { numeric: 0 },
    );
    expect(zeroToNonZero.passed).toBe(false);
    expect(zeroToNonZero.deltaPct).toBeNull();
    expect(zeroToNonZero.failures[0]).toContain("infinite % drift");
  });
});

describe("Markdown summary formatting", () => {
  it("formats model health, KPI before/after table, escaped expressions, and reload failure logs", () => {
    const md = formatVerifySummaryMarkdown({
      passed: false,
      configPath: VERIFY_CONFIG_FILE,
      apps: [
        {
          appName: "Sales",
          sandboxAppId: "tmp-1",
          sandboxAppName: "[Verify] Sales (test)",
          sandboxSpaceId: "space-sbx",
          baselineAppId: "prod-1",
          sandboxCleanedUp: true,
          sandboxKept: false,
          scriptPushed: true,
          objectsBuilt: true,
          passed: false,
          reload: {
            passed: false,
            status: "FAILED",
            mode: "cloud",
            errorMessage: "Syntax error",
            log: ["Line 1: LOAD *", "Line 2: Unexpected token"],
          },
          measures: [
            {
              name: "North|South Revenue",
              expression: "Sum({<Region={'North|South'}>} Revenue)",
              passed: false,
              status: "FAIL",
              sandboxValue: 950,
              baselineValue: 1000,
              deltaAbs: -50,
              deltaPct: -5,
              rules: ["±1%"],
              failures: ["Percent drift -5.00% exceeds tolerancePct (±1%)."],
            },
          ],
          failures: ["Reload ended with status FAILED: Syntax error"],
        },
      ],
    });
    expect(md).toContain("## Hypersmith Data Verification: Sales — FAILED");
    expect(md).toContain("deleted after run");
    expect(md).toContain("<details>");
    expect(md).toContain("Line 2: Unexpected token");
    expect(md).toContain("North\\|South Revenue");
    expect(md).toContain("-5.00%");
  });
});

describe("verifySandboxData lifecycle and guaranteed cleanup", () => {
  function mockVerifyCli(options: {
    reloadStatus?: string;
    reloadLog?: string;
    metadata?: unknown;
    metaFallback?: unknown;
    evalValues?: Record<string, Record<string, number>>;
    failScriptSet?: boolean;
  } = {}): FakeCli {
    return new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "create") {
        return { stdout: JSON.stringify({ attributes: { id: "temp-sbx-1", name: args[3] } }) };
      }
      if (args[0] === "app" && args[1] === "script" && args[2] === "set") {
        if (options.failScriptSet) {
          return { exitCode: 1, stderr: "script upload failed" };
        }
        return { stdout: "ok" };
      }
      if (args[0] === "app" && args[1] === "get") {
        return { stdout: JSON.stringify({ attributes: { id: args[2], name: "App" } }) };
      }
      if (args.includes("properties")) {
        return { stdout: '{"qInfo":{"qId":"appprops"}}' };
      }
      if (args[0] === "app" && args[1] === "ls") {
        return { stdout: "[]" };
      }
      if (args[0] === "app" && args[1] === "build") {
        return { stdout: "built" };
      }
      if (args[0] === "app" && args[1] === "reload") {
        return { stdout: "Loaded 100 rows\n" };
      }
      if (args[0] === "reload" && args[1] === "create") {
        return { stdout: '{"id":"rel-1","status":"QUEUED","appId":"temp-sbx-1"}' };
      }
      if (args[0] === "reload" && args[1] === "get") {
        return {
          stdout: JSON.stringify({
            id: "rel-1",
            status: options.reloadStatus ?? "SUCCEEDED",
            errorMessage: options.reloadStatus === "FAILED" ? "Table not found" : undefined,
          }),
        };
      }
      if (args[0] === "raw" && args[1] === "get") {
        return { stdout: options.reloadLog ?? "Line 1: Loading\nError: Table not found\n" };
      }
      if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
        return {
          stdout: JSON.stringify(
            options.metadata ?? {
              tables: [{ name: "Orders", no_of_rows: 100, no_of_fields: 4, no_of_key_fields: 1, is_system: false, is_loose: false }],
              fields: [],
            },
          ),
        };
      }
      if (args[0] === "app" && args[1] === "meta") {
        return { stdout: JSON.stringify(options.metaFallback ?? { tables: [], fields: [] }) };
      }
      if (args[0] === "app" && args[1] === "eval") {
        const expr = args[2] ?? "";
        const appId = args[args.indexOf("--app") + 1] ?? "";
        const value = options.evalValues?.[appId]?.[expr] ?? 1000;
        return { stdout: JSON.stringify([{ [expr]: value }]) };
      }
      if (args[0] === "app" && args[1] === "rm") {
        return { stdout: "" };
      }
      return { stdout: "{}" };
    });
  }

  it("creates temp app in env space, verifies health & KPI diff, and deletes temp app", async () => {
    const root = await createWorkspace({
      app: "Sales",
      modelHealth: { expectedTables: ["Orders"] },
      measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 2, min: 0 }],
    });
    const cli = mockVerifyCli({
      evalValues: {
        "temp-sbx-1": { "Sum(Revenue)": 1010 },
        "prod-base-1": { "Sum(Revenue)": 1000 },
      },
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_SANDBOX_SPACE_ID: "space-ci", QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(true);
    expect(report.apps[0]).toMatchObject({
      appName: "Sales",
      sandboxAppId: "temp-sbx-1",
      sandboxSpaceId: "space-ci",
      baselineAppId: "prod-base-1",
      sandboxCleanedUp: true,
      passed: true,
    });
    expect(cli.invocations().some((c) => c.includes("--attributes-spaceId space-ci"))).toBe(true);
    expect(cli.invocations()).toContain("app rm temp-sbx-1");
    // Must NEVER touch live-app-1!
    expect(cli.invocations().some((c) => c.includes("live-app-1"))).toBe(false);
  });

  it("always deletes temporary sandbox app when reload fails and captures reload log", async () => {
    const root = await createWorkspace({ app: "Sales" });
    const cli = mockVerifyCli({
      reloadStatus: "FAILED",
      reloadLog: "Started\nError: Field Missing not found\n",
    });

    const report = await verifySandboxData(cli, root, {
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(false);
    expect(report.apps[0]?.reload.passed).toBe(false);
    expect(report.apps[0]?.reload.log).toContain("Error: Field Missing not found");
    expect(report.apps[0]?.sandboxCleanedUp).toBe(true);
    expect(cli.invocations()).toContain("app rm temp-sbx-1");
  });

  it("fails with a clear message when verification exceeds the command timeout", async () => {
    const root = await createWorkspace({ app: "Sales" });
    const cli = {
      path: "qlik",
      run: () =>
        new Promise<{ stdout: string; stderr: string; exitCode: number; command: string; args: string[] }>(
          (resolve) => {
            setTimeout(() => {
              resolve({ stdout: "", stderr: "hung", exitCode: 1, command: "qlik", args: [] });
            }, 500);
          },
        ),
    };

    await expect(
      verifySandboxData(cli, root, {
        verifyTimeoutSec: 0.05,
        env: { QLIK_SANDBOX_SPACE_ID: "space-ci" },
      }),
    ).rejects.toThrow(/verify-data timed out after 0.05s while waiting for Qlik Engine or qlik-cli/);
  });

  it("always deletes temporary sandbox app even when an unexpected CLI error is thrown mid-flight", async () => {
    const root = await createWorkspace({ app: "Sales" });
    const cli = mockVerifyCli({ failScriptSet: true });

    await expect(verifySandboxData(cli, root)).rejects.toThrow(/script upload failed/);
    expect(cli.invocations()).toContain("app rm temp-sbx-1");
  });

  it("keeps temporary sandbox app when keepSandbox is true", async () => {
    const root = await createWorkspace({ app: "Sales" });
    const cli = mockVerifyCli();

    const report = await verifySandboxData(cli, root, {
      keepSandbox: true,
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(true);
    expect(report.apps[0]?.sandboxKept).toBe(true);
    expect(report.apps[0]?.sandboxCleanedUp).toBe(false);
    expect(cli.invocations().some((c) => c.startsWith("app rm"))).toBe(false);
  });

  it("uses interactive qlik app reload --limit when debugLimit is set and falls back to qlik app meta", async () => {
    const root = await createWorkspace({
      app: "Sales",
      debugLimit: 250,
      partial: true,
      modelHealth: { expectedTables: ["Orders"] },
    });
    const cli = mockVerifyCli({
      metadata: { tables: [] },
      metaFallback: {
        tables: [{ name: "Orders", noOfRows: 250, noOfFields: 4, noOfKeyFields: 1, isSystem: false, loose: false }],
        fields: [],
      },
    });

    const report = await verifySandboxData(cli, root);

    expect(report.passed).toBe(true);
    expect(report.apps[0]?.reload.mode).toBe("interactive-debug");
    expect(cli.invocations()).toContain("app reload --app temp-sbx-1 --limit 250 --partial");
    expect(cli.invocations()).toContain("app meta --app temp-sbx-1 --json");
    expect(cli.invocations()).toContain("app rm temp-sbx-1");
  });
});

describe("verify-data init measure scanning, sanitization, and merging", () => {
  it("parses Master Measures from qlik-cli, Engine MeasureList, and local measures.json formats", () => {
    const fromMeasureList = parseAppMeasuresOutput(
      JSON.stringify({
        qMeasureList: {
          qItems: [
            {
              qInfo: { qId: "m-1", qType: "measure" },
              qMeta: { title: "Net Revenue" },
              qData: { measure: { qDef: "=Sum(NetRevenue)" } },
            },
          ],
        },
      }),
    );
    expect(fromMeasureList).toEqual([
      { id: "m-1", name: "Net Revenue", expression: "=Sum(NetRevenue)", hasDefinition: true },
    ]);

    const fromFlatCli = parseAppMeasuresOutput(
      JSON.stringify([
        { qId: "m-2", title: "Order Count" },
        { id: "m-3", title: "Gross Margin", expression: "Sum(Margin)/Sum(Sales)" },
      ]),
    );
    expect(fromFlatCli).toEqual([
      { id: "m-2", name: "Order Count", expression: undefined },
      { id: "m-3", name: "Gross Margin", expression: "Sum(Margin)/Sum(Sales)", hasDefinition: true },
    ]);
  });

  it("filters empty expressions, strips leading '=', deduplicates names, and applies default tolerancePct", () => {
    const sanitized = sanitizeMeasures([
      { id: "m-1", name: "  Total\nRevenue  ", expression: " =Sum(Sales) " },
      { id: "m-2", name: "Empty One", expression: "   " },
      { id: "m-3", name: "Bare Equals", expression: " =  " },
      { id: "m-4", name: "total revenue", expression: "Sum(NetSales)" },
      { id: "m-5", name: "Margin %", expression: "Sum(Margin)\r\n/ Sum(Sales)" },
    ]);

    expect(sanitized.skippedEmpty).toBe(2);
    expect(sanitized.skippedDuplicates).toBe(1);
    expect(sanitized.measures).toEqual([
      { name: "Total Revenue", expression: "Sum(Sales)", tolerancePct: DEFAULT_TOLERANCE_PCT },
      { name: "Margin %", expression: "Sum(Margin)\n/ Sum(Sales)", tolerancePct: DEFAULT_TOLERANCE_PCT },
    ]);
  });

  it("scans workspace apps via qlik-cli (hydrating summary measures & expectedTables) and writes valid config", async () => {
    const root = await createWorkspace({ app: "Sales" });
    await unlink(join(root, VERIFY_CONFIG_FILE));

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "measure" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([
            { qId: "m-rev", title: "Total Revenue" },
            {
              qInfo: { qId: "m-orders" },
              qMeasure: { qDef: "Count(DISTINCT OrderID)" },
              qMetaDef: { title: "Orders" },
            },
            { qInfo: { qId: "m-empty" }, qMeasure: { qDef: "   " }, qMetaDef: { title: "Broken" } },
            { qInfo: { qId: "m-dup" }, qMeasure: { qDef: "Sum(Other)" }, qMetaDef: { title: "orders" } },
          ]),
        };
      }
      if (args[0] === "app" && args[1] === "measure" && args[2] === "properties") {
        if (args[3] === "m-rev") {
          return {
            stdout: JSON.stringify({
              qInfo: { qId: "m-rev" },
              qMeasure: { qLabel: "Total Revenue", qDef: "Sum(Revenue)" },
              qMetaDef: { title: "Total Revenue" },
            }),
          };
        }
        return { exitCode: 1, stderr: "404 not found" };
      }
      if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
        return {
          stdout: JSON.stringify({
            tables: [
              { name: "Orders", no_of_rows: 100, is_system: false },
              { name: "Customers", no_of_rows: 50, is_system: false },
              { name: "$Syn 1 Table", no_of_rows: 5, is_system: true, is_synthetic: true },
            ],
            fields: [{ name: "#Amount", src_tables: ["Orders"], is_system: false, tags: ["$numeric"] }],
          }),
        };
      }
      return { stdout: "[]" };
    });

    const result = await initVerifyConfig(cli, root);
    expect(result.mode).toBe("created");
    expect(result.written).toBe(true);
    expect(result.totalMeasures).toBe(2);
    expect(result.totalTables).toBe(2);
    expect(result.apps[0]).toMatchObject({
      app: "Sales",
      appId: "live-app-1",
      measureSource: "qlik-cli",
      measureCount: 2,
      skippedEmptyMeasures: 1,
      skippedDuplicateMeasures: 1,
      expectedTables: ["Customers", "Orders"],
    });

    // Must pass loadVerifyConfig / parseVerifyConfig verbatim.
    const reloaded = await loadVerifyConfig(root);
    expect(reloaded.apps).toHaveLength(1);
    expect(reloaded.apps[0]).toMatchObject({
      app: "Sales",
      modelHealth: {
        forbidSyntheticKeys: true,
        forbidCircularLoops: true,
        requireNonEmptyTables: true,
        expectedTables: ["Customers", "Orders"],
      },
      measures: [
        { name: "Total Revenue", expression: "Sum(Revenue)", tolerancePct: 0 },
        { name: "Orders", expression: "Count(DISTINCT OrderID)", tolerancePct: 0 },
      ],
      anchors: [
        { name: "Customers rows", kind: "rowCount", table: "Customers", tolerancePct: 0 },
        { name: "Orders rows", kind: "rowCount", table: "Orders", tolerancePct: 0 },
        { name: "Sum(#Amount)", kind: "sum", field: "#Amount", expression: "Sum([#Amount])", tolerancePct: 0 },
      ],
    });
  });

  it("falls back to local downloaded measures.json when qlik app measure ls fails", async () => {
    const root = await createWorkspace({ app: "Sales" });
    await unlink(join(root, VERIFY_CONFIG_FILE));

    const cli = new FakeCli(() => ({ exitCode: 1, stderr: "offline" }));
    const result = await initVerifyConfig(cli, root, { tolerancePct: 0.5 });

    expect(result.apps[0]).toMatchObject({
      app: "Sales",
      measureSource: "local",
      measureCount: 2,
    });
    expect(result.warnings.some((w) => w.includes("falling back to local measures.json"))).toBe(true);

    const reloaded = await loadVerifyConfig(root);
    expect(reloaded.apps[0]?.measures).toEqual([
      { name: "Total Revenue", expression: "Sum(Sales)", tolerancePct: 0.5 },
      { name: "Margin %", expression: "Sum(Margin)/Sum(Sales)", tolerancePct: 0.5 },
    ]);
  });

  it("refuses to overwrite an existing config without --force or --merge, and preserves custom rules on --merge", async () => {
    const root = await createWorkspace({
      app: "Sales",
      reloadTimeoutSec: 180,
      modelHealth: {
        forbidSyntheticKeys: true,
        forbidCircularLoops: true,
        requireNonEmptyTables: false,
        expectedTables: ["Orders"],
      },
      measures: [
        { name: "Total Revenue", expression: "Sum(Sales)", tolerancePct: 2.5, min: 1000 },
      ],
    });

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "measure" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([
            { qInfo: { qId: "m-1" }, qMeasure: { qDef: "Sum(Sales)" }, qMetaDef: { title: "Total Revenue" } },
            { qInfo: { qId: "m-2" }, qMeasure: { qDef: "Sum(Margin)/Sum(Sales)" }, qMetaDef: { title: "Margin %" } },
          ]),
        };
      }
      if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
        return {
          stdout: JSON.stringify({
            tables: [
              { name: "Orders", no_of_rows: 100, is_system: false },
              { name: "Calendar", no_of_rows: 365, is_system: false },
            ],
          }),
        };
      }
      return { stdout: "[]" };
    });

    await expect(initVerifyConfig(cli, root)).rejects.toBeInstanceOf(VerifyConfigExistsError);

    const merged = await initVerifyConfig(cli, root, { merge: true, tolerancePct: 0.25 });
    expect(merged.mode).toBe("merged");
    expect(merged.apps[0]).toMatchObject({
      addedMeasures: 1,
      preservedMeasures: 1,
      expectedTables: ["Orders", "Calendar"],
    });

    const reloaded = await loadVerifyConfig(root);
    expect(reloaded.apps[0]).toMatchObject({
      app: "Sales",
      reloadTimeoutSec: 180,
      modelHealth: {
        requireNonEmptyTables: false,
        expectedTables: ["Orders", "Calendar"],
      },
      measures: [
        { name: "Total Revenue", expression: "Sum(Sales)", tolerancePct: 2.5, min: 1000 },
        { name: "Margin %", expression: "Sum(Margin)/Sum(Sales)", tolerancePct: 0.25 },
      ],
    });

    const overwritten = await initVerifyConfig(cli, root, { force: true, tolerancePct: 0 });
    expect(overwritten.mode).toBe("overwritten");
    const afterForce = await loadVerifyConfig(root);
    expect(afterForce.apps[0]?.measures[0]).toEqual({
      name: "Total Revenue",
      expression: "Sum(Sales)",
      tolerancePct: 0,
    });
  });

  it("scans apps by --space and disambiguates duplicate app names using appId", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-space-"));
    temps.push(root);

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "ls") {
        return {
          stdout: JSON.stringify([
            { resourceId: "app-a", name: "Sales", spaceId: "space-managed" },
            { resourceId: "app-b", name: "Sales", spaceId: "space-managed" },
          ]),
        };
      }
      if (args[0] === "app" && args[1] === "measure" && args[2] === "ls") {
        const appId = args[args.indexOf("--app") + 1];
        return {
          stdout: JSON.stringify([
            {
              qInfo: { qId: "m-1" },
              qMeasure: { qDef: appId === "app-a" ? "Sum(A)" : "Sum(B)" },
              qMetaDef: { title: "KPI" },
            },
          ]),
        };
      }
      return { stdout: "{}" };
    });

    const result = await initVerifyConfig(cli, root, { spaceIds: ["space-managed"] });
    expect(result.apps.map((a) => a.app)).toEqual(["app-a", "app-b"]);

    const reloaded = await loadVerifyConfig(root);
    expect(reloaded.apps).toHaveLength(2);
    expect(reloaded.apps[0]?.measures[0]?.expression).toBe("Sum(A)");
    expect(reloaded.apps[1]?.measures[0]?.expression).toBe("Sum(B)");
  });
});
