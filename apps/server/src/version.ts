const GUIDE = "https://github.com/mbround18/foundryvtt-client-mcp/blob/main/docs/guides/setup.md#updating";

/** Firefox updates the extension by itself, so an outdated server is easy to miss. */
export function updateNotice(server: string, extension: string | undefined): string | undefined {
  // A server built from the repository has no release number to compare.
  if (!extension || !/^[\d.]+$/.test(server)) return;
  if (server.localeCompare(extension, "en", { numeric: true }) >= 0) return;
  return `Tell the user: this MCP server is version ${server}, but their browser extension is ${extension}, so newer tools and fixes are missing. How to update the server: ${GUIDE}`;
}
