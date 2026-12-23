import type { ToolName } from "./tools.ts";

/** Bumped when the messages below change, so a stale extension is refused with a clear reason. */
export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 30117;

export type Hello = { type: "hello"; protocol: number; token: string; page: string };
export type Request = { type: "request"; id: string; tool: ToolName; args: unknown };
export type Response =
  | { type: "response"; id: string; ok: true; result: unknown }
  | { type: "response"; id: string; ok: false; error: string };

export type FromBrowser = Hello | Response;
export type FromServer = { type: "welcome" } | Request;

/** WebSocket close codes the server uses to say why it hung up. */
export const CloseCode = { badToken: 4001, badProtocol: 4002, replaced: 4003 } as const;
