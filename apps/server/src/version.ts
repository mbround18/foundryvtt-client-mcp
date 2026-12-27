import type { Update } from "@foundryvtt-client-mcp/contract";

const GUIDE = "https://github.com/mbround18/foundryvtt-client-mcp/blob/main/docs/guides/setup.md#updating";

/** A server built from the repository has no release number to compare. */
export const isRelease = (version: string) => /^\d+\.\d+\.\d+$/.test(version);
export const isNewer = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }) > 0;

export const isOutdated = (server: string, extension: string | undefined): extension is string =>
  !!extension && isRelease(server) && isNewer(extension, server);

/** What Claude should tell the user about a newer server, if there is one. Installing it is up to them. */
export function updateNotice(server: string, extension: string | undefined, update?: Update): string | undefined {
  if (update?.state === "installed") {
    return `Tell the user: version ${update.version} of this MCP server is installed, and ${server} is still running. To start using it, reconnect it with /mcp or begin a new session.`;
  }
  if (update?.state === "available") {
    return `Tell the user: version ${update.version} of this MCP server is available; this is ${server}. To install it, they press Update server in the browser extension's popup. Only they can do that. More: ${GUIDE}`;
  }
  if (update?.state === "blocked") return `Tell the user: ${update.problem} This server stays at ${server}.`;
  if (!isOutdated(server, extension)) return;
  return `Tell the user: this MCP server is version ${server}, but their browser extension is ${extension}, so newer tools and fixes are missing. No signed update was found yet. How to update the server: ${GUIDE}`;
}
