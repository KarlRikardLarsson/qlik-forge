import {
  automationGetArgs,
  automationListArgs,
  workflowsAutomationGetArgs,
  workflowsAutomationListArgs,
} from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { CliCommandError } from "../errors";
import { automationCursor, parseAutomation, parseAutomations } from "../parsers/automations";
import { extractJsonPayload } from "../parsers/json";
import type { CliExecutor, CliResult, QlikAutomation } from "../types";

/** Newer versions of qlik-cli moved the command to `workflows automation`. */
export async function listAutomations(cli: CliExecutor): Promise<QlikAutomation[]> {
  return (await tryList(cli, automationListArgs)) ?? (await listOrThrow(cli, workflowsAutomationListArgs));
}

async function listOrThrow(cli: CliExecutor, args: (cursor?: string) => string[]): Promise<QlikAutomation[]> {
  let failed: CliResult | undefined;
  const listed = await tryList(cli, args, (result) => {
    failed = result;
  });
  if (!listed) {
    throw new CliCommandError("qlik automation ls", (failed && combinedOutput(failed)) || "no JSON output");
  }
  return listed;
}

export async function getAutomation(
  cli: CliExecutor,
  automationId: string,
): Promise<{ automation: QlikAutomation; raw: unknown; text: string }> {
  const attempts = [automationGetArgs(automationId), workflowsAutomationGetArgs(automationId)];
  let lastDetail = "";
  for (const args of attempts) {
    const result = await cli.run(args, { timeoutMs: 30_000 });
    const text = result.stdout || result.stderr;
    if (result.exitCode !== 0) {
      lastDetail = combinedOutput(result) || `exit ${result.exitCode}`;
      continue;
    }
    const parsed = parseAutomation(text);
    const json = extractJsonPayload(text);
    if (parsed || json !== undefined) {
      return {
        automation: parsed ?? { id: automationId, name: automationId },
        raw: json ?? text,
        text,
      };
    }
  }
  throw new CliCommandError("qlik automation get", lastDetail || `automation ${automationId} not found`);
}

async function tryList(
  cli: CliExecutor,
  builder: (cursor?: string) => string[],
  onFailure?: (result: CliResult) => void,
): Promise<QlikAutomation[] | undefined> {
  const collected: QlikAutomation[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await cli.run(builder(cursor), { timeoutMs: 30_000 });
    const text = result.stdout || result.stderr;
    if (result.exitCode !== 0 || extractJsonPayload(text) === undefined) {
      onFailure?.(result);
      return page === 0 ? undefined : collected;
    }
    collected.push(...parseAutomations(text));
    const next = automationCursor(text);
    if (!next || next === cursor) {
      return collected;
    }
    cursor = next.includes("cursor=") ? next.split("cursor=")[1] : next;
  }
  return collected;
}
