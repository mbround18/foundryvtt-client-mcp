import { expect, test } from "vitest";
import { gamePages, siteOf } from "./sites.ts";

test("asks for the whole site, without path or port", () => {
  expect(siteOf("https://vtt.example.com/game?x=1")).toBe("https://vtt.example.com/*");
  expect(siteOf("http://localhost:30000/join")).toBe("http://localhost/*");
});

test("refuses pages that are not websites", () => {
  expect(() => siteOf("about:addons")).toThrow();
  expect(() => siteOf("file:///etc/passwd")).toThrow();
});

test("covers the game with and without a route prefix", () => {
  expect(gamePages("https://vtt.example.com/*")).toEqual([
    "https://vtt.example.com/game*",
    "https://vtt.example.com/*/game*",
  ]);
});
