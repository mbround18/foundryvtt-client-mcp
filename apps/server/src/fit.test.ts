import { expect, test } from "vitest";
import { describeCuts, fit } from "./fit.ts";

const MAX = 45_000;

test("a result that is short enough is untouched", () => {
  const result = { name: "Mira", items: [1, 2] };
  expect(fit(result)).toEqual({ text: JSON.stringify(result), cuts: [] });
  expect(fit(undefined).text).toBe("null");
});

test("a long text is cut and says where to go on, and everything small stays", () => {
  const story = 'She said "no".\n'.repeat(10_000);
  const { text, cuts } = fit({ data: { name: "Mira", system: { level: 3, story } } });
  const { data } = JSON.parse(text);
  expect(text.length).toBeLessThan(MAX);
  expect(text.length).toBeGreaterThan(MAX / 2);
  expect(data).toMatchObject({ name: "Mira", system: { level: 3 } });
  const [{ path, shown, of }] = cuts as any;
  expect({ path, of }).toEqual({ path: "data.system.story", of: story.length });
  expect(data.system.story).toBe(`${story.slice(0, shown)}…`);
  expect(describeCuts("get_document", cuts)).toContain(`\nsystem.story: first ${shown} of ${story.length}`);
});

test("every entry of a list keeps its name when there is room, and otherwise the first ones do", () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ _id: `id${i}`, name: `Item ${i}`, system: { description: "x".repeat(5_000) } }));
  const some = JSON.parse(fit({ items: items(60) }).text);
  expect(some.items.map((i: any) => i.name)).toEqual(items(60).map((i) => i.name));
  const many = fit({ items: items(1_000) });
  const { length } = JSON.parse(many.text).items;
  expect(length).toBeGreaterThan(50);
  expect(many.cuts).toContainEqual({ path: "items", shown: length, of: 1_000 });
});

test("it always fits, with the list of what was cut", () => {
  const wide = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`system.some.long.path.${i}`, `value ${i}`]));
  const deep = Array.from({ length: 200 }).reduce<object>((inner, _, i) => ({ [`k${i}`]: inner, text: '"'.repeat(900) }), {});
  for (const result of [wide, deep, "🎲".repeat(60_000), [wide, deep], Array(40_000).fill(1)]) {
    const { text, cuts } = fit(result);
    expect(() => JSON.parse(text)).not.toThrow();
    expect(cuts.length).toBeGreaterThan(0);
    expect(text.length + describeCuts("get_document", cuts).length).toBeLessThan(MAX + 1);
  }
  // Half an emoji would throw here.
  expect(() => encodeURIComponent(JSON.parse(fit("🎲".repeat(60_000)).text))).not.toThrow();
});
