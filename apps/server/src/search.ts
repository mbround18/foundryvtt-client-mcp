import type { ToolInput } from "@foundryvtt-client-mcp/contract";

type Search = Partial<ToolInput<"search_compendiums">>;

/** The releases that give their version but take only one name, need a limit and ignore an offset. The ones before them give none. */
const ONE_NAME = ["0.1.2", "0.1.3"];

/** Searches in a way the user's extension understands, as it can be older than this server. */
export async function searchedBy(extension: string | undefined, args: Search, send: (args: Search) => Promise<unknown>): Promise<unknown> {
  const { query, offset, limit = Array.isArray(query) ? 10 : 50 } = args;
  const old = !!extension && ONE_NAME.includes(extension);
  if (old && offset) throw new Error("The user's browser extension is too old to go on from an offset. Update the extension, or narrow the search.");
  if (!Array.isArray(query) || (extension && !old)) return send({ ...args, limit });
  const searches: object[] = [];
  for (const one of query) searches.push({ query: one, ...((await send({ ...args, query: one, limit })) as object) });
  return { searches };
}
