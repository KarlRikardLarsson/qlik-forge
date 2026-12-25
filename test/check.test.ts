import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli/run";
import type { Finding } from "../src/core/check/app";
import { findScriptSecrets } from "../src/core/check/secrets";
import { toGitHubAnnotation } from "../src/core/check/workspace";

let root: string;

const measure = (id: string, title: string, qDef: string, description = "d"): object => ({
  qInfo: { qId: id },
  qMeasure: { qDef },
  qMetaDef: { title, description },
});
const dimension = (id: string, title: string, field: string): object => ({
  qInfo: { qId: id },
  qDim: { qFieldDefs: [field] },
  qMetaDef: { title, description: "d" },
});
const sheet = (id: string, properties: object): object => ({
  qProperty: { qInfo: { qId: id, qType: "sheet" } },
  qChildren: [{ qProperty: { qInfo: { qId: `${id}-child` }, ...properties } }],
});

async function put(file: string, content: unknown): Promise<void> {
  await mkdir(join(root, file, ".."), { recursive: true });
  await writeFile(
    join(root, file),
    typeof content === "string" ? content : JSON.stringify(content, null, 2),
  );
}

async function check(...args: string[]): Promise<{ exitCode: number; findings: Finding[]; stdout: string }> {
  const { exitCode, stdout } = await runCli(["check", "--cwd", root, "--json", ...args]);
  const { data } = JSON.parse(stdout) as { data?: { findings: Finding[] } };
  return { exitCode, stdout, findings: data?.findings ?? [] };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "qlik-forge-check-test-"));
  await put(".qlik-forge/manifest.json", {
    apps: [
      { appId: "app-1", appName: "Sälj", srcPath: "apps/Sälj/src", scriptPath: "qlik cloud/Sälj.app.qvs" },
    ],
  });
  await put("apps/Sälj/src/measures.json", [measure("m1", "Sales", "Sum(Sales)")]);
  await put("apps/Sälj/src/dimensions.json", [dimension("d1", "Region", "Region")]);
  await put("apps/Sälj/src/objects/s1.json", sheet("s1", { qMeasures: [{ qLibraryId: "m1" }] }));
  await put("qlik cloud/Sälj.app.qvs", "LOAD 1;\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("app checks", () => {
  it("finds nothing in a clean app", async () => {
    expect(await check()).toMatchObject({ exitCode: 0, findings: [] });
  });

  it("finds duplicates and missing descriptions, with the line of the second item", async () => {
    await put("apps/Sälj/src/measures.json", [
      measure("m1", "Sales", "Sum(Sales)"),
      measure("m2", "sales ", "=Sum(Sales) ", ""),
      measure("m1", "Copy", "Count(X)"),
    ]);
    const { exitCode, findings } = await check();
    expect(exitCode).toBe(11);
    expect(findings.map((item) => [item.rule, item.severity, item.line])).toEqual([
      ["duplicate-title", "warning", 16],
      ["duplicate-definition", "warning", 16],
      ["missing-description", "info", 16],
      ["duplicate-id", "error", 28],
    ]);
  });

  it("finds references to items that are gone, but ignores unused old settings", async () => {
    await put("apps/Sälj/src/objects/s1.json", sheet("s1", {
      qExtendsId: "viz-gone",
      qDimensions: [{ qLibraryId: "d1" }, { qLibraryId: "d-gone" }, { qLibraryId: "" }],
      qLayoutExclude: { qMeasures: [{ qLibraryId: "old" }] },
    }));
    const { findings } = await check("Sälj");
    expect(findings.map((item) => item.message.match(/\((.*)\)/)?.[1])).toEqual(["d-gone", "viz-gone"]);
    await rm(join(root, "apps/Sälj/src/measures.json"));
    expect((await check()).findings.map((item) => item.rule)).toEqual(["missing-master-item"]);
  });

  it("does not take the child list of a sheet for a reference, and never fails on a reference", async () => {
    const childList = { qData: { title: "/title", qExtendsId: "/qExtendsId", qLibraryId: "/qLibraryId" } };
    for (const id of ["s1", "s2"]) {
      await put(`apps/Sälj/src/objects/${id}.json`, {
        qProperty: { qInfo: { qId: id, qType: "sheet" }, qChildListDef: childList },
        qChildren: [
          { qProperty: { qInfo: { qId: `${id}-a` }, qExtendsId: "viz" } },
          { qProperty: { qInfo: { qId: `${id}-b` }, qMeasures: [{ qLibraryId: "deleted" }] } },
        ],
      });
    }
    await put("apps/Sälj/src/objects/viz.json", { qProperty: { qInfo: { qId: "viz", qType: "masterobject" } } });
    const { exitCode, findings } = await check();
    expect(exitCode).toBe(0);
    expect(findings.map((item) => [item.severity, item.message.match(/\((.*)\)/)?.[1]])).toEqual([
      ["warning", "deleted"],
      ["warning", "deleted"],
    ]);
  });

  it("reports only new problems with --since, and leaves the repository as it was", async () => {
    const git = (...args: string[]): string =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: root,
        encoding: "utf8",
      });
    await put("qlik cloud/Sälj.app.qvs", "SET vPassword = 'old-one';\n");
    await put("apps/Sälj/src/objects/broken.json", "{");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "base");
    expect((await check()).exitCode).toBe(11);
    await put("qlik cloud/Sälj.app.qvs", "// moved down\nSET vPassword = 'old-one';\n");
    expect(await check("--since", "HEAD")).toMatchObject({ exitCode: 0, findings: [] });

    await put("apps/Sälj/src/measures.json", []);
    await put("apps/Sälj/src/objects/broken-too.json", "{");
    const { exitCode, findings } = await check("--since", "HEAD");
    expect(exitCode).toBe(11);
    expect(findings.map((item) => [item.rule, item.severity]).sort()).toEqual([
      ["invalid-json", "error"],
      ["missing-master-item", "warning"],
    ]);
    expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
    expect(JSON.parse((await check("--since", "nope")).stdout).error.code).toBe("GIT_FAILED");
  });

  it("fails for an app that is not downloaded", async () => {
    expect(JSON.parse((await check("Other")).stdout).error.code).toBe("APP_NOT_FOUND");
  });

  it("escapes GitHub annotations", () => {
    expect(
      toGitHubAnnotation({
        rule: "missing-description",
        severity: "info",
        message: "50%\nMeasure",
        file: "apps/A, B/src/measures.json",
        line: 3,
      }),
    ).toBe("::notice file=apps/A%2C B/src/measures.json,line=3,title=missing-description::50%25%0AMeasure");
  });
});

