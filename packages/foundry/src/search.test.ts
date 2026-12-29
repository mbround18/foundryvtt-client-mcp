import { expect, test } from "vitest";
import { near, rank } from "./search.ts";

const order = (query: string, names: string[]) =>
  names.filter((n) => rank(n, query) !== undefined).sort((a, b) => rank(a, query)! - rank(b, query)!);

test("words match in any order, whatever the accents, punctuation and small words", () => {
  for (const [name, query] of [
    ["Potion of Healing", "healing potion"],
    ["Healing Potion (Minor)", "Potion of Healing"],
    ["Hempen Rope (50 ft.)", "rope hempen"],
    ["Hunter’s Mark", "hunters mark"],
    ["Señor Dragón", "senor dragon"],
    ["Longsword +1", "+1 longsword"],
    ["Longsword", "long sword"],
    ["Fire Bolt", "firebolt"],
    ["Anything", ""],
  ]) expect(rank(name!, query!), `${query} in ${name}`).toBeDefined();
  expect(rank("Potion of Climbing", "healing potion")).toBeUndefined();
  expect(rank("Anything", "+")).toBeUndefined();
  expect(rank(undefined, "x")).toBeUndefined();
});

test("the closest name comes first", () => {
  expect(order("rope", ["Europe", "Silk Rope", "Rope of Climbing", "Rope"])).toEqual(["Rope", "Rope of Climbing", "Silk Rope", "Europe"]);
  expect(order("chain mail", ["Mail, Chain", "Chain Mail +1", "Chain Mail"])).toEqual(["Chain Mail", "Mail, Chain", "Chain Mail +1"]);
  expect(order("chainmail", ["Chain Mail +1", "Chain Mail"])[0]).toBe("Chain Mail");
  expect(order("healing potion", ["Potion of Superior Healing", "Potion of Healing"])[0]).toBe("Potion of Healing");
});

test("near names allow for typing mistakes and a word too many", () => {
  const names = ["Fireball", "Fire Bolt", "Chain Mail", "Chain Shirt", "Rope"].map((name) => ({ name }));
  const found = (query: string) => near(names, query).map((n) => n.name);
  expect(found("Firebal")).toEqual(["Fireball"]);
  expect(found("Fierball")).toEqual(["Fireball"]);
  expect(found("chain mail armor")).toEqual(["Chain Mail"]);
  expect(found("ropes")).toEqual(["Rope"]);
  expect(found("zzz")).toEqual([]);
  expect(found("")).toEqual([]);
  expect(near(Array.from({ length: 9 }, () => ({ name: "Rope" })), "ropes")).toHaveLength(5);
});
