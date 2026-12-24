import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname } from "node:path";
import { mapFile, type MapFile } from "@foundryvtt-client-mcp/contract";

const TYPES = [".dd2vtt", ".df2vtt", ".uvtt"];
const MAX_BYTES = 100 * 1024 * 1024;

/** Load a Universal VTT file. Anything that is not one is refused, so no other file can be sent to the game this way. */
export async function readMap(path: string): Promise<{ path: string; map: MapFile }> {
  if (!TYPES.includes(extname(path).toLowerCase())) throw new Error(`Only ${TYPES.join(", ")} files can be imported.`);
  const file = path.replace(/^~(?=\/)/, homedir());
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new Error(`There is no file at ${path}.`);
  if (info.size > MAX_BYTES) {
    throw new Error(`${basename(file)} is ${Math.round(info.size / 1024 / 1024)} MB; the limit is 100 MB. Export it at a lower resolution.`);
  }
  let map: MapFile;
  try {
    map = mapFile.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    throw new Error(`${basename(file)} is not a Universal VTT map, or it is damaged.`);
  }
  // The game has no use for the folders on the user's computer.
  return { path: basename(file), map };
}
