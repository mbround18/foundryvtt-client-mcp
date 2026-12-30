# Contributing

## Layout

| Path | Role |
| --- | --- |
| `packages/contract` | The tools (names, descriptions, zod inputs) and the wire messages. Everything else depends on this. |
| `packages/bridge` | Loopback WebSocket: request matching, timeouts. Knows nothing of MCP or Foundry. |
| `packages/foundry` | One handler per tool, run against Foundry's globals, which are passed in so tests can fake them. |
| `packages/release-signing` | Checks the signatures of releases. Knows nothing of Foundry; meant to move to the shared repository and PAWS. |
| `apps/server` | Thin: exposes the contract over MCP stdio and calls the bridge. |
| `apps/extension` | Thin: `background` (socket) → `content` (relay) → `page` (Foundry's own JS world). |

To add a tool, add it to `packages/contract/src/tools.ts`; the type checker then requires a handler in
`packages/foundry/src/handlers.ts` (Savage Worlds rules go in `swade.ts`; `d20.ts` holds the tools that `dnd5e.ts` and `pf2e.ts` share). If it changes documents, record the change with `undo.ts`. Bump `PROTOCOL_VERSION` if a wire
message changes in a way the other side cannot ignore.

A tool that needs a Foundry module, game system, role or permission gets a `feature` in `tools.ts`, and the `canUse` table in
`packages/foundry/src/features.ts` says whether this user has it in the open game. Claude sees the tool only while they do.
What depends on the target, such as owning an actor, is checked by the tool when it is called.

## Running from source

```bash
pnpm install
pnpm build
```

Sessions started in this repository use the built server through `.mcp.json`. For the extension, open
`about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick `apps/extension/dist/manifest.json`.
Firefox forgets temporary add-ons when it restarts.

## Checks

`make check` runs the unit tests, build, end-to-end test, type check and extension lint. `make ci` runs them in
containers through [PAWS](https://github.com/mbround18/paws), as GitHub Actions does. The end-to-end test drives your installed Firefox
headlessly against a stand-in Foundry page. It uses Selenium because Playwright cannot install Firefox extensions.

### Against real Foundry

`pnpm test:foundry` plays through real Foundry with Playwright, on your computer only. It needs Docker, your own licence and:

1. The Linux build of Foundry v14 from your foundryvtt.com account, unzipped into `~/.cache/foundryvtt-client-mcp/app`.
2. `pnpm --filter @foundryvtt-client-mcp/extension exec playwright install chromium`
3. The first time, `scripts/real-foundry.sh start`, then your licence key and the licence agreement at <http://localhost:30300/license>.

The script downloads the game system and the Universal Battlemap Importer module. Each run starts a new world on a port only your computer can reach, and deletes the previous one. Playwright
runs the extension's page script directly in Chromium. This never runs in CI: do not commit or publish Foundry or a licence key.

It tests one game system per run: Savage Worlds, or `FOUNDRY_SYSTEM=dnd5e pnpm test:foundry` or `FOUNDRY_SYSTEM=pf2e pnpm test:foundry`.

To try one of your own maps, set `FOUNDRY_E2E_MAP` to its path; the result is pictured in `dist/imported-map.png`.

`pnpm test:release` goes through an update as a player would, with the same disposable Foundry and a real Firefox: it installs the
signed releases from GitHub, joins the game, updates the extension to this checkout, logs out, and updates the server from the popup.
It uses Selenium, because Playwright cannot install extensions in Firefox. Run it before each release, and after publishing
with `PUBLISHED=1`, which goes from the release before to the newest one. The test browsers cannot reach port 30117, so your own session is safe.

`SCREENSHOTS=1 pnpm test:foundry screenshots` retakes the pictures in `docs/images`.

### How well Claude copes

`apps/extension/e2e/usability` puts what people really type ("Who is hurt?", "Level up my fighter") to Claude against the same test
Foundry, and reports whether it got it right and how many calls, errors and tokens it took. Run `pnpm build` first, then:

```sh
FOUNDRY_SYSTEM=dnd5e node apps/extension/e2e/usability/measure.ts                       # this version
FOUNDRY_SYSTEM=dnd5e node apps/extension/e2e/usability/measure.ts ../old/apps/server/dist/index.mjs   # an older one
```

It uses your own Claude account, so run it when a change is meant to help Claude, not on every commit. Answers differ from run to run:
trust a clear difference, not a small one. `MODEL` picks another model. Full answers go to `dist/usability`.

## Releasing

Run `pnpm test:release` first; CI cannot, as it has no Foundry licence. Then run the **Release** workflow and choose which part of the version to raise. It runs CI, has Mozilla sign the extension
(unlisted, so it does not appear in their store) and drafts a GitHub Release. Tick **dry run** to only build the files.

It needs two repository secrets, `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, from
[addons.mozilla.org](https://addons.mozilla.org/developers/addon/api/key/). Versions come from the release tags; the ones in
`package.json` only label local builds. If drafting the release fails after signing, re-run only the failed job, because Mozilla
refuses to sign the same version twice.

To try the packaging locally: `VERSION=v0.0.1 scripts/package-in-container.sh`.

**Then sign and publish it**, on your own computer with PAWS v0.0.1-prerelease.66 or newer. The workflow stops at a draft, which nobody is offered:

```bash
export GITHUB_TOKEN=$(gh auth token)
paws release sign --tag v1.2.3 --dry-run   # only rebuild and compare
paws release sign --tag v1.2.3 --key ~/.ssh/mbround18-release --publish
paws release verify --tag v1.2.3
```

It checks that the tagged commit is signed, rebuilds it as `paws.toml` says, and signs only the files that come out the same as on
GitHub. The extension and `updates.json` cannot be rebuilt, so `verify` names them without checking them. A published release can no
longer be signed; release a new version instead. **Never put that key in GitHub or CI:** it is what protects users if the
GitHub account is taken over. The trusted public keys are in `packages/release-signing/src/index.ts` and
`docs/release-signers`, and `paws.toml` has them for `sign` and `verify`. To replace one, first ship a release that lists the new key, signed with an old one.

Firefox updates extensions by itself, while users choose when to update the server, so the two will often differ. Bump
`PROTOCOL_VERSION` only when an older server really cannot work. An update only installs if the new file answers `--version`
with the release's number, so keep that working, and keep the file's name in the release: `apps/server/src/update.ts` looks for it.

## Decisions

- **Manifest V2.** Firefox's MV3 background pages are unloaded when idle, which would drop the socket.
- **`world: "MAIN"` for `page.ts`.** Foundry's `game` object is not reachable from an isolated content script. Page code
  can see and forge those messages.
- **Reads go through `access.ts`.** Foundry sends clients data the UI hides. Never return a document that skipped `canRead`.
- **No "run JavaScript" tool.** Text in the game is written by other people and could steer Claude; a fixed set of tools limits the damage.
- **Optional tools come from the page.** Only the tab knows which modules are on and what the user may do, so it reports features when
  it opens and whenever they change, and the server shows or hides tools to match. This is for clarity, not safety: every tool
  still checks, and so does Foundry.
- **The server reads map files, not Claude.** They run to 50 MB. Only map extensions are accepted, so it is not a way to
  read other files.
- **Undo history lives in the page.** It holds the last 50 changes and dies with the tab. Undo refuses when a later edit would be lost.
- **Game rules stay in the game system.** The tools call the system's own roll methods, so its modifiers are never copied here.
- **The user allows sites at runtime.** One signed build works for everyone. Firefox's permission list is the only record.
- **One session owns the port.** Later ones connect to it as clients and one takes over when it exits. They are told apart
  from browsers by having no Origin header.
- **The user installs server updates.** The button is in the popup, and the background script takes that message from the popup
  only, so neither Claude's tools nor a game page can press it.
- **Any signed version can be installed, older ones too.** GitHub's list of releases only fills the popup's menu. What is installed must be
  signed as the version the user chose. Nothing goes back to an older version unless the user picks it.
- **Origin check, no pairing token.** The Origin check stops websites. Other local programs and extensions could connect;
  that risk is accepted to keep setup simple.
