# Contributing

## Layout

| Path | Role |
| --- | --- |
| `packages/contract` | The tools (names, descriptions, zod inputs) and the wire messages. Everything else depends on this. |
| `packages/bridge` | Loopback WebSocket: pairing, request matching, timeouts. Knows nothing of MCP or Foundry. |
| `packages/foundry` | One handler per tool, run against Foundry's globals, which are passed in so tests can fake them. |
| `apps/server` | Thin: exposes the contract over MCP stdio and calls the bridge. |
| `apps/extension` | Thin: `background` (token, socket) → `content` (relay) → `page` (Foundry's own JS world). |

To add a tool, add it to `packages/contract/src/tools.ts`; the type checker then requires a handler in
`packages/foundry/src/handlers.ts`. Bump `PROTOCOL_VERSION` if the wire messages change.

## Checks

`make check` runs the type check, unit tests, build and end-to-end test. The end-to-end test drives your installed Firefox
headlessly against a stand-in Foundry page. It uses Selenium because Playwright cannot install Firefox extensions.
It does not cover real Foundry behaviour: try changes to handlers in a test world.

## Decisions

- **Manifest V2.** Firefox's MV3 background pages are unloaded when idle, which would drop the socket.
- **`world: "MAIN"` for `page.ts`.** Foundry's `game` object is not reachable from an isolated content script. Page code
  can see and forge those messages, so the pairing token stays in the background script.
- **Reads go through `access.ts`.** Foundry sends clients data the UI hides. Never return a document that skipped `canRead`.
- **No "run JavaScript" tool.** Text in the game is written by other people and could steer Claude; a fixed set of tools limits the damage.
- **Origin check plus token.** The Origin check stops websites; the token stops other extensions and programs.
