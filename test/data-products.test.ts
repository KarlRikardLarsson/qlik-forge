import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  dataProductGetArgs,
  dataProductItemListArgs,
  licenseOverviewArgs,
} from "../src/core/cli/commands";
import {
  isDataProductsUnavailableResult,
  isDataProductsUnavailableText,
  isMissingCliCommand,
} from "../src/core/dataProducts/availability";
import { detectDataProductsCapability } from "../src/core/dataProducts/capability";
import { listDataProducts } from "../src/core/dataProducts/catalog";
import { downloadDataProduct } from "../src/core/dataProducts/download";
import { parseDataProduct, parseDataProducts } from "../src/core/parsers/dataProducts";
import {
  SemanticLayerExistsError,
  scaffoldSemanticLayer,
} from "../src/core/semantic/scaffold";
import { FakeCli } from "./helpers/fakeCli";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "qlik-forge-dp-"));
  temps.push(dir);
  return dir;
}

const PRODUCT = {
  id: "dp-1",
  name: "Sales Domain",
  description: "Trusted sales datasets",
  spaceId: "space-1",
  datasetIds: ["ds-1", "ds-2"],
  apiConsumableDatasetIds: ["ds-1"],
  glossaryIds: ["g-1"],
  activated: true,
  readMe: "Sales product readme",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
};

describe("data product capability detection", () => {
  it("returns true when the Data Products API is available", async () => {
    const cli = new FakeCli((args) => {
      const command = args.join(" ");
      if (command === licenseOverviewArgs().join(" ")) {
        return { exitCode: 1, stderr: "403 Forbidden" };
      }
      if (command === dataProductItemListArgs().join(" ")) {
        return { stdout: JSON.stringify({ data: [PRODUCT] }) };
      }
      if (args[0] === "data-governance" && args[2] === "ls") {
        return { exitCode: 1, stderr: "unknown command" };
      }
      return { exitCode: 1, stderr: "not found" };
    });

    await expect(detectDataProductsCapability(cli)).resolves.toBe(true);
  });

  it("returns false when the tenant license and Data Products API are unavailable", async () => {
    const cli = new FakeCli((args) => {
      const command = args.join(" ");
      if (command === licenseOverviewArgs().join(" ")) {
        return {
          stdout: JSON.stringify({
            status: "Ok",
            product: "Qlik Cloud Analytics Standard",
          }),
        };
      }
      return { exitCode: 1, stderr: "403 Forbidden: data products are not licensed" };
    });

    await expect(detectDataProductsCapability(cli)).resolves.toBe(false);
  });

  it("returns false when license overview is inaccessible and every Data Products probe fails", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "license") {
        return { exitCode: 1, stderr: "403 Forbidden" };
      }
      if (args.includes("ls") && args[0] === "data-governance") {
        return { exitCode: 1, stderr: "unknown command" };
      }
      return { exitCode: 1, stderr: "404 not found" };
    });

    await expect(detectDataProductsCapability(cli)).resolves.toBe(false);
  });

  it("treats 403, 404, unlicensed, and missing CLI commands as unavailable", () => {
    expect(isDataProductsUnavailableText("403 Forbidden")).toBe(true);
    expect(isDataProductsUnavailableText("404 not found")).toBe(true);
    expect(isDataProductsUnavailableText("feature is unlicensed")).toBe(true);
    expect(isMissingCliCommand("unknown command data-product")).toBe(true);
    expect(isDataProductsUnavailableResult("", "unknown subcommand", 1)).toBe(true);
    expect(isDataProductsUnavailableResult('{"data":[]}', "", 0)).toBe(false);
  });

  it("lists products from item ls after a missing list subcommand", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "data-governance" && args[2] === "ls") {
        return { exitCode: 1, stderr: "unknown command" };
      }
      if (args.join(" ") === dataProductItemListArgs().join(" ")) {
        return {
          stdout: JSON.stringify({
            data: [{ resourceId: "dp-1", name: "Sales Domain", resourceType: "dataproduct" }],
          }),
        };
      }
      return { exitCode: 1, stderr: "not found" };
    });

    await expect(listDataProducts(cli)).resolves.toEqual({
      available: true,
      products: [
        expect.objectContaining({
          id: "dp-1",
          name: "Sales Domain",
        }),
      ],
    });
  });
});

