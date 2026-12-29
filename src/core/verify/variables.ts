import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import { appVariableLayoutArgs, appVariableListArgs } from "../cli/commands";
import type { CliExecutor } from "../types";

const PLAIN_DOLLAR = /\$\(([A-Za-z_][\w]*)\)/g;

/** Expand $(name) and nested $($(name)) using evaluated variable values. */
export function expandDollarSignExpressions(
  expression: string,
  values: Record<string, string>,
): string {
  let current = expression;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = current.replace(PLAIN_DOLLAR, (whole, name: string) =>
      values[name] !== undefined ? values[name]! : whole,
    );
    if (next === current) {
      return next;
    }
    current = next;
  }
  return current;
}

export async function loadAppVariableValues(
  cli: CliExecutor,
  appId: string,
): Promise<Record<string, string>> {
  const listed = await cli.run(appVariableListArgs(appId), { timeoutMs: 60_000 });
  if (listed.exitCode !== 0) {
    return {};
  }
  const values: Record<string, string> = {};
  const items = asArray(extractJsonPayload(listed.stdout || listed.stderr));
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const name =
      readString(record, ["qName", "name", "title"]) ??
      readString(asRecord(record.qInfo), ["qId"]);
    if (!name) {
      continue;
    }
    const layout = await cli.run(appVariableLayoutArgs(name, appId), { timeoutMs: 30_000 });
    const layoutRecord = asRecord(extractJsonPayload(layout.stdout || layout.stderr));
    const text =
      readString(layoutRecord, ["qText", "text"]) ??
      readString(asRecord(layoutRecord?.qLayout), ["qText"]) ??
      readString(record, ["qText", "definition", "qDefinition"]);
    if (text !== undefined) {
      values[name] = text;
    }
  }
  return values;
}
