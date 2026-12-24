# Claude for Foundry VTT

Build your character, write lore and play in Foundry VTT by talking to Claude. A small Firefox extension connects
your own logged-in game tab to a local MCP server, so Claude can do what you can do and nothing more. The extension reaches only the sites you allow. The GM installs nothing.

```
Claude <-- MCP --> local server <-- WebSocket on 127.0.0.1 --> Firefox extension <--> your Foundry tab
```

- **Characters:** search the compendiums you can see, add edges, gear and powers, edit stats and biography
- **Lore:** write and revise journals
- **Table:** read chat, talk in character, roll dice, move your token

Needs Firefox 140+, Node 22+ and Foundry v14. Works with any game system; built with Savage Worlds (SWADE) in mind.

Start with the [setup guide](docs/guides/setup.md). Developers: see [CONTRIBUTING.md](CONTRIBUTING.md).
Not affiliated with Foundry Gaming or Anthropic. Questions? Join the [Discord](https://discord.gg/xpkrjV3dRJ). Licensed under [BSD 3-Clause](LICENSE).
