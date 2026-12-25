import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadBatch, type DownloadProgress } from "../batch/downloads";
import { dataProductFolderPath } from "../layout/paths";
import type { BatchSummary, CliExecutor, QlikDataProduct } from "../types";
import { exportDataProductDocumentation, getDataProduct, listDataProducts } from "./catalog";

export interface DataProductDownloadResult {
  product: QlikDataProduct;
  directory: string;
  wroteReadme: boolean;
  wroteDocumentation: boolean;
}

interface FetchedDataProduct {
  product: QlikDataProduct;
  documentation?: string;
}

export async function downloadDataProduct(
  cli: CliExecutor,
  workspaceRoot: string,
  product: Pick<QlikDataProduct, "id" | "name">,
): Promise<DataProductDownloadResult> {
  return writeDataProduct(workspaceRoot, await fetchDataProduct(cli, product));
}

export async function downloadAllDataProducts(
  cli: CliExecutor,
  workspaceRoot: string,
  onProgress?: DownloadProgress<QlikDataProduct>,
): Promise<BatchSummary> {
  const { products } = await listDataProducts(cli);
  return downloadBatch(
    products,
    (product) => fetchDataProduct(cli, product),
    (_, fetched) => writeDataProduct(workspaceRoot, fetched),
    onProgress,
  );
}

async function fetchDataProduct(
  cli: CliExecutor,
  { id, name }: Pick<QlikDataProduct, "id" | "name">,
): Promise<FetchedDataProduct> {
  const fetched = await getDataProduct(cli, id);
  const product: QlikDataProduct = {
    ...(fetched ?? { id, datasetIds: [], apiConsumableDatasetIds: [], glossaryIds: [] }),
    name: fetched?.name || name || id,
  };
  return {
    product,
    documentation:
      product.activated === false ? undefined : await exportDataProductDocumentation(cli, product.id),
  };
}

async function writeDataProduct(
  workspaceRoot: string,
  { product, documentation }: FetchedDataProduct,
): Promise<DataProductDownloadResult> {
  const directory = dataProductFolderPath(workspaceRoot, product.name);
  await mkdir(directory, { recursive: true });
  const { id, name, description = "", spaceId = "", activated = false } = product;
  const { datasetIds, apiConsumableDatasetIds, glossaryIds } = product;
  const json = { id, name, description, spaceId, datasetIds, apiConsumableDatasetIds, glossaryIds, activated };
  await writeFile(join(directory, "product.json"), `${JSON.stringify(json, null, 2)}\n`, "utf8");

  const readMe = product.readMe?.trim() ? product.readMe : undefined;
  if (readMe) {
    await writeFile(join(directory, "README.md"), readMe.endsWith("\n") ? readMe : `${readMe}\n`, "utf8");
  }
  if (documentation) {
    await writeFile(join(directory, "documentation.md"), documentation, "utf8");
  }
  return { product, directory, wroteReadme: Boolean(readMe), wroteDocumentation: Boolean(documentation) };
}
