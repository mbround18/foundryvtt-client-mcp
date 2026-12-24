# Claude for Foundry VTT

Build your character, write lore and play in Foundry VTT by talking to Claude. A small Firefox extension connects
your own logged-in game tab to a local MCP server, so Claude can do what you can do and nothing more. The extension reaches only the sites you allow. The GM installs nothing.

![A tavern fight in Foundry, set up with these tools: tokens on a map, a pistol shot and its damage in chat](docs/images/fight.png)

```
Claude <-- MCP --> local server <-- WebSocket on 127.0.0.1 --> Firefox extension <--> your Foundry tab
```

- **Characters:** search the compendiums you can see by name, text or rank, add edges, gear and powers, edit stats and biography
- **Lore:** write and revise journals
- **Table:** read chat, talk in character, roll dice, move your token, follow the combat order
- **Fights (GM):** lay out a battle map, place tokens, deal initiative and run the turns
- **Savage Worlds:** roll skills, attacks and damage from your sheet, with its modifiers and ammunition
- **Settings:** find and change the game settings you have access to
- **Second thoughts:** undo what Claude changed, step by step

![A journal about the tavern, beside the turn order](docs/images/journal.png)

Needs Firefox 140+, Node 22+ and Foundry v14. Works with any game system, with extra tools for Savage Worlds (SWADE).

Start with the [setup guide](docs/guides/setup.md), then see [what to ask](docs/guides/using.md). Developers: see [CONTRIBUTING.md](CONTRIBUTING.md).
Not affiliated with Foundry Gaming or Anthropic. Questions? Join the [Discord](https://discord.gg/xpkrjV3dRJ). Licensed under [BSD 3-Clause](LICENSE).
