import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listSpacesWithApps } from "../src/core/catalog";
import { listLocalAppFiles, listLocalFiles } from "../src/core/layout/localFiles";
import { upsertDownloadedApp } from "../src/core/layout/manifest";
import { sortByName } from "../src/core/sort";
import type { CliExecutor } from "../src/core/types";

describe("sidebar order", () => {
  it("sorts Nordic letters after z, ignores case, and sorts numbers by value", () => {
    const names = ["Öl", "zebra", "Ärende", "10. Arkiv", "Ångra", "apple", "2. Load", "Banan"];
    expect(sortByName(names.map((name) => ({ name }))).map((item) => item.name)).toEqual([
      "2. Load", "10. Arkiv", "apple", "Banan", "zebra", "Ångra", "Ärende", "Öl",
    ]);
  });

  it("groups spaces by type, then sorts spaces and apps by name", async () => {
    const app = (id: string, name: string) => ({ resourceId: id, name, resourceType: "app" });
    const cli: CliExecutor = {
      run: async (args) => {
        const spaces = [
          { id: "s-1", name: "Other", type: "restricted" },
          { id: "s-2", name: "Analys", type: "managed" },
          { id: "s-3", name: "Budget", type: "data" },
          { id: "s-4", name: "Övrigt", type: "shared" },
          { id: "s-5", name: "Zon", type: "shared" },
        ];
        const data = args[0] === "space" ? spaces : [app("2", "Åtgärder"), app("1", "Budget")];
        return { stdout: JSON.stringify(data), stderr: "", exitCode: 0, command: "qlik", args };
      },
    };
    const groups = await listSpacesWithApps(cli);
    expect(groups.map((group) => group.name)).toEqual([
      "Personal", "Zon", "Övrigt", "Budget", "Analys", "Other",
    ]);
    expect(groups[1]?.apps.map((item) => item.name)).toEqual(["Budget", "Åtgärder"]);
  });
});

describe("local files", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "qlik-forge-local-"));
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  async function write(path: string): Promise<void> {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), "");
  }

  it("is empty in a new workspace", async () => {
    expect(await listLocalFiles(root)).toEqual({ apps: [], automations: [], dataProducts: [] });
  });

  it("lists downloaded apps, automations, and data products by name", async () => {
    await write("apps/Åtgärder/src/config.yml");
    await write("apps/Åtgärder/src/objects/sheet.json");
    await write("apps/Åtgärder/other-private/sheet.json");
    await mkdir(join(root, "apps/Åtgärder/cli-private"));
    await write("apps/Budget/src/config.yml");
    await write("qlik cloud/Åtgärder.app.qvs");
    await write("automations/Nightly.json");
    await write("data-products/Orders/product.json");
    for (const appName of ["Åtgärder", "Deleted"]) {
      await upsertDownloadedApp(root, {
        appId: `id-${appName}`,
        appName,
        srcPath: `apps/${appName}/src`,
        scriptPath: `qlik cloud/${appName}.app.qvs`,
      });
    }

    const files = await listLocalFiles(root);
    expect(files.apps.map(({ id, name }) => [id, name])).toEqual([
      ["", "Budget"],
      ["id-Åtgärder", "Åtgärder"],
    ]);
    expect(files.automations.map((entry) => entry.name)).toEqual(["Nightly.json"]);
    expect(files.dataProducts).toMatchObject([{ name: "Orders", isDirectory: true }]);

    const app = files.apps[1];
    expect(app && (await listLocalAppFiles(app)).map((entry) => entry.label ?? entry.name)).toEqual([
      "Åtgärder.app.qvs", "objects", "config.yml", "Other users' private sheets",
    ]);
  });
});
