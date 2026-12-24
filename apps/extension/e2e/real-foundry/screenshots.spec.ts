// Makes the pictures in the README: SCREENSHOTS=1 pnpm test:foundry screenshots
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Run } from "./game.ts";

test.skip(!process.env.SCREENSHOTS, "only when asked for");

const pictures = join(import.meta.dirname, "../../../../docs/images");
const people = "icons/environment/people";
const create = (run: Run, documentName: string, data: object, parentUuid?: string) =>
  run("create_document", { documentName, data, parentUuid });

test("a tavern fight", async ({ page, run }) => {
  const actor = (name: string, type: string, img: string, disposition: number, wounds = 0) =>
    create(run, "Actor", {
      name, type, img: `${people}/${img}.webp`,
      system: { attributes: { agility: { die: { sides: 8 } }, vigor: { die: { sides: 8 } } }, wounds: { value: wounds }, bennies: { value: 3 } },
      prototypeToken: { name, disposition, displayName: 50, texture: { src: `${people}/${img}.webp` }, ring: { enabled: true } },
    });
  const mara = await actor("Mara Quill", "character", "archer", 1);
  const brother = await actor("Brother Aldous", "character", "cleric-orange", 1);
  const captain = await actor("Captain Voss", "npc", "infantry-armored", -1);
  const thug = await actor("Dockside Thug", "npc", "spearfighter", -1);

  const { results } = await run("search_compendiums", { query: "Shooting", type: "skill" });
  await run("add_from_compendium", { actorUuid: mara.uuid, sourceUuids: [results[0].uuid] });
  const pistol = await create(run, "Item", {
    name: "Flintlock Pistol", type: "weapon",
    system: { damage: "2d6+1", range: "10/20/40", rangeType: 1, ap: 1, shots: 1, currentShots: 1, equipStatus: 4, actions: { trait: "Shooting" } },
  }, mara.uuid);
  // Everything on the sheet comes from the free entries that ship with the system.
  const wanted = { skill: ["Fighting", "Boating", "Intimidation", "Thievery"], edge: ["Alertness", "Marksman", "Steady Hands"], hindrance: ["Curious", "Loyal"] };
  const sources: string[] = [];
  for (const [type, names] of Object.entries(wanted)) {
    for (const name of names) {
      const { results } = await run("search_compendiums", { query: name, type });
      sources.push(results.find((r: any) => r.name.startsWith(name)).uuid);
    }
  }
  await run("add_from_compendium", { actorUuid: mara.uuid, sourceUuids: sources });
  const dice: Record<string, number> = { Shooting: 12, Boating: 10, Fighting: 6, Intimidation: 6, Notice: 8, Stealth: 8, Thievery: 6, Athletics: 6 };
  for (const item of (await run("get_document", { uuid: mara.uuid, expand: ["items"] })).data.items) {
    if (item.type === "skill" && dice[item.name]) {
      await run("update_document", { uuid: `${mara.uuid}.Item.${item._id}`, changes: { "system.die.sides": dice[item.name] } });
    }
  }
  await run("update_document", {
    uuid: mara.uuid,
    changes: {
      "system.attributes.smarts.die.sides": 6, "system.attributes.spirit.die.sides": 8, "system.attributes.strength.die.sides": 6,
      "system.details.species.name": "Human", "system.details.archetype": "Smuggler",
      "system.details.biography.value": `<p>Mara ran the night tide for six years and never lost a crate. Then her brother's ship went out on a clear evening and only the bell came back.</p>
        <p>She still has the bell. She drinks where Captain Voss drinks, sits facing the door, and is running out of polite questions.</p>`,
    },
  });

  await run("write_journal", {
    name: "The Rusty Lantern",
    pages: [{
      name: "The Rusty Lantern",
      content: `<p>Smoke, spilled ale and a hearth that never goes out. Dockhands drink here because nobody asks questions, and
        smugglers drink here for the same reason.</p><h2>Who you'll meet</h2><ul>
        <li><strong>Old Hesk</strong>, the owner, who owes @UUID[${captain.uuid}]{Captain Voss} more than money.</li>
        <li>@UUID[${mara.uuid}]{Mara Quill}, who is looking for her brother's ship.</li></ul>
        <h2>What nobody says aloud</h2><p>The cellar floods at high tide, and the barrels down there are never wet.</p>`,
    }],
  });

  const map = `data:image/svg+xml;base64,${readFileSync(join(import.meta.dirname, "tavern.svg")).toString("base64")}`;
  const scene = await run("create_scene", { name: "The Rusty Lantern", columns: 24, rows: 14 });
  await page.evaluate(
    async ({ uuid, map }) => {
      const world = globalThis as any;
      const file = new File([await (await fetch(map)).blob()], "tavern.svg", { type: "image/svg+xml" });
      const { path } = await world.foundry.applications.apps.FilePicker.implementation.upload("data", `worlds/${world.game.world.id}`, file, {}, { notify: false });
      const doc = world.fromUuidSync(uuid);
      await doc.updateEmbeddedDocuments("Level", doc.levels.map((l: any) => ({ _id: l.id, background: { src: path } })));
      await world.canvas.draw(doc);
    },
    { uuid: scene.uuid, map },
  );

  const at = (a: any, column: number, row: number) => ({ actorUuid: a.uuid, column, row });
  const { placed } = await run("place_tokens", {
    tokens: [at(mara, 7, 7), at(brother, 6, 9), at(captain, 14, 6), at(thug, 13, 8), at(thug, 15, 9)],
  });
  const tokens = placed.map((t: any) => t.uuid);
  await run("start_combat", { tokenUuids: tokens });
  await run("target_tokens", { tokenUuids: [tokens[2]] });
  await run("send_chat", { actorUuid: captain.uuid, style: "ic", content: "You should have stayed on your ship, Quill." });
  const shot = await run("roll_trait", { actorUuid: mara.uuid, weaponUuid: pistol.uuid });
  if (shot.total >= 4) await run("roll_damage", { itemUuid: pistol.uuid, raise: shot.total >= 8 });

  const shoot = async (name: string, wait: number) => {
    await page.waitForTimeout(wait);
    // The welcome tour of a new world can open late.
    await page.evaluate(`
      foundry.nue.Tour.activeTour?.exit();
      document.querySelectorAll("#notifications li, #notifications .notification").forEach((n) => n.remove());
    `);
    await page.waitForTimeout(500);
    await expect(page.locator(".tour:visible, #tooltip.tour:visible")).toHaveCount(0);
    await page.screenshot({ path: join(pictures, `${name}.png`) });
  };
  await page.evaluate(`
    game.messages.filter((m) => m.whisper.length).forEach((m) => m.delete());
    ui.sidebar.changeTab("chat", "primary"); ui.sidebar.expand();
    canvas.animatePan({ x: 1150, y: 760, scale: 0.72, duration: 0 });
  `);
  await shoot("fight", 2500);
  await page.evaluate(`ui.sidebar.changeTab("combat", "primary")`);
  await page.waitForTimeout(600);
  await page.evaluate(`game.journal.getName("The Rusty Lantern").sheet.render(true)`);
  await shoot("journal", 1500);
  await page.evaluate(`game.journal.getName("The Rusty Lantern").sheet.close(); game.actors.getName("Mara Quill").sheet.render({ force: true, position: { width: 860, height: 850, left: 400, top: 25 } })`);
  await shoot("character", 1500);
});
