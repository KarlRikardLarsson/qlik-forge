import type { QlikDataProduct } from "../types";
import { asArray, asRecord, extractJsonPayload, readBoolean, readString } from "./json";

export function parseDataProducts(output: string): QlikDataProduct[] {
  const json = extractJsonPayload(output);
  if (json === undefined) {
    return [];
  }
  return asArray(json)
    .map((entry) => dataProductFromUnknown(entry))
    .filter((item): item is QlikDataProduct => Boolean(item));
}

export function parseDataProduct(output: string): QlikDataProduct | undefined {
  const json = extractJsonPayload(output);
  if (json === undefined) {
    return undefined;
  }
  return dataProductFromUnknown(json) ?? dataProductFromUnknown(asRecord(json)?.data);
}

export function dataProductFromUnknown(entry: unknown): QlikDataProduct | undefined {
  const record = asRecord(entry);
  if (!record) {
    return undefined;
  }
  const resourceAttributes = asRecord(record.resourceAttributes);
  const id =
    readString(record, ["id", "dataProductId"]) ??
    readString(record, ["resourceId"]) ??
    readString(resourceAttributes, ["id"]);
  const name =
    readString(record, ["name", "title"]) ??
    readString(resourceAttributes, ["name"]) ??
    id;
  if (!id || !name) {
    return undefined;
  }
  return {
    id,
    name,
    description: readString(record, ["description"]) ?? readString(resourceAttributes, ["description"]),
    spaceId: readString(record, ["spaceId"]) ?? readString(resourceAttributes, ["spaceId"]),
    datasetIds: readStringArray(record.datasetIds ?? resourceAttributes?.datasetIds),
    apiConsumableDatasetIds: readStringArray(
      record.apiConsumableDatasetIds ?? resourceAttributes?.apiConsumableDatasetIds,
    ),
    glossaryIds: readStringArray(record.glossaryIds ?? resourceAttributes?.glossaryIds),
    activated: readBoolean(record, ["activated"]) ?? readBoolean(resourceAttributes, ["activated"]),
    readMe: readString(record, ["readMe", "readme"]) ?? readString(resourceAttributes, ["readMe"]),
  };
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}
