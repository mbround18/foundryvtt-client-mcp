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

The extension tells you when there is a new version; see [Updating](#updating).

## 3. Connect

1. Open Foundry in Firefox, log in and join the game. You must be in the game itself, not on the login page.
2. Click the extension's icon, then **Allow on this site**, and accept Firefox's question. This is needed once per site.
3. Start a new Claude session. The popup says **Connected**.

Then try: *"Check my Foundry status and show me my character."* More ideas are in [what to ask](using.md).

## Updating

**The extension:** Firefox updates it by itself. To get a new version now, open `about:addons` and choose **Check for Updates**
from the gear menu.

**The server:** it looks for a newer [release](https://github.com/mbround18/foundryvtt-client-mcp/releases) when it starts and about
once an hour in use. The extension's icon then says **new**: open the popup and press **Update server**. The new version runs
from your next Claude session, or once you reconnect it with `/mcp`. Claude can tell you about an update but cannot install one.

**Another version:** the popup always shows which server is running. The newest is chosen for you. Choose any other from the menu, for example to go back
to an older one if a new one gives you trouble, and press the button. An older version keeps being offered the newest one.
The menu has the signed releases, so 0.1.2 and later. It needs a server newer than 0.1.2.

A version is installed only if the developer signed it with a key that is not on GitHub, and the download must match that
signature. If the popup says an update was refused, do not download that release by hand either.

Set `FOUNDRY_MCP_AUTO_UPDATE` for the server to change this: `on` installs signed updates without asking, `off` never looks for them by itself; the
menu in the popup still works. With `on`, a server you took back to an older version updates again the next time it starts.

Versions 0.1.1 and older cannot do this, so download those once more by hand. This also helps if an update fails to install:

```bash
curl -fLo ~/.local/share/foundryvtt-client-mcp/server.mjs \
  https://github.com/mbround18/foundryvtt-client-mcp/releases/latest/download/foundryvtt-client-mcp.mjs
```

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
| You are on Foundry's login page | Join the game in that tab. Foundry returns you there when it restarts or your login ends |
| Reload your Foundry tab | Reload it. This can be needed after the extension updates |
| Log in to your Foundry game in a tab | Log in and join the game, and choose **Allow on this site** if you have not yet; then reload the tab |

The server's version and updates need only a running Claude session, not an open game.

Several Claude sessions can use the game at once; they share the connection. To stop using a site, remove its permission
in `about:addons`. To change the port, set `FOUNDRY_MCP_PORT` for the server and the same port in the popup.

## Checking a release yourself

Every signed release has `release.json`, with the checksums, and `release.json.sig`. In a folder with those and the server file:

```bash
curl -fLO https://raw.githubusercontent.com/mbround18/foundryvtt-client-mcp/main/docs/release-signers
ssh-keygen -Y verify -f release-signers -I mbround18 -n release@mbround18 -s release.json.sig < release.json
sha256sum foundryvtt-client-mcp.mjs   # compare with release.json
```

The extension is not listed there, because Mozilla signs it and Firefox checks that.
