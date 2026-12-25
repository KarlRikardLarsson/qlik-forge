import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli/run";
import {
  buildAndRecord,
  compareWithCloud,
  filesToPush,
  overwrittenBy,
  type CompareRequest,
} from "../src/core/compare/cloud";
import { cleanUnbuild } from "../src/core/unbuild/pipeline";
import { FakeCli } from "./helpers/fakeCli";

let root: string;
let cloud: string;
let request: CompareRequest;
let cli: FakeCli;

const measure = (id: string, def: string): object => ({
  qInfo: { qId: id, qType: "measure" },
  qMeasure: { qDef: def },
  qMetaDef: { title: id },
});
const sheet = (id: string, text: string): string =>
  JSON.stringify({ qProperty: { qInfo: { qId: id, qType: "sheet" }, qMetaDef: { title: id }, text } });

async function put(dir: string, file: string, content: string | object[]): Promise<void> {
  await mkdir(join(dir, file, ".."), { recursive: true });
  await writeFile(join(dir, file), typeof content === "string" ? content : JSON.stringify(content));
}

/** Runs a comparison and returns key to who changed it. */
async function changes(): Promise<Record<string, string>> {
  const comparison = await compareWithCloud(cli, request);
  await comparison.dispose();
  return Object.fromEntries(
    comparison.changes.map((change) => [
      change.key,
      [change.localChanged && "local", change.cloudChanged && "cloud"].filter(Boolean).join("+"),
    ]),
  );
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "qlik-forge-compare-"));
  cloud = await mkdtemp(join(tmpdir(), "qlik-forge-fakecloud-"));
  request = {
    appId: "app-1",
    workspaceRoot: root,
    srcDir: join(root, "apps", "Sales", "src"),
    scriptPath: join(root, "qlik cloud", "Sales.app.qvs"),
  };
  await put(cloud, "measures.json", [measure("m1", "Sum(A)"), measure("m2", "Sum(B)")]);
  await put(cloud, "objects/s1.json", sheet("s1", "one"));
  await put(cloud, "objects/s2.json", sheet("s2", "two"));
  await put(cloud, "script.qvs", "LOAD 1;\n");
  cli = new FakeCli(async (args) => {
    if (args[1] === "unbuild") {
      await cp(cloud, args[args.indexOf("--dir") + 1] ?? "", { recursive: true });
    }
    if (args[1] === "build" && args.includes("--objects")) {
      const path = args[args.indexOf("--objects") + 1] ?? "";
      await cp(join(request.srcDir, path), join(cloud, path));
    }
    if (args[1] === "script" && args[2] === "get") {
      return { stdout: await readFile(join(cloud, "script.qvs"), "utf8") };
    }
    if (args[1] === "script" && args[2] === "set") {
      await cp(args[3] ?? "", join(cloud, "script.qvs"));
    }
    return { stdout: "[]" };
  });
  await cleanUnbuild(cli, {
    appId: "app-1",
    appName: "Sales",
    workspaceRoot: root,
    directory: request.srcDir,
    scriptPath: request.scriptPath,
    requireCleanGit: false,
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(cloud, { recursive: true, force: true });
});

describe("compare with cloud", () => {
  it("reports nothing right after a download, and ignores formatting, key order, and timestamps", async () => {
    expect(await changes()).toEqual({});
    await put(
      cloud,
      "objects/renamed.json",
      JSON.stringify({
        qProperty: { text: "one", qMetaDef: { modifiedDate: "x", title: "s1" }, qInfo: { qType: "sheet", qId: "s1" } },
      }),
    );
    await rm(join(cloud, "objects", "s1.json"));
    expect(await changes()).toEqual({});
  });

  it("tells local edits, cloud edits, additions, and deletions apart", async () => {
    await put(request.srcDir, "measures.json", [measure("m1", "Sum(X)"), measure("m2", "Sum(B)")]);
    await put(request.srcDir, "objects/new.json", sheet("new", "n"));
    await rm(join(request.srcDir, "objects", "s2.json"));
    await writeFile(request.scriptPath, "LOAD 2;\n");
    await put(cloud, "measures.json", [measure("m1", "Sum(Y)"), measure("m2", "Sum(Z)")]);
    await put(cloud, "objects/added.json", sheet("added", "a"));
    await rm(join(cloud, "objects", "s1.json"));

    expect(await changes()).toEqual({
      "measure:m1": "local+cloud",
      "measure:m2": "cloud",
      "object:new": "local",
      "object:s2": "local",
      "object:added": "cloud",
      "object:s1": "cloud",
      script: "local",
    });
  });

  it("pushes only locally changed files and names every cloud edit in them", async () => {
    await put(request.srcDir, "measures.json", [measure("m1", "Sum(X)"), measure("m2", "Sum(B)")]);
    await put(cloud, "measures.json", [measure("m1", "Sum(A)"), measure("m2", "Sum(Z)")]);
    await put(cloud, "objects/s1.json", sheet("s1", "edited in the cloud"));
    const comparison = await compareWithCloud(cli, request);
    await comparison.dispose();
    const files = filesToPush(comparison.changes);
    expect(files).toEqual(["measures.json"]);
    expect(overwrittenBy(comparison.changes, files).map((item) => item.key)).toEqual(["measure:m2"]);
    await expect(readdir(comparison.cloudSrcDir)).rejects.toThrow();
  });

  it("does not report our own build as a cloud change", async () => {
    await put(request.srcDir, "objects/s1.json", sheet("s1", "mine"));
    await buildAndRecord(cli, { ...request, files: ["objects/s1.json"] });
    expect(await changes()).toEqual({});
    await put(request.srcDir, "objects/s1.json", sheet("s1", "mine again"));
    expect(await changes()).toEqual({ "object:s1": "local" });
  });

  it("accepts the committed version as known when CI deployed it", async () => {
    const git = (...args: string[]): void => {
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root });
    };
    await put(request.srcDir, "objects/s1.json", sheet("s1", "merged"));
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "merged");
    expect(execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })).not.toContain("baseline");
    await put(cloud, "objects/s1.json", sheet("s1", "merged"));
    await put(request.srcDir, "objects/s1.json", sheet("s1", "next edit"));
    expect(await changes()).toEqual({ "object:s1": "local" });
  });

  it("still offers local files when there is no baseline", async () => {
    await rm(join(root, ".qlik-forge", "baseline"), { recursive: true });
    await put(request.srcDir, "objects/s1.json", sheet("s1", "mine"));
    expect(await changes()).toEqual({ "object:s1": "local+cloud" });
  });
});

