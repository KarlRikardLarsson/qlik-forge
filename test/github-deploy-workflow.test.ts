import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  changedAppBuildsFromDiff,
  findForbiddenAppSrcFiles,
  resolveAppId,
  validateAppSrcJson,
} from "../src/core/gitops/checks";
import {
  generateGitHubDeployWorkflow,
  requiredGitHubSecrets,
} from "../src/core/gitops/workflow";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../src/core/gitops/write";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "qlik-forge-gitops-"));
  temps.push(dir);
  return dir;
}

describe("GitHub deploy workflow generator", () => {
  it("generates an OAuth M2M workflow with CI secrets and safe build flags", () => {
    const yaml = generateGitHubDeployWorkflow("oauth");
    expect(requiredGitHubSecrets("oauth")).toEqual([
      "QLIK_TENANT_URL",
      "QLIK_OAUTH_CLIENT_ID",
      "QLIK_OAUTH_CLIENT_SECRET",
    ]);
    expect(yaml).toContain("QLIK_OAUTH_CLIENT_ID");
    expect(yaml).toContain("QLIK_OAUTH_CLIENT_SECRET");
    expect(yaml).toContain("--oauth-client-id");
    expect(yaml).toContain("--oauth-client-secret");
    expect(yaml).not.toContain("--api-key");
    expect(yaml).not.toContain("QLIK_API_KEY");
    assertSafeBuildWorkflow(yaml);
    assertAutoPublishWorkflow(yaml);
  });

  it("generates an API key workflow with CI secrets and safe build flags", () => {
    const yaml = generateGitHubDeployWorkflow("api-key");
    expect(requiredGitHubSecrets("api-key")).toEqual(["QLIK_TENANT_URL", "QLIK_API_KEY"]);
    expect(yaml).toContain("QLIK_API_KEY");
    expect(yaml).toContain("--api-key");
    expect(yaml).not.toContain("--oauth-client-id");
    expect(yaml).not.toContain("QLIK_OAUTH_CLIENT_SECRET");
    assertSafeBuildWorkflow(yaml);
    assertAutoPublishWorkflow(yaml);
  });

  it("refuses to overwrite an existing workflow unless asked", async () => {
    const root = await tempWorkspace();
    const first = await writeGitHubDeployWorkflow(root, "oauth");
    expect(await readFile(first.path, "utf8")).toContain("OAuth M2M secrets");

    await expect(writeGitHubDeployWorkflow(root, "api-key")).rejects.toBeInstanceOf(
      WorkflowExistsError,
    );
    expect(await readFile(first.path, "utf8")).toContain("OAuth M2M secrets");

    const overwritten = await writeGitHubDeployWorkflow(root, "api-key", { overwrite: true });
    expect(await readFile(overwritten.path, "utf8")).toContain("API key secret");
  });
});

