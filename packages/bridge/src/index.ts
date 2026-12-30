import { randomUUID } from "node:crypto";
import {
  CloseCode,
  PROTOCOL_VERSION,
  isFeatureList,
  tools,
  type Feature,
  type FromBrowser,
  type Features,
  type FromServer,
  type Request,
  type Response,
  type ServerInfo,
  type ToolName,
  type ToolSpec,
} from "@foundryvtt-client-mcp/contract";
import { WebSocket, WebSocketServer } from "ws";

export type BridgeOptions = {
  port: number;
  timeoutMs?: number;
  /** How long a call waits for a tab that is reloading, or for the extension's next dial. */
  connectWaitMs?: number;
  /** Called when a game connects, with what it can do and the extension's version if known. */
  onFeatures?: (features: Feature[], version?: string) => void;
  /** Called when the user opens the extension's popup, which shows the versions to choose from. */
  onListVersions?: () => void;
  /** Called when the user chooses a version in the popup. */
  onInstallUpdate?: (version: string) => void;
};

/** A map with its artwork passes through here whole when one session relays for another. */
const MAX_MESSAGE = 128 * 1024 * 1024;

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Loopback WebSocket the browser extension dials into; `call` runs one tool in the Foundry tab.
 * The first Claude session to start owns the port. Later ones find it taken and send their calls through the
 * owner; when the owner exits, one of them takes the port over.
 */
export class Bridge {
  #options: Required<BridgeOptions>;
  #server: WebSocketServer | undefined;
  #owner: WebSocket | undefined;
  #starting: Promise<void> | undefined;
  #stopped = false;
  #browser: WebSocket | undefined;
  /** Whether that browser has a game open, and is not only showing its popup. */
  #playing = false;
  #sessions = new Set<WebSocket>();
  /** Kept while a tab reloads, so the tool list does not flicker. */
  /** Unknown until a game has connected. */
  #features?: Features;
  #info?: ServerInfo;
  #pending = new Map<string, Pending>();

  constructor(options: BridgeOptions) {
    this.#options = { timeoutMs: 30_000, connectWaitMs: 4_000, onFeatures: () => {}, onListVersions: () => {}, onInstallUpdate: () => {}, ...options };
  }

  get port(): number {
    const address = this.#server?.address();
    return typeof address === "object" && address ? address.port : this.#options.port;
  }

