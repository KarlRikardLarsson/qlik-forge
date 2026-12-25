import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { asArray, asRecord, readString } from "../parsers/json";
import type { DownloadedApp } from "../types";
import {
  RESOURCE_MAP_FILE,
  appScriptPath,
  appSrcPath,
  relativeWorkspacePath,
  toPosixPath,
} from "./paths";

export interface ResourceMapBinding {
  localPath: string;
  resourceType?: string;
  appId?: string;
  appName?: string;
  spaceId?: string;
}

export interface ResourceMapDocument {
  version?: number;
  bindings: ResourceMapBinding[];
  raw: Record<string, unknown>;
}

export async function readResourceMap(
  workspaceRoot: string,
): Promise<ResourceMapDocument | undefined> {
  try {
    const rawText = await readFile(join(workspaceRoot, RESOURCE_MAP_FILE), "utf8");
    const parsed = JSON.parse(rawText) as unknown;
    const record = asRecord(parsed);
    if (!record) {
      return undefined;
    }
    const bindings = asArray(record.bindings)
      .map((entry) => bindingFromUnknown(entry))
      .filter((item): item is ResourceMapBinding => Boolean(item));
    return {
      version: typeof record.version === "number" ? record.version : undefined,
      bindings,
      raw: record,
    };
  } catch {
    return undefined;
  }
}

export function downloadedAppsFromResourceMap(
  workspaceRoot: string,
  document: ResourceMapDocument,
): DownloadedApp[] {
  const apps: DownloadedApp[] = [];
  for (const binding of document.bindings) {
    if ((binding.resourceType ?? "app") !== "app") {
      continue;
    }
    if (!binding.appId || !binding.appName) {
      continue;
    }
    const scriptPath = binding.localPath
      ? toPosixPath(binding.localPath)
      : relativeWorkspacePath(workspaceRoot, appScriptPath(workspaceRoot, binding.appName));
    apps.push({
      appId: binding.appId,
      appName: binding.appName,
      spaceId: binding.spaceId,
      srcPath: relativeWorkspacePath(workspaceRoot, appSrcPath(workspaceRoot, binding.appName)),
      scriptPath,
    });
  }
  return apps;
}

function bindingFromUnknown(entry: unknown): ResourceMapBinding | undefined {
  const record = asRecord(entry);
  if (!record) {
    return undefined;
  }
  const localPath = readString(record, ["localPath"]);
  if (!localPath) {
    return undefined;
  }
  return {
    localPath,
    resourceType: readString(record, ["resourceType"]),
    appId: readString(record, ["appId", "id"]),
    appName: readString(record, ["appName"]),
    spaceId: readString(record, ["spaceId"]),
  };
}
