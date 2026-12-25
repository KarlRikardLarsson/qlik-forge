import {
  dataProductExportDocumentationArgs,
  dataProductGetArgs,
  dataProductItemListArgs,
  dataProductRawExportPath,
  dataProductRawGetPath,
  dataProductRawListPath,
  rawGetArgs,
} from "../cli/commands";
import { parseDataProduct, parseDataProducts } from "../parsers/dataProducts";
import { extractJsonPayload } from "../parsers/json";
import type { CliExecutor, CliResult, QlikDataProduct } from "../types";
import { isDataProductsUnavailableResult } from "./availability";

export interface DataProductCatalogResult {
  available: boolean;
  products: QlikDataProduct[];
}

export async function listDataProducts(cli: CliExecutor): Promise<DataProductCatalogResult> {
  for (const args of [dataProductItemListArgs(), rawGetArgs(dataProductRawListPath())]) {
    const { stdout, stderr, exitCode } = await cli.run(args, { timeoutMs: 30_000 });
    const output = stdout || stderr;
    if (exitCode === 0 && extractJsonPayload(output) !== undefined) {
      return { available: true, products: parseDataProducts(output) };
    }
  }
  return { available: false, products: [] };
}

export async function getDataProduct(
  cli: CliExecutor,
  dataProductId: string,
): Promise<QlikDataProduct | undefined> {
  const attempts = [
    dataProductGetArgs(dataProductId),
    rawGetArgs(dataProductRawGetPath(dataProductId)),
  ];
  for (const args of attempts) {
    const result = await cli.run(args, { timeoutMs: 30_000 });
    if (result.exitCode !== 0) {
      continue;
    }
    const parsed = parseDataProduct(result.stdout || result.stderr);
    if (parsed) {
      return parsed;
    }
  }
  return undefined;
}

export async function exportDataProductDocumentation(
  cli: CliExecutor,
  dataProductId: string,
): Promise<string | undefined> {
  const attempts = [
    dataProductExportDocumentationArgs(dataProductId),
    rawGetArgs(dataProductRawExportPath(dataProductId)),
  ];
  for (const args of attempts) {
    const result = await cli.run(args, { timeoutMs: 30_000 });
    if (!isSuccessfulDocumentation(result)) {
      continue;
    }
    const text = (result.stdout || result.stderr).trim();
    if (text) {
      return text.endsWith("\n") ? text : `${text}\n`;
    }
  }
  return undefined;
}

function isSuccessfulDocumentation(result: CliResult): boolean {
  if (result.exitCode !== 0) {
    return false;
  }
  const text = `${result.stdout}\n${result.stderr}`;
  return !isDataProductsUnavailableResult(result.stdout, result.stderr, result.exitCode) && Boolean(text.trim());
}
