import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectUnbuiltApp } from "../src/core/inspect/reader";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");

describe("unbuilt app inspector", () => {
  it("parses master measures, dimensions, and sheets from a realistic fixture", async () => {
    const inspection = await inspectUnbuiltApp(fixtureDir);

    expect(inspection.appTitle).toBe("Sales Overview");
    expect(inspection.measures).toHaveLength(2);
    expect(inspection.measures[0]).toMatchObject({
      id: "m-revenue",
      title: "Total Revenue",
      expression: "Sum(Sales)",
      description: "Sum of sales amount",
      tags: ["finance", "kpi"],
    });

    expect(inspection.dimensions[1]).toMatchObject({
      id: "d-product",
      title: "Product",
      fieldDefs: ["Product", "ProductGroup"],
      tags: ["product"],
    });

    expect(inspection.sheets).toHaveLength(1);
    expect(inspection.sheets[0]).toMatchObject({
      id: "sheet-overview",
      title: "Overview",
      objectCount: 1,
    });
    expect(inspection.sheets[0]?.objects[0]).toMatchObject({
      id: "kpi-revenue",
      type: "kpi",
      title: "Revenue KPI",
    });
    expect(inspection.measures[0]?.filePath.endsWith("measures.json")).toBe(true);
    expect(inspection.sheets[0]?.filePath.endsWith("overview-sheet.json")).toBe(true);
  });
});
