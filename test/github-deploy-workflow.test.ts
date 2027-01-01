import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  generateGitHubDeployWorkflow,
  requiredGitHubSecrets,
  requiredGitHubVariables,
} from "../src/core/gitops/workflow";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../src/core/gitops/write";
import { FORBIDDEN_SRC_FILES } from "../src/core/layout/paths";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hypersmith-gitops-"));
  temps.push(dir);
  return dir;
}

describe("GitHub deploy workflow generator", () => {
  it("generates an OAuth M2M workflow with CI secrets and safe build flags", () => {
    const yaml = generateGitHubDeployWorkflow("oauth", "1.2.3");
    expect(requiredGitHubVariables("oauth")).toEqual(["QLIK_TENANT_URL", "QLIK_OAUTH_CLIENT_ID"]);
    expect(requiredGitHubSecrets("oauth")).toEqual(["QLIK_OAUTH_CLIENT_SECRET"]);
    expect(yaml).toContain("vars.QLIK_TENANT_URL || secrets.QLIK_TENANT_URL");
    expect(yaml).toContain('tenant.get("url")');
    expect(yaml).toContain('os.environ.get("QLIK_TENANT_URL")');
    expect(yaml).toContain("vars.QLIK_OAUTH_CLIENT_ID || secrets.QLIK_OAUTH_CLIENT_ID");
    expect(yaml).toContain("QLIK_OAUTH_CLIENT_ID");
    expect(yaml).toContain("QLIK_OAUTH_CLIENT_SECRET");
    expect(yaml).toContain("--config");
    expect(yaml).not.toContain("--oauth-client-secret");
    expect(yaml).not.toContain("--api-key");
    expect(yaml).not.toContain("QLIK_API_KEY");
    assertSafeBuildWorkflow(yaml);
    assertVerifyDataWorkflow(yaml);
    assertAutoPublishWorkflow(yaml);
  });

  it("generates an API key workflow with CI secrets and safe build flags", () => {
    const yaml = generateGitHubDeployWorkflow("api-key", "1.2.3");
    expect(requiredGitHubSecrets("api-key")).toEqual(["QLIK_TENANT_URL", "QLIK_API_KEY"]);
    expect(yaml).toContain("QLIK_API_KEY");
    expect(yaml).toContain("--config");
    expect(yaml).not.toContain("--api-key");
    expect(yaml).not.toContain("--oauth-client-id");
    expect(yaml).not.toContain("QLIK_OAUTH_CLIENT_SECRET");
    assertSafeBuildWorkflow(yaml);
    assertVerifyDataWorkflow(yaml);
    assertAutoPublishWorkflow(yaml);
  });

  it("allows disabling the opt-in verify-data job via options", () => {
    const yaml = generateGitHubDeployWorkflow("oauth", "1.2.3", { includeDataVerification: false });
    expect(yaml).not.toContain("verify-data:");
    assertSafeBuildWorkflow(yaml);
    assertAutoPublishWorkflow(yaml);
  });

  it("refuses to overwrite an existing workflow unless asked", async () => {
    const root = await tempWorkspace();
    const first = await writeGitHubDeployWorkflow(root, "oauth", "1.2.3");
    expect(await readFile(first.path, "utf8")).toContain("OAuth M2M secrets");

    await expect(writeGitHubDeployWorkflow(root, "api-key", "1.2.3")).rejects.toBeInstanceOf(
      WorkflowExistsError,
    );
    expect(await readFile(first.path, "utf8")).toContain("OAuth M2M secrets");

    const overwritten = await writeGitHubDeployWorkflow(root, "api-key", "1.2.3", { overwrite: true });
    expect(await readFile(overwritten.path, "utf8")).toContain("API key secret");
  });
});

function assertSafeBuildWorkflow(yaml: string): void {
  expect(yaml).toContain("pull_request");
  expect(yaml).toContain("releases/download/v1.2.3/hypersmith.vsix");
  expect(yaml).toContain("cli.js check --since HEAD^1 --github");
  for (const forbidden of FORBIDDEN_SRC_FILES) {
    expect(yaml).toContain(forbidden);
  }
  expect(yaml).toContain("qlik app object properties");
  expect(yaml).toContain("--no-reload");
  expect(yaml).toContain("--measures");
  expect(yaml).toContain("--dimensions");
  expect(yaml).toContain("--objects");
  expect(yaml).toContain('qlik app ls --name "$APP_ID"');
  expect(yaml).toContain('if ! STRAY_OUT="$(./qlik app ls --name "$APP_ID" --json --limit 100 </dev/null 2>&1)"');
  expect(yaml).toContain("aborting stray-app check");
  expect(yaml).toContain("Access Denied");
  expect(yaml).not.toMatch(/app build[^\n]*--config/);
  expect(yaml).not.toContain("--script");
  expect(yaml).not.toContain("--variables");
  expect(yaml).not.toContain("--connections");
  expect(yaml).not.toContain("--app-properties");
  expect(yaml).not.toContain("--no-data");
  expect(yaml).not.toContain("sandboxAppId");
  expect(yaml).not.toMatch(/echo\s+"?\$QLIK_(API_KEY|OAUTH_CLIENT_SECRET)/);
  expect(yaml).not.toMatch(/qlik context create[^\n]*--(api-key|oauth-client-secret)/);
}

function assertVerifyDataWorkflow(yaml: string): void {
  expect(yaml).toContain("  verify-data:\n");
  expect(yaml).toContain("    timeout-minutes: 45\n");
  expect(yaml).toContain("      group: qlik-verify-data\n");
  expect(yaml).toContain("      cancel-in-progress: false\n");
  expect(yaml).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  expect(yaml).toContain("hypersmith.verify.json");
  expect(yaml).toContain("VERIFY_CHANGES_BASE_SHA");
  expect(yaml).toContain("VERIFY_CHANGES_ID");
  expect(yaml).toContain("git diff --name-status --no-renames");
  expect(yaml).toContain("Skipping sandbox data verification: this pull request only changes documentation");
  expect(yaml).toContain("fetch-depth: 0");
  expect(yaml).toContain("QLIK_SANDBOX_SPACE_ID");
  expect(yaml).toContain("QLIK_BASELINE_APP_ID");
  expect(yaml).toContain('cli.js verify-data --qlik "$PWD/qlik" --summary-file "$GITHUB_STEP_SUMMARY" </dev/null');
  expect(yaml).toContain("./qlik context use hypersmith-ci </dev/null");
  expect(yaml).toContain("if: always() && steps.verify_config.outputs.run == 'true'");
  expect(yaml).toContain("Delete leftover verify sandbox apps after verification");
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