describe("GitHub deploy PR checks", () => {
  it("finds forbidden script and variable files under apps/*/src", async () => {
    const root = await tempWorkspace();
    const src = join(root, "apps", "Sales", "src");
    await mkdir(join(src, "objects"), { recursive: true });
    await writeFile(join(src, "measures.json"), "[]\n", "utf8");
    await writeFile(join(src, "script.qvs"), "LOAD *;\n", "utf8");
    await writeFile(join(src, "variables.json"), "{}\n", "utf8");

    expect(await findForbiddenAppSrcFiles(root)).toEqual([
      "apps/Sales/src/script.qvs",
      "apps/Sales/src/variables.json",
    ]);
  });

  it("reports JSON files under apps/*/src that do not parse", async () => {
    const root = await tempWorkspace();
    const src = join(root, "apps", "Sales", "src", "objects");
    await mkdir(src, { recursive: true });
    await writeFile(join(root, "apps", "Sales", "src", "measures.json"), "[]\n", "utf8");
    await writeFile(join(src, "broken.json"), "{not-json", "utf8");

    expect(await validateAppSrcJson(root)).toEqual(["apps/Sales/src/objects/broken.json"]);
  });

  it("detects changed apps from measures, dimensions, and objects diffs", () => {
    expect(
      changedAppBuildsFromDiff([
        "apps/Sales/src/measures.json",
        "apps/Sales/src/objects/chart.json",
        "apps/Finance/src/dimensions.json",
        "apps/Sales/src/script.qvs",
        "README.md",
      ]),
    ).toEqual([
      { appName: "Finance", measures: false, dimensions: true, objects: false },
      { appName: "Sales", measures: true, dimensions: false, objects: true },
    ]);
  });

  it("resolves appId from the forge manifest and falls back to resource-map.json", async () => {
    const root = await tempWorkspace();
    await mkdir(join(root, ".qlik-forge"), { recursive: true });
    await writeFile(
      join(root, ".qlik-forge", "manifest.json"),
      `${JSON.stringify({
        version: 1,
        apps: [
          {
            appId: "manifest-app",
            appName: "Sales",
            srcPath: "apps/Sales/src",
            scriptPath: "qlik cloud/Sales.app.qvs",
          },
        ],
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(root, "resource-map.json"),
      `${JSON.stringify({
        bindings: [
          {
            localPath: "qlik cloud/Finance.app.qvs",
            resourceType: "app",
            appId: "resource-map-app",
            appName: "Finance",
          },
        ],
      })}\n`,
      "utf8",
    );

    expect(await resolveAppId(root, "Sales")).toBe("manifest-app");
    expect(await resolveAppId(root, "Finance")).toBe("resource-map-app");
  });
});

function assertSafeBuildWorkflow(yaml: string): void {
  expect(yaml).toContain("pull_request");
  expect(yaml).toContain("script.qvs");
  expect(yaml).toContain("script.txt");
  expect(yaml).toContain("variables.json");
  expect(yaml).toContain("variable.json");
  expect(yaml).toContain("qlik app object properties");
  expect(yaml).toContain("--no-reload");
  expect(yaml).toContain("--measures");
  expect(yaml).toContain("--dimensions");
  expect(yaml).toContain("--objects");
  expect(yaml).toContain('qlik app ls --name "$APP_ID"');
  expect(yaml).toContain('if ! STRAY_OUT="$(./qlik app ls --name "$APP_ID" --json --limit 100 2>&1)"');
  expect(yaml).toContain("aborting stray-app check");
  expect(yaml).toContain("Access Denied");
  expect(yaml).not.toContain("--config");
  expect(yaml).not.toContain("--script");
  expect(yaml).not.toContain("--variables");
  expect(yaml).not.toContain("--connections");
  expect(yaml).not.toContain("--app-properties");
  expect(yaml).not.toContain("--no-data");
  expect(yaml).not.toContain("sandboxAppId");
  expect(yaml).not.toMatch(/echo\s+"?\$QLIK_(API_KEY|OAUTH_CLIENT_SECRET)/);
}

function assertAutoPublishWorkflow(yaml: string): void {
  const [prCheck, deploy] = yaml.split("\n  deploy:\n");
  expect(prCheck).toBeDefined();
  expect(deploy).toBeDefined();
  expect(prCheck).not.toContain("app publish");
  expect(deploy).toContain("autoPublish");
  expect(deploy).toContain('defaults.get("autoPublish")');
  expect(deploy).toContain("manifest_defaults_auto_publish");
  expect(deploy).toContain('app publish update "$APP_ID" --targetId "$PUBLISHED_APP_ID"');
  expect(deploy).toContain('app publish create "$APP_ID" --spaceId "$TARGET_SPACE_ID"');
  expect(deploy).toContain("neither publishedAppId nor targetSpaceId is set");
  expect(deploy).toContain("Skipping publish");
  expect(yaml).toContain("github.event_name == 'push' || github.event_name == 'workflow_dispatch'");
}
