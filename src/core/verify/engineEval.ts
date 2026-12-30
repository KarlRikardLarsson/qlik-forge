import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseDataModelMetadata, type DataModelMetadata } from "../parsers/dataModel";
import { parseEvalOutput, parseEvalRows, type EvalRow, type EvalValue } from "../parsers/eval";
import { asRecord } from "../parsers/json";
import { DEFAULT_DIMENSION_CAP } from "./config";
import { openJsonRpcSocket, type JsonRpcSocket } from "./wsClient";

export const ENGINE_RPC_TIMEOUT_MS = 30_000;
export const ENGINE_CONNECT_TIMEOUT_MS = 15_000;

export interface EngineEvalOptions {
  dimension?: string;
  selections?: Record<string, string[]>;
  dimensionCap?: number;
}

export interface EngineSessionOptions {
  rpcTimeoutMs?: number;
  connectTimeoutMs?: number;
  onProgress?: (message: string) => void;
}

export interface EngineEvalContext {
  bookmarkId?: string;
  selections?: Record<string, string[]>;
}

export interface EngineBookmark {
  id: string;
  title: string;
  isDefault: boolean;
}

export interface EngineVariable {
  name: string;
  definition?: string;
  value?: string;
}

export interface EngineEvalSession {
  evalMeasure(expression: string, options?: EngineEvalOptions): Promise<EvalValue>;
  evalMeasureRows(expression: string, options?: EngineEvalOptions): Promise<EvalRow[]>;
  getDataModelMetadata(): Promise<DataModelMetadata>;
  getVariableValue(name: string): Promise<string | undefined>;
  getVariableDefinition(name: string): Promise<string | undefined>;
  listVariables(): Promise<EngineVariable[]>;
  listBookmarks(): Promise<EngineBookmark[]>;
  listFieldValues(field: string): Promise<string[]>;
  listCurrentSelections(): Promise<Record<string, string[]>>;
  setContext(context: EngineEvalContext): Promise<void>;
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
  options: EngineSessionOptions = {},
): Promise<EngineEvalSession | undefined> {
  const credentials = await resolveEngineCredentials(env);
  if (!credentials) {
    return undefined;
  }
  try {
    options.onProgress?.(`Opening Engine session for ${appId}`);
    return await EngineSession.connect(credentials, appId, options);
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
  private context: EngineEvalContext = {};
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  private constructor(
    private readonly socket: JsonRpcSocket,
    private docHandle: number,
    private readonly rpcTimeoutMs: number,
    private readonly onProgress?: (message: string) => void,
  ) {
    this.socket.onMessage((text) => this.onMessage(text));
    this.socket.onClose(() => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error("Engine websocket closed."));
      }
      this.pending.clear();
    });
  }

  static async connect(
    credentials: EngineCredentials,
    appId: string,
    options: EngineSessionOptions = {},
  ): Promise<EngineSession> {
    const url = engineUrl(credentials.server, appId);
    const socket = await openJsonRpcSocket(
      url,
      { Authorization: `Bearer ${credentials.token}` },
      options.connectTimeoutMs ?? ENGINE_CONNECT_TIMEOUT_MS,
    );
    const session = new EngineSession(
      socket,
      -1,
      options.rpcTimeoutMs ?? ENGINE_RPC_TIMEOUT_MS,
      options.onProgress,
    );
    const opened = asRecord(await session.rpc(-1, "OpenDoc", [appId, "", "", "", false]));
    const handle = Number(asRecord(opened?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      socket.close();
      throw new Error("Engine OpenDoc did not return a handle.");
    }
    session.docHandle = handle;
    return session;
  }

  async getVariableValue(name: string): Promise<string | undefined> {
    await this.applyContext();
    const opened = asRecord(await this.rpc(this.docHandle, "GetVariableByName", [name]));
    const handle = Number(asRecord(opened?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return undefined;
    }
    const layout = asRecord(await this.rpc(handle, "GetLayout", []));
    const qLayout = asRecord(layout?.qLayout) ?? layout;
    const text = qLayout?.qText;
    if (typeof text === "string") {
      return text;
    }
    const num = qLayout?.qNum;
    return typeof num === "number" && Number.isFinite(num) ? String(num) : undefined;
  }

  async getVariableDefinition(name: string): Promise<string | undefined> {
    const opened = asRecord(await this.rpc(this.docHandle, "GetVariableByName", [name]));
    const handle = Number(asRecord(opened?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return undefined;
    }
    const properties = asRecord(await this.rpc(handle, "GetProperties", []));
    const qProp = asRecord(properties?.qProp) ?? properties;
    const definition = qProp?.qDefinition;
    return typeof definition === "string" ? definition : undefined;
  }

  async listVariables(): Promise<EngineVariable[]> {
    await this.applyContext();
    const created = asRecord(
      await this.rpc(this.docHandle, "CreateSessionObject", [
        {
          qInfo: { qType: "VariableList" },
          qVariableListDef: {
            qType: "variable",
            qShowReserved: false,
            qShowConfig: false,
            qData: { definition: "/qDefinition" },
          },
        },
      ]),
    );
    const handle = Number(asRecord(created?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return [];
    }
    try {
      const layout = asRecord(await this.rpc(handle, "GetLayout", []));
      const list = asRecord(asRecord(layout?.qLayout)?.qVariableList) ?? asRecord(layout?.qVariableList);
      const items = Array.isArray(list?.qItems) ? list.qItems : [];
      const variables: EngineVariable[] = [];
      for (const item of items) {
        const record = asRecord(item);
        const name = typeof record?.qName === "string" ? record.qName.trim() : "";
        if (!name) {
          continue;
        }
        const data = asRecord(record?.qData);
        const definition =
          (typeof record?.qDefinition === "string" && record.qDefinition) ||
          (typeof data?.definition === "string" && data.definition) ||
          undefined;
        variables.push({
          name,
          ...(definition ? { definition } : {}),
        });
      }
      for (const variable of variables) {
        const value = await this.getVariableValue(variable.name).catch(() => undefined);
        if (value !== undefined) {
          variable.value = value;
        }
        if (!variable.definition) {
          const definition = await this.getVariableDefinition(variable.name).catch(() => undefined);
          if (definition) {
            variable.definition = definition;
          }
        }
      }
      return variables;
    } finally {
      await this.rpc(this.docHandle, "DestroySessionObject", [
        asRecord(created?.qReturn)?.qGenericId ?? "",
      ]).catch(() => undefined);
    }
  }

  async getDataModelMetadata(): Promise<DataModelMetadata> {
    const result = await this.rpc(this.docHandle, "GetTablesAndKeys", [
      { qcx: 0, qcy: 0 },
      { qcx: 0, qcy: 0 },
      0,
      false,
      false,
    ]);
    const parsed = parseDataModelMetadata(JSON.stringify(result));
    if (!parsed) {
      throw new Error("Engine GetTablesAndKeys returned no table metadata.");
    }
    return parsed;
  }

  async evalMeasure(expression: string, options: EngineEvalOptions = {}): Promise<EvalValue> {
    const rows = await this.evalMeasureRows(expression, options);
    return rows[0]?.value ?? { numeric: null, evaluationError: "Engine evaluation returned no rows." };
  }

  async listBookmarks(): Promise<EngineBookmark[]> {
    const created = asRecord(
      await this.rpc(this.docHandle, "CreateSessionObject", [
        {
          qInfo: { qType: "BookmarkList" },
          qBookmarkListDef: {
            qType: "bookmark",
            qData: { title: "/qMetaDef/title", isDefault: "/qIsDefault" },
          },
        },
      ]),
    );
    const handle = Number(asRecord(created?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return [];
    }
    try {
      const layout = asRecord(await this.rpc(handle, "GetLayout", []));
      const list = asRecord(asRecord(layout?.qLayout)?.qBookmarkList) ?? asRecord(layout?.qBookmarkList);
      const items = Array.isArray(list?.qItems) ? list.qItems : [];
      return items
        .map((item) => {
          const record = asRecord(item);
          const id = typeof asRecord(record?.qInfo)?.qId === "string" ? String(asRecord(record?.qInfo)?.qId) : undefined;
          if (!id) {
            return undefined;
          }
          const data = asRecord(record?.qData);
          const meta = asRecord(record?.qMeta);
          const title =
            (typeof data?.title === "string" && data.title) ||
            (typeof meta?.title === "string" && meta.title) ||
            id;
          return {
            id,
            title,
            isDefault: Boolean(data?.isDefault ?? record?.qIsDefault),
          };
        })
        .filter((item): item is EngineBookmark => Boolean(item));
    } finally {
      await this.rpc(this.docHandle, "DestroySessionObject", [
        asRecord(created?.qReturn)?.qGenericId ?? "",
      ]).catch(() => undefined);
    }
  }

  async listCurrentSelections(): Promise<Record<string, string[]>> {
    await this.applyContext();
    const created = asRecord(
      await this.rpc(this.docHandle, "CreateSessionObject", [
        {
          qInfo: { qType: "CurrentSelection" },
          qSelectionObjectDef: {},
        },
      ]),
    );
    const handle = Number(asRecord(created?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return {};
    }
    try {
      const layout = asRecord(await this.rpc(handle, "GetLayout", []));
      const selectionObject =
        asRecord(asRecord(layout?.qLayout)?.qSelectionObject) ?? asRecord(layout?.qSelectionObject);
      const items = Array.isArray(selectionObject?.qSelections) ? selectionObject.qSelections : [];
      const selections: Record<string, string[]> = {};
      for (const item of items) {
        const record = asRecord(item);
        const field = typeof record?.qField === "string" ? record.qField.trim() : "";
        if (!field) {
          continue;
        }
        const selected = typeof record?.qSelected === "string" ? record.qSelected : "";
        const values = selected
          .split(/,\s*/)
          .map((value) => value.trim())
          .filter(Boolean);
        selections[field] = values.length > 0 ? values : selected ? [selected] : [];
      }
      return selections;
    } finally {
      await this.rpc(this.docHandle, "DestroySessionObject", [
        asRecord(created?.qReturn)?.qGenericId ?? "",
      ]).catch(() => undefined);
    }
  }

  async listFieldValues(field: string): Promise<string[]> {
    const created = asRecord(
      await this.rpc(this.docHandle, "CreateSessionObject", [
        {
          qInfo: { qType: "hypersmith-values" },
          qListObjectDef: {
            qDef: { qFieldDefs: [field] },
            qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 50 }],
          },
        },
      ]),
    );
    const handle = Number(asRecord(created?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return [];
    }
    try {
      const layout = asRecord(await this.rpc(handle, "GetLayout", []));
      const list = asRecord(asRecord(layout?.qLayout)?.qListObject) ?? asRecord(layout?.qListObject);
      const pages = Array.isArray(list?.qDataPages) ? list.qDataPages : [];
      const values: string[] = [];
      for (const page of pages) {
        const matrix = asRecord(page)?.qMatrix;
        if (!Array.isArray(matrix)) {
          continue;
        }
        for (const row of matrix) {
          const cell = Array.isArray(row) ? asRecord(row[0]) : asRecord(row);
          const text = typeof cell?.qText === "string" ? cell.qText.trim() : "";
          if (text) {
            values.push(text);
          }
        }
      }
      return [...new Set(values)];
    } finally {
      await this.rpc(this.docHandle, "DestroySessionObject", [
        asRecord(created?.qReturn)?.qGenericId ?? "",
      ]).catch(() => undefined);
    }
  }

  async setContext(context: EngineEvalContext): Promise<void> {
    this.context = {
      ...(context.bookmarkId ? { bookmarkId: context.bookmarkId } : {}),
      ...(context.selections ? { selections: context.selections } : {}),
    };
    await this.clearSelections();
    await this.applyContext();
  }

  async evalMeasureRows(expression: string, options: EngineEvalOptions = {}): Promise<EvalRow[]> {
    await this.applyContext();
    await this.applySelections(options.selections);
    const qDef = expression.trim().startsWith("=") ? expression.trim() : `=${expression.trim()}`;
    const cap = options.dimensionCap ?? DEFAULT_DIMENSION_CAP;
    const width = options.dimension ? 2 : 1;
    const height = options.dimension ? cap + 1 : 1;
    const created = asRecord(
      await this.rpc(this.docHandle, "CreateSessionObject", [
        {
          qInfo: { qType: "hypersmith-kpi" },
          qHyperCubeDef: {
            qDimensions: options.dimension ? [{ qDef: { qFieldDefs: [options.dimension] } }] : [],
            qMeasures: [{ qDef: { qDef } }],
            qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: width, qHeight: height }],
            qSuppressZero: false,
            qSuppressMissing: false,
          },
        },
      ]),
    );
    const handle = Number(asRecord(created?.qReturn)?.qHandle);
    if (!Number.isFinite(handle)) {
      return [{ value: { numeric: null, evaluationError: "Engine CreateSessionObject did not return a handle." } }];
    }
    try {
      const layout = await this.rpc(handle, "GetLayout", []);
      let payload: unknown = layout;
      const parsedRows = parseEvalRows(JSON.stringify(layout), { dimension: Boolean(options.dimension) });
      const missingCell = parsedRows.every(
        (row) => row.value.numeric === null && Boolean(row.value.evaluationError),
      );
      if (missingCell) {
        const data = await this.rpc(handle, "GetHyperCubeData", [
          "/qHyperCubeDef",
          [{ qTop: 0, qLeft: 0, qWidth: width, qHeight: height }],
        ]);
        payload = data;
      }
      const rows = parseEvalRows(JSON.stringify(payload), { dimension: Boolean(options.dimension) });
      if (!options.dimension) {
        const value = parseEvalOutput(JSON.stringify(payload), expression);
        return [{ value: value.evaluationError && rows[0] ? rows[0].value : value }];
      }
      return rows;
    } finally {
      await this.rpc(this.docHandle, "DestroySessionObject", [
        asRecord(created?.qReturn)?.qGenericId ?? "",
      ]).catch(() => undefined);
      await this.clearSelections();
      await this.applyContext();
    }
  }

  private async applyContext(): Promise<void> {
    if (this.context.bookmarkId) {
      await this.rpc(this.docHandle, "ApplyBookmark", [this.context.bookmarkId]);
    }
    await this.applySelections(this.context.selections);
  }

  private async applySelections(selections?: Record<string, string[]>): Promise<void> {
    if (!selections) {
      return;
    }
    for (const [field, values] of Object.entries(selections)) {
      const fieldHandle = Number(
        asRecord(asRecord(await this.rpc(this.docHandle, "GetField", [field]))?.qReturn)?.qHandle,
      );
      if (!Number.isFinite(fieldHandle)) {
        throw new Error(`Engine GetField did not return a handle for ${field}.`);
      }
      const selected = asRecord(
        await this.rpc(fieldHandle, "SelectValues", [
          values.map((value) => engineFieldValue(value)),
          false,
          false,
        ]),
      );
      if (selected?.qReturn === false) {
        throw new Error(`Engine SelectValues did not select ${field}=${values.join("|")}.`);
      }
    }
  }

  private async clearSelections(): Promise<void> {
    await this.rpc(this.docHandle, "ClearAll", [false]).catch(() => undefined);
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
    this.onProgress?.(`Engine ${method}`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Engine ${method} timed out after ${this.rpcTimeoutMs}ms.`));
      }, this.rpcTimeoutMs);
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

/** Numeric island values such as a year must be selected as numbers, not only as text. */
export function engineFieldValue(value: string): { qText: string; qIsNumeric: boolean; qNumber?: number } {
  const trimmed = value.trim();
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    return { qText: value, qIsNumeric: true, qNumber: Number(trimmed) };
  }
  return { qText: value, qIsNumeric: false };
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
