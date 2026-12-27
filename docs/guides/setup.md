# Setup

## 1. Install the extension

Download `claude-for-foundry.xpi` from the
[latest release](https://github.com/mbround18/foundryvtt-client-mcp/releases/latest) and open it in Firefox
(**File > Open File**, or drag it onto a window). Firefox keeps it up to date.

## 2. Add the server to Claude Code

The server is one file, and needs Node 22 or later:

```bash
mkdir -p ~/.local/share/foundryvtt-client-mcp
curl -fLo ~/.local/share/foundryvtt-client-mcp/server.mjs \
  https://github.com/mbround18/foundryvtt-client-mcp/releases/latest/download/foundryvtt-client-mcp.mjs
claude mcp add --scope user foundry -- node ~/.local/share/foundryvtt-client-mcp/server.mjs
```

It does not update itself; see [Updating](#updating).

## 3. Connect

1. Open your game in Firefox.
2. Click the extension's icon, then **Allow on this site**, and accept Firefox's question. This is needed once per site.
3. Start a new Claude session. The popup says **Connected**.

Then try: *"Check my Foundry status and show me my character."* More ideas are in [what to ask](using.md).

## Updating

**The extension:** Firefox updates it by itself. To get a new version now, open `about:addons` and choose **Check for Updates**
from the gear menu.

**The server:** download it again when there is a [new release](https://github.com/mbround18/foundryvtt-client-mcp/releases).
Claude tells you when it is older than your extension.

```bash
curl -fLo ~/.local/share/foundryvtt-client-mcp/server.mjs \
  https://github.com/mbround18/foundryvtt-client-mcp/releases/latest/download/foundryvtt-client-mcp.mjs
```

Then reconnect it with `/mcp` in Claude Code, or start a new session.

## Good to know

- Claude has your permissions. If you cannot create journals, neither can it; ask your GM to allow it.
- Hidden documents, unrevealed secret blocks and blind roll results are kept from Claude.
- Chat, rolls and token moves are visible to the table. Tell your group you are using it.
- Edits are live. Ask Claude to undo one; [what can be undone](using.md#undo).
- Some items open a choice window in Foundry when added. Claude can [answer it](using.md#pop-up-windows), or you can in the tab.
- The server can read map files (`.dd2vtt`, `.df2vtt`, `.uvtt`), audio, pictures and video that you ask Claude to import or upload, and no other
  kind of file.
- Passwords never pass through Claude. You type them in Foundry's own window, or have the extension generate one there.
- Game content Claude reads is sent to Anthropic as part of your conversation.

## Troubleshooting

| Popup says | Do this |
| --- | --- |
| Waiting for Claude | Start a Claude session with the server added |
| Refused by the server | Update the extension and the server, or choose **Save and connect** if another browser took over |
| Open your Foundry game in a tab | Join the game, and choose **Allow on this site** if you have not yet; then reload the tab |

Several Claude sessions can use the game at once; they share the connection. To stop using a site, remove its permission
in `about:addons`. To change the port, set `FOUNDRY_MCP_PORT` for the server and the same port in the popup.
