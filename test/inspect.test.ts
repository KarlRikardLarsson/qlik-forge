import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseScript } from "../src/core/inspect/script";
import { renderInspectorHtml } from "../src/extension/inspector/html";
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

describe("inspecting a downloaded app", () => {
  let root: string;
  let src: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "qlik-forge-inspect-"));
    src = join(root, "apps", "Försäljning", "src");
    await write("app-properties.json", { qTitle: "Försäljning" });
    await write("measures.json", [
      { qInfo: { qId: "m1" }, qMeasure: { qDef: "Sum(Sales)" }, qMetaDef: { title: "Revenue" } },
    ]);
    await write("dimensions.json", [
      { qInfo: { qId: "d1" }, qDim: { qFieldDefs: ["Region"] }, qMetaDef: { title: "Sales region" } },
    ]);
    await write("objects/chart.json", {
      qProperty: {
        qInfo: { qId: "master-1", qType: "masterobject" },
        visualization: "barchart",
        qMetaDef: { title: "Revenue by region", description: "Shared chart" },
        qHyperCubeDef: { qDimensions: [{ qLibraryId: "d1" }], qMeasures: [{ qLibraryId: "m1" }] },
      },
    });
    await write("objects/a-second.json", sheet("s2", "Second", 2, []));
    await write(
      "objects/b-first.json",
      sheet("s1", "First", 1, [
        { qProperty: { qInfo: { qId: "o1", qType: "barchart" }, qExtendsId: "master-1" } },
        {
          qProperty: { qInfo: { qId: "o2", qType: "container" }, title: "Tabs" },
          qChildren: [
            {
              qProperty: {
                qInfo: { qId: "o3", qType: "table" },
                title: { qStringExpression: { qExpr: "='Rows ' & Count(Id)" } },
                qHyperCubeDef: {
                  qDimensions: [{ qDef: { qFieldDefs: ["Customer"], qFieldLabels: [""] } }],
                  qMeasures: [{ qDef: { qDef: "Count(Id)", qLabel: "Rows" } }],
                },
              },
            },
          ],
        },
        { qProperty: { qInfo: { qId: "o4", qType: "listbox" }, qListObjectDef: { qDef: { qFieldDefs: ["Year"] } } } },
      ]),
    );
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  async function write(file: string, content: unknown): Promise<void> {
    await mkdir(dirname(join(src, file)), { recursive: true });
    await writeFile(join(src, file), JSON.stringify(content));
  }

  function sheet(id: string, title: string, rank: number, qChildren: unknown[]): unknown {
    return { qProperty: { qInfo: { qId: id, qType: "sheet" }, qMetaDef: { title }, rank }, qChildren };
  }

  it("lists sheets in Qlik order with the fields and expressions of each object", async () => {
    const { sheets, masterObjects } = await inspectUnbuiltApp(src);

    expect(sheets.map((item) => item.title)).toEqual(["First", "Second"]);
    const revenue = {
      type: "barchart",
      title: "Revenue by region",
      dimensions: [{ label: "Sales region", expression: "Region", masterItemId: "d1" }],
      measures: [{ label: "Revenue", expression: "Sum(Sales)", masterItemId: "m1" }],
    };
    expect(masterObjects).toMatchObject([{ id: "master-1", description: "Shared chart", ...revenue }]);
    expect(sheets[0]?.objects).toEqual([
      { id: "o1", masterObjectId: "master-1", ...revenue },
      { id: "o2", type: "container", title: "Tabs", dimensions: [], measures: [] },
      {
        id: "o3",
        type: "table",
        title: "='Rows ' & Count(Id)",
        dimensions: [{ label: "Customer", expression: "Customer" }],
        measures: [{ label: "Rows", expression: "Count(Id)" }],
      },
      {
        id: "o4",
        type: "listbox",
        title: "o4",
        dimensions: [{ label: "Year", expression: "Year" }],
        measures: [],
      },
    ]);
  });

  it("reads the load script kept outside the source folder", async () => {
    expect((await inspectUnbuiltApp(src)).script).toBeUndefined();
    const scriptPath = join(root, "qlik cloud", "Försäljning.app.qvs");
    await mkdir(dirname(scriptPath));
    await writeFile(scriptPath, "///$tab Main\r\nLET x = 1;\r\n");
    expect((await inspectUnbuiltApp(src)).script).toMatchObject({
      filePath: scriptPath,
      lineCount: 2,
      sections: [{ title: "Main", line: 1, lineCount: 2 }],
    });
  });

  it("does not let app content end the inspector script", async () => {
    await write("app-properties.json", { qTitle: "</script><b>x" });
    const html = renderInspectorHtml(await inspectUnbuiltApp(src), "nonce", "csp");
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe("load script summary", () => {
  it("finds tabs, connections, sources, and stored files", () => {
    const script = parseScript(
      [
        "SET a = 1;",
        "///$tab Extract",
        "LIB CONNECT TO 'Space:Warehouse';",
        "// LOAD * FROM [lib://Old/commented.qvd] (qvd);",
        "/* LOAD * FROM [lib://Old/blocked.qvd] (qvd); */",
        "TRACE Loading from nowhere;",
        "Orders:",
        "SQL SELECT * FROM dbo.Orders;",
        "Files: LOAD * FROM [lib://Data/in/*.qvd] (qvd);",
        "More: LOAD * FROM $(vPath)/more.qvd (qvd);",
        "///$tab Store",
        "STORE Id, Name FROM Orders INTO [lib://Data/orders.qvd] (qvd);",
        "STORE Files INTO [lib://Data/files.qvd] (qvd); /* done */",
      ].join("\n"),
    );

    expect(script).toEqual({
      lineCount: 13,
      sections: [
        { title: "Main", line: 1, lineCount: 1 },
        { title: "Extract", line: 2, lineCount: 9 },
        { title: "Store", line: 11, lineCount: 3 },
      ],
      connections: ["Space:Warehouse", "Data"],
      reads: ["dbo.Orders", "lib://Data/in/*.qvd", "$(vPath)/more.qvd"],
      writes: ["lib://Data/orders.qvd", "lib://Data/files.qvd"],
    });
  });

  it("handles an empty script", () => {
    expect(parseScript("")).toEqual({ lineCount: 0, sections: [], connections: [], reads: [], writes: [] });
  });
});
