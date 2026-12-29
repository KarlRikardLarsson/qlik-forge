import { parseApp, parseAppSpaceMetadata } from "../parsers/apps";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import { combinedOutput } from "../cli/runner";
import {
  appGetArgs,
  dataFileConnectionListArgs,
  dataFileCreateCopyArgs,
  dataFileListArgs,
} from "../cli/commands";
import { CliCommandError } from "../errors";
import type { CliExecutor } from "../types";

const DATA_FILES_LIB = /lib:\/\/DataFiles\/([^\]'"\r\n;]+)/gi;

export interface CopiedDataFile {
  name: string;
  sourceId: string;
  destConnectionId?: string;
  alreadyPresent: boolean;
}

/** File paths under lib://DataFiles/ that a load script reads. */
export function parseDataFilesFromScript(script: string): string[] {
  const names: string[] = [];
  for (const match of script.matchAll(DATA_FILES_LIB)) {
    const name = (match[1] ?? "").trim().replace(/\\/g, "/");
    if (name && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

export async function copyScriptDataFiles(
  cli: CliExecutor,
  options: {
    script: string;
    baselineAppId?: string;
    sandboxSpaceId?: string;
    onProgress?: (message: string) => void;
  },
): Promise<CopiedDataFile[]> {
  const names = parseDataFilesFromScript(options.script);
  if (names.length === 0) {
    return [];
  }

  const sourceSpaceId = options.baselineAppId
    ? await readAppSpaceId(cli, options.baselineAppId)
    : undefined;
  const destSpaceId = normalizeSpaceId(options.sandboxSpaceId);
  const sourceConnectionId = await findDataFilesConnectionId(cli, sourceSpaceId);
  const destConnectionId = await findDataFilesConnectionId(cli, destSpaceId);

  const copied: CopiedDataFile[] = [];
  for (const name of names) {
    const destExisting = await findDataFile(cli, name, destConnectionId, destSpaceId);
    if (destExisting) {
      copied.push({
        name,
        sourceId: destExisting.id,
        ...(destConnectionId ? { destConnectionId } : {}),
        alreadyPresent: true,
      });
      continue;
    }

    const source =
      (await findDataFile(cli, name, sourceConnectionId, sourceSpaceId)) ??
      (await findDataFileAnywhere(cli, name));
    if (!source) {
      throw new CliCommandError(
        "qlik data-file ls",
        `Data file "${name}" referenced as lib://DataFiles/${name} was not found in the baseline space DataFiles connection.`,
      );
    }

    options.onProgress?.(`Copying DataFiles/${name} into the sandbox space`);
    const created = await cli.run(dataFileCreateCopyArgs(name, source.id, destConnectionId), {
      timeoutMs: 120_000,
    });
    if (created.exitCode !== 0) {
      throw new CliCommandError(
        "qlik data-file create",
        combinedOutput(created) || `exit ${created.exitCode}`,
      );
    }
    copied.push({
      name,
      sourceId: source.id,
      ...(destConnectionId ? { destConnectionId } : {}),
      alreadyPresent: false,
    });
  }
  return copied;
}

function normalizeSpaceId(spaceId: string | undefined): string | undefined {
  const trimmed = spaceId?.trim();
  if (!trimmed || trimmed.toLowerCase() === "personal") {
    return undefined;
  }
  return trimmed;
}

async function readAppSpaceId(cli: CliExecutor, appId: string): Promise<string | undefined> {
  const result = await cli.run(appGetArgs(appId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app get", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  const output = result.stdout || result.stderr;
  return parseAppSpaceMetadata(output).spaceId ?? parseApp(output)?.spaceId;
}

async function findDataFilesConnectionId(
  cli: CliExecutor,
  spaceId: string | undefined,
): Promise<string | undefined> {
  const result = await cli.run(dataFileConnectionListArgs(spaceId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError(
      "qlik data-file connection ls",
      combinedOutput(result) || `exit ${result.exitCode}`,
    );
  }
  const items = asArray(extractJsonPayload(result.stdout || result.stderr));
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readString(record, ["id", "connectionId", "qID"]);
    const name = (readString(record, ["qName", "name"]) ?? "").toLowerCase();
    const connSpace =
      readString(record, ["spaceId", "space"]) ?? readString(asRecord(record.space), ["id"]);
    if (!id) {
      continue;
    }
    if (spaceId && connSpace && connSpace !== spaceId) {
      continue;
    }
    if (!spaceId && connSpace) {
      continue;
    }
    if (!name || name === "datafiles") {
      return id;
    }
  }
  const first = asRecord(items[0]);
  return first ? readString(first, ["id", "connectionId", "qID"]) : undefined;
}

async function findDataFile(
  cli: CliExecutor,
  name: string,
  connectionId: string | undefined,
  spaceId: string | undefined,
): Promise<{ id: string; name: string } | undefined> {
  const result = await cli.run(dataFileListArgs({ name: baseName(name), connectionId }), {
    timeoutMs: 30_000,
  });
  if (result.exitCode !== 0) {
    return undefined;
  }
  return matchDataFile(result.stdout || result.stderr, name, spaceId);
}

async function findDataFileAnywhere(
  cli: CliExecutor,
  name: string,
): Promise<{ id: string; name: string } | undefined> {
  const result = await cli.run(dataFileListArgs({ name: baseName(name), includeAllSpaces: true }), {
    timeoutMs: 30_000,
  });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik data-file ls", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  return matchDataFile(result.stdout || result.stderr, name);
}

function matchDataFile(
  output: string,
  name: string,
  spaceId?: string,
): { id: string; name: string } | undefined {
  const items = asArray(extractJsonPayload(output));
  const wanted = name.replace(/\\/g, "/");
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readString(record, ["id"]);
    const fileName = readString(record, ["name", "baseName"]) ?? "";
    const fileSpace = readString(record, ["spaceId"]) ?? readString(asRecord(record.space), ["id"]);
    if (!id) {
      continue;
    }
    if (spaceId && fileSpace && fileSpace !== spaceId) {
      continue;
    }
    if (fileName === wanted || fileName === baseName(wanted) || fileName.endsWith(`/${baseName(wanted)}`)) {
      return { id, name: fileName };
    }
  }
  return undefined;
}

function baseName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? path;
}
