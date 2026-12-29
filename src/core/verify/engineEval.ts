import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEvalOutput, type EvalValue } from "../parsers/eval";
import { asRecord } from "../parsers/json";
import { openJsonRpcSocket, type JsonRpcSocket } from "./wsClient";

export interface EngineEvalSession {
  evalMeasure(expression: string): Promise<EvalValue>;
  close(): Promise<void>;
}

interface EngineCredentials {
  server: string;
  token: string;
}

/**
 * Evaluate a KPI the way a KPI object does: a session hypercube with no dimensions.
 * Returns undefined when the Engine websocket cannot be opened (simulator, missing login).
 */
export async function openEngineEvalSession(
  appId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<EngineEvalSession | undefined> {
  const credentials = await resolveEngineCredentials(env);
  if (!credentials) {
    return undefined;
  }
  try {
    return await EngineSession.connect(credentials, appId);
  } catch {
    return undefined;
  }
}

async function resolveEngineCredentials(env: NodeJS.ProcessEnv): Promise<EngineCredentials | undefined> {
  const tenant = trimSlash(env.QLIK_TENANT_URL ?? "");
  if (tenant && env.QLIK_API_KEY?.trim()) {
    return { server: withScheme(tenant), token: env.QLIK_API_KEY.trim() };
  }
  if (tenant && env.QLIK_OAUTH_CLIENT_ID?.trim() && env.QLIK_OAUTH_CLIENT_SECRET?.trim()) {
    const token = await fetchOauthToken(
      withScheme(tenant),
      env.QLIK_OAUTH_CLIENT_ID.trim(),
      env.QLIK_OAUTH_CLIENT_SECRET.trim(),
    );
    if (token) {
      return { server: withScheme(tenant), token };
    }
  }

  const context = await readCurrentQlikContext(env);
  if (!context?.server) {
    return undefined;
  }
  if (context.apiKey) {
    return { server: withScheme(context.server), token: context.apiKey };
  }
  if (context.oauthClientId && context.oauthClientSecret) {
    const token = await fetchOauthToken(
      withScheme(context.server),
      context.oauthClientId,
      context.oauthClientSecret,
    );
    if (token) {
      return { server: withScheme(context.server), token };
    }
  }
  return undefined;
}

async function fetchOauthToken(
  server: string,
  clientId: string,
  clientSecret: string,
): Promise<string | undefined> {
  try {
    const response = await fetch(`${server}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      return undefined;
    }
    const payload = asRecord(await response.json());
    return typeof payload?.access_token === "string" ? payload.access_token : undefined;
  } catch {
    return undefined;
  }
}

interface StoredContext {
  server?: string;
  apiKey?: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
}

async function readCurrentQlikContext(env: NodeJS.ProcessEnv): Promise<StoredContext | undefined> {
  const home = env.QLIK_CLI_USER_HOME_DIR?.trim() || join(homedir(), ".qlik");
  let raw: string;
  try {
    raw = await readFile(join(home, "contexts.yml"), "utf8");
  } catch {
    try {
      raw = await readFile(join(home, "contexts.yaml"), "utf8");
    } catch {
      return undefined;
    }
  }
  return parseContextsYaml(raw);
}

/** Minimal contexts.yml reader for the current qlik-cli login. */
export function parseContextsYaml(raw: string): StoredContext | undefined {
  const current = raw.match(/^current-context:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
  if (!current) {
    return undefined;
  }
  const lines = raw.split(/\r?\n/);
  let inContexts = false;
  let inCurrent = false;
  const context: StoredContext = {};
  for (const line of lines) {
    if (/^contexts:\s*$/.test(line)) {
      inContexts = true;
      continue;
    }
    if (!inContexts) {
      continue;
    }
    const header = line.match(/^ {2}([^:\s][^:]*):\s*$/);
    if (header) {
      inCurrent = header[1] === current;
      continue;
    }
    if (!inCurrent) {
      continue;
    }
    const field = line.match(/^ {4}([^:]+):\s*(.*)$/);
    if (!field) {
      continue;
    }
    const key = field[1]!.trim();
    const value = field[2]!.trim().replace(/^["']|["']$/g, "");
    if (key === "server") context.server = value;
    if (key === "api-key" || key === "apiKey") context.apiKey = value;
    if (key === "oauth-client-id" || key === "client-id" || key === "oauthClientId") {
      context.oauthClientId = value;
    }
    if (key === "oauth-client-secret" || key === "client-secret" || key === "oauthClientSecret") {
      context.oauthClientSecret = value;
    }
  }
  return context.server ? context : undefined;
}

class EngineSession implements EngineEvalSession {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  private constructor(
    private readonly socket: JsonRpcSocket,
    private docHandle: number,
  ) {
    this.socket.onMessage((text) => this.onMessage(text));
    this.socket.onClose(() => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error("Engine websocket closed."));
      }
      this.pending.clear();
    });
  }

  static async connect(credentials: EngineCredentials, appId: string): Promise<EngineSession> {
    const url = engineUrl(credentials.server, appId);
    const socket = await openJsonRpcSocket(url, { Authorization: `Bearer ${credentials.token}` });
    const session = new EngineSession(socket, -1);
    const opened = asRecord(await session.rpc(-1, "OpenDoc", [appId]));
    const handle = Number(asRecord(opened?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      socket.close();
      throw new Error("Engine OpenDoc did not return a handle.");
    }
    session.docHandle = handle;
    return session;
  }

  async evalMeasure(expression: string): Promise<EvalValue> {
    const qDef = expression.trim().startsWith("=") ? expression.trim() : `=${expression.trim()}`;
    const created = asRecord(
      await this.rpc(this.docHandle, "CreateSessionObject", [
        {
          qInfo: { qType: "qlik-forge-kpi" },
          qHyperCubeDef: {
            qDimensions: [],
            qMeasures: [{ qDef: { qDef } }],
            qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }],
            qSuppressZero: false,
            qSuppressMissing: false,
          },
        },
      ]),
    );
    const handle = Number(asRecord(created?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return { numeric: null, evaluationError: "Engine CreateSessionObject did not return a handle." };
    }
    try {
      const layout = await this.rpc(handle, "GetLayout", []);
      return parseEvalOutput(JSON.stringify(layout), expression);
    } finally {
      await this.rpc(this.docHandle, "DestroySessionObject", [
        asRecord(created?.qReturn)?.qGenericId ?? "",
      ]).catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
  }

  private rpc(handle: number, method: string, params: unknown[]): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Engine ${method} timed out.`));
      }, 30_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, handle, method, params }));
    });
  }

  private onMessage(raw: string): void {
    let payload: unknown;
    try {
      payload = JSON.parse(raw) as unknown;
    } catch {
      return;
    }
    const record = asRecord(payload);
    if (!record || typeof record.id !== "number") {
      return;
    }
    const waiter = this.pending.get(record.id);
    if (!waiter) {
      return;
    }
    this.pending.delete(record.id);
    if (record.error) {
      waiter.reject(new Error(JSON.stringify(record.error)));
      return;
    }
    waiter.resolve(record.result ?? record);
  }
}

function engineUrl(server: string, appId: string): string {
  const url = new URL(withScheme(server));
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.pathname = `/app/${encodeURIComponent(appId)}`;
  url.search = "";
  return url.toString();
}

function withScheme(server: string): string {
  const trimmed = trimSlash(server);
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function trimSlash(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
