import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { readMap } from "./map-file.ts";

const dir = mkdtempSync(join(tmpdir(), "foundry-mcp-map-"));
afterAll(() => rmSync(dir, { recursive: true }));
const file = (name: string, content: unknown) => {
  const path = join(dir, name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
};
const resolution = { map_size: { x: 4, y: 3 }, pixels_per_grid: 50 };

test("reads a map, fills in what the exporter left out, and sends no folder names", async () => {
  const path = file("Camp.DD2VTT", { resolution, image: "aGk=", line_of_sight: [[], [{ x: 0, y: 0 }, { x: 1, y: 0 }]] });
  const { path: sent, map } = await readMap(path);
  expect(sent).toBe("Camp.DD2VTT");
  expect(map).toMatchObject({ portals: [], lights: [], resolution: { map_origin: { x: 0, y: 0 } } });
  expect(map.line_of_sight).toHaveLength(1);
});

test("refuses anything that is not a map", async () => {
  await expect(readMap(file("secrets.json", "{}"))).rejects.toThrow("Only .dd2vtt");
  await expect(readMap(file("fake.uvtt", "{}"))).rejects.toThrow("not a Universal VTT map");
  await expect(readMap(file("broken.uvtt", "{"))).rejects.toThrow("not a Universal VTT map");
  await expect(readMap(join(dir, "none.uvtt"))).rejects.toThrow("There is no file");
});
