import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { type AddressInfo, type Socket } from "node:net";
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
import { expandDollarSignExpressions, namedVariableRefs } from "../src/core/verify/variables";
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
    const dir = await mkdtemp(join(tmpdir(), "hypersmith-stdin-"));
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
process.stdout.write(JSON.stringify({ id: "space-1", name: "hypersmith-sandbox" }));
`,
      "utf8",
    );
    await chmod(bin, 0o755);

    const result = await new QlikCliRunner(bin).run(["space", "create", "--name", "hypersmith-sandbox"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain("unexpected end of JSON input");
    expect(result.stdout).toContain("space-1");
  });

  it("surfaces the real qlik-cli error text instead of a permission guess", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hypersmith-stdin-err-"));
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
      .filter(
        (line) =>
          /\.\/qlik\s/.test(line) ||
          /\[\s*"\.\/qlik"/.test(line) ||
          /"\$ROOT\/qlik"/.test(line) ||
          /"\$PWD\/qlik"/.test(line),
      );
    expect(invocations.length).toBeGreaterThan(5);
    for (const line of invocations) {
      expect(line, line).toMatch(/<\/dev\/null|stdin=subprocess\.DEVNULL/);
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
    expect(
      expandDollarSignExpressions('Date={"$($(vD_SelectedRange))"}', {
        vD_SelectedRange: ">=2026-12-01<=2026-12-31",
      }),
    ).toBe('Date={">=2026-12-01<=2026-12-31"}');
  });

  it("finds parameterized variable calls such as $(vD_R(1))", () => {
    expect(namedVariableRefs("='$(vD_R(1))'")).toEqual(["vD_R"]);
    expect(namedVariableRefs('Date={"$(vD_CM)"}')).toEqual(["vD_CM"]);
  });
});

describe("verify-data live tenant paths", () => {
  async function createWorkspace(script: string, measures: unknown[]): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-live-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), script, "utf8");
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
      if (args[0] === "app" && args[1] === "variable" && args[2] === "layout") {
        return {
          stdout: JSON.stringify({ qLayout: { qText: "1", qNum: 1 } }),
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

describe("verify-data metadata 404 fallbacks", () => {
  it("does not abort when baseline qlik app data metadata returns 404", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-meta-404-"));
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          modelHealth: { expectedTables: ["Orders"] },
          anchors: [{ name: "Orders rows", kind: "rowCount", table: "Orders", tolerancePct: 0 }],
          measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 0 }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const tables = {
      qtr: [{ qName: "Orders", qNoOfRows: 100, qNoOfFields: 4, qNoOfKeyFields: 1, qLoose: false }],
      qk: [],
    };
    const cli = new FakeCli((args) => {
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
        const appId = args[args.indexOf("--appId") + 1];
        if (appId === "prod-base-1") {
          return { exitCode: 1, stderr: "404 Not Found" };
        }
        return {
          stdout: JSON.stringify({
            tables: [{ name: "Orders", no_of_rows: 100, no_of_fields: 4, no_of_key_fields: 1, is_system: false, is_loose: false }],
            fields: [],
          }),
        };
      }
      if (args[0] === "app" && args[1] === "meta") {
        const appId = args[args.indexOf("--app") + 1];
        if (appId === "prod-base-1") {
          return { exitCode: 1, stderr: "404 Not Found" };
        }
        return { stdout: JSON.stringify(tables) };
      }
      if (args[0] === "app" && args[1] === "tables") {
        return { stdout: JSON.stringify(tables) };
      }
      if (args[0] === "app" && args[1] === "eval") {
        return { stdout: JSON.stringify([{ "Sum(Revenue)": 1000 }]) };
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

    const report = await verifySandboxData(cli, root, {
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(true);
    expect(report.apps[0]?.reload.passed).toBe(true);
    expect(report.apps[0]?.modelHealth?.passed).toBe(true);
    expect(report.apps[0]?.anchors?.[0]).toMatchObject({
      name: "Orders rows",
      status: "PASS",
      baselineValue: 100,
      sandboxValue: 100,
    });
    expect(report.apps[0]?.sandboxCleanedUp).toBe(true);
    expect(cli.invocations().some((line) => line.startsWith("app tables --app prod-base-1"))).toBe(true);
  });

  it("reads baseline row-count anchors with NoOfRows when metadata commands 404", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-norows-"));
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          modelHealth: { expectedTables: ["Orders"] },
          anchors: [{ name: "Orders rows", kind: "rowCount", table: "Orders", tolerancePct: 0 }],
          measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 0 }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const cli = new FakeCli((args) => {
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
        const appId = args[args.indexOf("--appId") + 1];
        if (appId === "prod-base-1") {
          return { exitCode: 1, stderr: "404 Not Found" };
        }
        return {
          stdout: JSON.stringify({
            tables: [{ name: "Orders", no_of_rows: 100, no_of_fields: 4, no_of_key_fields: 1, is_system: false, is_loose: false }],
            fields: [],
          }),
        };
      }
      if (args[0] === "app" && (args[1] === "meta" || args[1] === "tables")) {
        const appId = args[args.indexOf("--app") + 1];
        if (appId === "prod-base-1") {
          return { exitCode: 1, stderr: "404 Not Found" };
        }
        return {
          stdout: JSON.stringify({
            qtr: [{ qName: "Orders", qNoOfRows: 100, qNoOfFields: 4, qNoOfKeyFields: 1 }],
            qk: [],
          }),
        };
      }
      if (args[0] === "app" && args[1] === "eval") {
        const expr = args[2] ?? "";
        if (expr === "NoOfRows('Orders')") {
          return { stdout: JSON.stringify([{ "NoOfRows('Orders')": 100 }]) };
        }
        return { stdout: JSON.stringify([{ "Sum(Revenue)": 1000 }]) };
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

    const report = await verifySandboxData(cli, root, {
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(true);
    expect(report.apps[0]?.anchors?.[0]).toMatchObject({
      name: "Orders rows",
      status: "PASS",
      baselineValue: 100,
      sandboxValue: 100,
    });
    expect(cli.invocations().some((line) => line.includes("NoOfRows('Orders')") && line.includes("prod-base-1"))).toBe(
      true,
    );
  });

  it("marks an Engine hypercube with no cell value as EVAL_ERROR instead of calling qlik app eval", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-fallback-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures: [{ name: "BS", expression: 'Sum({<Date={"$(vD_CM)"}>} #Amount)', tolerancePct: 0 }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine();
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: () => ({ exitCode: 2, stderr: "qlik app eval should not run when an Engine session is open" }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    await engine.close();

    expect(report.passed).toBe(false);
    expect(report.apps[0]?.measures[0]?.status).toBe("EVAL_ERROR");
    expect(cli.invocations().some((line) => line.startsWith("app eval"))).toBe(false);
  });

  it("keeps a completed empty Engine cell instead of expanding variables through qlik app eval", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-empty-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures: [
            {
              name: "AC P&L",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} MissingAmount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({ emptyCell: true });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-empty-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: () => ({ exitCode: 2, stderr: "qlik app eval should not run for a completed Engine cell" }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    await engine.close();

    expect(report.apps[0]?.measures[0]?.status).toBe("NOT_CHECKED");
    expect(cli.invocations().some((line) => line.startsWith("app eval"))).toBe(false);
  });

  it("treats a null Engine hypercube cell as empty instead of an evaluation error", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-null-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures: [
            {
              name: "AC P&L",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} MissingAmount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({ nullCell: true });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-null-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: () => ({ exitCode: 2, stderr: "qlik app eval should not run for a null Engine cell" }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    await engine.close();

    expect(report.apps[0]?.measures[0]?.status).toBe("NOT_CHECKED");
    expect(cli.invocations().some((line) => line.startsWith("app eval"))).toBe(false);
  });

  it("treats an Engine cell with null qNum and qText as empty instead of EVAL_ERROR", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-null-keys-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures: [
            {
              name: "AC P&L",
              expression: "If(Len(Trim([Structure Line Unique]))>0, Sum(Amount), '')",
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({ nullKeysCell: true });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-null-keys-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: () => ({ exitCode: 2, stderr: "qlik app eval should not run for a blank Engine cell" }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    await engine.close();

    expect(report.apps[0]?.measures[0]?.status).not.toBe("EVAL_ERROR");
    expect(cli.invocations().some((line) => line.startsWith("app eval"))).toBe(false);
  });

  it("does not call qlik app eval after a selection context is applied", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-context-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          defaultSelections: { "Select Range": ["CM"] },
          measures: [
            {
              name: "AC P&L",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} Amount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      measureValue: 42,
      requireSelection: { field: "Select Range", value: "CM" },
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-context-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: () => ({
        stdout: JSON.stringify([{ 'Sum({<Date={">=<="}>} Amount)': 99 }]),
      }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    await engine.close();

    expect(report.apps[0]?.measures[0]).toMatchObject({
      status: "PASS",
      sandboxValue: 42,
      baselineValue: 42,
    });
    expect(cli.invocations().some((line) => line.startsWith("app eval"))).toBe(false);
    expect(engine.selectionsApplied()).toContainEqual({ field: "Select Range", value: "CM" });
  });

  it("fails when the KPI context selections do not stick", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-context-drop-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          defaultSelections: { "Select Year": ["2026"] },
          measures: [{ name: "Revenue", expression: "Sum(Amount)", tolerancePct: 0 }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      measureValue: 42,
      dropSelections: true,
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-context-drop-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const report = await verifySandboxData(
      mockLifecycleCli({
        evalImpl: () => ({ stdout: JSON.stringify([{ "Sum(Amount)": 42 }]) }),
      }),
      root,
      {
        env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
        reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
      },
    );
    await engine.close();
    expect(report.passed).toBe(false);
    expect(report.apps[0]?.failures.join(" ")).toContain("KPI context did not apply");
    expect(report.apps[0]?.failures.join(" ")).toContain("Select Year=2026");
  });

  it("fails when a measure variable expands empty after context is applied", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-empty-var-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          defaultSelections: { "Select Range": ["CM"] },
          measures: [
            {
              name: "AC",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} Amount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      measureValue: 42,
      emptyVariables: true,
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-empty-var-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const report = await verifySandboxData(
      mockLifecycleCli({
        evalImpl: () => ({ stdout: JSON.stringify([{ Amount: 42 }]) }),
      }),
      root,
      {
        env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
        reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
      },
    );
    await engine.close();
    expect(report.passed).toBe(false);
    expect(report.apps[0]?.failures.join(" ")).toContain("dropped expression filters");
    expect(report.apps[0]?.failures.join(" ")).toContain("vD_SelectedRange");
  });

  it("fails when a date-range variable expands to an empty search", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-blank-range-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          defaultSelections: { "Select Range": ["CM"] },
          measures: [
            {
              name: "AC",
              expression: 'Sum({<Date={"$(vD_CM)"}>} Amount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      measureValue: 42,
      blankRangeVariables: true,
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-blank-range-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const report = await verifySandboxData(
      mockLifecycleCli({
        evalImpl: () => ({ stdout: JSON.stringify([{ Amount: 42 }]) }),
      }),
      root,
      {
        env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
        reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
      },
    );
    await engine.close();
    expect(report.passed).toBe(false);
    expect(report.apps[0]?.failures.join(" ")).toContain("vD_CM=>=<=");
  });

  it("keeps a normal KPI context check quiet and ignores unused empty variables", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-quiet-context-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          defaultSelections: {
            "Select Range": ["CM"],
            "Select Year": ["2026"],
            "Select MonthNameLong": ["December"],
          },
          measures: [
            {
              name: "Net Sales",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} Amount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      measureValue: 42,
      variableValues: {
        vD_SelectedRange: "vD_CM",
        vD_CM: ">=2026-12-01<=2026-12-31",
        vD_R: "vD_InputMonth",
        vD_InputMonth: "12",
        vD_CY: "",
        vUnused: "",
      },
      variableDefinitions: {
        vD_SelectedRange: "=Pick(Match(Only([Select Range]),'CM','CY'),'$(vD_CM)','$(vD_CY)')",
        vD_CM: "='$(vD_R(1))'",
        vD_CY: "='>='&$(vD_InputYear)&'-01-01'",
      },
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-quiet-context-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const progress: string[] = [];
    const report = await verifySandboxData(
      mockLifecycleCli({
        evalImpl: () => ({ stdout: JSON.stringify([{ Amount: 42 }]) }),
      }),
      root,
      {
        env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
        reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
        onProgress: (message) => progress.push(message),
      },
    );
    await engine.close();
    expect(report.passed).toBe(true);
    expect(progress.some((line) => line.includes("KPI context all variables"))).toBe(false);
    expect(progress.some((line) => line.includes("KPI context candidate"))).toBe(false);
    expect(progress.some((line) => line.includes("vD_CM=>=2026-12-01<=2026-12-31"))).toBe(true);
  });

  it("logs every app variable and probes alternate KPI contexts when diagnostics are enabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-all-vars-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          defaultSelections: {
            "Select Range": ["CM"],
            "Select Year": ["2026"],
            "Select MonthNameLong": ["December"],
          },
          measures: [
            {
              name: "Net Sales",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} Amount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      measureValue: 42,
      blankRangeVariables: true,
      rangeValues: ["CM", "CY"],
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-all-vars-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const progress: string[] = [];
    const report = await verifySandboxData(
      mockLifecycleCli({
        evalImpl: () => ({ stdout: JSON.stringify([{ Amount: 42 }]) }),
      }),
      root,
      {
        env: {
          QLIK_BASELINE_APP_ID: "prod-base-1",
          QLIK_CLI_USER_HOME_DIR: home,
          HYPERSMITH_VERIFY_DIAGNOSTICS: "1",
        },
        reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
        onProgress: (message) => progress.push(message),
      },
    );
    await engine.close();
    expect(report.passed).toBe(false);
    expect(progress.some((line) => line.includes("KPI context all variables"))).toBe(true);
    expect(progress.some((line) => line.includes("vD_CM=>=<=") && line.includes("$(vD_R(1))"))).toBe(true);
    expect(progress.some((line) => line.includes("vD_R=") && line.includes("vD_R"))).toBe(true);
    expect(progress.some((line) => line.includes("Select Range=CY"))).toBe(true);
    expect(progress.some((line) => line.includes("configured range without month"))).toBe(true);
    expect(progress.some((line) => line.includes("configured range without year and month"))).toBe(true);
    expect(progress.some((line) => line.includes("KPI context candidate (no selections)"))).toBe(true);
  });

  it("keeps an Engine error after selection context instead of passing a qlik app eval fallback", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-engine-context-error-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          defaultSelections: { "Select Range": ["CM"] },
          measures: [
            {
              name: "AC P&L",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} Amount)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      requireSelection: { field: "Select Range", value: "CM" },
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-context-error-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: () => ({ stdout: JSON.stringify([{ Amount: 42 }]) }),
    });

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    await engine.close();

    expect(report.passed).toBe(false);
    expect(report.apps[0]?.measures[0]?.status).toBe("EVAL_ERROR");
    expect(cli.invocations().some((line) => line.startsWith("app eval"))).toBe(false);
  });

  it("fills baseline island tables from qlik app tables when GetTablesAndKeys omits them", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-island-tables-"));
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          anchors: [
            { name: "Orders rows", kind: "rowCount", table: "Orders", tolerancePct: 0 },
            { name: "Time rows", kind: "rowCount", table: "Time", tolerancePct: 0 },
          ],
          measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 0 }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const engine = await startEmptyHypercubeEngine({
      tables: [{ qName: "Orders", qNoOfRows: 100, qNoOfFields: 4, qNoOfKeyFields: 1 }],
      measureValue: 1000,
    });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-island-home-"));
    temps.push(home);
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${engine.port}\n    api-key: test-token\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: (expression) => {
        if (expression.startsWith("NoOfRows(")) {
          return { stdout: JSON.stringify([{ [expression]: "-" }]) };
        }
        return { stdout: JSON.stringify([{ "Sum(Revenue)": 1000 }]) };
      },
    });
    const original = cli.run.bind(cli);
    cli.run = async (args, options) => {
      if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
        const appId = args[args.indexOf("--appId") + 1];
        if (appId === "prod-base-1") {
          return { stdout: "", stderr: "404 Not Found", exitCode: 1, command: "qlik", args };
        }
        return {
          stdout: JSON.stringify({
            tables: [
              { name: "Orders", no_of_rows: 100, no_of_fields: 4, no_of_key_fields: 1, is_system: false, is_loose: false },
              { name: "Time", no_of_rows: 6, no_of_fields: 1, no_of_key_fields: 0, is_system: false, is_loose: false },
            ],
            fields: [],
          }),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      if (args[0] === "app" && (args[1] === "meta" || args[1] === "tables")) {
        const appId = args[args.indexOf("--app") + 1];
        if (appId === "prod-base-1" && args[1] === "meta") {
          return { stdout: "", stderr: "404 Not Found", exitCode: 1, command: "qlik", args };
        }
        return {
          stdout: JSON.stringify({
            qtr: [
              { qName: "Orders", qNoOfRows: 100, qNoOfFields: 4, qNoOfKeyFields: 1 },
              { qName: "Time", qNoOfRows: 6, qNoOfFields: 1, qNoOfKeyFields: 0, qLoose: false },
            ],
            qk: [],
          }),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      return original(args, options);
    };

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1", QLIK_CLI_USER_HOME_DIR: home },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    await engine.close();

    expect(report.passed).toBe(true);
    expect(report.apps[0]?.anchors?.find((anchor) => anchor.name === "Time rows")).toMatchObject({
      status: "PASS",
      baselineValue: 6,
      sandboxValue: 6,
    });
  });

  it("retries sandbox build after a transient Engine websocket protocol error", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-build-retry-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 0 }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    let builds = 0;
    const cli = mockLifecycleCli({
      evalImpl: () => ({ stdout: JSON.stringify([{ "Sum(Revenue)": 1000 }]) }),
    });
    const original = cli.run.bind(cli);
    cli.run = async (args, options) => {
      if (args[0] === "app" && args[1] === "build") {
        builds += 1;
        if (builds === 1) {
          return {
            stdout: "",
            stderr:
              "qlik app build failed: Error: failed to create object EYkcXy: websocket: close 1002 (protocol error)",
            exitCode: 1,
            command: "qlik",
            args,
          };
        }
      }
      return original(args, options);
    };

    const report = await verifySandboxData(cli, root, {
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(builds).toBe(2);
    expect(report.passed).toBe(true);
    expect(report.apps[0]?.objectsBuilt).toBe(true);
  });

  it("loads app variable values once per app and skips $(=...) expressions", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-var-cache-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures: [
            { name: "BS", expression: 'Sum({<Date={"$(vD_CM)"}>} #Amount)', tolerancePct: 0 },
            { name: "AC", expression: 'Sum({<Date={"$(vD_CM)"}>} #Amount)/$(vV_SelectedScale)', tolerancePct: 0 },
            { name: "Net Sales", expression: "{<DepthLevel={$(=Max(DepthLevel))}>} AC", tolerancePct: 0 },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const cli = mockLifecycleCli({
      evalImpl: (expression) => ({ stdout: JSON.stringify([{ [expression]: 10 }]) }),
    });
    const original = cli.run.bind(cli);
    let layoutCalls = 0;
    cli.run = async (args, options) => {
      if (args[0] === "app" && args[1] === "variable" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([
            { qName: "vD_CM", qInfo: { qId: "vD_CM" } },
            { qName: "vV_SelectedScale", qInfo: { qId: "vV_SelectedScale" } },
          ]),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      if (args[0] === "app" && args[1] === "variable" && args[2] === "layout") {
        layoutCalls += 1;
        const name = args[3];
        return {
          stdout: JSON.stringify({ qName: name, qText: name === "vD_CM" ? "2026-12-01" : "1000" }),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      return original(args, options);
    };

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.passed).toBe(true);
    // Two definition layouts while copying baseline variables, then two value
    // layouts per app. Repeated $(v) measures reuse the cached values, and
    // $(=Max(...)) does not load variables at all.
    expect(layoutCalls).toBe(6);
  });

  it("evaluates $(=variable) when layout has no qText", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-var-eval-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures: [
            {
              name: "Scaled",
              expression: 'Sum({<Date={"$($(vD_SelectedRange))"}>} Amount) / $(vV_SelectedScale)',
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const cli = mockLifecycleCli({
      evalImpl: (expression) => {
        if (expression === "=$(vV_SelectedScale)") {
          return { stdout: JSON.stringify([{ qText: "1000", qNum: 1000 }]) };
        }
        if (expression === "=$(vD_SelectedRange)") {
          return { stdout: JSON.stringify([{ qText: "vD_CM", qNum: "NaN" }]) };
        }
        if (expression === "=$(vD_CM)") {
          return { stdout: JSON.stringify([{ qText: "2026-12-01", qNum: "NaN" }]) };
        }
        return { stdout: JSON.stringify([{ value: 12 }]) };
      },
    });
    const original = cli.run.bind(cli);
    cli.run = async (args, options) => {
      if (args[0] === "app" && args[1] === "variable" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([
            { qName: "vD_CM", qInfo: { qId: "vD_CM" } },
            { qName: "vD_SelectedRange", qInfo: { qId: "vD_SelectedRange" } },
            { qName: "vV_SelectedScale", qInfo: { qId: "vV_SelectedScale" } },
          ]),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      if (args[0] === "app" && args[1] === "variable" && args[2] === "layout") {
        return {
          stdout: JSON.stringify({
            qInfo: { qId: args[3], qType: "variable" },
            qNum: "NaN",
            tags: [],
          }),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      if (args[0] === "app" && args[1] === "variable" && args[2] === "properties") {
        return {
          stdout: JSON.stringify({ qName: args[3], qDefinition: "" }),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      return original(args, options);
    };

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.apps[0]?.measures[0]?.status).toBe("PASS");
    expect(report.passed).toBe(true);
  });

  it("evaluates the original KPI expression when variables cannot be expanded", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-var-original-"));
    temps.push(root);
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, "qlik cloud"), { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);
    await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n AUTOGENERATE 1;\n", "utf8");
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
    await writeFile(
      join(root, VERIFY_CONFIG_FILE),
      `${JSON.stringify(
        {
          app: "Sales",
          baselineAppId: "prod-base-1",
          measures: [
            {
              name: "Scaled",
              expression: "Sum(Amount) / $(vV_SelectedScale)",
              tolerancePct: 0,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const cli = mockLifecycleCli({
      evalImpl: (expression) => {
        if (expression === "=$(vV_SelectedScale)") {
          return { stdout: JSON.stringify([{ qText: "-", qNum: "NaN", qIsNull: true }]) };
        }
        if (expression.includes("$(vV_SelectedScale)")) {
          return { stdout: JSON.stringify([{ value: 12 }]) };
        }
        return { stdout: JSON.stringify([{ value: 12 }]) };
      },
    });
    const original = cli.run.bind(cli);
    cli.run = async (args, options) => {
      if (args[0] === "app" && args[1] === "variable" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([{ qName: "vV_SelectedScale", qInfo: { qId: "vV_SelectedScale" } }]),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      if (args[0] === "app" && args[1] === "variable" && args[2] === "layout") {
        return {
          stdout: JSON.stringify({ qInfo: { qId: "vV_SelectedScale", qType: "variable" }, qNum: "NaN" }),
          stderr: "",
          exitCode: 0,
          command: "qlik",
          args,
        };
      }
      return original(args, options);
    };

    const report = await verifySandboxData(cli, root, {
      env: { QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });

    expect(report.apps[0]?.measures[0]?.status).toBe("PASS");
    expect(report.passed).toBe(true);
  });
});

async function startEmptyHypercubeEngine(
  options: {
    emptyCell?: boolean;
    nullCell?: boolean;
    nullKeysCell?: boolean;
    measureValue?: number;
    requireSelection?: { field: string; value: string };
    dropSelections?: boolean;
    emptyVariables?: boolean;
    blankRangeVariables?: boolean;
    variableValues?: Record<string, string>;
    variableDefinitions?: Record<string, string>;
    rangeValues?: string[];
    tables?: Array<{ qName: string; qNoOfRows: number; qNoOfFields?: number; qNoOfKeyFields?: number }>;
  } = {},
): Promise<{
  port: number;
  close: () => Promise<void>;
  selectionsApplied: () => Array<{ field: string; value: string }>;
}> {
  const server = createServer();
  const sockets = new Set<Socket>();
  const applied: Array<{ field: string; value: string }> = [];
  let selectedField = "";
  let variableName = "";
  server.on("upgrade", (request, socket) => {
    const conn = socket as Socket;
    sockets.add(conn);
    conn.on("close", () => sockets.delete(conn));
    const key = request.headers["sec-websocket-key"];
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        const frame = decodeClientFrame(buffer);
        if (!frame) break;
        buffer = buffer.subarray(frame.bytes);
        const message = JSON.parse(frame.payload.toString("utf8")) as {
          id: number;
          handle?: number;
          method: string;
          params?: unknown[];
        };
        if (message.method === "GetField") {
          selectedField = String(message.params?.[0] ?? "");
        }
        if (message.method === "GetVariableByName") {
          variableName = String(message.params?.[0] ?? "");
        }
        if (message.method === "ClearAll") {
          applied.length = 0;
        }
        if (message.method === "SelectValues" && !options.dropSelections) {
          const values = Array.isArray(message.params?.[0]) ? message.params[0] : [];
          for (const entry of values) {
            const text =
              entry && typeof entry === "object" && "qText" in entry
                ? String((entry as { qText?: unknown }).qText ?? "")
                : "";
            if (selectedField && text) {
              applied.push({ field: selectedField, value: text });
            }
          }
        }
        const selectionReady =
          !options.requireSelection ||
          applied.some(
            (item) =>
              item.field === options.requireSelection?.field && item.value === options.requireSelection.value,
          );
        const visibleValue = selectionReady ? options.measureValue : undefined;
        const createdType =
          message.method === "CreateSessionObject"
            ? String(
                message.params?.[0] && typeof message.params[0] === "object" && "qInfo" in message.params[0]
                  ? ((message.params[0] as { qInfo?: { qType?: string } }).qInfo?.qType ?? "")
                  : "",
              )
            : "";
        const currentSelections = Object.entries(
          applied.reduce<Record<string, string[]>>((groups, item) => {
            groups[item.field] = [...(groups[item.field] ?? []), item.value];
            return groups;
          }, {}),
        ).map(([field, values]) => ({ qField: field, qSelected: [...new Set(values)].join(", ") }));
        const result =
          message.method === "OpenDoc"
            ? { qReturn: { qHandle: 1 } }
            : message.method === "GetField"
              ? { qReturn: { qHandle: 3 } }
              : message.method === "GetVariableByName"
                ? { qReturn: { qHandle: 4 } }
              : message.method === "GetProperties" && message.handle === 4
                ? {
                    qProp: {
                      qDefinition:
                        options.variableDefinitions?.[variableName] ??
                        (variableName === "vD_CM"
                          ? "='$(vD_R(1))'"
                          : variableName
                            ? `=${variableName}`
                            : "=1"),
                    },
                  }
              : message.method === "SelectValues" || message.method === "ClearAll" || message.method === "ApplyBookmark"
                ? { qReturn: true }
                : message.method === "CreateSessionObject"
                  ? createdType === "CurrentSelection"
                    ? { qReturn: { qHandle: 5, qGenericId: "current-selection" } }
                    : createdType === "VariableList"
                      ? { qReturn: { qHandle: 6, qGenericId: "variable-list" } }
                      : createdType === "hypersmith-values"
                        ? { qReturn: { qHandle: 7, qGenericId: "field-values" } }
                        : { qReturn: { qHandle: 2, qGenericId: "kpi-1" } }
                  : message.method === "GetLayout" && message.handle === 4
                    ? {
                        qLayout: {
                          qText: options.emptyVariables
                            ? ""
                            : options.blankRangeVariables
                              ? ">=<="
                              : options.variableValues && variableName in options.variableValues
                                ? options.variableValues[variableName]
                                : variableName
                                  ? `mock-${variableName}`
                                  : "mock-variable",
                        },
                      }
                  : message.method === "GetLayout" && message.handle === 5
                    ? { qLayout: { qSelectionObject: { qSelections: currentSelections } } }
                  : message.method === "GetLayout" && message.handle === 6
                    ? {
                        qLayout: {
                          qVariableList: {
                            qItems: [
                              { qName: "vD_CM", qDefinition: "='$(vD_R(1))'" },
                              { qName: "vD_R", qDefinition: "=vD_R" },
                              { qName: "vD_SelectedRange", qDefinition: "=vD_CM" },
                              { qName: "vD_CY", qDefinition: "='>=2026-01-01<=2026-12-31'" },
                              { qName: "vUnused", qDefinition: "=" },
                            ],
                          },
                        },
                      }
                  : message.method === "GetLayout" && message.handle === 7
                    ? {
                        qLayout: {
                          qListObject: {
                            qDataPages: [
                              {
                                qMatrix: (options.rangeValues ?? []).map((value) => [{ qText: value }]),
                              },
                            ],
                          },
                        },
                      }
                  : message.method === "GetLayout"
                    ? visibleValue !== undefined
                      ? {
                          qLayout: {
                            qInfo: { qId: "kpi-1" },
                            qHyperCube: {
                              qSize: { qcx: 1, qcy: 1 },
                              qDataPages: [{ qMatrix: [[{ qText: String(visibleValue), qNum: visibleValue }]] }],
                            },
                          },
                        }
                      : { qLayout: { qInfo: { qId: "kpi-1" }, qHyperCube: { qSize: { qcx: 1, qcy: 0 }, qDataPages: [] } } }
                    : message.method === "GetHyperCubeData"
                      ? !selectionReady
                        ? [{ qMatrix: [] }]
                        : options.nullKeysCell
                          ? [{ qMatrix: [[{ qNum: null, qText: null }]] }]
                          : options.nullCell
                            ? [{ qMatrix: [[{ qIsNull: true }]] }]
                            : options.emptyCell
                              ? [{ qMatrix: [[{ qText: "-", qNum: "NaN" }]] }]
                            : visibleValue !== undefined
                              ? [{ qMatrix: [[{ qText: String(visibleValue), qNum: visibleValue }]] }]
                              : [{ qMatrix: [] }]
                      : message.method === "GetTablesAndKeys"
                        ? { qtr: options.tables ?? [{ qName: "Orders", qNoOfRows: 100 }], qk: [] }
                        : {};
        socket.write(encodeServerFrame(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    selectionsApplied: () => [...applied],
    close: () =>
      new Promise((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function encodeServerFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    const header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = payload.length;
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeClientFrame(buffer: Buffer): { payload: Buffer; bytes: number } | undefined {
  if (buffer.length < 2) return undefined;
  let length = buffer[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return undefined;
    length = buffer.readUInt16BE(2);
    offset = 4;
  }
  if (buffer.length < offset + 4 + length) return undefined;
  const mask = buffer.subarray(offset, offset + 4);
  const payload = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) {
    payload[i] = buffer[offset + 4 + i]! ^ mask[i % 4]!;
  }
  return { payload, bytes: offset + 4 + length };
}
