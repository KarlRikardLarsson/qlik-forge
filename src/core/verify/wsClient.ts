import { createHash, randomBytes } from "node:crypto";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";

export interface JsonRpcSocket {
  send(text: string): void;
  close(): void;
  onMessage(handler: (text: string) => void): void;
  onClose(handler: () => void): void;
}

/** Minimal RFC 6455 client so Engine JSON-RPC works on Node 20, which has no global WebSocket. */
export async function openJsonRpcSocket(
  urlString: string,
  headers: Record<string, string>,
  timeoutMs = 15_000,
): Promise<JsonRpcSocket> {
  const url = new URL(urlString);
  const secure = url.protocol === "wss:";
  const port = Number(url.port || (secure ? 443 : 80));
  const socket = await connectSocket(url.hostname, port, secure, timeoutMs);
  const key = randomBytes(16).toString("base64");
  const path = `${url.pathname}${url.search}`;
  const requestHeaders = [
    `GET ${path} HTTP/1.1`,
    `Host: ${url.host}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Key: ${key}`,
    "Sec-WebSocket-Version: 13",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "",
    "",
  ].join("\r\n");

  const leftover = await writeAndReadHeaders(socket, requestHeaders, timeoutMs);
  const accept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  if (!/^HTTP\/1\.[01] 101 /m.test(leftover.headers) || !leftover.headers.includes(accept)) {
    socket.destroy();
    throw new Error(`Engine websocket upgrade failed: ${leftover.headers.split("\r\n")[0] ?? "no response"}`);
  }

  return new Rfc6455Socket(socket, leftover.rest);
}

function connectSocket(host: string, port: number, secure: boolean, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = secure ? tlsConnect({ host, port, servername: host }) : netConnect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("Engine websocket timed out."));
    }, timeoutMs);
    socket.once(secure ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function writeAndReadHeaders(
  socket: Socket,
  request: string,
  timeoutMs: number,
): Promise<{ headers: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Engine websocket handshake timed out."));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const split = buffer.indexOf("\r\n\r\n");
      if (split >= 0) {
        cleanup();
        resolve({
          headers: buffer.subarray(0, split).toString("utf8"),
          rest: buffer.subarray(split + 4),
        });
      }
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.write(request);
  });
}

class Rfc6455Socket implements JsonRpcSocket {
  private buffer: Buffer;
  private fragments: Buffer[] = [];
  private messageHandler: ((text: string) => void) | undefined;
  private closeHandler: (() => void) | undefined;

  constructor(
    private readonly socket: Socket,
    initial: Buffer,
  ) {
    this.buffer = initial;
    this.socket.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    this.socket.on("close", () => this.closeHandler?.());
    this.socket.on("error", () => this.closeHandler?.());
    this.drain();
  }

  send(text: string): void {
    this.socket.write(encodeFrame(Buffer.from(text, "utf8"), 0x1));
  }

  close(): void {
    try {
      this.socket.write(encodeFrame(Buffer.alloc(0), 0x8));
    } catch {
      // Ignore close races.
    }
    this.socket.end();
  }

  onMessage(handler: (text: string) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  private drain(): void {
    while (true) {
      const frame = decodeFrame(this.buffer);
      if (!frame) {
        return;
      }
      this.buffer = this.buffer.subarray(frame.bytes);
      if (frame.opcode === 0x8) {
        this.socket.end();
        return;
      }
      if (frame.opcode === 0x9) {
        this.socket.write(encodeFrame(frame.payload, 0xa));
        continue;
      }
      if (frame.opcode === 0x1 || frame.opcode === 0x2) {
        this.fragments = [frame.payload];
      } else if (frame.opcode === 0x0 && this.fragments.length > 0) {
        this.fragments.push(frame.payload);
      } else {
        continue;
      }
      if (!frame.fin) {
        continue;
      }
      const payload = Buffer.concat(this.fragments);
      this.fragments = [];
      this.messageHandler?.(payload.toString("utf8"));
    }
  }
}

function encodeFrame(payload: Buffer, opcode: number): Buffer {
  const mask = randomBytes(4);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) {
    masked[i] = payload[i]! ^ mask[i % 4]!;
  }
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(payload.length, 6);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, mask, masked]);
}

function decodeFrame(
  buffer: Buffer,
): { fin: boolean; opcode: number; payload: Buffer; bytes: number } | undefined {
  if (buffer.length < 2) {
    return undefined;
  }
  const fin = (buffer[0]! & 0x80) !== 0;
  const opcode = buffer[0]! & 0x0f;
  const masked = (buffer[1]! & 0x80) !== 0;
  let length = buffer[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return undefined;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return undefined;
    length = buffer.readUInt32BE(6);
    offset = 10;
  }
  const maskLength = masked ? 4 : 0;
  if (buffer.length < offset + maskLength + length) {
    return undefined;
  }
  let payload = buffer.subarray(offset + maskLength, offset + maskLength + length);
  if (masked) {
    const mask = buffer.subarray(offset, offset + 4);
    const unmasked = Buffer.alloc(length);
    for (let i = 0; i < length; i += 1) {
      unmasked[i] = payload[i]! ^ mask[i % 4]!;
    }
    payload = unmasked;
  }
  return { fin, opcode, payload, bytes: offset + maskLength + length };
}
