# Claude for Foundry VTT

**Build characters, write lore and run fights in Foundry VTT by talking to Claude.**

[![Latest release](https://img.shields.io/github/v/release/mbround18/foundryvtt-client-mcp)](https://github.com/mbround18/foundryvtt-client-mcp/releases/latest)
[![Licence](https://img.shields.io/github/license/mbround18/foundryvtt-client-mcp)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/xpkrjV3dRJ)

![A tavern fight in Foundry: five tokens on a map, with a pistol shot and its damage in chat](docs/images/fight.png)

A small Firefox extension connects your own logged-in game tab to Claude. Claude plays with your permissions, on the sites
you allow, and your GM installs nothing.

## What it does

### Runs the fight

> *"Put Mara and Aldous on the left, Captain Voss and two thugs on the right, and start combat. Mara shoots the captain."*

As the GM, have Claude make a map, place the tokens, deal initiative and run the turns. In Savage Worlds, D&D 5e and
Pathfinder 2e, attacks and damage roll from the character sheet with its own modifiers and are taken off whoever was hit.

### Builds your character

> *"Make Mara a smuggler who is good with boats and pistols, and write her a biography."*

![Mara Quill's character sheet, with her attributes and skills filled in](docs/images/character.png)

Claude searches the compendiums you can see, compares edges against your stats, and adds skills, gear and powers.

### Writes your lore

> *"Write a journal for the Rusty Lantern: who drinks there, and what nobody says aloud."*

![A journal page about the Rusty Lantern tavern, linked to two characters](docs/images/journal.png)

Journals can link to your characters, and Claude can revise them as the story moves on.

### And at the table

- **Import maps** with their walls, doors and lights, if your game has the
  [Universal Battlemap Importer](docs/guides/using.md#import-a-map-file) module
- **Look up rules** in the journals of your compendiums: *"What do the rules say about cover?"*
- **Talk and roll:** read chat, speak in character, roll dice, move your token
- **Set the mood:** [upload music](docs/guides/using.md#music-and-sounds) and pictures, build playlists, play and stop them
- **Manage the game** as the GM: players, their colours and characters, modules, scenes, handouts and pausing
- **Fill your macro bar** with items and macros
- **Change settings** you have access to: *"Turn ammo management on."*
- **Undo** Claude's edits step by step, without overwriting someone else's newer change

See [what to ask](docs/guides/using.md) for more.

## Get started

You need Firefox 140+, Node 22+, Claude Code and a Foundry v14 game.

1. Open [`claude-for-foundry.xpi`](https://github.com/mbround18/foundryvtt-client-mcp/releases/latest/download/claude-for-foundry.xpi) in Firefox and accept the install.
2. Add the server to Claude Code:

   ```bash
   mkdir -p ~/.local/share/foundryvtt-client-mcp
   curl -fLo ~/.local/share/foundryvtt-client-mcp/server.mjs \
     https://github.com/mbround18/foundryvtt-client-mcp/releases/latest/download/foundryvtt-client-mcp.mjs
   claude mcp add --scope user foundry -- node ~/.local/share/foundryvtt-client-mcp/server.mjs
   ```

3. Log in to your game until you see the map, then click the extension's icon and choose **Allow on this site**.
4. Start a new Claude session and say *"Show me my character."*

The [setup guide](docs/guides/setup.md) has more detail and troubleshooting.

## Does it work with my game?

| | Any game system | D&D 5e, Pathfinder 2e | Savage Worlds (SWADE) |
| --- | :---: | :---: | :---: |
| Characters, journals, compendiums, settings, undo | ✓ | ✓ | ✓ |
| Chat, dice formulas, tokens, maps, combat turns | ✓ | ✓ | ✓ |
| Players, modules, music, files, macro bar | ✓ | ✓ | ✓ |
| Skill, attack and damage rolls from the sheet | | ✓ | ✓ |
| Saving throws, death saves and recovery checks | | ✓ | |
| Damage applied with resistances, and healing | | ✓ | |
| Spells cast with slots, upcasting and their effects | | ✓ | |
| Wounds, Shaken and soak rolls from damage | | | ✓ |
| Bennies and weapon reloads | | | ✓ |

## What it can and can't touch

```
Claude <-- MCP --> local server <-- WebSocket on 127.0.0.1 --> Firefox extension <--> your Foundry tab
```

- It can do what you can do in Foundry, and nothing more. Documents, secrets and rolls hidden from you are hidden from Claude.
- It reaches only the sites you allow, and the server listens only on your own computer.
- What Claude reads from the game goes to Anthropic as part of your conversation.
- Edits are live, and chat, rolls and token moves can't be undone. Tell your table you are using it.

## More

Questions or ideas? Join the [Discord](https://discord.gg/xpkrjV3dRJ). Developers: see [CONTRIBUTING.md](CONTRIBUTING.md).

Licensed under [BSD 3-Clause](LICENSE). Generated passwords use the [EFF's short word list](https://www.eff.org/dice) ([CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/)), minus one word. Not affiliated with Foundry Gaming, Pinnacle Entertainment Group or Anthropic.
