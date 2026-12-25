import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { AUTOMATION_NOISY_FIELDS } from "../types";
import type { BatchSummary, CliExecutor, QlikAutomation } from "../types";
import { automationFilePath } from "../layout/paths";
import { downloadBatch, type DownloadProgress } from "../batch/downloads";
import { getAutomation, listAutomations } from "./catalog";

export interface AutomationDownloadResult {
  automation: QlikAutomation;
  filePath: string;
}

type FetchedAutomation = Awaited<ReturnType<typeof getAutomation>>;

export async function downloadAutomation(
  cli: CliExecutor,
  workspaceRoot: string,
  automation: Pick<QlikAutomation, "id" | "name">,
): Promise<AutomationDownloadResult> {
  return writeAutomation(workspaceRoot, automation, await getAutomation(cli, automation.id));
}

export async function downloadAllAutomations(
  cli: CliExecutor,
  workspaceRoot: string,
  onProgress?: DownloadProgress<QlikAutomation>,
): Promise<BatchSummary> {
  return downloadBatch(
    await listAutomations(cli),
    (automation) => getAutomation(cli, automation.id),
    (automation, fetched) => writeAutomation(workspaceRoot, automation, fetched),
    onProgress,
  );
}

async function writeAutomation(
  workspaceRoot: string,
  automation: Pick<QlikAutomation, "id" | "name">,
  fetched: FetchedAutomation,
): Promise<AutomationDownloadResult> {
  const name = fetched.automation.name || automation.name || automation.id;
  const filePath = automationFilePath(workspaceRoot, name);
  const noisy: readonly string[] = AUTOMATION_NOISY_FIELDS;
  const json = JSON.stringify(fetched.raw, (key, value: unknown) => (noisy.includes(key) ? undefined : value), 2);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${json}\n`, "utf8");
  return { automation: { ...fetched.automation, name }, filePath };
}
