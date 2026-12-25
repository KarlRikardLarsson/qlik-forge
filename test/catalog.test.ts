import { describe, expect, it } from "vitest";
import { listContexts } from "../src/core/catalog";
import { contextTable, FakeCli } from "./helpers/fakeCli";

describe("catalog", () => {
  it("lists contexts with one call", async () => {
    const cli = new FakeCli(() => ({
      stdout: contextTable([{ name: "development", current: true, server: "https://demo.example.com" }]),
    }));
    expect(await listContexts(cli)).toMatchObject([{ name: "development", current: true }]);
    expect(cli.invocations()).toEqual(["context ls"]);
  });
});
