import { describe, expect, it } from "vitest";
import { listSpacesWithApps } from "../src/core/catalog";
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
