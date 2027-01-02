import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const DEMO = "demo.eu.qlikcloud.com";
export const OTHER = "other.eu.qlikcloud.com";

const measure = (id, title, definition) => ({
  qInfo: { qId: id, qType: "measure" },
  qMeasure: { qLabel: title, qDef: definition },
  qMetaDef: { title, description: `About ${title}` },
  modifiedDate: "volatile",
});
const dimension = (id, title) => ({
  qInfo: { qId: id, qType: "dimension" },
  qDim: { qFieldDefs: [title] },
  qMetaDef: { title, description: `About ${title}` },
});
const sheet = (id, title, published = true) => ({
  published,
  qProperty: { qInfo: { qId: id, qType: "sheet" }, qMetaDef: { title }, token: "secret-value" },
});

function content(name) {
  return {
    measures: [measure("m-1", "Revenue", "Sum(Amount)"), measure("m-2", "Orders", "Count(OrderId)")],
    dimensions: [dimension("d-1", "Region")],
    objects: { "sheet-1": sheet("sheet-1", `${name} overview`), "sheet-2": sheet("sheet-2", `${name} details`), "sheet-3": sheet("sheet-3", "My scratch", false) },
    script: `// ${name}\nLOAD * INLINE [Amount, Region\n1, North];\n"Select Range":\nLOAD * INLINE [\nSelect Range\nCM\nR3\n];\n`,
    variables: { vScale: "1" },
  };
}

/** Two tenants. The active one has every space type, two apps with the same name, and extra spaces for timing. */
export async function seed(dir, { extraSpaces = 12 } = {}) {
  const write = async (file, value) => {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), JSON.stringify(value, null, 2));
  };
  await write("contexts.json", [
    { name: "demo", server: `https://${DEMO}`, current: true },
    { name: "other", server: `https://${OTHER}`, current: false },
  ]);
  const extra = Array.from({ length: extraSpaces }, (_, index) => ({
    id: `x-${index}`,
    name: `Team ${index + 1}`,
    type: "shared",
  }));
  const spaces = [
    { id: "s-prod", name: "Production", type: "managed" },
    { id: "s-data", name: "Raw Data", type: "data" },
    { id: "s-dev", name: "Development", type: "shared" },
    ...extra,
  ];
  const apps = [
    { id: "app-sales", name: "Sales", spaceId: "s-dev" },
    { id: "app-stock", name: "Stock", spaceId: "s-dev" },
    { id: "app-sales-2", name: "Sales", spaceId: "s-dev" },
    { id: "app-sales-prod", name: "Sales Published", spaceId: "s-prod", originAppId: "app-sales" },
    { id: "app-mine", name: "My Draft" },
    ...extra.map((space) => ({ id: `app-${space.id}`, name: `Report ${space.id}`, spaceId: space.id })),
  ];
  for (const host of [DEMO, OTHER]) {
    await write(`${host}/spaces.json`, spaces);
    await write(`${host}/apps.json`, apps);
    await write(`${host}/data-file-connections.json`, [
      { id: "conn-personal", qName: "DataFiles" },
      { id: "conn-s-prod", qName: "DataFiles", spaceId: "s-prod", space: "s-prod" },
      { id: "conn-s-dev", qName: "DataFiles", spaceId: "s-dev", space: "s-dev" },
    ]);
    await write(`${host}/data-files.json`, [
      {
        id: "file-kpi-prod",
        name: "KPI_Structure.xlsx",
        baseName: "KPI_Structure.xlsx",
        spaceId: "s-prod",
        connectionId: "conn-s-prod",
      },
    ]);
    for (const app of apps) {
      await write(`${host}/${app.id}/content.json`, content(app.name));
    }
  }
}
