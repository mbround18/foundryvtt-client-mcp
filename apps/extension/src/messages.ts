import type { FeaturesRequest, Request, Response, ServerInfo } from "@foundryvtt-client-mcp/contract";

const CHANNEL = "foundryvtt-client-mcp";

type Envelope<K extends string, M> = { channel: typeof CHANNEL; kind: K; message: M };
export type ToPage = Envelope<"to-page", Request | FeaturesRequest>;
export type FromPage = Envelope<"from-page", Response>;

export const post = (envelope: Omit<ToPage, "channel"> | Omit<FromPage, "channel">) =>
  window.postMessage({ channel: CHANNEL, ...envelope }, window.location.origin);

/** Listen for one direction of page traffic, ignoring other windows and frames. */
export function listen<E extends ToPage | FromPage>(kind: E["kind"], handle: (message: E["message"]) => void, signal?: AbortSignal) {
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== CHANNEL || event.data.kind !== kind) return;
    handle(event.data.message);
  }, { signal });
}

/** `no-tab`, `login` and `reload` say what keeps the game out of reach; the server may be connected all the same. */
export type Status = { state: "off" | "no-tab" | "login" | "reload" | "connecting" | "connected" | "refused"; detail?: string };
/** The popup holds a port of this name while it is open. */
export const POPUP_PORT = "popup";
/** What the popup asks the background script. Every one is answered with a `Report`. */
export type FromPopup = { type: "status" | "reconnect" | "list_versions" } | { type: "install_update"; version: string };
export type Report = Status & { server?: ServerInfo };
