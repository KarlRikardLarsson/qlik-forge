import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateGitHubDeployWorkflow } from "../src/core/gitops/workflow";
import { isAccessDeniedText } from "../src/core/parsers/access";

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
    .replaceAll("/tmp/", `${tmp}/`);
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

// Each test runs git and bash many times, which is slow on a busy computer.
describe.skipIf(process.platform === "win32")("generated deploy workflow, executed", { timeout: 30_000 }, () => {
  it("deploys non-ASCII and same-named apps, only changed objects, and publishes to targetSpaceId", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-deploy-"));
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
      ".hypersmith/manifest.json",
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
          {
            appId: "skip-1",
            appName: "Skip",
            srcPath: "apps/Skip/src",
            scriptPath: "qlik cloud/Skip.app.qvs",
            deployScript: false,
          },
          { appId: "prod-1", appName: "Sales", srcPath: "apps/Sales (prod)/src" },
        ],
      }),
    );
    await write("qlik cloud/Lager.app.qvs", "LOAD 1;\n");
    await write("qlik cloud/Off.app.qvs", "LOAD 1;\n");
    await write("qlik cloud/Skip.app.qvs", "LOAD 1;\n");
    await write("qlik", FAKE_QLIK);
    await chmod(join(repo, "qlik"), 0o755);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    await write("apps/Försäljning/src/objects/a.json", '{"o":"a2"}\n');
    await write("apps/Sales (prod)/src/measures.json", "[2]\n");
    await write("qlik cloud/Lager.app.qvs", "LOAD 2;\n");
    await write("qlik cloud/Off.app.qvs", "LOAD 2;\n");
    await write("qlik cloud/Skip.app.qvs", "LOAD 2;\n");
    git("commit", "-qam", "two");

    const log = join(root, "qlik.log");
    await writeFile(join(tmp, "qlik-last-deploy.txt"), "");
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
    expect(calls).toContain("app script set qlik cloud/Off.app.qvs --app off-1");
    expect(calls).not.toContain("app build --app script-1");
    expect(calls).not.toContain("skip-1");
    expect(calls).not.toContain("reload create");
  });

  it("warns when a changed load script is skipped because deployScript is false", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-script-skip-"));
    temps.push(root);
    const tmp = join(root, "tmp");
    const repo = join(root, "repo");
    await mkdir(tmp);
    const write = async (path: string, text: string): Promise<void> => {
      await mkdir(join(repo, path, ".."), { recursive: true });
      await writeFile(join(repo, path), text);
    };
    const git = (...args: string[]): void => {
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    };
    await write(
      ".hypersmith/manifest.json",
      JSON.stringify({
        apps: [
          {
            appId: "off-1",
            appName: "Off",
            srcPath: "apps/Off/src",
            scriptPath: "qlik cloud/Off.app.qvs",
            deployScript: false,
          },
        ],
      }),
    );
    await write("qlik cloud/Off.app.qvs", "LOAD 1;\n");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    await write("qlik cloud/Off.app.qvs", "LOAD 2;\n");
    git("commit", "-qam", "two");
    const summary = join(root, "summary.md");
    await writeFile(summary, "");
    await writeFile(join(tmp, "qlik-last-deploy.txt"), "");
    let output = "";
    for (const name of ["Detect changed apps", "Resolve app ids"]) {
      output += execFileSync("bash", ["-c", stepScript(name, tmp)], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: join(root, "out"), TMPDIR: tmp },
      });
    }
    expect(output).toContain(
      "::warning::Not deploying the load script for Off. deployScript is false for that app or in defaults.",
    );
    expect(await readFile(summary, "utf8")).toContain(
      "Not deploying the load script for Off. deployScript is false for that app or in defaults.",
    );
  });

  it("warns and still deploys when the cloud script changed since the last deploy", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-script-overwrite-"));
    temps.push(root);
    const tmp = join(root, "tmp");
    const repo = join(root, "repo");
    await mkdir(tmp);
    const write = async (path: string, text: string): Promise<void> => {
      await mkdir(join(repo, path, ".."), { recursive: true });
      await writeFile(join(repo, path), text);
    };
    const git = (...args: string[]): string =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
    await write(
      ".hypersmith/manifest.json",
      JSON.stringify({
        apps: [{ appId: "sales-1", appName: "Sales", srcPath: "apps/Sales/src", scriptPath: "qlik cloud/Sales.app.qvs" }],
      }),
    );
    await write("qlik cloud/Sales.app.qvs", "LOAD 1;\n");
    await write(
      "qlik",
      `#!/usr/bin/env bash
echo "$*" >> "$QLIK_LOG"
if [ "$1" = "app" ] && [ "$2" = "script" ] && [ "$3" = "get" ]; then
  printf 'LOAD cloud;\\n'
  exit 0
fi
echo '{"data":[]}'
`,
    );
    await chmod(join(repo, "qlik"), 0o755);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    const last = git("rev-parse", "HEAD");
    await write("qlik cloud/Sales.app.qvs", "LOAD 2;\n");
    git("commit", "-qam", "two");
    await writeFile(join(tmp, "qlik-last-deploy.txt"), `${last}\n`);
    const summary = join(root, "summary.md");
    await writeFile(summary, "");
    const log = join(root, "qlik.log");
    let output = "";
    for (const name of ["Detect changed apps", "Resolve app ids", "Safe Build changed apps"]) {
      output += execFileSync("bash", ["-c", stepScript(name, tmp)], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${repo}:${process.env.PATH}`,
          QLIK_LOG: log,
          GITHUB_OUTPUT: join(root, "out"),
          GITHUB_STEP_SUMMARY: summary,
          TMPDIR: tmp,
        },
      });
    }
    expect(output).toContain(
      "::warning::The load script of Sales in Qlik Cloud was edited after the last deploy. Git replaced that edit.",
    );
    expect(await readFile(summary, "utf8")).toContain(
      "The load script of Sales in Qlik Cloud was edited after the last deploy. Git replaced that edit.",
    );
    expect(await readFile(log, "utf8")).toContain("app script set qlik cloud/Sales.app.qvs --app sales-1");
  });

  async function runStep(name: string, files: Record<string, string>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-check-"));
    temps.push(root);
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text, { mode: 0o755 });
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
    const json = "Validate JSON under apps/*/src";
    expect(await runStep(forbidden, clean)).toMatch(/^ok/);
    expect(await runStep(json, clean)).toMatch(/^ok/);
    expect(
      await runStep(forbidden, { ...clean, "apps/Sales/src/objects/script.qvs": "" }),
    ).toMatch(/^failed .*apps\/Sales\/src\/objects\/script\.qvs/s);
    expect(
      await runStep(json, { ...clean, "apps/Sales/src/objects/broken.json": "{" }),
    ).toMatch(/^failed .*broken\.json/s);
  });

  it("names the space role and the license when Qlik Cloud refuses an app", async () => {
    const output = await runStep("Safe Build changed apps", {
      "qlik-deploy-apps.json": JSON.stringify([{ appId: "app-1", appName: "Sales", measures: true }]),
      qlik: "#!/bin/sh\necho '403 Forbidden' >&2\nexit 1\n",
    });
    expect(output).toMatch(/^failed .*403 Forbidden\nAccess Denied for app app-1\./s);
    expect(output).toContain("It has the role Can edit");
    expect(output).toContain("It has a Professional license");
  });

  it("matches core access-denied detection in the generated workflow", async () => {
    const samples: Array<[string, boolean]> = [
      ["Access denied", true],
      ["403 Forbidden", true],
      ['{"error":{"code":5}}', true],
      ["Engine returned error code: 5", true],
      ["500 Internal Server Error", false],
      ['{"error":{"code":50}}', false],
    ];
    for (const [sample, expected] of samples) {
      expect(isAccessDeniedText(sample)).toBe(expected);
      const output = await runStep("Safe Build changed apps", {
        "qlik-deploy-apps.json": JSON.stringify([{ appId: "app-1", appName: "Sales", measures: true }]),
        qlik: `#!/bin/sh\ncat <<'EOF' >&2\n${sample}\nEOF\nexit 1\n`,
      });
      expect(output.includes("Access Denied for app app-1."), sample).toBe(expected);
    }
  });

  /** The files that the detection hands to the next steps, for a history with one commit for each entry. */
  async function detect(
    commits: Array<Record<string, string>>,
    run: { last?: number; from?: number; at?: number; apps?: string },
  ): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-detect-"));
    temps.push(root);
    const repo = join(root, "repo");
    await mkdir(repo);
    const git = (...args: string[]): string =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q");
    const shas: string[] = [];
    for (const files of commits) {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(join(repo, path, ".."), { recursive: true });
        await writeFile(join(repo, path), text);
      }
      git("add", "-A");
      git("commit", "-qm", "x", "--allow-empty");
      shas.push(git("rev-parse", "HEAD"));
    }
    const sha = (index: number | undefined): string => (index === undefined ? "" : shas[index]!);
    git("checkout", "-q", sha(run.at ?? shas.length - 1));
    await writeFile(join(root, "qlik-last-deploy.txt"), sha(run.last));
    const env = { ...process.env, PUSHED_FROM: sha(run.from), CHOSEN_APPS: run.apps ?? "" };
    try {
      execFileSync("bash", ["-c", stepScript("Detect changed apps", root)], { cwd: repo, env, encoding: "utf8" });
    } catch (error) {
      return `failed ${(error as { stdout: string }).stdout}`;
    }
    const read = async (name: string) => JSON.parse(await readFile(join(root, name), "utf8")) as never;
    const apps: Array<{ appName: string; measures: boolean; objects: string[] }> = await read("qlik-changed-apps.json");
    const scripts: string[] = await read("qlik-changed-scripts.json");
    return [
      ...apps.map(({ appName, measures, objects }) => [appName, ...(measures ? ["measures"] : []), ...objects.map((path) => path.split("/").at(-1))].join(" ")),
      ...scripts,
    ].sort().join("; ");
  }
  const workflow = { ".github/workflows/qlik-deploy.yml": "x" };
  const measures = (app: string, text: string) => ({ [`apps/${app}/src/measures.json`]: text });
  const history = [
    { ...measures("A", "1"), ...measures("B", "1"), "apps/A/src/objects/o.json": "1" },
    workflow,
    measures("A", "2"),
    measures("B", "2"),
  ];

  it("also sends what a failed run did not", async () => {
    expect(await detect(history, { last: 1, from: 2 })).toBe("A measures; B measures");
    expect(await detect(history, { last: 2, from: 2 })).toBe("B measures");
    // No run has succeeded yet. What is older than the workflow stays out.
    expect(await detect(history, { from: 2 })).toBe("A measures; B measures");
    expect(await detect(history.slice(0, 2), { from: 0 })).toBe("");
    // A failed run can have sent the change that this push undoes.
    expect(await detect([...history, measures("B", "1")], { last: 2, from: 3 })).toBe("B measures");
  });

  it("sends nothing from an older commit than the one that is deployed", async () => {
    expect(await detect(history, { last: 3, from: 1, at: 2 })).toBe("");
    expect(await detect(history, { last: 3, from: 1, at: 2, apps: "all" })).toBe("");
  });

  it("sends the chosen apps in full in a manual run", async () => {
    const manifest = JSON.stringify({ apps: [{ appId: "a", appName: "A", srcPath: "apps/A/src", scriptPath: "qlik cloud/A.app.qvs" }] });
    const all = [...history, { ".hypersmith/manifest.json": manifest, "qlik cloud/A.app.qvs": "x", "qlik cloud/B.app.qvs": "x" }];
    expect(await detect(all, { last: 4 })).toBe("");
    expect(await detect(all, { last: 4, apps: "A" })).toBe("A measures o.json; qlik cloud/A.app.qvs");
    expect(await detect(all, { last: 4, apps: " B , A" })).toContain("B measures");
    expect(await detect(all, { last: 4, apps: "all" })).toContain("B measures");
    expect(await detect(all, { last: 4, apps: "A, C" })).toMatch(/^failed .*No such folder under apps\/: C\nChoose from: A, B/s);
  });

  it("builds an app without app properties, and shows why another does not open", async () => {
    const app = {
      "qlik-deploy-apps.json": JSON.stringify([{ appId: "app-1", appName: "Sales", measures: true }]),
      "apps/Sales/src/measures.json": "[1]",
    };
    const qlik = (list: string) =>
      `#!/bin/sh\ncase "$*" in\n"app object properties"*) echo "no object with id appprops" >&2; exit 1 ;;\n"app object ls"*) ${list} ;;\n"app build"*) echo "built $*" ;;\n*) echo "{}" ;;\nesac\n`;
    const opened = await runStep("Safe Build changed apps", { ...app, qlik: qlik(`echo '[{"qId":"s1","qType":"sheet"}]'`) });
    expect(opened).toMatch(/^ok .*built app build --app app-1 --no-reload --measures measures\.json/s);
    expect(await runStep("Safe Build changed apps", { ...app, qlik: qlik("echo '[]'") })).toMatch(/^ok .*built/s);
    const closed = await runStep("Safe Build changed apps", { ...app, qlik: qlik("echo 'engine is busy' >&2; exit 1") });
    expect(closed).toMatch(/^failed .*Could not open app app-1\. qlik-cli says:\nno object with id appprops\nengine is busy/s);
    expect(closed).not.toContain("built");
  });

  it("skips opt-in verify-data when hypersmith.verify.json or secrets are missing, and enables when both exist", async () => {
    const runVerifyCheck = async (files: Record<string, string>, extraEnv: Record<string, string>) => {
      const root = await mkdtemp(join(tmpdir(), "hypersmith-vcheck-"));
      temps.push(root);
      for (const [path, text] of Object.entries(files)) {
        await mkdir(join(root, path, ".."), { recursive: true });
        await writeFile(join(root, path), text);
      }
      const out = join(root, "out");
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GITHUB_OUTPUT: out,
        ...extraEnv,
      };
      const stdout = execFileSync("bash", ["-c", stepScript("Check verification configuration", root)], {
        cwd: root,
        env,
        encoding: "utf8",
      });
      const output = await readFile(out, "utf8");
      return { stdout, output };
    };

    const noConfig = await runVerifyCheck({}, {
      QLIK_TENANT_URL: "https://t.example",
      QLIK_OAUTH_CLIENT_ID: "id",
      QLIK_OAUTH_CLIENT_SECRET: "sec",
    });
    expect(noConfig.output.trim()).toBe("run=false");
    expect(noConfig.stdout).toContain("hypersmith.verify.json not found");

    const noSecrets = await runVerifyCheck({ "hypersmith.verify.json": "{}" }, {});
    expect(noSecrets.output.trim()).toBe("run=false");
    expect(noSecrets.stdout).toContain("required Qlik secrets are not configured");

    const ready = await runVerifyCheck(
      { "hypersmith.verify.json": "{}" },
      {
        QLIK_TENANT_URL: "https://t.example",
        QLIK_OAUTH_CLIENT_ID: "id",
        QLIK_OAUTH_CLIENT_SECRET: "sec",
      },
    );
    expect(ready.output.trim()).toBe("run=true");

    const docsRoot = await mkdtemp(join(tmpdir(), "hypersmith-vskip-"));
    temps.push(docsRoot);
    await writeFile(join(docsRoot, "hypersmith.verify.json"), "{}");
    await writeFile(join(docsRoot, "README.md"), "before\n");
    execFileSync("git", ["init"], { cwd: docsRoot });
    execFileSync("git", ["add", "."], { cwd: docsRoot });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "base"], {
      cwd: docsRoot,
    });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: docsRoot, encoding: "utf8" }).trim();
    await writeFile(join(docsRoot, "README.md"), "after\n");
    execFileSync("git", ["add", "README.md"], { cwd: docsRoot });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "docs"], {
      cwd: docsRoot,
    });
    const skipOut = join(docsRoot, "out");
    const skipStdout = execFileSync("bash", ["-c", stepScript("Check verification configuration", docsRoot)], {
      cwd: docsRoot,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GITHUB_OUTPUT: skipOut,
        QLIK_TENANT_URL: "https://t.example",
        QLIK_OAUTH_CLIENT_ID: "id",
        QLIK_OAUTH_CLIENT_SECRET: "sec",
        VERIFY_CHANGES_BASE_SHA: base,
      },
      encoding: "utf8",
    });
    expect(skipStdout).toContain("only changes documentation");
    expect((await readFile(skipOut, "utf8")).trim()).toBe("run=false");

    const renameRoot = await mkdtemp(join(tmpdir(), "hypersmith-vrename-"));
    temps.push(renameRoot);
    await mkdir(join(renameRoot, "qlik cloud"), { recursive: true });
    await mkdir(join(renameRoot, "docs"), { recursive: true });
    await writeFile(join(renameRoot, "hypersmith.verify.json"), "{}");
    await writeFile(join(renameRoot, "qlik cloud", "Sales.app.qvs"), "LOAD 1 AS n;\n");
    execFileSync("git", ["init"], { cwd: renameRoot });
    execFileSync("git", ["add", "."], { cwd: renameRoot });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "base"], {
      cwd: renameRoot,
    });
    const renameBase = execFileSync("git", ["rev-parse", "HEAD"], { cwd: renameRoot, encoding: "utf8" }).trim();
    execFileSync("git", ["mv", "qlik cloud/Sales.app.qvs", "docs/Sales.app.qvs"], { cwd: renameRoot });
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-m", "rename"], {
      cwd: renameRoot,
    });
    const renameOut = join(renameRoot, "out");
    const renameStdout = execFileSync("bash", ["-c", stepScript("Check verification configuration", renameRoot)], {
      cwd: renameRoot,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GITHUB_OUTPUT: renameOut,
        QLIK_TENANT_URL: "https://t.example",
        QLIK_OAUTH_CLIENT_ID: "id",
        QLIK_OAUTH_CLIENT_SECRET: "sec",
        VERIFY_CHANGES_BASE_SHA: renameBase,
      },
      encoding: "utf8",
    });
    expect(renameStdout).toContain("Running sandbox data verification because these files changed");
    expect(renameStdout).toContain("qlik cloud/Sales.app.qvs");
    expect((await readFile(renameOut, "utf8")).trim()).toBe("run=true");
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
