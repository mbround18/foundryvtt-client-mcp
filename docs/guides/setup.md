# Setup

## 1. Build

```bash
pnpm install
pnpm build
```

## 2. Add the server to Claude Code

Sessions started in this repository pick it up from `.mcp.json`; approve the `foundry` server when Claude asks.

To use it from any folder instead, run this in the repository:

```bash
claude mcp add --scope user foundry -- node "$PWD/apps/server/dist/index.mjs"
```

## 3. Load the extension

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick
`apps/extension/dist/manifest.json`. Firefox forgets temporary add-ons when it restarts.

To keep it installed, sign it for your own use with free API keys from
[addons.mozilla.org](https://addons.mozilla.org/developers/addon/api/key/). This uploads the extension to Mozilla
but does not list it publicly. Set `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, then run
`pnpm --filter @foundryvtt-client-mcp/extension run sign` and open the resulting `.xpi` in Firefox.

## 4. Connect

Open your game (reload the tab if it was already open), then start a new Claude session. The extension connects by
itself; click its icon and the popup says **Connected**.

Then try: *"Check my Foundry status and show me my character."*

## Using another site

Edit `apps/extension/sites.json`, for example `["https://vtt.example.com/game"]`, rebuild, and reload the extension.

## Good to know

- Claude has your permissions. If you cannot create journals, neither can it; ask your GM to allow it.
- Hidden documents, unrevealed secret blocks and blind roll results are kept from Claude.
- Chat, rolls and token moves are visible to the table. Tell your group you are using it.
- Edits are live. Claude gets the old values back with each edit, so you can ask it to undo one.
- Some items open a choice window in Foundry when added. Answer it in the tab within 30 seconds, or Claude reports a timeout.
- Game content Claude reads is sent to Anthropic as part of your conversation.

## Troubleshooting

| Popup says | Do this |
| --- | --- |
| Waiting for Claude | Start a Claude session with the server added |
| Refused by the server | Rebuild and reload the extension, or choose **Save and connect** if another browser took over |
| Open your Foundry game in a tab | Join the game; reload the tab if it was open before you loaded the extension |

Only one Claude session can use the game at a time. A second one says the port is in use until the first closes.
To change the port, set `FOUNDRY_MCP_PORT` for the server and the same port in the popup.