describe("data product parsing and download layout", () => {
  it("parses list and get payloads", () => {
    expect(parseDataProducts(JSON.stringify({ data: [PRODUCT] }))).toEqual([
      expect.objectContaining({
        id: "dp-1",
        name: "Sales Domain",
        datasetIds: ["ds-1", "ds-2"],
        apiConsumableDatasetIds: ["ds-1"],
        glossaryIds: ["g-1"],
      }),
    ]);
    expect(parseDataProduct(JSON.stringify(PRODUCT))?.spaceId).toBe("space-1");
  });

  it("writes product.json, README.md, and documentation.md without timestamps", async () => {
    const root = await tempRoot();
    const cli = new FakeCli((args) => {
      if (args.join(" ") === dataProductGetArgs("dp-1").join(" ")) {
        return { stdout: JSON.stringify(PRODUCT) };
      }
      if (args[0] === "data-governance" && args[2] === "export-documentation") {
        return { stdout: "# Sales Domain\n" };
      }
      return { exitCode: 1, stderr: "not found" };
    });

    const result = await downloadDataProduct(cli, root, { id: "dp-1", name: "Sales Domain" });
    const productJson = JSON.parse(await readFile(join(result.directory, "product.json"), "utf8")) as Record<
      string,
      unknown
    >;

    expect(result.directory.endsWith(join("data-products", "Sales Domain"))).toBe(true);
    expect(productJson).toEqual({
      id: "dp-1",
      name: "Sales Domain",
      description: "Trusted sales datasets",
      spaceId: "space-1",
      datasetIds: ["ds-1", "ds-2"],
      apiConsumableDatasetIds: ["ds-1"],
      glossaryIds: ["g-1"],
      activated: true,
    });
    expect(productJson).not.toHaveProperty("createdAt");
    expect(await readFile(join(result.directory, "README.md"), "utf8")).toContain("Sales product readme");
    expect(await readFile(join(result.directory, "documentation.md"), "utf8")).toContain("# Sales Domain");
  });
});

describe("semantic layer scaffolding", () => {
  it("writes the semantic model, empty measures/dimensions, and starter script", async () => {
    const root = await tempRoot();
    const result = await scaffoldSemanticLayer(root, {
      id: "dp-1",
      name: "Sales Domain",
      spaceId: "space-1",
      datasetIds: ["ds-1"],
      apiConsumableDatasetIds: ["ds-1"],
      glossaryIds: ["g-1"],
    });

    const model = await readFile(result.modelPath, "utf8");
    const script = await readFile(result.scriptPath, "utf8");
    expect(model).toContain("dataProductId: dp-1");
    expect(model).toContain("dataProductName: Sales Domain");
    expect(model).toContain("- ds-1");
    expect(await readFile(join(result.directory, "src", "measures.json"), "utf8")).toBe("[]\n");
    expect(await readFile(join(result.directory, "src", "dimensions.json"), "utf8")).toBe("[]\n");
    expect(script).toContain("// Data Product ID: dp-1");
    expect(script).toContain("// Dataset ID: ds-1");
    expect(result.scriptPath.endsWith(join("qlik cloud", "Sales Domain Semantic Layer.app.qvs"))).toBe(true);
  });

  it("refuses to overwrite existing semantic layer files unless asked", async () => {
    const root = await tempRoot();
    const product = {
      id: "dp-1",
      name: "Sales Domain",
      datasetIds: [],
      apiConsumableDatasetIds: [],
      glossaryIds: [],
    };
    await scaffoldSemanticLayer(root, product);
    await expect(scaffoldSemanticLayer(root, product)).rejects.toBeInstanceOf(SemanticLayerExistsError);
    await expect(scaffoldSemanticLayer(root, product, { overwrite: true })).resolves.toMatchObject({
      product,
    });
  });
});
