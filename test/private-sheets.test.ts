import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { safeBuild } from "../src/core/build/safeBuild";
import { listPrivateSheets } from "../src/core/build/sheets";
import { compareWithCloud } from "../src/core/compare/cloud";
import { cleanUnbuild, type CleanUnbuildResult } from "../src/core/unbuild/pipeline";
import { describeLeftOut } from "../src/core/unbuild/privateSheets";
import { FakeCli } from "./helpers/fakeCli";

/** As qlik-cli 4.1 writes it: nothing in the file says whether the sheet is public. */
const sheet = (id: string) =>
  JSON.stringify({ qInfo: { qId: id, qType: "sheet" }, qMetaDef: { title: `Sheet ${id}` }, cells: [] });

let root: string;
let src: string;
/** The sheets in the cloud app. "error" when qlik-cli cannot read the layout. */
let cloud: Record<string, boolean | "error">;

const cli = new FakeCli(async (args) => {
  if (args[1] === "unbuild") {
    const objects = join(args[args.indexOf("--dir") + 1]!, "objects");
    await mkdir(objects, { recursive: true });
    for (const id of Object.keys(cloud)) {
      await writeFile(join(objects, `sheet--${id}.json`), sheet(id));
    }
    return {};
  }
  if (args[2] === "layout") {
    const published = cloud[args[3]!];
    return published === "error" ? { exitCode: 1 } : { stdout: JSON.stringify({ qMeta: { published } }) };
  }
  if (args[2] === "ls") {
    // The real list does not say either.
    return { stdout: JSON.stringify(Object.keys(cloud).map((qId) => ({ qId, qType: "sheet", title: `Sheet ${qId}` }))) };
  }
  return args[1] === "ls" ? { stdout: "[]" } : { stdout: "{}" };
});

const download = (spaceId?: string): Promise<CleanUnbuildResult> =>
  cleanUnbuild(cli, { appId: "app-1", appName: "Sales", spaceId, workspaceRoot: root, directory: src, requireCleanGit: false });
const files = () => readdir(join(src, "objects"));
const layouts = () => cli.invocations().filter((call) => call.startsWith("app object layout"));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "qlik-forge-private-"));
  src = join(root, "apps", "Sales", "src");
  cloud = { open: true, mine: false };
  cli.calls.length = 0;
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("private sheets", () => {
  it("stay out of a download, and are named", async () => {
    const { leftOutSheets } = await download("space-1");
    expect(await files()).toEqual(["sheet--open.json"]);
    expect(describeLeftOut(leftOutSheets)).toBe("Left out 1 private sheet: Sheet mine.");
  });

  it("stay out when Qlik Cloud does not say whether they are public", async () => {
    cloud = { open: true, odd: "error" };
    const { leftOutSheets } = await download("space-1");
    expect(await files()).toEqual(["sheet--open.json"]);
    expect(describeLeftOut(leftOutSheets)).toMatch(/did not say is public: Sheet odd. Download the app again/);
  });

  it("stay when someone put them in the files, and are not checked again", async () => {
    await mkdir(join(src, "objects"), { recursive: true });
    await writeFile(join(src, "objects", "sheet--mine.json"), sheet("mine"));
    expect((await download("space-1")).leftOutSheets).toEqual([]);
    expect(await files()).toEqual(["sheet--mine.json", "sheet--open.json"]);
    expect(layouts()).toHaveLength(1);
    await download("space-1");
    expect(layouts()).toHaveLength(1);
  });

  it("are kept for an app in the personal space", async () => {
    await download();
    expect(await files()).toHaveLength(2);
    expect(layouts()).toEqual([]);
  });

  it("do not show up as cloud changes", async () => {
    await download("space-1");
    const request = { appId: "app-1", workspaceRoot: root, srcDir: src, scriptPath: join(root, "qlik cloud", "Sales.app.qvs") };
    const comparison = await compareWithCloud(cli, request);
    await comparison.dispose();
    expect(comparison.changes).toEqual([]);
  });

  it("removes the folders that earlier versions kept them in", async () => {
    const old = join(root, "apps", "Sales", "cli-private");
    await mkdir(old, { recursive: true });
    await writeFile(join(old, "sheet.json"), sheet("old"));
    await download("space-1");
    await expect(access(old)).rejects.toThrow();
  });

  it("are listed for publishing, without the public ones", async () => {
    expect((await listPrivateSheets(cli, "app-1")).map(({ id, title }) => [id, title])).toEqual([["mine", "Sheet mine"]]);
  });

  it("are published after a build only when they are in it", async () => {
    cloud = { open: true, mine: false, built: false };
    await mkdir(join(src, "objects"), { recursive: true });
    await writeFile(join(src, "objects", "built.json"), sheet("built"));
    await writeFile(join(src, "objects", "open.json"), sheet("open"));
    const { publishedSheetIds } = await safeBuild(cli, { appId: "app-1", directory: src, publishSheets: true });
    expect(publishedSheetIds).toEqual(["built"]);
    expect(cli.invocations().filter((call) => call.startsWith("app object publish"))).toEqual([
      "app object publish built --app app-1",
    ]);
  });
});
