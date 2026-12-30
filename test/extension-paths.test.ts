import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findUnbuiltDirectoryForApp } from "../src/extension/paths";
import { upsertDownloadedApp } from "../src/core/layout/manifest";

let root: string;

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => undefined, inspect: () => undefined }),
    get workspaceFolders() {
      return [{ uri: { fsPath: root } }];
    },
  },
}));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hypersmith-paths-"));
  const src = join(root, "apps", "Sales", "src");
  await mkdir(src, { recursive: true });
  await writeFile(join(src, "config.yml"), "");
  await upsertDownloadedApp(root, {
    appId: "dev-1",
    appName: "Sales",
    srcPath: "apps/Sales/src",
    scriptPath: "qlik cloud/Sales.app.qvs",
  });
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe("local source lookup", () => {
  it("finds the folder recorded for the app id", async () => {
    expect(await findUnbuiltDirectoryForApp("dev-1", "Sales")).toBe(
      join(root, "apps", "Sales", "src"),
    );
  });

  it("never returns another app's folder", async () => {
    expect(await findUnbuiltDirectoryForApp("prod-1", "Sales")).toBeUndefined();
    expect(await findUnbuiltDirectoryForApp("other-1", "Finance")).toBeUndefined();
  });
});
