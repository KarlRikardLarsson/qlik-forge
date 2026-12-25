export interface CliSuccess {
  ok: true;
  command: string;
  data: unknown;
}

export interface CliFailure {
  ok: false;
  command: string;
  data?: unknown;
  error: {
    code: string;
    message: string;
    exitCode: number;
    log?: string[];
  };
}

export function formatJson(payload: CliSuccess | CliFailure): string {
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function formatHumanSuccess(command: string, data: unknown): string {
  if (typeof data === "string") {
    return data.endsWith("\n") ? data : `${data}\n`;
  }
  if (command === "inspect" && data && typeof data === "object") {
    return formatInspect(data as InspectLike);
  }
  return `${JSON.stringify(data, null, 2)}\n`;
}

interface InspectLike {
  appTitle?: string;
  measures?: Array<{ id: string; title: string }>;
  dimensions?: Array<{ id: string; title: string }>;
  sheets?: Array<{ id: string; title: string }>;
}

function formatInspect(data: InspectLike): string {
  const lines = [`App: ${data.appTitle ?? "Untitled app"}`, "Measures:"];
  for (const item of data.measures ?? []) {
    lines.push(`  - ${item.title} (${item.id})`);
  }
  lines.push("Dimensions:");
  for (const item of data.dimensions ?? []) {
    lines.push(`  - ${item.title} (${item.id})`);
  }
  lines.push("Sheets:");
  for (const item of data.sheets ?? []) {
    lines.push(`  - ${item.title} (${item.id})`);
  }
  return `${lines.join("\n")}\n`;
}
