import { chmod, cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT } from "../src/cli/exitCodes";
import { runCli } from "../src/cli/run";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * Stateful mock `qlik` CLI executable invoked as a real subprocess via QlikCliRunner:
 * - Tracks live/created/deleted apps in state.json
 * - Supports space-scoped `app create --attributes-spaceId`
 * - Supports `app script set`, `app build --no-reload`, `reload create/get`, `raw get` (reload log)
 * - Supports `app data metadata` (switching model health based on script markers)
 * - Supports `app eval` (returning baseline vs sandbox KPI values)
 * - Supports `app rm` (deleting the temporary sandbox app from state.json)
 */
const MOCK_QLIK_SCRIPT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const stateDir = process.env.MOCK_QLIK_STATE;
const stateFile = path.join(stateDir, "state.json");
const logFile = path.join(stateDir, "calls.log");
const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const readState = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
const writeState = (next) => fs.writeFileSync(stateFile, JSON.stringify(next, null, 2));
const print = (val) => console.log(typeof val === "string" ? val : JSON.stringify(val));

fs.appendFileSync(logFile, argv.join(" ") + "\\n");

const state = readState();
const cmd = argv.join(" ");

if (argv[0] === "app" && argv[1] === "create") {
  const id = "sandbox-tmp-" + (++state.seq);
  const app = {
    id,
    name: flag("--attributes-name"),
    spaceId: flag("--attributes-spaceId") || "personal",
    script: "",
    built: false,
    reloaded: false,
  };
  state.apps[id] = app;
  writeState(state);
  print({ attributes: app });
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "rm") {
  const id = argv[2];
  if (!state.apps[id]) {
    console.error("404 not found");
    process.exit(1);
  }
  delete state.apps[id];
  state.deleted.push(id);
  writeState(state);
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "get") {
  const app = state.apps[argv[2]];
  if (!app) {
    console.error("404 not found");
    process.exit(1);
  }
  print({ attributes: app });
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "ls") {
  const spaceId = flag("--spaceId");
  const name = flag("--name");
  const matched = Object.values(state.apps)
    .filter((app) => !spaceId || app.spaceId === spaceId)
    .filter((app) => !name || app.name === name)
    .map((app) => ({ resourceId: app.id, name: app.name, spaceId: app.spaceId, resourceType: "app" }));
  print(matched);
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "measure" && argv[2] === "ls") {
  const id = flag("--app");
  const app = state.apps[id];
  if (!app) {
    console.error("404 not found");
    process.exit(1);
  }
  print(app.measures || []);
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "measure" && argv[2] === "properties") {
  const measureId = argv[3];
  const id = flag("--app");
  const app = state.apps[id];
  const found = (app && app.measureDetails && app.measureDetails[measureId]) || null;
  if (!found) {
    console.error("404 not found");
    process.exit(1);
  }
  print(found);
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "object" && argv[2] === "properties") {
  print({ qInfo: { qId: argv[3], qType: "appprops" } });
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "script" && argv[2] === "set") {
  const id = flag("--app");
  state.apps[id].script = fs.readFileSync(argv[3], "utf8");
  writeState(state);
  print("ok");
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "build") {
  if (!argv.includes("--no-reload")) {
    console.error("expected --no-reload");
    process.exit(1);
  }
  const id = flag("--app");
  state.apps[id].built = true;
  writeState(state);
  print("built");
  process.exit(0);
}

if (argv[0] === "reload" && argv[1] === "create") {
  const appId = flag("--appId");
  const id = "reload-" + (++state.seq);
  state.reloads[id] = { id, appId };
  writeState(state);
  print({ id, appId, status: "QUEUED" });
  process.exit(0);
}

if (argv[0] === "reload" && argv[1] === "get") {
  const rel = state.reloads[argv[2]];
  const app = state.apps[rel.appId];
  if (app.script.includes("BROKEN_RELOAD")) {
    print({ id: rel.id, appId: rel.appId, status: "FAILED", errorMessage: "Syntax error near BROKEN_RELOAD" });
  } else {
    app.reloaded = true;
    writeState(state);
    print({ id: rel.id, appId: rel.appId, status: "SUCCEEDED" });
  }
  process.exit(0);
}

