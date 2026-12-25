# What to ask

Ask in your own words. These are starting points.

## Build a character

- *"Show me my character and tell me what is missing."*
- *"Which Novice edges suit a getaway driver? Compare their requirements with my stats."*
- *"Find anything in the compendiums that mentions vehicles, and add the best two."*
- *"Rewrite my biography so it explains the scar."*

## Look up rules

- *"What do the rules say about cover?"* Claude searches the text of the journals in your compendiums.

## Play

- *"Roll Notice."*
- *"Shoot the guard with my pistol. If I hit with a raise, roll damage."* Claude marks the target for you, or you can mark it in Foundry.
- *"Apply that damage to the guard."* Claude works out Shaken and wounds from the guard's toughness. If a character with a benny
  would be wounded, it asks whether to soak first.
- *"Which outlaw is closest to me, and who is already hurt?"*
- *"Reload my pistol."* (Savage Worlds, with ammo management on)
- *"I'm prone."*
- *"Whose turn is it?"*
- *"Say in character that we should leave."*

Rolls from the sheet work in Savage Worlds, D&D 5e and Pathfinder 2e; bennies are for Savage Worlds. In other systems, give Claude
the formula: *"roll 1d20+5"*.

Your sheet's modifiers are counted for you. Situational ones, such as an edge that only applies in the dark, are left out and
listed, so you can say when one applies. For anything else, say so: *"with -4 for the called shot"*. Attacks roll one shot; use the
sheet for a higher rate of fire.
To reroll with a benny, click the reroll button on the chat card.

### D&D 5e and Pathfinder 2e

- *"Attack the bandit with my longsword, two-handed, with advantage."*
- *"Roll the damage and apply it."*
- *"Cast Fireball with a 4th-level slot, roll a save for each goblin, and apply half to those who make it."*
- *"Cast Bless on Mara and Aldous."*
- *"Chromatic Orb at the ogre, cold damage."*
- *"Make a Stealth check against DC 15."*
- *"Roll my death save."*

You can apply damage only to creatures you own, so as a player, leave that to the GM. The game counts resistances and temporary
hit points. A few things are left to you:

- Casting uses up the slot, focus points or daily use, and in D&D starts concentration. Spell areas and summoned creatures aren't
  placed on the map.
- In Pathfinder, a spell effect that asks you to choose something has to be dragged from the chat card onto the token.
- D&D doesn't count conditions, range or cover by itself, so tell Claude when you have advantage or a penalty.
- In Pathfinder, say if it's your second or third attack this turn. Characters at 0 hit points aren't marked as dying until you ask.

## Run a fight

As the GM, on creatures from your world or straight from a compendium:

- *"Make a battle map, put Redline on the left and four thugs on the right, and start combat."*
- *"Hide two of the thugs."*
- *"Next turn."*
- *"End the fight."*

New maps are plain and open. Players stay where they are until you ask to bring them over. For a map with artwork, import a
map file, or make the scene in Foundry, open it, and ask Claude to place the tokens.

In Savage Worlds, a character with Level Headed or Quick picks an action card in a Foundry window, and Claude waits for that
before starting the round.

## Pop-up windows

Foundry and its game systems sometimes ask something in a window, such as which bonus to add or which option a feat gives. Claude
can read these windows, fill them in and press their buttons:

- *"What is that window asking?"*
- *"Close all of those."*
- *"Pick longsword and confirm."*

If something Claude does opens a window, it answers from what you asked for, and checks with you when the choice is yours. Sheets,
Foundry's own settings windows and password fields are left alone. What a window does cannot always be undone.

## Import a map file

- *"Import ~/maps/Outriders.dd2vtt and put my group by the gate."*

This brings in the artwork, walls, doors and lights from a `.dd2vtt`, `.df2vtt` or `.uvtt` file on your computer, up to 100 MB.
Dungeondraft and many map shops make them. If the file has no lights, the whole map is lit.

It works when your game has the
[Universal Battlemap Importer](https://foundryvtt.com/packages/dd-import) module turned on and you may create scenes and upload
files. Claude is offered the tool only then, so if it says it cannot import maps, check those first.

Undo removes the scene, but the picture stays in your world's folder.

## Game settings

- *"Is ammo management on? Turn it on."*
- *"Which settings affect initiative?"*

Claude can change what you can change in Foundry's settings window, so world settings need a GM. Settings that look like passwords
or service keys stay hidden, and complex ones are left for you.

## Undo

*"Undo that"* reverses Claude's last change, and you can keep going back.

| Can be undone | Cannot |
| --- | --- |
| Edits, new and deleted documents, new or imported scenes, placed tokens, items added from compendiums, journal writing, settings, wounds, hit points and conditions from applied damage | Chat, rolls, ammunition, bennies, statuses set by hand, token moves, combat turns, deleted folders |

Claude remembers the last 50 changes until the tab reloads. If someone has changed the same thing since, it asks before
overwriting their work. A player who may not create a kind of document cannot get one back after deleting it.
