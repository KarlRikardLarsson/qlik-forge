import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateGitHubDeployWorkflow } from "../src/core/gitops/workflow";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Returns the shell script of one workflow step, with /tmp moved to a private folder. */
function stepScript(name: string, tmp: string): string {
  const yaml = generateGitHubDeployWorkflow("oauth", "1.2.3");
  const step = yaml.split(`- name: ${name}\n`)[1]?.split(/\n\s+- name: |\n {2}deploy:\n/)[0] ?? "";
  const body = step.split("run: |\n")[1] ?? "";
  return body
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n")
    .replaceAll("/tmp/", `${tmp}/`)
    .replace("${{ github.event_name }}", "workflow_dispatch");
}

// Stands in for qlik-cli: logs each call, and the files matched by --objects.
const FAKE_QLIK = `#!/usr/bin/env bash
echo "$*" >> "$QLIK_LOG"
while [ $# -gt 0 ]; do
  if [ "$1" = "--objects" ]; then cat $2 >> "$QLIK_LOG"; fi
  shift
done
echo '{"data":[]}'
`;

describe.skipIf(process.platform === "win32")("generated deploy workflow, executed", () => {
  it("deploys non-ASCII and same-named apps, only changed objects, and publishes to targetSpaceId", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-deploy-"));
    temps.push(root);
    const tmp = join(root, "tmp");
    const repo = join(root, "repo");
    await mkdir(tmp);
    const write = async (path: string, text: string): Promise<void> => {
      await mkdir(join(repo, path, ".."), { recursive: true });
      await writeFile(join(repo, path), text);
    };
    const git = (...args: string[]): void => {
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: repo,
      });
    };

    await write("apps/Försäljning/src/objects/a.json", '{"o":"a1"}\n');
    await write("apps/Försäljning/src/objects/b.json", '{"o":"b1"}\n');
    await write("apps/Sales (prod)/src/measures.json", "[1]\n");
    await write(
      ".qlik-forge/manifest.json",
      JSON.stringify({
        apps: [
          {
            appId: "app-f",
            appName: "Försäljning",
            srcPath: "apps/Försäljning/src",
            autoPublish: true,
            targetSpaceId: "space-9",
          },
          { appId: "dev-1", appName: "Sales", srcPath: "apps/Sales/src" },
          {
            appId: "script-1",
            appName: "Lager",
            srcPath: "apps/Lager/src",
            scriptPath: "qlik cloud/Lager.app.qvs",
            deployScript: true,
          },
          { appId: "off-1", appName: "Off", srcPath: "apps/Off/src", scriptPath: "qlik cloud/Off.app.qvs" },
          { appId: "vars-1", appName: "Vars [EU]", srcPath: "apps/Vars [EU]/src", saveVariables: true },
          { appId: "novars-1", appName: "NoVars", srcPath: "apps/NoVars/src" },
          { appId: "prod-1", appName: "Sales", srcPath: "apps/Sales (prod)/src" },
        ],
      }),
    );
    await write("apps/Vars [EU]/variables.json", "[1]\n");
    await write("apps/NoVars/variables.json", "[1]\n");
    await write("qlik cloud/Lager.app.qvs", "LOAD 1;\n");
    await write("qlik cloud/Off.app.qvs", "LOAD 1;\n");
    await write("qlik", FAKE_QLIK);
    await chmod(join(repo, "qlik"), 0o755);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    await write("apps/Försäljning/src/objects/a.json", '{"o":"a2"}\n');
    await write("apps/Sales (prod)/src/measures.json", "[2]\n");
    await write("apps/Vars [EU]/variables.json", "[2]\n");
    await write("apps/NoVars/variables.json", "[2]\n");
    await write("qlik cloud/Lager.app.qvs", "LOAD 2;\n");
    await write("qlik cloud/Off.app.qvs", "LOAD 2;\n");
    git("commit", "-qam", "two");

    const log = join(root, "qlik.log");
    for (const name of ["Detect changed apps", "Resolve app ids", "Safe Build changed apps"]) {
      execFileSync("bash", ["-c", stepScript(name, tmp)], {
        cwd: repo,
        env: { ...process.env, QLIK_LOG: log, GITHUB_OUTPUT: join(root, "out"), TMPDIR: tmp },
      });
    }

    const calls = await readFile(log, "utf8");
    expect(calls).toMatch(/app build --app app-f --no-reload --objects \S+\/\*\.json/);
    expect(calls).toContain('{"o":"a2"}');
    expect(calls).not.toContain('{"o":"b1"}');
    expect(calls).toContain("app build --app prod-1 --no-reload --measures measures.json");
    expect(calls).not.toContain("dev-1");
    expect(calls).toContain("app publish create app-f --spaceId space-9 --json");
    expect(calls).not.toContain("publish update");
    expect(calls).toContain("app script set qlik cloud/Lager.app.qvs --app script-1");
    expect(calls).not.toContain("app build --app script-1");
    expect(calls).toContain("app variable set variables.json --app vars-1");
    expect(calls).not.toContain("app build --app vars-1");
    expect(calls).not.toMatch(/(set|build) .*novars-1/);
    expect(calls).not.toContain("off-1");
    expect(calls).not.toContain("reload create");
  });

  async function runStep(name: string, files: Record<string, string>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-check-"));
    temps.push(root);
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const env = { ...process.env, GITHUB_OUTPUT: join(root, "out") };
    const options = { cwd: root, env, encoding: "utf8" } as const;
    try {
      return `ok ${execFileSync("bash", ["-c", stepScript(name, root)], options)}`;
    } catch (error) {
      return `failed ${(error as { stdout: string }).stdout}`;
    }
  }

  it("fails the PR check on forbidden files and invalid JSON", async () => {
    const clean = { "apps/Sales/src/measures.json": "[]" };
    const forbidden = "Fail on forbidden files under apps/*/src";
    const json = "Validate JSON under apps";
    expect(await runStep(forbidden, clean)).toMatch(/^ok/);
    expect(await runStep(json, clean)).toMatch(/^ok/);
    expect(
      await runStep(forbidden, { ...clean, "apps/Sales/src/objects/script.qvs": "" }),
    ).toMatch(/^failed .*apps\/Sales\/src\/objects\/script\.qvs/s);
    expect(
      await runStep(json, { ...clean, "apps/Sales/src/objects/broken.json": "{" }),
    ).toMatch(/^failed .*broken\.json/s);
    expect(await runStep(json, { ...clean, "apps/Sales/variables.json": "[" })).toMatch(
      /^failed .*variables\.json/s,
    );
  });

  it("resolves app ids from resource-map.json and fails when an app is unknown", async () => {
    const files = {
      "qlik-changed-scripts.json": "[]",
      "qlik-changed-apps.json": JSON.stringify([{ appName: "Finance", measures: true }]),
      "resource-map.json": JSON.stringify({ bindings: [{ appId: "map-1", appName: "Finance" }] }),
    };
    expect(await runStep("Resolve app ids", files)).toContain("Resolved 1 app(s)");
    expect(await runStep("Resolve app ids", { ...files, "resource-map.json": "{}" })).toMatch(
      /^failed .*Could not resolve appId for: Finance/s,
    );
  });
});