if (argv[0] === "raw" && argv[1] === "get") {
  print("2026-12-28 Starting reload\\nError: Syntax error near BROKEN_RELOAD\\nExecution Failed");
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "data" && argv[2] === "metadata") {
  const app = state.apps[flag("--appId")];
  const tables = [
    { name: "Orders", no_of_rows: 1200, no_of_fields: 8, no_of_key_fields: 2, is_system: false, is_loose: false },
    { name: "Customers", no_of_rows: 300, no_of_fields: 5, no_of_key_fields: 1, is_system: false, is_loose: false },
  ];
  const fields = [{ name: "CustomerID", src_tables: ["Orders", "Customers"], is_system: false }];
  if (app.script.includes("MAKE_SYN_KEY")) {
    tables.push({ name: "$Syn 1 Table", no_of_rows: 45, no_of_fields: 3, no_of_key_fields: 2, is_system: true, is_loose: false });
    fields.push({ name: "$Syn 1", src_tables: ["Orders", "Customers"], is_system: true });
  }
  print({ tables, fields });
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "variable") {
  print([]);
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "bookmark" && argv[2] === "ls") {
  print([]);
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "values") {
  print([]);
  process.exit(0);
}

if (argv[0] === "app" && argv[1] === "eval") {
  const expr = argv[2];
  const appId = flag("--app");
  if (appId === "baseline-prod-1") {
    const map = { "Sum(Revenue)": 100000, "Count(DISTINCT OrderID)": 1200, "Avg(OrderValue)": 83.33 };
    print([{ [expr]: map[expr] ?? 0 }]);
    process.exit(0);
  }
  const app = state.apps[appId];
  const drifted = app.script.includes("DRIFT_KPI");
  const exact = app.script.includes("EXACT_KPI");
  const map = {
    "Sum(Revenue)": drifted ? 115000 : exact ? 100000 : 100400,
    "Count(DISTINCT OrderID)": 1200,
    "Avg(OrderValue)": 83.33,
  };
  print([{ [expr]: map[expr] ?? 0 }]);
  process.exit(0);
}

