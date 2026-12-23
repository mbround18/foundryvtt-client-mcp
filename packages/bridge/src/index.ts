import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import {
  CloseCode,
  PROTOCOL_VERSION,
  type FromBrowser,
  type FromServer,
  type ToolName,
} from "@foundryvtt-client-mcp/contract";
import { WebSocketServer, type WebSocket } from "ws";

export type BridgeOptions = { port: number; token: string; timeoutMs?: number };

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

const digest = (s: string) => createHash("sha256").update(s).digest();
const sameToken = (a: unknown, b: string) => typeof a === "string" && timingSafeEqual(digest(a), digest(b));

/** Loopback WebSocket the browser extension dials into; `call` runs one tool in the Foundry tab. */
export class Bridge {
  #options: Required<BridgeOptions>;
  #server: WebSocketServer | undefined;
  #starting: Promise<void> | undefined;
  #browser: WebSocket | undefined;
  #pending = new Map<string, Pending>();

  constructor(options: BridgeOptions) {
    this.#options = { timeoutMs: 30_000, ...options };
  }

  get port(): number {
    const address = this.#server?.address();
    return typeof address === "object" && address ? address.port : this.#options.port;
  }

  /** Safe to call repeatedly: a second Claude session can take the port over once the first one ends. */
  start(): Promise<void> {
    if (this.#server) return Promise.resolve();
    this.#starting ??= this.#listen().finally(() => (this.#starting = undefined));
    return this.#starting;
  }

  #listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = new WebSocketServer({
        host: "127.0.0.1",
        port: this.#options.port,
        maxPayload: 32 * 1024 * 1024,
        // Browsers set Origin themselves, so this keeps ordinary websites from even reaching the token check.
        verifyClient: ({ origin }: { origin: string }) => origin?.startsWith("moz-extension://") ?? false,
      });
      server.once("listening", () => {
        this.#server = server;
        resolve();
      });
      server.once("error", (error: NodeJS.ErrnoException) =>
        reject(
          error.code === "EADDRINUSE"
            ? new Error(
                `Port ${this.#options.port} is already in use, most likely by another Claude session using this server. Close that session and try again.`,
              )
            : error,
        ),
      );
      server.on("connection", (socket) => this.#accept(socket));
    });
  }

  #accept(socket: WebSocket) {
    const unauthenticated = setTimeout(() => socket.terminate(), 5_000);
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(unauthenticated);
      if (socket !== this.#browser) return;
      this.#browser = undefined;
      this.#failPending("The Foundry tab disconnected before answering. If this was a change, check whether it was applied.");
    });
    socket.on("message", (raw) => {
      let message: FromBrowser;
      try {
        message = JSON.parse(raw.toString()) as FromBrowser;
      } catch {
        return socket.terminate();
      }
      if (socket === this.#browser) {
        if (message?.type === "response") this.#settle(message);
        return;
      }
      if (message?.type !== "hello" || !sameToken(message.token, this.#options.token)) {
        return socket.close(CloseCode.badToken, "Pairing token does not match");
      }
      if (message.protocol !== PROTOCOL_VERSION) {
        return socket.close(CloseCode.badProtocol, "Extension and server versions differ; rebuild both");
      }
      clearTimeout(unauthenticated);
      const previous = this.#browser;
      this.#browser = socket;
      if (previous) {
        previous.close(CloseCode.replaced, "Another browser connected");
        this.#failPending("Another browser connected before this call finished.");
      }
      this.#send(socket, { type: "welcome" });
    });
  }

  #settle(message: Extract<FromBrowser, { type: "response" }>) {
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error));
  }

  #failPending(reason: string) {
    for (const { reject, timer } of this.#pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    this.#pending.clear();
  }

  #send(socket: WebSocket, message: FromServer) {
    socket.send(JSON.stringify(message));
  }

  async call(tool: ToolName, args: unknown): Promise<unknown> {
    await this.start();
    const browser = this.#browser;
    if (!browser) {
      throw new Error(
        "No Foundry tab is connected. Ask the user to open their game in Firefox and check the extension popup says Connected.",
      );
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new Error(
            `Foundry did not answer within ${this.#options.timeoutMs / 1000}s. If this was a change it may still have been applied; read it back before retrying.`,
          ),
        );
      }, this.#options.timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send(browser, { type: "request", id, tool, args });
    });
  }

  async stop(): Promise<void> {
    this.#failPending("The server is shutting down.");
    const server = this.#server;
    this.#server = undefined;
    if (!server) return;
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
