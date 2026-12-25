import type { ReloadRecord } from "../types";
import {
  RELOAD_ACTIVE_STATUSES,
  RELOAD_FAILURE_STATUSES,
  RELOAD_SUCCESS_STATUSES,
} from "../types";
import { asRecord, extractJsonPayload, readString } from "./json";

export function parseReloadRecord(output: string): ReloadRecord | undefined {
  const json = extractJsonPayload(output);
  const record = asRecord(json);
  if (record) {
    const id = readString(record, ["id", "reloadId"]);
    const status = readString(record, ["status", "Status"]) ?? "QUEUED";
    if (id) {
      return {
        id,
        appId: readString(record, ["appId", "app"]),
        status: status.toUpperCase(),
        errorMessage: readString(record, ["errorMessage", "error"]),
        errorCode: readString(record, ["errorCode"]),
        log: readString(record, ["log"]),
      };
    }
  }

  const idMatch = output.match(/\b([0-9a-f]{24}|[0-9a-f-]{36})\b/i);
  const statusMatch = output.match(
    /\b(QUEUED|RELOADING|CANCELING|SUCCEEDED|FAILED|CANCELED|EXCEEDED_LIMIT)\b/i,
  );
  if (!idMatch) {
    const quietId = output.trim();
    if (quietId && !quietId.includes(" ")) {
      return { id: quietId, status: statusMatch?.[1]?.toUpperCase() ?? "QUEUED" };
    }
    return undefined;
  }
  return {
    id: idMatch[1]!,
    status: statusMatch?.[1]?.toUpperCase() ?? "QUEUED",
  };
}

export function isReloadActive(status: string): boolean {
  return (RELOAD_ACTIVE_STATUSES as readonly string[]).includes(status.toUpperCase());
}

export function isReloadSuccess(status: string): boolean {
  return (RELOAD_SUCCESS_STATUSES as readonly string[]).includes(status.toUpperCase());
}

export function isReloadFailure(status: string): boolean {
  return (RELOAD_FAILURE_STATUSES as readonly string[]).includes(status.toUpperCase());
}
