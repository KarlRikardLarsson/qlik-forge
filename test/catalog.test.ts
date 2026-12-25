import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listContexts } from "../src/core/catalog";
import { FakeCli } from "./helpers/fakeCli";

const fixtures = join(__dirname, "fixtures", "cli");

describe("catalog", () => {
  it("falls back to plain context ls when JSON output is empty", async () => {
    const table = readFileSync(join(fixtures, "contexts-table.txt"), "utf8");
    const cli = new FakeCli((args) => {
      if (args.includes("--json")) {
        return { stdout: "not-json" };
      }
      return { stdout: table };
    });

    const contexts = await listContexts(cli);
    expect(contexts[0]).toMatchObject({ name: "development", current: true });
    expect(cli.invocations()).toContain("context ls --json");
    expect(cli.invocations()).toContain("context ls");
  });
});