describe("secrets in load scripts", () => {
  it.each([
    "SET vPassword = 'abc123';",
    "SET vApiKey=abc123;",
    "LET vToken = 'abc123';",
    "// SET vPassword = 'abc123';",
    "CUSTOM CONNECT TO 'Provider=X;User=a;PWD=abc123;';",
    "ODBC CONNECT TO DB (XUserId is abc, XPassword is abc123);",
    'HTTPHEADER "Authorization" "Bearer abcdefghijklmnop123"',
    "FROM [https://user:abc123@example.com/file.csv]",
    '"client_secret": "abc123"',
  ])("flags %s without showing the value", async (line) => {
    const found = findScriptSecrets(`LOAD 1;\n${line}`);
    expect(found).toMatchObject([{ line: 2 }]);
    expect(found[0]?.name).not.toContain("abc123");
  });

  it.each([
    "LET vPassword = '$(vFromConnection)';",
    "SET vPassword = '';",
    "SET vPassword = '***';",
    "LET vToken = Peek('Token', 0, 'Tokens');",
    "LOAD Password, Token as [Access Token], Secret",
    "WHERE Token = UserToken;",
    "FROM [lib://Team:DataFiles/user@example.csv]",
    "SET vPassword = 'abc123'; // qlik-forge-ignore",
    "WHERE PasswordStatus = 'Active';",
    "SET vPasswordField = 'Password';",
    "WHERE Token = 'A1';",
    "If(\"Token\" = 'A1', 1, 0) as HasToken",
    "LET vUrl = 'https://example.com/?page=1&token=' & vToken & '&size=10';",
    `LET vBody = '{"token":"' & vToken & '"}';`,
    "// The password is stored in the data connection",
    "SET vGetToken = Peek('Token', 0);",
    "SET vUseToken = 1;",
  ])("accepts %s", (line) => {
    expect(findScriptSecrets(line)).toEqual([]);
  });
});