  /** What the extension's popup says about this server, now and whenever a browser connects. */
  describe(info: ServerInfo) {
    this.#info = info;
    if (this.#browser) this.#send(this.#browser, info);
  }

  /** Safe to call repeatedly. */
  start(): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error("The server is shutting down."));
    if (this.#server || this.#owner) return Promise.resolve();
    this.#starting ??= this.#listen()
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EADDRINUSE") throw error;
        return this.#joinOwner();
      })
      .finally(() => (this.#starting = undefined));
    return this.#starting;
  }

  #joinOwner(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${this.#options.port}`, { handshakeTimeout: 5_000 });
      const silent = setTimeout(() => socket.terminate(), 5_000);
      socket.on("open", () => this.#send(socket, { type: "hello", protocol: PROTOCOL_VERSION, page: "" }));
      socket.on("error", () => {}); // "close" always follows and handles it.
      socket.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as { type: "welcome" } | Response | Features;
        if (message.type === "response") return this.#settle(message);
        if (message.type === "features") return this.#learn(message);
        clearTimeout(silent);
        this.#owner = socket;
        resolve();
      });
      socket.on("close", () => {
        clearTimeout(silent);
        if (socket !== this.#owner) {
          return reject(
            new Error(
              `Port ${this.#options.port} is in use by another program, or by a different version of this server. Close it, or set FOUNDRY_MCP_PORT and the same port in the extension popup.`,
            ),
          );
        }
        this.#owner = undefined;
        this.#failPending("The Claude session holding the connection ended. If this was a change, check whether it was applied.");
        // Take the port over now, so the extension finds it before the next call needs it.
        this.start().catch(() => {});
      });
    });
  }

  #listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = new WebSocketServer({
        host: "127.0.0.1",
        port: this.#options.port,
        maxPayload: MAX_MESSAGE,
        // Browsers set Origin themselves, so this keeps websites out. Local programs are trusted.
        verifyClient: ({ origin }: { origin?: string }) => !origin || origin.startsWith("moz-extension://"),
      });
      server.once("listening", () => {
        this.#server = server;
        resolve();
      });
      server.once("error", reject);
      // Only browsers send an Origin; a connection without one is another session of this server.
      server.on("connection", (socket, request) => this.#accept(socket, !request.headers.origin));
    });
  }

  #accept(socket: WebSocket, isSession: boolean) {
    let greeted = false;
    const silent = setTimeout(() => socket.terminate(), 5_000);
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(silent);
      this.#sessions.delete(socket);
      if (socket !== this.#browser) return;
      this.#browser = undefined;
      this.#failPending("The Foundry tab disconnected before answering. If this was a change, check whether it was applied.");
    });
    socket.on("message", (raw) => {
      let message: FromBrowser | Request;
      try {
        message = JSON.parse(raw.toString()) as FromBrowser | Request;
      } catch {
        return socket.terminate();
      }
      if (socket === this.#browser) {
        if (message?.type === "response") this.#settle(message);
        if (message?.type === "features") {
          this.#playing = true;
          this.#learn(message);
        }
        if (message?.type === "list_versions") this.#options.onListVersions();
        if (message?.type === "install_update") this.#options.onInstallUpdate(message.version);
        return;
      }
      if (isSession && greeted && message?.type === "request") return void this.#relay(socket, message);
      if (greeted || message?.type !== "hello") return socket.terminate();
      if (message.protocol !== PROTOCOL_VERSION) {
        return socket.close(CloseCode.badProtocol, "Extension and server versions differ; update both");
      }
      clearTimeout(silent);
      greeted = true;
      if (isSession) {
        this.#sessions.add(socket);
        this.#send(socket, { type: "welcome" });
        return this.#features && this.#send(socket, this.#features);
      }
      if (this.#browser && this.#playing && !message.page) return socket.close(CloseCode.replaced, "Another browser is connected");
      const previous = this.#browser;
      this.#playing = !!message.page;
      this.#browser = socket;
      if (previous) {
        previous.close(CloseCode.replaced, "Another browser connected");
        this.#failPending("Another browser connected before this call finished.");
      }
      this.#send(socket, { type: "welcome" });
      if (this.#info) this.#send(socket, this.#info);
    });
  }

  async #relay(session: WebSocket, { id, tool, args }: Request) {
    try {
      this.#send(session, { type: "response", id, ok: true, result: await this.call(tool, args) });
    } catch (error) {
      this.#send(session, { type: "response", id, ok: false, error: (error as Error).message });
    }
  }

  #learn(message: Features) {
    if (!isFeatureList(message.features) || !["string", "undefined"].includes(typeof message.version)) return;
    this.#features = message;
    for (const session of this.#sessions) this.#send(session, message);
    this.#options.onFeatures(message.features, message.version);
  }

  #settle(message: Response) {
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

  #send(socket: WebSocket, message: FromServer | FromBrowser) {
    socket.send(JSON.stringify(message));
  }

  async call(tool: ToolName, args: unknown): Promise<unknown> {
    await this.start();
    const deadline = Date.now() + this.#options.connectWaitMs;
    while (!this.#owner && !this.#browser && Date.now() < deadline) await sleep(50);
    const target = this.#owner ?? this.#browser;
    if (!target) {
      throw new Error(
        "No Foundry tab is connected. Ask the user to open their game in Firefox, past the login page, and check the extension popup says Connected.",
      );
    }
    const id = randomUUID();
    const timeoutMs = (tools[tool] as ToolSpec).timeoutMs ?? this.#options.timeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new Error(
            `Foundry did not answer within ${timeoutMs / 1000}s. If this was a change it may still have been applied; read it back before retrying.`,
          ),
        );
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send(target, { type: "request", id, tool, args });
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#failPending("The server is shutting down.");
    const owner = this.#owner;
    this.#owner = undefined;
    owner?.terminate();
    const server = this.#server;
    this.#server = undefined;
    if (!server) return;
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
