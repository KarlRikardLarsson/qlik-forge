import { chmod, cp, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { QlikCliRunner } from "../src/core/cli/runner";
import { generateGitHubDeployWorkflow } from "../src/core/gitops/workflow";
import { evaluateMeasureAssertion } from "../src/core/verify/checks";
import {
  copyScriptDataFiles,
  parseDataFilesFromScript,
  resolveDataFileReferences,
} from "../src/core/verify/dataFiles";
import { expandDollarSignExpressions } from "../src/core/verify/variables";
import { verifySandboxData } from "../src/core/verify/sandboxVerify";
import { formatVerifySummaryMarkdown } from "../src/core/verify/summary";
import { VERIFY_CONFIG_FILE } from "../src/core/verify/config";
import { FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("qlik-cli stdin in CI", () => {
  it("closes stdin so empty Actions stdin is not treated as a JSON body", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qlik-forge-stdin-"));
    temps.push(dir);
    const bin = join(dir, "qlik");
    await writeFile(
      bin,
      `#!/usr/bin/env node
const fs = require("node:fs");
const stdin = fs.fstatSync(0);
if (stdin.isFIFO() || stdin.isFile()) {
  process.stderr.write("Error: unexpected end of JSON input\\n");
  process.exit(1);
}
process.stdout.write(JSON.stringify({ id: "space-1", name: "qlik-forge-sandbox" }));
`,
      "utf8",
    );
    await chmod(bin, 0o755);

    const result = await new QlikCliRunner(bin).run(["space", "create", "--name", "qlik-forge-sandbox"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain("unexpected end of JSON input");
    expect(result.stdout).toContain("space-1");
  });

  it("surfaces the real qlik-cli error text instead of a permission guess", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qlik-forge-stdin-err-"));
    temps.push(dir);
    const bin = join(dir, "qlik");
    await writeFile(
      bin,
      `#!/usr/bin/env node
process.stderr.write("Error: unexpected end of JSON input\\n");
process.exit(1);
`,
      "utf8",
    );
    await chmod(bin, 0o755);

    const result = await new QlikCliRunner(bin).run(["space", "create", "--name", "x"]);
    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain("unexpected end of JSON input");
    expect(`${result.stdout}\n${result.stderr}`.toLowerCase()).not.toContain("permission");
  });

  it("closes stdin on every generated workflow qlik-cli invocation", () => {
    const yaml = generateGitHubDeployWorkflow("oauth", "1.2.3");
    const invocations = yaml
      .replace(/\\\n\s*/g, " ")
      .split("\n")
      .filter((line) => /\.\/qlik\b/.test(line) || /"\$ROOT\/qlik"/.test(line) || /"\$PWD\/qlik"/.test(line));
    expect(invocations.length).toBeGreaterThan(5);
    for (const line of invocations) {
      expect(line, line).toMatch(/<\/dev\/null/);
    }
    expect(yaml).toContain('cli.js verify-data --qlik "$PWD/qlik" --summary-file "$GITHUB_STEP_SUMMARY" </dev/null');
  });
});

const PARAMETERIZED_DATAFILES_SCRIPT = `SET vXLSXfile		= 'lib://DataFiles/$1.xlsx';
SET vClearCalendar = ='[' & Concat({1<$Table={'Kalender'}>} $Field, ']=,[') & ']=';
LET vFokusKPI ='ΔPL';

SUB CalendarGen(pDateField, pCalendarName, pFiscalMonthsLeft)
    LET vCal_DateField     = '$(pDateField)';
END SUB

[TMP1_KPI Structure]:
LOAD
    RecNo() AS RowID
FROM '$(vXLSXfile(KPI_Structure))'
(ooxml, embedded labels, table is Resultaträkning);

[TMP1_KPI Structure BS]:
LOAD
    RecNo() AS RowID
FROM '$(vXLSXfile(KPI_Structure))'
(ooxml, embedded labels, table is Balansräkning);
`;

describe("DataFiles referenced by the load script", () => {
  it("parses lib://DataFiles paths from a load script", () => {
    expect(
      parseDataFilesFromScript(
        "KPI:\nLOAD * FROM 'lib://DataFiles/KPI_Structure.xlsx'\n(ooxml, embedded labels);\nFROM [lib://DataFiles/folder/Other.qvd] (qvd);\n",
      ),
    ).toEqual(["KPI_Structure.xlsx", "folder/Other.qvd"]);
  });

  it("resolves the customer app $(vXLSXfile($1)) pattern to KPI_Structure.xlsx", () => {
    expect(parseDataFilesFromScript(PARAMETERIZED_DATAFILES_SCRIPT)).toEqual(["KPI_Structure.xlsx"]);
    expect(resolveDataFileReferences(PARAMETERIZED_DATAFILES_SCRIPT)).toMatchObject({
      files: ["KPI_Structure.xlsx"],
      globs: [],
      unresolved: [],
    });
  });

  it("expands a static SET/LET $(variable) in a DataFiles path", () => {
    expect(
      parseDataFilesFromScript(
        "SET vPath = 'lib://DataFiles/Sales.qvd';\nLET vName = 'Budget';\nLOAD * FROM [$(vPath)] (qvd);\nLOAD * FROM 'lib://DataFiles/$(vName).xlsx';\n",
      ),
    ).toEqual(["Sales.qvd", "Budget.xlsx"]);
  });

  it("resolves $1..$9 from SUB CALL sites when the arguments are static", () => {
    expect(
      parseDataFilesFromScript(
        "SUB LoadBook(pName)\n  LOAD * FROM [lib://DataFiles/$1.xlsx] (ooxml, embedded labels);\nEND SUB\nCALL LoadBook('Orders');\nCALL LoadBook('Customers');\n",
      ),
    ).toEqual(["Orders.xlsx", "Customers.xlsx"]);
  });

  it("leaves a runtime path unresolved and records a sensible glob when a prefix remains", () => {
    const resolved = resolveDataFileReferences(
      "LOAD * FROM [lib://DataFiles/Sales_$(vYear).qvd] (qvd);\nLOAD * FROM 'lib://DataFiles/$(vUnknown)';\n",
    );
    expect(resolved.files).toEqual([]);
    expect(resolved.globs).toEqual([
      expect.objectContaining({ original: "Sales_$(vYear).qvd", pattern: "Sales_*.qvd" }),
    ]);
    expect(resolved.unresolved).toEqual(["$(vUnknown)"]);
  });
});

describe("KPI n/a matches and evaluation errors", () => {
  it("treats identical empty baseline and sandbox values as not checked", () => {
    const result = evaluateMeasureAssertion(
      { name: "Total Assets", expression: "{<[Structure Line]={'SUMMA TILLGÅNGAR'}>}BS", tolerancePct: 0 },
      { numeric: null, text: "-" },
      { numeric: null, text: "-" },
    );
    expect(result.passed).toBe(true);
    expect(result.status).toBe("NOT_CHECKED");
    expect(result.failures).toEqual([]);
  });

  it("fails not-checked measures when failOnNotChecked is true", () => {
    const result = evaluateMeasureAssertion(
      { name: "Total Assets", expression: "BS", tolerancePct: 0 },
      { numeric: null, text: "-" },
      { numeric: null, text: "-" },
      { failOnNotChecked: true },
    );
    expect(result.passed).toBe(false);
    expect(result.status).toBe("NOT_CHECKED");
  });

  it("treats a GUID cell value as an evaluation error, not drift", () => {
    const result = evaluateMeasureAssertion(
      { name: "BS", expression: "Sum(#Amount)", tolerancePct: 0 },
      { numeric: null, text: "-" },
      { numeric: null, text: "e6fa1028-dc8a-49af-8699-296ea4541b9f" },
    );
    expect(result.status).toBe("EVAL_ERROR");
    expect(result.failures.join(" ")).toMatch(/object id/i);
    expect(result.failures.join(" ")).not.toMatch(/drift/i);
  });

  it("fails when only one side is non-numeric", () => {
    const result = evaluateMeasureAssertion(
      { name: "Total Assets", expression: "BS", tolerancePct: 0 },
      { numeric: 10, text: "10" },
      { numeric: null, text: "-" },
    );
    expect(result.passed).toBe(false);
    expect(result.status).toBe("FAIL");
  });

  it("reports a crash as an evaluation error, not data drift", () => {
    const result = evaluateMeasureAssertion(
      { name: "BS", expression: "Sum($(vD_CM))", tolerancePct: 0 },
      { numeric: null, evaluationError: "qlik app eval panicked: index out of range [0] with length 0" },
      { numeric: 12, text: "12" },
    );
    expect(result.passed).toBe(false);
    expect(result.status).toBe("EVAL_ERROR");
    expect(result.failures.join(" ")).toMatch(/evaluation error/i);
    expect(result.failures.join(" ")).not.toMatch(/drift/i);
  });

  it("expands $(variable) and $($(variable)) using evaluated variable values", () => {
    expect(
      expandDollarSignExpressions('Sum({<Date={"$(vD_CM)"}>} #Amount) / $(vV_SelectedScale)', {
        vD_CM: "2026-12-01",
        vV_SelectedScale: "1000",
      }),
    ).toBe('Sum({<Date={"2026-12-01"}>} #Amount) / 1000');
    expect(
      expandDollarSignExpressions('Date={"$($(vD_SelectedRange))"}', {
        vD_SelectedRange: "vD_CM",
        vD_CM: "2026-12-01",
      }),
    ).toBe('Date={"2026-12-01"}');
  });
});

describe("verify-data live tenant paths", () => {
  async function createWorkspace(script: string, measures: unknown[]): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-verify-live-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".qlik-forge"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), script, "utf8");
    await writeFile(
      join(root, ".qlik-forge", "manifest.json"),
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    return root;
  }

  it("copies referenced DataFiles from the baseline space into the sandbox space before reload", async () => {
    const root = await createWorkspace(
      "KPI:\nLOAD * FROM 'lib://DataFiles/KPI_Structure.xlsx' (ooxml, embedded labels);\n",
      [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 0 }],
    );
    const copied: string[] = [];
    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "create") {
        return { stdout: JSON.stringify({ attributes: { id: "temp-sbx-1", name: args[3] } }) };
      }
      if (args[0] === "app" && args[1] === "get") {
        const id = args[2];
        if (id === "prod-base-1") {
          return { stdout: JSON.stringify({ attributes: { id, name: "Sales Prod", spaceId: "space-prod" } }) };
        }
        return { stdout: JSON.stringify({ attributes: { id, name: "Sandbox", spaceId: "space-sbx" } }) };
      }
      if (args[0] === "data-file" && args[1] === "connection" && args[2] === "ls") {
        const spaceId = args[args.indexOf("--spaceId") + 1];
        return {
          stdout: JSON.stringify([{ id: `conn-${spaceId}`, qName: "DataFiles", space: spaceId, spaceId }]),
        };
      }
      if (args[0] === "data-file" && args[1] === "ls") {
        const connectionId = args.includes("--connectionId") ? args[args.indexOf("--connectionId") + 1] : "";
        if (connectionId === "conn-space-prod") {
          return {
            stdout: JSON.stringify([
              { id: "file-kpi-1", name: "KPI_Structure.xlsx", spaceId: "space-prod", connectionId },
            ]),
          };
        }
        return { stdout: "[]" };
      }
      if (args[0] === "data-file" && args[1] === "create") {
        copied.push(args.join(" "));
        return { stdout: JSON.stringify({ id: "file-kpi-copy", name: "KPI_Structure.xlsx" }) };
      }
      if (args[0] === "app" && args[1] === "script" && args[2] === "set") {
        return { stdout: "ok" };
      }
      if (args.includes("properties")) {
        return { stdout: '{"qInfo":{"qId":"appprops"}}' };
      }
      if (args[0] === "app" && args[1] === "build") {
        return { stdout: "built" };
      }
      if (args[0] === "reload" && args[1] === "create") {
        if (!copied.some((line) => line.includes("KPI_Structure.xlsx"))) {
          return { stdout: '{"id":"rel-1","status":"QUEUED","appId":"temp-sbx-1"}' };
        }
        return { stdout: '{"id":"rel-1","status":"QUEUED","appId":"temp-sbx-1"}' };
      }
      if (args[0] === "reload" && args[1] === "get") {
        if (!copied.some((line) => line.includes("--sourceId") && line.includes("file-kpi-1"))) {
          return {
            stdout: JSON.stringify({
              id: "rel-1",
              status: "FAILED",
              errorMessage: "Cannot open file: 'lib://DataFiles/KPI_Structure.xlsx'",
            }),
          };
        }
        return { stdout: JSON.stringify({ id: "rel-1", status: "SUCCEEDED" }) };
      }
      if (args[0] === "raw" && args[1] === "get") {
        return { stdout: "Error: Cannot open file: 'lib://DataFiles/KPI_Structure.xlsx'\n" };
      }
      if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
        return {
          stdout: JSON.stringify({
            tables: [{ name: "KPI", no_of_rows: 10, no_of_fields: 2, no_of_key_fields: 0, is_system: false, is_loose: false }],
            fields: [],
          }),
        };
      }
      if (args[0] === "app" && args[1] === "eval") {
        return { stdout: JSON.stringify([{ "Sum(Revenue)": 1000 }]) };
      }
      if (args[0] === "app" && args[1] === "variable") {
        return { stdout: "[]" };
      }
      if (args[0] === "app" && args[1] === "rm") {
        return { stdout: "" };
      }
      return { stdout: "{}" };
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_SANDBOX_SPACE_ID: "space-sbx", QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(copied.some((line) => line.includes("data-file create") && line.includes("KPI_Structure.xlsx"))).toBe(true);
    expect(copied.some((line) => line.includes("--connectionId") && line.includes("conn-space-sbx"))).toBe(true);
    expect(report.passed).toBe(true);
    expect(report.apps[0]?.dataFilesCopied).toEqual([
      expect.objectContaining({ name: "KPI_Structure.xlsx", sourceId: "file-kpi-1" }),
    ]);
    expect(report.markdown).toMatch(/KPI_Structure\.xlsx/);
  });

  it("copies KPI_Structure.xlsx for the customer app parameterized path and does not look up $1.xlsx", async () => {
    const root = await createWorkspace(PARAMETERIZED_DATAFILES_SCRIPT, [
      { name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 0 },
    ]);
    const lookups: string[] = [];
    const copied: string[] = [];
    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "create") {
        return { stdout: JSON.stringify({ attributes: { id: "temp-sbx-1", name: args[3] } }) };
      }
      if (args[0] === "app" && args[1] === "get") {
        const id = args[2];
        if (id === "prod-base-1") {
          return { stdout: JSON.stringify({ attributes: { id, name: "Sales Prod", spaceId: "space-prod" } }) };
        }
        return { stdout: JSON.stringify({ attributes: { id, name: "Sandbox", spaceId: "space-sbx" } }) };
      }
      if (args[0] === "data-file" && args[1] === "connection" && args[2] === "ls") {
        const spaceId = args[args.indexOf("--spaceId") + 1];
        return {
          stdout: JSON.stringify([{ id: `conn-${spaceId}`, qName: "DataFiles", space: spaceId, spaceId }]),
        };
      }
      if (args[0] === "data-file" && args[1] === "ls") {
        const name = args.includes("--name") ? args[args.indexOf("--name") + 1] : "";
        lookups.push(name || "*");
        const connectionId = args.includes("--connectionId") ? args[args.indexOf("--connectionId") + 1] : "";
        if (connectionId === "conn-space-prod" && (!name || name === "KPI_Structure.xlsx")) {
          return {
            stdout: JSON.stringify([
              { id: "file-kpi-1", name: "KPI_Structure.xlsx", spaceId: "space-prod", connectionId },
            ]),
          };
        }
        return { stdout: "[]" };
      }
      if (args[0] === "data-file" && args[1] === "create") {
        copied.push(args.join(" "));
        return { stdout: JSON.stringify({ id: "file-kpi-copy", name: "KPI_Structure.xlsx" }) };
      }
      if (args[0] === "app" && args[1] === "script" && args[2] === "set") {
        return { stdout: "ok" };
      }
      if (args.includes("properties")) {
        return { stdout: '{"qInfo":{"qId":"appprops"}}' };
      }
      if (args[0] === "app" && args[1] === "build") {
        return { stdout: "built" };
      }
      if (args[0] === "reload" && args[1] === "create") {
        return { stdout: '{"id":"rel-1","status":"QUEUED","appId":"temp-sbx-1"}' };
      }
      if (args[0] === "reload" && args[1] === "get") {
        return { stdout: JSON.stringify({ id: "rel-1", status: "SUCCEEDED" }) };
      }
      if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
        return {
          stdout: JSON.stringify({
            tables: [{ name: "KPI", no_of_rows: 10, no_of_fields: 2, no_of_key_fields: 0, is_system: false, is_loose: false }],
            fields: [],
          }),
        };
      }
      if (args[0] === "app" && args[1] === "eval") {
        return { stdout: JSON.stringify([{ "Sum(Revenue)": 1000 }]) };
      }
      if (args[0] === "app" && args[1] === "variable") {
        return { stdout: "[]" };
      }
      if (args[0] === "app" && args[1] === "rm") {
        return { stdout: "" };
      }
      return { stdout: "{}" };
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_SANDBOX_SPACE_ID: "space-sbx", QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(lookups).not.toContain("$1.xlsx");
    expect(copied.some((line) => line.includes("KPI_Structure.xlsx"))).toBe(true);
    expect(report.passed).toBe(true);
    expect(report.apps[0]?.dataFilesCopied).toEqual([
      expect.objectContaining({ name: "KPI_Structure.xlsx", sourceId: "file-kpi-1" }),
    ]);
    expect(report.markdown).toMatch(/KPI_Structure\.xlsx/);
    expect(report.markdown).not.toMatch(/\$1\.xlsx/);
  });

  it("warns and continues when a statically known DataFiles name is missing from the baseline space", async () => {
    const root = await createWorkspace(
      "LOAD * FROM 'lib://DataFiles/Missing.xlsx' (ooxml, embedded labels);\nLOAD * INLINE [Amount\n1];\n",
      [{ name: "Revenue", expression: "Sum(Amount)", tolerancePct: 0 }],
    );
    const warnings: string[] = [];
    const cli = mockLifecycleCli({
      evalImpl: () => ({ stdout: JSON.stringify([{ "Sum(Amount)": 1 }]) }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
      onProgress: (message) => warnings.push(message),
    });

    expect(report.passed).toBe(true);
    expect(report.apps[0]?.dataFilesSkipped).toEqual([
      expect.objectContaining({ name: "Missing.xlsx" }),
    ]);
    expect(warnings.join("\n")).toMatch(/Missing\.xlsx/);
    expect(report.markdown).toMatch(/Missing\.xlsx/);
    expect(report.markdown).toMatch(/skipped/i);
  });

  it("copies glob matches for a partly dynamic DataFiles path and warns about a fully unresolved one", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { stdout: JSON.stringify({ attributes: { id: args[2], name: "Sales Prod", spaceId: "space-prod" } }) };
      }
      if (args[0] === "data-file" && args[1] === "connection" && args[2] === "ls") {
        const spaceId = args.includes("--spaceId") ? args[args.indexOf("--spaceId") + 1] : "";
        return {
          stdout: JSON.stringify([{ id: `conn-${spaceId || "personal"}`, qName: "DataFiles", spaceId: spaceId || undefined }]),
        };
      }
      if (args[0] === "data-file" && args[1] === "ls") {
        const connectionId = args.includes("--connectionId") ? args[args.indexOf("--connectionId") + 1] : "";
        if (connectionId === "conn-space-prod") {
          return {
            stdout: JSON.stringify([
              { id: "file-sales-2025", name: "Sales_2025.qvd", spaceId: "space-prod", connectionId },
              { id: "file-sales-2026", name: "Sales_2026.qvd", spaceId: "space-prod", connectionId },
              { id: "file-other", name: "Other.qvd", spaceId: "space-prod", connectionId },
            ]),
          };
        }
        return { stdout: "[]" };
      }
      if (args[0] === "data-file" && args[1] === "create") {
        return { stdout: JSON.stringify({ id: `copy-${args[args.indexOf("--name") + 1]}` }) };
      }
      return { stdout: "[]" };
    });

    const result = await copyScriptDataFiles(cli, {
      script:
        "LOAD * FROM [lib://DataFiles/Sales_$(vYear).qvd] (qvd);\nLOAD * FROM 'lib://DataFiles/$(vUnknown)';\n",
      baselineAppId: "prod-base-1",
      sandboxSpaceId: "space-sbx",
    });

    expect(result.copied.map((file) => file.name).sort()).toEqual(["Sales_2025.qvd", "Sales_2026.qvd"]);
    expect(result.skipped.map((file) => file.name)).toEqual(["$(vUnknown)"]);
    expect(result.warnings.join("\n")).toMatch(/\$\(vUnknown\)/);
  });

  it("evaluates measures through a session hypercube when engine evaluation is available", async () => {
    const root = await createWorkspace("LOAD 1 AS n AUTOGENERATE 1;\n", [
      { name: "BS", expression: 'Sum({<Date={"$(vD_CM)"}>} #Amount) / $(vV_SelectedScale)', tolerancePct: 0 },
    ]);
    const evaluated: string[] = [];
    const cli = mockLifecycleCli({
      evalImpl: (expression) => {
        evaluated.push(`eval:${expression}`);
        return { exitCode: 2, stderr: "panic: runtime error: index out of range [0] with length 0" };
      },
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
      evaluateMeasure: async (_appId, expression) => {
        evaluated.push(`engine:${expression}`);
        return { numeric: 42, text: "42" };
      },
    });

    expect(evaluated.some((entry) => entry.startsWith("engine:"))).toBe(true);
    expect(evaluated.some((entry) => entry.startsWith("eval:"))).toBe(false);
    expect(report.passed).toBe(true);
    expect(report.apps[0]?.measures[0]).toMatchObject({ sandboxValue: 42, baselineValue: 42, status: "PASS" });
  });

  it("counts evaluation errors separately from KPI drift and keeps going", async () => {
    const root = await createWorkspace("LOAD 1 AS n AUTOGENERATE 1;\n", [
      { name: "Broken", expression: "Sum($(vD_CM))", tolerancePct: 0 },
      { name: "Ok", expression: "Sum(Revenue)", tolerancePct: 0 },
    ]);
    const cli = mockLifecycleCli({
      evalImpl: (expression) => {
        if (expression.includes("$(vD_CM)")) {
          return { exitCode: 2, stderr: "panic: runtime error: index out of range [0] with length 0" };
        }
        return { stdout: JSON.stringify([{ [expression]: 5 }]) };
      },
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(false);
    expect(report.apps[0]?.evaluationErrorCount).toBe(1);
    expect(report.apps[0]?.measures.find((measure) => measure.name === "Broken")?.status).toBe("EVAL_ERROR");
    expect(report.apps[0]?.measures.find((measure) => measure.name === "Ok")?.passed).toBe(true);
    expect(report.markdown).toMatch(/EVAL_ERROR/);
    expect(report.markdown).toMatch(/1 evaluation error/);
    expect(report.apps[0]?.failures.join("\n")).not.toMatch(/drift/i);
  });

  it("does not fail the job when baseline and sandbox KPI values are both empty", async () => {
    const root = await createWorkspace("LOAD 1 AS n AUTOGENERATE 1;\n", [
      { name: "Total Assets", expression: "{<[Structure Line]={'X'}>}BS", tolerancePct: 0 },
    ]);
    const cli = mockLifecycleCli({
      evalImpl: () => ({ stdout: JSON.stringify([{ value: "-" }]) }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(true);
    expect(report.apps[0]?.measures[0]?.status).toBe("NOT_CHECKED");
    expect(report.markdown).toMatch(/Checked 0 \/ 1 measures, 1 not checked \(need context\)/);
  });

  it("copies baseline variables into the sandbox and lists them in the summary", async () => {
    const root = await createWorkspace("LOAD 1 AS n AUTOGENERATE 1;\n", [
      { name: "Scaled", expression: "Sum(Amount)*$(vScale)", tolerancePct: 0 },
    ]);
    const written: string[] = [];
    const cli = mockLifecycleCli({
      evalImpl: () => ({ stdout: JSON.stringify([{ value: 1 }]) }),
    });
    const original = cli.run.bind(cli);
    cli.run = async (args, options) => {
      if (args[0] === "app" && args[1] === "variable" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([{ qName: "vScale", qInfo: { qId: "vScale" } }]),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      if (args[0] === "app" && args[1] === "variable" && args[2] === "properties") {
        return {
          stdout: JSON.stringify({ qName: "vScale", qDefinition: "1" }),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      if (args[0] === "app" && args[1] === "variable" && args[2] === "set") {
        written.push(args[3] ?? "");
        return { stdout: "ok", stderr: "", exitCode: 0, command: "qlik", args };
      }
      return original(args, options);
    };

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(written.length).toBeGreaterThan(0);
    expect(report.apps[0]?.copiedVariables).toEqual([{ name: "vScale", source: "baseline" }]);
    expect(report.markdown).toMatch(/Variables copied:.*vScale/);
    expect(report.passed).toBe(true);
  });
});

describe("Markdown summary for n/a and evaluation errors", () => {
  it("renders n/a matches and evaluation-error counts", () => {
    const md = formatVerifySummaryMarkdown({
      passed: false,
      configPath: VERIFY_CONFIG_FILE,
      apps: [
        {
          appName: "Sales",
          sandboxAppId: "tmp-1",
          sandboxAppName: "[Verify] Sales (test)",
          sandboxCleanedUp: true,
          sandboxKept: false,
          scriptPushed: true,
          objectsBuilt: true,
          passed: false,
          evaluationErrorCount: 1,
          reload: { passed: true, status: "SUCCEEDED", mode: "cloud", log: [] },
          measures: [
            {
              name: "Total Assets",
              expression: "BS",
              passed: true,
              status: "NOT_CHECKED",
              sandboxValue: null,
              sandboxText: "-",
              baselineValue: null,
              baselineText: "-",
              rules: ["±0%"],
              failures: [],
            },
            {
              name: "BS",
              expression: "Sum($(vD_CM))",
              passed: false,
              status: "EVAL_ERROR",
              sandboxValue: null,
              baselineValue: null,
              rules: ["±0%"],
              failures: ["Evaluation error: panic"],
            },
          ],
          failures: ['Measure "BS": Evaluation error: panic'],
        },
      ],
    });
    expect(md).toContain("NOT_CHECKED");
    expect(md).toContain("EVAL_ERROR");
    expect(md).toContain("1 evaluation error");
    expect(md).toContain("Checked 1 / 2 measures, 1 not checked (need context)");
  });
});

function mockLifecycleCli(options: {
  evalImpl: (expression: string, appId: string) => { stdout?: string; stderr?: string; exitCode?: number };
}): FakeCli {
  return new FakeCli((args) => {
    if (args[0] === "app" && args[1] === "create") {
      return { stdout: JSON.stringify({ attributes: { id: "temp-sbx-1", name: args[3] } }) };
    }
    if (args[0] === "app" && args[1] === "script" && args[2] === "set") {
      return { stdout: "ok" };
    }
    if (args[0] === "app" && args[1] === "get") {
      return { stdout: JSON.stringify({ attributes: { id: args[2], name: "App", spaceId: "space-prod" } }) };
    }
    if (args.includes("properties")) {
      return { stdout: '{"qInfo":{"qId":"appprops"}}' };
    }
    if (args[0] === "app" && args[1] === "build") {
      return { stdout: "built" };
    }
    if (args[0] === "reload" && args[1] === "create") {
      return { stdout: '{"id":"rel-1","status":"QUEUED","appId":"temp-sbx-1"}' };
    }
    if (args[0] === "reload" && args[1] === "get") {
      return { stdout: JSON.stringify({ id: "rel-1", status: "SUCCEEDED" }) };
    }
    if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
      return {
        stdout: JSON.stringify({
          tables: [{ name: "Orders", no_of_rows: 100, no_of_fields: 4, no_of_key_fields: 1, is_system: false, is_loose: false }],
          fields: [],
        }),
      };
    }
    if (args[0] === "app" && args[1] === "eval") {
      const expr = args[2] ?? "";
      const appId = args[args.indexOf("--app") + 1] ?? "";
      return options.evalImpl(expr, appId);
    }
    if (args[0] === "app" && args[1] === "variable") {
      return { stdout: "[]" };
    }
    if (args[0] === "data-file") {
      return { stdout: "[]" };
    }
    if (args[0] === "app" && args[1] === "rm") {
      return { stdout: "" };
    }
    return { stdout: "{}" };
  });
}
