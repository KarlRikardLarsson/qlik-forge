import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { QlikForgeError } from "../errors";
import {
  DATA_PRODUCTS_DIR,
  SCRIPT_DIR,
  dataProductFolderPath,
  semanticLayerFolderPath,
  semanticLayerScriptPath,
} from "../layout/paths";
import { parseDataProduct } from "../parsers/dataProducts";
import type { QlikDataProduct } from "../types";

export class SemanticLayerExistsError extends QlikForgeError {
  readonly paths: string[];

  constructor(paths: string[]) {
    super(
      "SEMANTIC_LAYER_EXISTS",
      `Semantic layer files already exist: ${paths.join(", ")}`,
    );
    this.name = "SemanticLayerExistsError";
    this.paths = paths;
  }
}

export interface SemanticLayerScaffoldResult {
  product: QlikDataProduct;
  directory: string;
  modelPath: string;
  scriptPath: string;
}

export async function readDownloadedDataProduct(
  workspaceRoot: string,
  productName: string,
): Promise<QlikDataProduct | undefined> {
  try {
    const text = await readFile(join(dataProductFolderPath(workspaceRoot, productName), "product.json"), "utf8");
    return parseDataProduct(text);
  } catch {
    return undefined;
  }
}

export async function readDataProductFile(filePath: string): Promise<QlikDataProduct | undefined> {
  try {
    return parseDataProduct(await readFile(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

export async function listDownloadedDataProducts(workspaceRoot: string): Promise<QlikDataProduct[]> {
  try {
    const entries = await readdir(join(workspaceRoot, DATA_PRODUCTS_DIR), { withFileTypes: true });
    const products: QlikDataProduct[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const product = await readDownloadedDataProduct(workspaceRoot, entry.name);
      if (product) {
        products.push(product);
      }
    }
    return products.sort((left, right) => left.name.localeCompare(right.name));
  } catch {
    return [];
  }
}

export async function scaffoldSemanticLayer(
  workspaceRoot: string,
  product: QlikDataProduct,
  options: { overwrite?: boolean } = {},
): Promise<SemanticLayerScaffoldResult> {
  const directory = semanticLayerFolderPath(workspaceRoot, product.name);
  const modelPath = join(directory, "semantic-model.yml");
  const measuresPath = join(directory, "src", "measures.json");
  const dimensionsPath = join(directory, "src", "dimensions.json");
  const scriptPath = semanticLayerScriptPath(workspaceRoot, product.name);
  const targets = [modelPath, measuresPath, dimensionsPath, scriptPath];
  const existing = [];
  for (const path of targets) {
    if (await pathExists(path)) {
      existing.push(path);
    }
  }
  if (existing.length > 0 && !options.overwrite) {
    throw new SemanticLayerExistsError(existing);
  }

  await mkdir(join(directory, "src"), { recursive: true });
  await mkdir(join(workspaceRoot, SCRIPT_DIR), { recursive: true });
  await writeFile(modelPath, renderSemanticModel(product), "utf8");
  await writeFile(measuresPath, "[]\n", "utf8");
  await writeFile(dimensionsPath, "[]\n", "utf8");
  await writeFile(scriptPath, renderLoadScript(product), "utf8");

  return { product, directory, modelPath, scriptPath };
}

export function renderSemanticModel(product: QlikDataProduct): string {
  return [
    `dataProductId: ${yamlScalar(product.id)}`,
    `dataProductName: ${yamlScalar(product.name)}`,
    `spaceId: ${yamlScalar(product.spaceId ?? "")}`,
    "datasetIds:",
    ...yamlList(product.datasetIds),
    "apiConsumableDatasetIds:",
    ...yamlList(product.apiConsumableDatasetIds),
    "glossaryIds:",
    ...yamlList(product.glossaryIds),
    "entities: []",
    "dimensions: []",
    "measures: []",
    "",
  ].join("\n");
}

export function renderLoadScript(product: QlikDataProduct): string {
  const datasetLines =
    product.datasetIds.length > 0
      ? product.datasetIds.map((id) => `// Dataset ID: ${id}`)
      : ["// Dataset ID: (none listed on the data product)"];
  return [
    "// Qlik Forge semantic layer starter script",
    `// Data Product ID: ${product.id}`,
    `// Data Product Name: ${product.name}`,
    `// Space ID: ${product.spaceId ?? ""}`,
    ...datasetLines,
    "// Wire dataset loads below, then populate src/measures.json and src/dimensions.json.",
    "",
    "TRACE Loading semantic layer for data product;",
    "",
  ].join("\n");
}

function yamlList(values: string[]): string[] {
  if (values.length === 0) {
    return ["  []"];
  }
  return values.map((value) => `  - ${yamlScalar(value)}`);
}

function yamlScalar(value: string): string {
  if (!value) {
    return '""';
  }
  if (/[:#{}[\],&*?|<>=!%@`]/.test(value) || value.trim() !== value) {
    return JSON.stringify(value);
  }
  return value;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
