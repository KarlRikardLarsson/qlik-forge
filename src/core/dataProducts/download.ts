import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dataProductFolderPath } from "../layout/paths";
import type { BatchSummary, CliExecutor, QlikDataProduct } from "../types";
import { exportDataProductDocumentation, getDataProduct, listDataProducts } from "./catalog";

export interface DataProductDownloadResult {
  product: QlikDataProduct;
  directory: string;
  wroteReadme: boolean;
  wroteDocumentation: boolean;
}

export async function downloadDataProduct(
  cli: CliExecutor,
  workspaceRoot: string,
  product: Pick<QlikDataProduct, "id" | "name">,
): Promise<DataProductDownloadResult> {
  const fetched = (await getDataProduct(cli, product.id)) ?? {
    id: product.id,
    name: product.name || product.id,
    datasetIds: [],
    apiConsumableDatasetIds: [],
    glossaryIds: [],
  };
  const name = fetched.name || product.name || product.id;
  const directory = dataProductFolderPath(workspaceRoot, name);
  await mkdir(directory, { recursive: true });

  const productJson = {
    id: fetched.id,
    name,
    description: fetched.description ?? "",
    spaceId: fetched.spaceId ?? "",
    datasetIds: fetched.datasetIds,
    apiConsumableDatasetIds: fetched.apiConsumableDatasetIds,
    glossaryIds: fetched.glossaryIds,
    activated: fetched.activated ?? false,
  };
  await writeFile(join(directory, "product.json"), `${JSON.stringify(productJson, null, 2)}\n`, "utf8");

  let wroteReadme = false;
  if (fetched.readMe?.trim()) {
    const readme = fetched.readMe.endsWith("\n") ? fetched.readMe : `${fetched.readMe}\n`;
    await writeFile(join(directory, "README.md"), readme, "utf8");
    wroteReadme = true;
  }

  let wroteDocumentation = false;
  if (fetched.activated !== false) {
    const documentation = await exportDataProductDocumentation(cli, fetched.id);
    if (documentation) {
      await writeFile(join(directory, "documentation.md"), documentation, "utf8");
      wroteDocumentation = true;
    }
  }

  return {
    product: { ...fetched, name },
    directory,
    wroteReadme,
    wroteDocumentation,
  };
}

export async function downloadAllDataProducts(
  cli: CliExecutor,
  workspaceRoot: string,
  onProgress?: (product: QlikDataProduct, index: number, total: number) => void,
): Promise<BatchSummary> {
  const listed = await listDataProducts(cli);
  const summary: BatchSummary = { succeeded: [], skipped: [], failed: [] };
  if (!listed.available) {
    return summary;
  }
  for (const [index, product] of listed.products.entries()) {
    onProgress?.(product, index, listed.products.length);
    try {
      await downloadDataProduct(cli, workspaceRoot, product);
      summary.succeeded.push({ name: product.name, id: product.id, status: "succeeded" });
    } catch (error) {
      summary.failed.push({
        name: product.name,
        id: product.id,
        status: "failed",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return summary;
}
