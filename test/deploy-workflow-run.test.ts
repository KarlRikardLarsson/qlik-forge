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
  const yaml = generateGitHubDeployWorkflow("oauth");
  const step = yaml.split(`- name: ${name}\n`)[1]?.split("\n      - name: ")[0] ?? "";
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
          { appId: "prod-1", appName: "Sales", srcPath: "apps/Sales (prod)/src" },
        ],
      }),
    );
    await write("qlik", FAKE_QLIK);
    await chmod(join(repo, "qlik"), 0o755);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    await write("apps/Försäljning/src/objects/a.json", '{"o":"a2"}\n');
    await write("apps/Sales (prod)/src/measures.json", "[2]\n");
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
  });
});
