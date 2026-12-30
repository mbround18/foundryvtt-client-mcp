import type { Feature, ToolName } from "./tools.ts";

/** Bumped when the messages below change, so a stale extension is refused with a clear reason. */
export const PROTOCOL_VERSION = 2;
export const DEFAULT_PORT = 30117;

export type Hello = { type: "hello"; protocol: number; page: string };
export type Request = { type: "request"; id: string; tool: ToolName; args: unknown };
export type Response =
  | { type: "response"; id: string; ok: true; result: unknown }
  | { type: "response"; id: string; ok: false; error: string };

/**
 * What the game in use can do beyond the ordinary, and the extension's version (0.1.1 and older leave it out).
 * Sent by the browser, and passed on to other sessions.
 */
export type Features = { type: "features"; features: Feature[]; version?: string };
/** The list comes from the game page, where any module can run, so check it before use. */
export const isFeatureList = (value: unknown): value is Feature[] =>
  Array.isArray(value) && value.every((name) => typeof name === "string");
/** The extension asks each tab for its features with this in place of a tool call. */
export type FeaturesRequest = { type: "request"; id: string; tool: "list_features"; args: null };

/** A newer server. It is offered only once its signature has been checked; `blocked` means it failed that check. */
export type Update =
  | { state: "available" | "installing" | "installed"; version: string; date: string; problem?: string }
  | { state: "blocked"; problem: string };
/** Signed releases the user can choose from, newest first. `problem` says why the list or the last choice failed. */
export type Versions = { list: { version: string; date: string }[]; problem?: string };
/** Sent to the browser, for the popup. Servers up to 0.1.2 leave out `versions`, and can only install an `update`. */
export type ServerInfo = { type: "server"; version: string; update?: Update; versions?: Versions };
/** The popup was opened, so fill in `versions`. */
export type ListVersions = { type: "list_versions" };
/** The user pressed the button in the popup, having been shown this version. It may be an older one. */
export type InstallUpdate = { type: "install_update"; version: string };

export type FromBrowser = Hello | Response | Features | ListVersions | InstallUpdate;
export type FromServer = { type: "welcome" } | Request | Features | ServerInfo;

/** WebSocket close codes the server uses to say why it hung up. */
export const CloseCode = { badProtocol: 4002, replaced: 4003 } as const;
