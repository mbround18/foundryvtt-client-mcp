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

export type Status = { state: "off" | "no-tab" | "connecting" | "connected" | "refused"; detail?: string };
/** What the popup asks the background script. Every one is answered with a `Report`. */
export type FromPopup = { type: "status" | "reconnect" | "list_versions" } | { type: "install_update"; version: string };
export type Report = Status & { server?: ServerInfo };
