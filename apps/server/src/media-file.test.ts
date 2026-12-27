import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { readMedia, uploadAll } from "./media-file.ts";

const dir = mkdtempSync(join(tmpdir(), "foundry-mcp-media-"));
afterAll(() => rmSync(dir, { recursive: true }));
const file = (name: string, content = "hi") => {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
};

test("reads a sound and sends no folder names", async () => {
  expect(await readMedia(file("Tavern Song.MP3"))).toEqual({ name: "Tavern Song.MP3", data: "aGk=" });
});

test("refuses anything that is not media", async () => {
  for (const name of ["id_rsa", ".env", "notes.txt", "song.mp3.json", "constructor", "x.constructor"]) {
    await expect(readMedia(file(name))).rejects.toThrow("cannot be uploaded");
  }
  await expect(readMedia(file("empty.ogg", ""))).rejects.toThrow("is empty");
  await expect(readMedia(join(dir, "none.ogg"))).rejects.toThrow("There is no file");
});

test("one bad file does not stop the others", async () => {
  const paths = [file("a.ogg"), file("b.txt"), file("c.png")];
  const { uploaded, failed } = await uploadAll(paths, async ({ name }) => ({ path: `audio/${name}` }));
  expect(uploaded).toEqual([{ from: "a.ogg", path: "audio/a.ogg" }, { from: "c.png", path: "audio/c.png" }]);
  expect(failed).toMatchObject([{ name: "b.txt" }]);
  await expect(uploadAll([paths[1]!], async () => ({}))).rejects.toThrow("cannot be uploaded");
});
