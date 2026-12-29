import { isSyntheticName, type DataModelField, type DataModelMetadata, type DataModelTable } from "../parsers/dataModel";
import type { AnchorAssertionConfig } from "./config";

const NUMERIC_TAGS = new Set(["$numeric", "$integer", "$timestamp", "$date", "$time"]);

export function generateAnchors(
  metadata: DataModelMetadata,
  tolerancePct = 0,
): AnchorAssertionConfig[] {
  const anchors: AnchorAssertionConfig[] = [];
  for (const table of userTables(metadata)) {
    anchors.push({
      name: `${table.name} rows`,
      kind: "rowCount",
      table: table.name,
      tolerancePct,
    });
  }
  for (const field of numericFactFields(metadata)) {
    anchors.push({
      name: `Sum(${field.name})`,
      kind: "sum",
      field: field.name,
      expression: `Sum([${field.name}])`,
      tolerancePct,
    });
  }
  return anchors;
}

export function userTables(metadata: DataModelMetadata): DataModelTable[] {
  return metadata.tables
    .filter((table) => !table.isSystem && !table.isSynthetic && !isSyntheticName(table.name))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function numericFactFields(metadata: DataModelMetadata): DataModelField[] {
  return metadata.fields
    .filter((field) => !field.isSystem && !field.isSynthetic && !isSyntheticName(field.name))
    .filter((field) => isNumericFactField(field))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function isNumericFactField(field: DataModelField): boolean {
  if (field.name.startsWith("#")) {
    return true;
  }
  return (field.tags ?? []).some((tag) => NUMERIC_TAGS.has(tag.toLowerCase()) || NUMERIC_TAGS.has(tag));
}

export function quoteField(name: string): string {
  return `[${name.replace(/]/g, "]]")}]`;
}
