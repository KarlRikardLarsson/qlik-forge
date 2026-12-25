import {
  automationGetArgs,
  automationListArgs,
  automationListPlainArgs,
  workflowsAutomationGetArgs,
  workflowsAutomationListArgs,
} from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { CliCommandError } from "../errors";
import { automationCursor, parseAutomation, parseAutomations } from "../parsers/automations";
import { extractJsonPayload } from "../parsers/json";
import type { CliExecutor, QlikAutomation } from "../types";

export async function listAutomations(cli: CliExecutor): Promise<QlikAutomation[]> {
  const listed = await listWithFallback(cli);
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

async function listWithFallback(cli: CliExecutor): Promise<QlikAutomation[]> {
  const jsonListed = await listPaged(cli, automationListArgs, workflowsAutomationListArgs);
  if (jsonListed) {
    return jsonListed;
  }

  const plain = await cli.run(automationListPlainArgs(), { timeoutMs: 30_000 });
  if (plain.exitCode !== 0) {
    throw new CliCommandError(
      "qlik automation ls",
      combinedOutput(plain) || `exit ${plain.exitCode}`,
    );
  }
  return parseAutomations(plain.stdout || plain.stderr);
}

async function listPaged(
  cli: CliExecutor,
  primary: (cursor?: string) => string[],
  fallback: (cursor?: string) => string[],
): Promise<QlikAutomation[] | undefined> {
  const first = await tryList(cli, primary);
  if (first) {
    return first;
  }
  return tryList(cli, fallback);
}

async function tryList(
  cli: CliExecutor,
  builder: (cursor?: string) => string[],
): Promise<QlikAutomation[] | undefined> {
  const collected: QlikAutomation[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await cli.run(builder(cursor), { timeoutMs: 30_000 });
    const text = result.stdout || result.stderr;
    if (result.exitCode !== 0 || extractJsonPayload(text) === undefined) {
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