console.error("Unhandled mock qlik command: " + cmd);
process.exit(1);
`;

async function setupE2E(scriptContent: string): Promise<{
  root: string;
  qlikBin: string;
  stateDir: string;
  readState: () => Promise<{ apps: Record<string, unknown>; deleted: string[] }>;
}> {
  const root = await mkdtemp(join(tmpdir(), "qlik-forge-verify-e2e-"));
  temps.push(root);
  const stateDir = join(root, ".sim");
  await mkdir(stateDir, { recursive: true });
  await writeFile(
    join(stateDir, "state.json"),
    JSON.stringify({
      seq: 0,
      apps: {
        "live-prod-1": {
          id: "live-prod-1",
          name: "Sales",
          spaceId: "space-prod",
          script: "original",
          measures: [
            { qId: "m-rev", title: "Total Revenue" },
            {
              qInfo: { qId: "m-ord" },
              qMeasure: { qDef: "Count(DISTINCT OrderID)" },
              qMetaDef: { title: "Order Count" },
            },
            { qInfo: { qId: "m-empty" }, qMeasure: { qDef: "  " }, qMetaDef: { title: "Empty Measure" } },
          ],
          measureDetails: {
            "m-rev": {
              qInfo: { qId: "m-rev" },
              qMeasure: { qLabel: "Total Revenue", qDef: "Sum(Revenue)" },
              qMetaDef: { title: "Total Revenue" },
            },
          },
        },
        "baseline-prod-1": { id: "baseline-prod-1", name: "Sales (Prod)", spaceId: "space-prod", script: "baseline" },
      },
      reloads: {},
      deleted: [],
    }),
    "utf8",
  );

  const qlikBin = join(stateDir, "qlik");
  await writeFile(qlikBin, MOCK_QLIK_SCRIPT, "utf8");
  await chmod(qlikBin, 0o755);

  const repo = join(root, "repo");
  const src = join(repo, "apps", "Sales", "src");
  await mkdir(src, { recursive: true });
  await mkdir(join(repo, "qlik cloud"), { recursive: true });
  await mkdir(join(repo, ".qlik-forge"), { recursive: true });
  await cp(fixtureDir, src, { recursive: true });
  await unlink(join(src, "script.qvs")).catch(() => undefined);
  await unlink(join(src, "variables.json")).catch(() => undefined);
  await writeFile(join(repo, "qlik cloud", "Sales.app.qvs"), scriptContent, "utf8");
  await writeFile(
    join(repo, ".qlik-forge", "manifest.json"),
    JSON.stringify({
      version: 1,
      defaults: { autoPublish: false },
      apps: [
        {
          appId: "live-prod-1",
          appName: "Sales",
          srcPath: "apps/Sales/src",
          scriptPath: "qlik cloud/Sales.app.qvs",
        },
      ],
    }),
    "utf8",
  );
  await writeFile(
    join(repo, "qlik-forge.verify.json"),
    JSON.stringify(
      {
        app: "Sales",
        reloadTimeoutSec: 30,
        modelHealth: {
          forbidSyntheticKeys: true,
          forbidCircularLoops: true,
          requireNonEmptyTables: true,
          expectedTables: ["Orders", "Customers"],
        },
        measures: [
          { name: "Total Revenue", expression: "Sum(Revenue)", tolerancePct: 1.0, min: 0 },
          { name: "Order Count", expression: "Count(DISTINCT OrderID)", toleranceAbs: 10, min: 1 },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  return {
    root: repo,
    qlikBin,
    stateDir,
    readState: async () =>
      JSON.parse(await readFile(join(stateDir, "state.json"), "utf8")) as {
        apps: Record<string, unknown>;
        deleted: string[];
      },
  };
}

describe.skipIf(process.platform === "win32")(
  "verify-data end-to-end against simulated qlik-cli binary",
  { timeout: 30_000 },
  () => {
    it("passes end-to-end, writes Markdown summary to GITHUB_STEP_SUMMARY, and deletes temp sandbox app", async () => {
      const envSetup = await setupE2E("Orders:\nLOAD 1 AS OrderID AUTOGENERATE 1200;\n");
      const summaryPath = join(envSetup.stateDir, "step-summary.md");
      vi.stubEnv("MOCK_QLIK_STATE", envSetup.stateDir);
      vi.stubEnv("QLIK_SANDBOX_SPACE_ID", "space-sandbox");
      vi.stubEnv("QLIK_BASELINE_APP_ID", "baseline-prod-1");
      vi.stubEnv("GITHUB_STEP_SUMMARY", summaryPath);

      const result = await runCli(["verify-data", "--cwd", envSetup.root, "--qlik", envSetup.qlikBin]);

      expect(result.exitCode).toBe(EXIT.OK);
      expect(result.stdout).toContain("## Qlik Forge Data Verification: Sales — PASSED");
      expect(result.stdout).toContain("| Total Revenue | `Sum(Revenue)` | 100,000 | 100,400 | +400 | +0.40% |");

      const summary = await readFile(summaryPath, "utf8");
      expect(summary).toContain("## Qlik Forge Data Verification: Sales — PASSED");
      expect(summary).toContain("deleted after run");

      const state = await envSetup.readState();
      expect(state.deleted).toEqual(["sandbox-tmp-1"]);
      expect(state.apps["sandbox-tmp-1"]).toBeUndefined();
      // Live app remained completely untouched.
      expect(state.apps["live-prod-1"]).toMatchObject({ script: "original" });
    });

    it("fails with exit code 14 on KPI drift (with --json and --summary-file) and still deletes temp app", async () => {
      const envSetup = await setupE2E("// DRIFT_KPI\nOrders:\nLOAD 1 AS OrderID AUTOGENERATE 1200;\n");
      const summaryPath = join(envSetup.stateDir, "kpi-summary.md");
      vi.stubEnv("MOCK_QLIK_STATE", envSetup.stateDir);
      vi.stubEnv("GITHUB_STEP_SUMMARY", "");

      const result = await runCli([
        "verify-data",
        "--cwd",
        envSetup.root,
        "--qlik",
        envSetup.qlikBin,
        "--baseline-app",
        "baseline-prod-1",
        "--summary-file",
        summaryPath,
        "--json",
      ]);

      expect(result.exitCode).toBe(EXIT.VERIFY_FAILED);
      const payload = JSON.parse(result.stdout) as {
        ok: boolean;
        error: { code: string; exitCode: number };
        data: {
          passed: boolean;
          apps: Array<{
            sandboxCleanedUp: boolean;
            measures: Array<{ name: string; passed: boolean; deltaPct: number }>;
          }>;
        };
      };
      expect(payload.ok).toBe(false);
      expect(payload.error.code).toBe("VERIFY_FAILED");
      expect(payload.data.passed).toBe(false);
      expect(payload.data.apps[0]?.sandboxCleanedUp).toBe(true);
      expect(payload.data.apps[0]?.measures[0]).toMatchObject({
        name: "Total Revenue",
        passed: false,
        deltaPct: 15,
      });

      const summary = await readFile(summaryPath, "utf8");
      expect(summary).toContain("+15.00%");
      expect(summary).toContain("FAIL");

      const state = await envSetup.readState();
      expect(state.deleted).toEqual(["sandbox-tmp-1"]);
      expect(state.apps["sandbox-tmp-1"]).toBeUndefined();
    });

    it("fails with exit code 14 on $Syn synthetic key and still deletes temp app", async () => {
      const envSetup = await setupE2E("// MAKE_SYN_KEY\nOrders:\nLOAD 1 AS OrderID AUTOGENERATE 1200;\n");
      vi.stubEnv("MOCK_QLIK_STATE", envSetup.stateDir);
      vi.stubEnv("GITHUB_STEP_SUMMARY", "");

      const result = await runCli(["verify-data", "--cwd", envSetup.root, "--qlik", envSetup.qlikBin]);

      expect(result.exitCode).toBe(EXIT.VERIFY_FAILED);
      expect(result.stdout).toContain("## Qlik Forge Data Verification: Sales — FAILED");
      expect(result.stdout).toContain("Synthetic keys (`$Syn`) | FAIL | Found: $Syn 1, $Syn 1 Table");

      const state = await envSetup.readState();
      expect(state.deleted).toEqual(["sandbox-tmp-1"]);
    });

    it("fails with exit code 14 on broken reload, captures reload log in summary, and still deletes temp app", async () => {
      const envSetup = await setupE2E("BROKEN_RELOAD;\n");
      vi.stubEnv("MOCK_QLIK_STATE", envSetup.stateDir);
      vi.stubEnv("GITHUB_STEP_SUMMARY", "");

      const result = await runCli(["verify-data", "--cwd", envSetup.root, "--qlik", envSetup.qlikBin]);

      expect(result.exitCode).toBe(EXIT.VERIFY_FAILED);
      expect(result.stdout).toContain("Reload:** FAILED");
      expect(result.stdout).toContain("Syntax error near BROKEN_RELOAD");

      const state = await envSetup.readState();
      expect(state.deleted).toEqual(["sandbox-tmp-1"]);
    });

    it("scaffolds qlik-forge.verify.json via verify-data init and executes verify-data immediately with it", async () => {
      const envSetup = await setupE2E("// EXACT_KPI\nOrders:\nLOAD 1 AS OrderID AUTOGENERATE 1200;\n");
      // Remove the pre-written verify config so verify-data init builds it from scratch.
      await unlink(join(envSetup.root, "qlik-forge.verify.json"));
      vi.stubEnv("MOCK_QLIK_STATE", envSetup.stateDir);
      vi.stubEnv("QLIK_SANDBOX_SPACE_ID", "space-sandbox");
      vi.stubEnv("QLIK_BASELINE_APP_ID", "baseline-prod-1");
      vi.stubEnv("GITHUB_STEP_SUMMARY", "");

      const initResult = await runCli([
        "verify-data",
        "init",
        "--cwd",
        envSetup.root,
        "--qlik",
        envSetup.qlikBin,
        "--json",
      ]);

      expect(initResult.exitCode).toBe(EXIT.OK);
      const initPayload = JSON.parse(initResult.stdout) as {
        ok: boolean;
        command: string;
        data: {
          mode: string;
          totalMeasures: number;
          totalTables: number;
          apps: Array<{ app: string; measureSource: string; skippedEmptyMeasures: number; expectedTables: string[] }>;
        };
      };
      expect(initPayload.ok).toBe(true);
      expect(initPayload.command).toBe("verify-data init");
      expect(initPayload.data.mode).toBe("created");
      expect(initPayload.data.totalMeasures).toBe(2);
      expect(initPayload.data.totalTables).toBe(2);
      expect(initPayload.data.apps[0]).toMatchObject({
        app: "Sales",
        measureSource: "qlik-cli",
        skippedEmptyMeasures: 1,
        expectedTables: ["Customers", "Orders"],
      });

      // Immediately run `qlik-forge verify-data` against the generated qlik-forge.verify.json.
      const verifyResult = await runCli([
        "verify-data",
        "--cwd",
        envSetup.root,
        "--qlik",
        envSetup.qlikBin,
      ]);
      expect(verifyResult.exitCode).toBe(EXIT.OK);
      expect(verifyResult.stdout).toContain("## Qlik Forge Data Verification: Sales — PASSED");
      expect(verifyResult.stdout).toContain("| Total Revenue | `Sum(Revenue)` | 100,000 | 100,000 |");
      expect(verifyResult.stdout).toContain("| Order Count | `Count(DISTINCT OrderID)` | 1,200 | 1,200 |");

      // Customize tolerance on Total Revenue, add a new cloud Master Measure, and re-run with --merge.
      const generated = JSON.parse(
        await readFile(join(envSetup.root, "qlik-forge.verify.json"), "utf8"),
      ) as { measures: Array<{ name: string; expression: string; tolerancePct?: number }> };
      generated.measures[0]!.tolerancePct = 2.5;
      await writeFile(
        join(envSetup.root, "qlik-forge.verify.json"),
        `${JSON.stringify(generated, null, 2)}\n`,
        "utf8",
      );

      const stateFile = join(envSetup.stateDir, "state.json");
      const rawState = JSON.parse(await readFile(stateFile, "utf8")) as {
        apps: Record<string, { measures?: unknown[] }>;
      };
      rawState.apps["live-prod-1"]!.measures!.push({
        qInfo: { qId: "m-aov" },
        qMeasure: { qDef: "Avg(OrderValue)" },
        qMetaDef: { title: "Avg Order Value" },
      });
      await writeFile(stateFile, JSON.stringify(rawState, null, 2), "utf8");

      const mergeResult = await runCli([
        "verify-data",
        "init",
        "--merge",
        "--tolerance-pct",
        "0.5",
        "--cwd",
        envSetup.root,
        "--qlik",
        envSetup.qlikBin,
      ]);
      expect(mergeResult.exitCode).toBe(EXIT.OK);
      expect(mergeResult.stdout).toContain("Merged qlik-forge.verify.json");

      const mergedFile = JSON.parse(
        await readFile(join(envSetup.root, "qlik-forge.verify.json"), "utf8"),
      ) as { measures: Array<{ name: string; expression: string; tolerancePct?: number }> };
      expect(mergedFile.measures).toEqual([
        { name: "Total Revenue", expression: "Sum(Revenue)", tolerancePct: 2.5 },
        { name: "Order Count", expression: "Count(DISTINCT OrderID)", tolerancePct: 0 },
        { name: "Avg Order Value", expression: "Avg(OrderValue)", tolerancePct: 0.5 },
      ]);

      // Verify again with the merged config.
      const reverify = await runCli([
        "verify-data",
        "--cwd",
        envSetup.root,
        "--qlik",
        envSetup.qlikBin,
      ]);
      expect(reverify.exitCode).toBe(EXIT.OK);
      expect(reverify.stdout).toContain("| Avg Order Value | `Avg(OrderValue)` | 83.33 | 83.33 |");

      const state = await envSetup.readState();
      expect(state.deleted).toEqual(["sandbox-tmp-1", "sandbox-tmp-3"]);
    });
  },
);
