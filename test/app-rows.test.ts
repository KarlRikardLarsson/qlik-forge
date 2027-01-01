import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { contributes } from "../package.json";
import { resolveDownloadPaths } from "../src/core/layout/manifest";
import type { AppProblems } from "../src/extension/checks";
import { AppItem } from "../src/extension/views/spacesAppsProvider";

vi.mock("vscode", () => ({
  TreeItem: class {},
  TreeItemCollapsibleState: { None: 0 },
  ThemeIcon: class {},
  Uri: { file: (fsPath: string) => ({ fsPath }) },
}));

function row(type: string, downloaded: boolean, errors = 0, warnings = 0): AppItem {
  const problems =
    errors + warnings > 0 ? ({ errors, warnings, first: {} } as unknown as AppProblems) : undefined;
  return new AppItem({ id: "1", name: "Sales" }, { id: "s", name: "Space", type }, downloaded, problems);
}

/** The commands that package.json shows for a row, on the row itself or in the right-click menu. */
function commands(item: AppItem, inline: boolean): string[] {
  return contributes.menus["view/item/context"]
    .filter(({ when, group }) => {
      const [, operator, value] = /^view == hypersmith\.spacesApps && viewItem (==|=~) (\S+)/.exec(when) ?? [];
      const matches =
        operator === "=="
          ? item.contextValue === value
          : operator === "=~" && new RegExp(value!.slice(1, -1)).test(item.contextValue!);
      return matches && group.startsWith("inline") === inline;
    })
    .map(({ command }) => command.replace("hypersmith.", ""));
}

it("shows only the daily actions on an app row", () => {
  expect(commands(row("shared", false), true)).toEqual(["cleanUnbuild"]);
  expect(commands(row("shared", true), true)).toEqual(["showInExplorer", "safeBuild", "sendForReview"]);
  expect(commands(row("shared", true), false)).toEqual(
    expect.arrayContaining(["openInspector", "compareWithCloud", "cleanUnbuild", "pushScript", "reloadApp"]),
  );
});

it("keeps published apps off the row and out of the build actions", () => {
  expect(commands(row("managed", false), true)).toEqual([]);
  expect(commands(row("managed", true), true)).toEqual([]);
  expect(commands(row("managed", false), false)).toEqual([
    "downloadPublishedApp", "reloadPublishedApp", "publishSheet",
  ]);
  const downloaded = commands(row("managed", true, 1), false);
  expect(downloaded).toEqual(expect.arrayContaining(["showProblems", "downloadPublishedApp", "compareWithCloud"]));
  expect(downloaded).not.toEqual(expect.arrayContaining(["safeBuild"]));
  expect(downloaded).not.toEqual(expect.arrayContaining(["reloadApp"]));
});

it("tells apart two apps that share a name", () => {
  const unique = new AppItem({ id: "app-stock", name: "Stock" }, { id: "s", name: "Space", type: "shared" }, false);
  const duplicate = new AppItem(
    { id: "app-sales-2", name: "Sales" },
    { id: "s", name: "Space", type: "shared" },
    false,
    undefined,
    true,
  );
  expect(unique.description).toBe("Download");
  expect(duplicate.description).toBe("-sales-2 · Download");
});

it("shows the number of problems on the row", () => {
  expect(row("shared", true).description).toBe("Published");
  expect(row("shared", true, 2, 3).description).toBe("Published · 2 errors");
  expect(row("shared", true, 0, 1).description).toBe("Published · 1 warning");
  expect(commands(row("shared", true, 0, 1), true)).toEqual(["showProblems", "showInExplorer", "safeBuild", "sendForReview"]);
});

it("does not download a published copy into a folder recorded only in resource-map.json", async () => {
  const root = await mkdtemp(join(tmpdir(), "hypersmith-rows-"));
  try {
    const binding = { localPath: "qlik cloud/Sales.app.qvs", resourceType: "app", appId: "dev-app-id", appName: "Sales" };
    await writeFile(join(root, "resource-map.json"), JSON.stringify({ version: 1, bindings: [binding] }));
    const { srcDir } = await resolveDownloadPaths(root, { appId: "published-id", appName: "Sales" });
    expect(srcDir).toBe(join(root, "apps", "Sales (publishe)", "src"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
