import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { engineFieldValue, openEngineEvalSession } from "../src/core/verify/engineEval";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temps: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("Engine session hypercube KPI evaluation", () => {
  it("selects numeric island values as numbers", () => {
    expect(engineFieldValue("2026")).toEqual({ qText: "2026", qIsNumeric: true, qNumber: 2026 });
    expect(engineFieldValue("CM")).toEqual({ qText: "CM", qIsNumeric: false });
  });

  it("evaluates a measure through a no-dimension session object", async () => {
    const { port } = await startEngineMock();
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-"));
    temps.push(home);
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${port}\n    api-key: test-token\n`,
      "utf8",
    );

    const session = await openEngineEvalSession("app-1", {
      QLIK_CLI_USER_HOME_DIR: home,
    });
    expect(session).toBeDefined();
    const value = await session!.evalMeasure('Sum({<Date={"$(vD_CM)"}>} #Amount)');
    expect(value.numeric).toBe(1234.5);
    await session!.close();
  });

  it("reads table row counts through GetTablesAndKeys", async () => {
    const { port } = await startEngineMock();
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-"));
    temps.push(home);
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${port}\n    api-key: test-token\n`,
      "utf8",
    );

    const session = await openEngineEvalSession("app-1", {
      QLIK_CLI_USER_HOME_DIR: home,
    });
    expect(session).toBeDefined();
    const metadata = await session!.getDataModelMetadata();
    expect(metadata.tables).toEqual([
      expect.objectContaining({ name: "Orders", rowCount: 100 }),
    ]);
    await session!.close();
  });

  it("keeps the engine session when GetTablesAndKeys is unavailable", async () => {
    const { port } = await startEngineMock({ tablesAndKeys: false });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-"));
    temps.push(home);
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${port}\n    api-key: test-token\n`,
      "utf8",
    );

    const session = await openEngineEvalSession("app-1", {
      QLIK_CLI_USER_HOME_DIR: home,
    });
    expect(session).toBeDefined();
    const value = await session!.evalMeasure("Sum([#Amount])");
    expect(value.numeric).toBe(1234.5);
    await session!.close();
  });

  it("reads a GetTablesAndKeys reply that arrives in websocket fragments", async () => {
    const { port } = await startEngineMock({ fragmentTablesAndKeys: true });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-"));
    temps.push(home);
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${port}\n    api-key: test-token\n`,
      "utf8",
    );

    const session = await openEngineEvalSession("app-1", {
      QLIK_CLI_USER_HOME_DIR: home,
    });
    expect(session).toBeDefined();
    const metadata = await session!.getDataModelMetadata();
    expect(metadata.tables).toEqual([
      expect.objectContaining({ name: "Orders", rowCount: 100 }),
    ]);
    await session!.close();
  });

  it("fails with a clear message when the Engine never answers a websocket call", async () => {
    const { port } = await startEngineMock({ hangAfterOpen: true });
    const home = await mkdtemp(join(tmpdir(), "hypersmith-engine-"));
    temps.push(home);
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "contexts.yml"),
      `current-context: local\ncontexts:\n  local:\n    server: http://127.0.0.1:${port}\n    api-key: test-token\n`,
      "utf8",
    );

    const session = await openEngineEvalSession(
      "app-1",
      { QLIK_CLI_USER_HOME_DIR: home },
      { rpcTimeoutMs: 200 },
    );
    expect(session).toBeDefined();
    await expect(session!.evalMeasure("Sum([#Amount])")).rejects.toThrow(
      /Engine \w+ timed out after 200ms/,
    );
    await session!.close();
  });
});

async function startEngineMock(
  options: { tablesAndKeys?: boolean; hangAfterOpen?: boolean; fragmentTablesAndKeys?: boolean } = {},
): Promise<{ port: number }> {
  const server = createServer();
  const sockets = new Set<Socket>();
  server.on("upgrade", (request, socket) => {
    const conn = socket as Socket;
    sockets.add(conn);
    conn.on("close", () => sockets.delete(conn));
    const key = request.headers["sec-websocket-key"];
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        const frame = decodeClientFrame(buffer);
        if (!frame) break;
        buffer = buffer.subarray(frame.bytes);
        const message = JSON.parse(frame.payload.toString("utf8")) as {
          id: number;
          method: string;
          params?: unknown[];
        };
        if (message.method === "OpenDoc") {
          expect(message.params?.[4]).toBe(false);
        }
        if (options.hangAfterOpen && message.method !== "OpenDoc") {
          continue;
        }
        if (message.method === "GetTablesAndKeys" && options.tablesAndKeys === false) {
          socket.write(
            encodeServerFrame(
              JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { message: "GetTablesAndKeys unavailable" } }),
            ),
          );
          continue;
        }
        const result =
          message.method === "OpenDoc"
            ? { qReturn: { qHandle: 1 } }
            : message.method === "CreateSessionObject"
              ? { qReturn: { qHandle: 2, qGenericId: "kpi-1" } }
              : message.method === "GetLayout"
                ? {
                    qLayout: {
                      qInfo: { qId: "e6fa1028-dc8a-49af-8699-296ea4541b9f", qType: "hypersmith-kpi" },
                      qHyperCube: {
                        qSize: { qcx: 1, qcy: 0 },
                        qDataPages: [],
                      },
                    },
                  }
                : message.method === "GetHyperCubeData"
                  ? [{ qMatrix: [[{ qText: "1,234.50", qNum: 1234.5 }]] }]
                : message.method === "GetTablesAndKeys"
                  ? { qtr: [{ qName: "Orders", qNoOfRows: 100, qNoOfFields: 4, qNoOfKeyFields: 1 }], qk: [] }
                : message.method === "ClearAll"
                  ? true
                : {};
        const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
        if (options.fragmentTablesAndKeys && message.method === "GetTablesAndKeys") {
          for (const frame of encodeServerFragments(reply)) {
            socket.write(frame);
          }
          continue;
        }
        socket.write(encodeServerFrame(reply));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  servers.push({
    close: () =>
      new Promise((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  });
  return { port };
}

function encodeServerFragments(text: string): Buffer[] {
  const payload = Buffer.from(text, "utf8");
  const mid = Math.max(1, Math.floor(payload.length / 2));
  return [
    encodeServerFramePayload(payload.subarray(0, mid), 0x1, false),
    encodeServerFramePayload(payload.subarray(mid), 0x0, true),
  ];
}

function encodeServerFrame(text: string): Buffer {
  return encodeServerFramePayload(Buffer.from(text, "utf8"), 0x1, true);
}

function encodeServerFramePayload(payload: Buffer, opcode: number, fin: boolean): Buffer {
  const first = (fin ? 0x80 : 0) | opcode;
  if (payload.length < 126) {
    const header = Buffer.alloc(2);
    header[0] = first;
    header[1] = payload.length;
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = first;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeClientFrame(buffer: Buffer): { payload: Buffer; bytes: number } | undefined {
  if (buffer.length < 2) return undefined;
  let length = buffer[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return undefined;
    length = buffer.readUInt16BE(2);
    offset = 4;
  }
  if (buffer.length < offset + 4 + length) return undefined;
  const mask = buffer.subarray(offset, offset + 4);
  const payload = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) {
    payload[i] = buffer[offset + 4 + i]! ^ mask[i % 4]!;
  }
  return { payload, bytes: offset + 4 + length };
}
