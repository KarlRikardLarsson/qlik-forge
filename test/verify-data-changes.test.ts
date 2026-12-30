import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyDeclaredAnchorChange,
  applyDeclaredMeasureChange,
  loadVerifyChangeDeclaration,
  parseVerifyChangeDeclaration,
} from "../src/core/verify/changes";
import { verifySandboxData } from "../src/core/verify/sandboxVerify";
import { formatVerifySummaryMarkdown } from "../src/core/verify/summary";
import { FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("verify-data declared changes", () => {
  it("parses measure and anchor names", () => {
    expect(parseVerifyChangeDeclaration('{"measures":["AC"],"anchors":["Sum(#Amount)"]}')).toEqual({
      measures: ["AC"],
      anchors: ["Sum(#Amount)"],
    });
  });

  it("turns a declared value failure into an expected change and leaves evaluation errors alone", () => {
    const failed = applyDeclaredMeasureChange(
      {
        name: "AC",
        expression: "Sum(#Amount)",
        passed: false,
        status: "FAIL",
        sandboxValue: 2000,
        baselineValue: 1000,
        deltaAbs: 1000,
        deltaPct: 100,
        rules: ["baseline"],
        failures: ["Percent drift +100.00% exceeds tolerancePct (±0%)."],
      },
      new Set(["AC"]),
    );
    expect(failed.status).toBe("EXPECTED_CHANGE");
    expect(failed.passed).toBe(true);

    const bounded = applyDeclaredMeasureChange(
      {
        name: "AC",
        expression: "Sum(#Amount)",
        passed: false,
        status: "FAIL",
        sandboxValue: 2000,
        baselineValue: 1000,
        deltaAbs: 1000,
        deltaPct: 100,
        rules: ["baseline", "<= 1,500"],
        failures: [
          "Percent drift +100.00% exceeds tolerancePct (±0%).",
          "Sandbox value 2,000 exceeds max (1,500).",
        ],
      },
      new Set(["AC"]),
    );
    expect(bounded.status).toBe("FAIL");
    expect(bounded.passed).toBe(false);
    expect(bounded.failures).toEqual(["Sandbox value 2,000 exceeds max (1,500)."]);

    const capped = applyDeclaredMeasureChange(
      {
        name: "AC",
        expression: "Sum(#Amount)",
        passed: false,
        status: "FAIL",
        sandboxValue: null,
        rules: [],
        failures: ['Dimension "Region" exceeded the cap of 50 values.'],
      },
      new Set(["AC"]),
    );
    expect(capped.status).toBe("FAIL");
    expect(capped.failures[0]).toContain("exceeded the cap");

    const errored = applyDeclaredMeasureChange(
      {
        name: "AC",
        expression: "Sum(#Amount)",
        passed: false,
        status: "EVAL_ERROR",
        sandboxValue: null,
        rules: [],
        failures: ["engine"],
      },
      new Set(["AC"]),
    );
    expect(errored.status).toBe("EVAL_ERROR");
    expect(errored.passed).toBe(false);

    const anchor = applyDeclaredAnchorChange(
      {
        name: "Sum(#Amount)",
        kind: "sum",
        expression: "Sum(#Amount)",
        passed: false,
        status: "FAIL",
        sandboxValue: 2,
        baselineValue: 1,
        rules: [],
        failures: ["Percent drift +100.00% exceeds tolerancePct (±0%)."],
      },
      new Set(["Sum(#Amount)"]),
    );
    expect(anchor.status).toBe("EXPECTED_CHANGE");
  });

  it("shows declared before and after values in the summary", () => {
    const markdown = formatVerifySummaryMarkdown({
      passed: true,
      configPath: "qlik-forge.verify.json",
      apps: [
        {
          appName: "Sales",
          sandboxAppId: "sbx",
          sandboxAppName: "[Verify] Sales",
          baselineAppId: "base",
          sandboxCleanedUp: true,
          sandboxKept: false,
          scriptPushed: true,
          objectsBuilt: true,
          passed: true,
          reload: { passed: true, status: "SUCCEEDED", mode: "cloud", log: [] },
          measures: [
            {
              name: "AC",
              expression: "Sum(#Amount)",
              passed: true,
              status: "EXPECTED_CHANGE",
              sandboxValue: 2000,
              baselineValue: 1000,
              deltaAbs: 1000,
              deltaPct: 100,
              rules: ["baseline"],
              failures: [],
            },
          ],
          declaredChanges: { sourcePath: "qlik-forge.verify-changes.json", measures: ["AC"], anchors: [] },
          failures: [],
        },
      ],
    });
    expect(markdown).toContain("### Declared changes");
    expect(markdown).toContain("| Measure | AC | 1,000 | 2,000 | +1,000 | +100.00% |");
    expect(markdown).toContain("EXPECTED CHANGE");
  });

  it("ignores a declaration file that is unchanged from the pull request base", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-changes-"));
    temps.push(root);
    await writeFile(join(root, "qlik-forge.verify-changes.json"), '{"measures":["AC"]}\n');
    execFileSync("git", ["init"], { cwd: root });
    execFileSync("git", ["add", "qlik-forge.verify-changes.json"], { cwd: root });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "declare"], {
      cwd: root,
    });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    const ignored = await loadVerifyChangeDeclaration(root, { baseSha: base });
    expect(ignored?.ignoredReason).toContain("unchanged from the pull request base");

    await writeFile(join(root, "qlik-forge.verify-changes.json"), '{"measures":["AC","BS"]}\n');
    execFileSync("git", ["add", "qlik-forge.verify-changes.json"], { cwd: root });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "update"], {
      cwd: root,
    });
    const added = await loadVerifyChangeDeclaration(root, { baseSha: base });
    expect(added?.ignoredReason).toBeUndefined();
    expect(added?.measures).toEqual(["BS"]);
  });

  it("applies a declaration only to the pull request id that wrote it", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-changes-id-"));
    temps.push(root);
    await writeFile(
      join(root, "qlik-forge.verify-changes.json"),
      '{"id":"12","measures":["AC"]}\n',
    );
    execFileSync("git", ["init"], { cwd: root });
    execFileSync("git", ["add", "qlik-forge.verify-changes.json"], { cwd: root });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "declare"], {
      cwd: root,
    });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

    await writeFile(
      join(root, "qlik-forge.verify-changes.json"),
      '{"id":"12","measures":["AC","BS"]}\n',
    );
    execFileSync("git", ["add", "qlik-forge.verify-changes.json"], { cwd: root });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "stale"], {
      cwd: root,
    });
    const stale = await loadVerifyChangeDeclaration(root, { baseSha: base, declarationId: "13" });
    expect(stale?.ignoredReason).toContain('not this pull request (13)');
    expect(stale?.measures).toEqual([]);

    await writeFile(
      join(root, "qlik-forge.verify-changes.json"),
      '{"id":"13","measures":["AC"]}\n',
    );
    execFileSync("git", ["add", "qlik-forge.verify-changes.json"], { cwd: root });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "again"], {
      cwd: root,
    });
    const current = await loadVerifyChangeDeclaration(root, { baseSha: base, declarationId: "13" });
    expect(current?.ignoredReason).toBeUndefined();
    expect(current?.measures).toEqual(["AC"]);
  });

  it("passes a declared KPI change and still fails an undeclared one", async () => {
    const root = await createWorkspace();
    await writeFile(
      join(root, "qlik-forge.verify-changes.json"),
      JSON.stringify({ measures: ["Revenue"] }),
    );
    const declared = await verifySandboxData(mockCli({ sandbox: 2000, baseline: 1000 }), root, {
      env: { QLIK_SANDBOX_SPACE_ID: "space-ci", QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    expect(declared.passed).toBe(true);
    expect(declared.apps[0]?.measures[0]?.status).toBe("EXPECTED_CHANGE");
    expect(declared.markdown).toContain("EXPECTED CHANGE");
    expect(declared.markdown).toContain("1,000");
    expect(declared.markdown).toContain("2,000");

    await writeFile(join(root, "qlik-forge.verify-changes.json"), JSON.stringify({ measures: ["Other"] }));
    const undeclared = await verifySandboxData(mockCli({ sandbox: 2000, baseline: 1000 }), root, {
      env: { QLIK_SANDBOX_SPACE_ID: "space-ci", QLIK_BASELINE_APP_ID: "prod-base-1" },
      reloadOptions: { pollIntervalMs: 1, sleep: async () => undefined },
    });
    expect(undeclared.passed).toBe(false);
    expect(undeclared.apps[0]?.failures.join(" ")).toContain('Declared measure "Other"');
    expect(undeclared.apps[0]?.measures[0]?.status).toBe("FAIL");
  });
});

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-changes-"));
  temps.push(root);
  const src = join(root, "apps", "Sales", "src");
  await mkdir(src, { recursive: true });
  await mkdir(join(root, "qlik cloud"), { recursive: true });
  await mkdir(join(root, ".hypersmith"), { recursive: true });
  await cp(fixtureDir, src, { recursive: true });
  await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "LOAD * INLINE [Revenue];\n");
  await writeFile(
    join(root, ".hypersmith", "manifest.json"),
    JSON.stringify({ apps: [{ appName: "Sales", appId: "app-1", spaceId: "space-1" }] }),
  );
  await writeFile(
    join(root, "qlik-forge.verify.json"),
    JSON.stringify({
      app: "Sales",
      measures: [{ name: "Revenue", expression: "Sum(Revenue)", tolerancePct: 0 }],
    }),
  );
  return root;
}

function mockCli(values: { sandbox: number; baseline: number }): FakeCli {
  return new FakeCli((args) => {
    if (args[0] === "app" && args[1] === "create") {
      return { stdout: JSON.stringify({ attributes: { id: "temp-sbx-1", name: args[3] } }) };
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
      const value = appId === "prod-base-1" ? values.baseline : values.sandbox;
      return { stdout: JSON.stringify([{ [expr]: value }]) };
    }
    return { stdout: "{}" };
  });
}