describe("qlik-forge push-script", () => {
  const push = (...extra: string[]): ReturnType<typeof runCli> =>
    runCli(["push-script", "app-1", "--cwd", root, "--json", ...extra], { cli });
  const setCalls = (): number =>
    cli.invocations().filter((line) => line.startsWith("app script set")).length;

  it("pushes a changed script once and never reloads", async () => {
    expect(JSON.parse((await push()).stdout)).toMatchObject({ data: { pushed: false } });
    await writeFile(request.scriptPath, "LOAD 2;\n");
    expect(JSON.parse((await push("--approved")).stdout)).toMatchObject({ data: { pushed: true } });
    expect(await readFile(join(cloud, "script.qvs"), "utf8")).toBe("LOAD 2;\n");
    await writeFile(request.scriptPath, "LOAD 3;\n");
    expect((await push("--approved")).exitCode).toBe(0);
    expect(setCalls()).toBe(2);
    expect(cli.invocations().some((line) => line.startsWith("reload"))).toBe(false);
  });

  it("exits 10 when the cloud script changed, unless forced", async () => {
    await writeFile(request.scriptPath, "LOAD 2;\n");
    await put(cloud, "script.qvs", "LOAD theirs;\n");
    expect((await push("--approved")).exitCode).toBe(10);
    expect((await push("--force")).exitCode).toBe(12);
    expect(setCalls()).toBe(0);
    expect((await push("--force", "--approved")).exitCode).toBe(0);
    expect(setCalls()).toBe(1);
  });

  it("shows the change and waits for a person to approve it", async () => {
    await writeFile(request.scriptPath, "LOAD 2;\n");
    const result = await push();
    expect(result.exitCode).toBe(12);
    const { data, error } = JSON.parse(result.stdout);
    expect(error).toMatchObject({ code: "APPROVAL_REQUIRED", exitCode: 12 });
    expect(data).toMatchObject({ pushed: false });
    expect(data.diff).toMatch(/^@@/);
    expect(data.diff).toContain("+LOAD 2;");
    expect(setCalls()).toBe(0);
  });

  it("refuses to push an empty script", async () => {
    await writeFile(request.scriptPath, " \n");
    expect(JSON.parse((await push("--force")).stdout).error.code).toBe("EMPTY_SCRIPT");
    expect(setCalls()).toBe(0);
  });
});

describe("qlik-forge compare and build", () => {
  const build = (...extra: string[]): ReturnType<typeof runCli> =>
    runCli(
      ["build", "app-1", "--files", "apps/Sales/src/objects/s1.json", "--cwd", root, "--json", ...extra],
      { cli },
    );

  it("lists changes as JSON", async () => {
    await put(request.srcDir, "objects/s1.json", sheet("s1", "mine"));
    const result = await runCli(["compare", "app-1", "--cwd", root, "--json"], { cli });
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      data: { changes: [{ key: "object:s1", localChanged: true, cloudChanged: false }] },
    });
  });

  it("exits 10 instead of overwriting a cloud edit, unless forced", async () => {
    await put(request.srcDir, "objects/s1.json", sheet("s1", "mine"));
    await put(cloud, "objects/s1.json", sheet("s1", "theirs"));
    const blocked = await build();
    expect(blocked.exitCode).toBe(10);
    expect(JSON.parse(blocked.stdout).error.code).toBe("CLOUD_CHANGED");
    expect(await readFile(join(cloud, "objects", "s1.json"), "utf8")).toContain("theirs");

    expect((await build("--force")).exitCode).toBe(0);
    expect(await readFile(join(cloud, "objects", "s1.json"), "utf8")).toContain("mine");
  });
});
