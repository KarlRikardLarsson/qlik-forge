import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AUTOMATION_NOISY_FIELDS } from "../types";
import type { BatchSummary, CliExecutor, QlikAutomation } from "../types";
import { automationFilePath, sanitizeFileName } from "../layout/paths";
import { stripTimestampFields } from "../unbuild/timestamps";
import { getAutomation, listAutomations } from "./catalog";

export interface AutomationDownloadResult {
  automation: QlikAutomation;
  filePath: string;
}

export async function downloadAutomation(
  cli: CliExecutor,
  workspaceRoot: string,
  automation: Pick<QlikAutomation, "id" | "name">,
): Promise<AutomationDownloadResult> {
  const fetched = await getAutomation(cli, automation.id);
  const name = fetched.automation.name || automation.name || automation.id;
  const filePath = uniqueAutomationPath(workspaceRoot, name, automation.id);
  const cleaned = stripTimestampFields(fetched.raw, AUTOMATION_NOISY_FIELDS);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(cleaned, null, 2)}\n`, "utf8");
  return {
    automation: { ...fetched.automation, name },
    filePath,
  };
}

export async function downloadAllAutomations(
  cli: CliExecutor,
  workspaceRoot: string,
  onProgress?: (automation: QlikAutomation, index: number, total: number) => void,
): Promise<BatchSummary> {
  const automations = await listAutomations(cli);
  const summary: BatchSummary = { succeeded: [], skipped: [], failed: [] };
  for (const [index, automation] of automations.entries()) {
    onProgress?.(automation, index, automations.length);
    try {
      await downloadAutomation(cli, workspaceRoot, automation);
      summary.succeeded.push({ name: automation.name, id: automation.id, status: "succeeded" });
    } catch (error) {
      summary.failed.push({
        name: automation.name,
        id: automation.id,
        status: "failed",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return summary;
}

function uniqueAutomationPath(workspaceRoot: string, name: string, id: string): string {
  const preferred = automationFilePath(workspaceRoot, name);
  const safe = sanitizeFileName(name);
  if (safe === name.trim() || safe.length > 0) {
    return preferred;
  }
  return join(workspaceRoot, "automations", `${sanitizeFileName(id)}.json`);
}
