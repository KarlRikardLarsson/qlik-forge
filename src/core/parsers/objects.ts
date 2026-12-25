import { asArray, asRecord, extractJsonPayload, readBoolean, readString } from "./json";

export interface AppObjectInfo {
  id: string;
  type: string;
  title: string;
  published?: boolean;
}

export function parseAppObjects(output: string): AppObjectInfo[] {
  const json = extractJsonPayload(output);
  if (json === undefined) {
    return [];
  }
  return asArray(json)
    .map((entry): AppObjectInfo | undefined => {
      const record = asRecord(entry);
      const id = readString(record, ["qId", "id"]);
      const type = readString(record, ["qType", "type"]) ?? "object";
      if (!id) {
        return undefined;
      }
      const meta = asRecord(record?.qMeta) ?? asRecord(record?.qMetaDef);
      return {
        id,
        type,
        title:
          readString(record, ["title", "qTitle"]) ??
          readString(meta, ["title"]) ??
          id,
        published: readBoolean(meta, ["published"]) ?? readBoolean(record, ["published"]),
      };
    })
    .filter((item): item is AppObjectInfo => item !== undefined);
}

export function unpublishedSheets(objects: AppObjectInfo[]): AppObjectInfo[] {
  return objects.filter(
    (object) => object.type.toLowerCase() === "sheet" && object.published !== true,
  );
}
