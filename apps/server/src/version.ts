const GUIDE = "https://github.com/mbround18/foundryvtt-client-mcp/blob/main/docs/guides/setup.md#updating";

/** A server built from the repository has no release number to compare. */
export const isRelease = (version: string) => /^\d+\.\d+\.\d+$/.test(version);
export const isNewer = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }) > 0;

export const isOutdated = (server: string, extension: string | undefined): extension is string =>
  !!extension && isRelease(server) && isNewer(extension, server);

/** What to say when Firefox has updated the extension ahead of this server. `installed` is the version waiting to be started. */
export function updateNotice(server: string, extension: string | undefined, installed?: string): string | undefined {
  if (!isOutdated(server, extension)) return;
  if (installed) {
    return `Tell the user: this MCP server has updated itself from ${server} to ${installed}. To start using it, reconnect it with /mcp or begin a new session.`;
  }
  return `Tell the user: this MCP server is version ${server}, but their browser extension is ${extension}, so newer tools and fixes are missing. It could not update itself. How to update the server: ${GUIDE}`;
}
