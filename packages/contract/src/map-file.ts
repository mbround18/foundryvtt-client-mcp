import { z } from "zod";

const point = z.object({ x: z.number(), y: z.number() });

/** The parts of a Universal VTT file that make a scene. Exporters leave out lists they have nothing for. */
export const mapFile = z.object({
  resolution: z.object({
    map_origin: point.default({ x: 0, y: 0 }),
    map_size: z.object({ x: z.number().positive(), y: z.number().positive() }),
    pixels_per_grid: z.number().positive(),
  }),
  line_of_sight: z
    .array(z.array(point))
    .default([])
    .transform((walls) => walls.filter((w) => w.length > 1)),
  portals: z.array(z.object({ position: point, bounds: z.tuple([point, point]), closed: z.boolean().default(true) })).default([]),
  lights: z
    .array(z.object({ position: point, range: z.number(), intensity: z.number().default(1), color: z.string().default("ffffffff") }))
    .default([]),
  image: z.string().min(1).describe("Base64"),
});
export type MapFile = z.output<typeof mapFile>;
