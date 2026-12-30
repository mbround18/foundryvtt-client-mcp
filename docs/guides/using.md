# What to ask

Ask in your own words. These are starting points.

## Build a character

- *"Show me my character and tell me what is missing."*
- *"Which Novice edges suit a getaway driver? Compare their requirements with my stats."*
- *"Find anything in the compendiums that mentions vehicles, and add the best two."*
- *"Add Fire Bolt and Mage Armor to my sheet."* In D&D 5e and Pathfinder 2e each spell goes under the class or spellcasting entry it
  fits. If more than one could take it, Claude has to choose, so say which you want.
- *"Rewrite my biography so it explains the scar."*

## Look up rules

- *"What do the rules say about cover?"* Claude searches the text of the journals in your compendiums.

## Play

- *"Roll Notice."*
- *"Shoot the guard with my pistol. If I hit with a raise, roll damage."* Claude marks the target for you, or you can mark it in Foundry.
- *"Apply that damage to the guard."* Claude works out Shaken and wounds from the guard's toughness. If a character with a benny
  would be wounded, it asks whether to soak first.
- *"Which outlaw is closest to me, and who is already hurt?"*
- *"I cast bolt at the guard."* Claude rolls the arcane skill and takes the power points off your sheet, or one if the power
  fails. Say so if you add power modifiers or more targets, because those cost extra. (Savage Worlds)
- *"Reload my pistol."* (Savage Worlds, with ammo management on)
- *"I drink my healing potion."* Claude takes it off your sheet and announces it in chat. In Savage Worlds its text says what it does.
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
- *"I drink my healing potion."*
- *"Make a Stealth check against DC 15."*
- *"Roll my death save."*

In D&D, Claude can also take levels for you, in one class or several:

- *"Level up my fighter. Ask me about anything I have to choose."*
- *"Take my first level of rogue."*
- *"Make me a level 1 wizard, and pick what suits a scholar."*

You get the average hit points unless you ask to roll. Nothing is saved until every choice is made, and *"undo that"* takes the
level back. Choose new spells afterwards, and swap earlier picks on the sheet. Claude tells you if your ability scores are too low
for a second class, but the game allows it.

In Pathfinder, *"level up my fighter"* works too, once the character has an ancestry, background and class. Claude goes through
the feats, skill increase and attribute boosts the level gives, and lists the feats you qualify for. To multiclass, ask for the
other class's dedication feat. Some prerequisites only a person can judge, so Claude tells you about those. New spells and spell
slots are up to you afterwards.

You can apply damage only to creatures you own, so as a player, leave that to the GM. The game counts resistances and temporary
hit points. A few things are left to you:

- Casting uses up the slot, focus points or daily use, and in D&D starts concentration. Spell areas and summoned creatures aren't
  placed on the map.
- In Pathfinder, a spell effect that asks you to choose something has to be dragged from the chat card onto the token.
- Scrolls, wands and other items that hold a spell are used from the sheet.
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

## Music and sounds

- *"Upload the songs in ~/Music/tavern and make a shuffled playlist of them at 30% volume."*
- *"Play the tavern playlist."* / *"Next track."* / *"Stop all sound."*
- *"Make a soundboard with these six effects."*

Everyone at the table hears what is played. If your own tab stays silent, click anywhere in it: browsers block sound until you do.

### Audio from YouTube

Foundry cannot play YouTube, so save the audio as a file first. [yt-dlp](https://github.com/yt-dlp/yt-dlp) does that; it needs
[ffmpeg](https://ffmpeg.org) to make an mp3. Download only what you have the right to use, such as your own uploads or tracks
whose licence allows it.

1. Save the audio:

   ```bash
   yt-dlp --no-playlist -x --audio-format mp3 -o "~/Music/foundry/%(title)s.%(ext)s" "<video address>"
   ```

   In Claude Code you can ask instead: *"Get the audio of this video with yt-dlp"*. It asks before running the command.
2. Then: *"Upload it to Foundry, add it to the Tavern playlist and loop it."*

If the download fails, update yt-dlp first. YouTube changes often and old versions stop working.

## Files

- *"What music is already on the server?"*
- *"Upload ~/art/mara.webp and use it as Mara's portrait and token."*
- *"Put these ten maps in a folder called maps/chapter-2."*

Claude can send audio, pictures and video from your computer, up to 90 MB each, and no other kind of file. Your GM has to allow you to
upload, and only a GM can make folders. Without a folder, files go to your world's `audio`, `image` or `video` folder. A name that is taken
gets a number, so nothing is replaced.

Foundry has no way to move, rename or delete files, so neither has Claude. Do that on the server itself.

## Macro bar

- *"Put my pistol on slot 1 and Notice macro on slot 2."*
- *"Clear page 3."*

Items become the same buttons as when you drag them there. A GM can also put macros on a player's bar.

## Players and modules

For the GM:

- *"Who plays whom?"*
- *"Add a player called Sam, make their colour green and give them Aldous."*
- *"Make Mara's player a trusted player."*
- *"Set a password for Sam."* Claude opens Foundry's window and you type the password there. Or press **Generate** for one
  like `Amber-Fable-Kiosk-Raven-Tulip-482`: it is copied so you can send it to the player, and set once you save the window. The
  button is there whenever you open that window yourself, too. The password never passes through Claude.
- *"Turn on Dice So Nice."* Modules it needs come along. Changing modules takes a reload for everyone, so Claude asks when.

Players can change their own colour, pronouns and character. New modules are installed on Foundry's setup screen, which Claude
cannot reach.

## Run the table

- *"Show the players the letter from the baron."*
- *"Take everyone to the cave."*
- *"Roll on the forest encounters table, only for me."*
- *"Pause the game."*

## Game settings

- *"Is ammo management on? Turn it on."*
- *"Which settings affect initiative?"*

Claude can change what you can change in Foundry's settings window, so world settings need a GM. Settings that look like passwords
or service keys stay hidden, and complex ones are left for you.

## Undo

*"Undo that"* reverses Claude's last change, and you can keep going back.

| Can be undone | Cannot |
| --- | --- |
| Edits, new and deleted documents, new or imported scenes, placed tokens, items added from compendiums, journal writing, settings, wounds, hit points and conditions from applied damage, used-up potions and other items, users and their colours and characters, macro bars, playlists, module choices | Chat, rolls, ammunition, bennies, statuses set by hand, token moves, combat turns, deleted folders and users, uploaded files, what was played or shown to players |

Claude remembers the last 50 changes until the tab reloads. If someone has changed the same thing since, it asks before
overwriting their work. A player who may not create a kind of document cannot get one back after deleting it.
