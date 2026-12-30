// Carries messages between the page and the background script; neither can reach the other directly.
import type { Request } from "@foundryvtt-client-mcp/contract";
import { listen, post, type FromPage } from "./messages.ts";
import { isPage } from "./sites.ts";

let port: browser.runtime.Port | undefined;

function connect() {
  if (!isPage(location.href, "game")) return;
  port = browser.runtime.connect({ name: "foundry" });
  port.onMessage.addListener((message) => post({ kind: "to-page", message: message as Request }));
}

connect();
listen<FromPage>("from-page", (message) => port?.postMessage(message));

// Firefox can keep a page you left in its back/forward cache with the port still open, so close it by hand.
window.addEventListener("pagehide", () => {
  port?.disconnect();
  port = undefined;
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted && !port) connect();
});
