import { expect, test } from "vitest";
import { gamePages, isPage, siteOf } from "./sites.ts";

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

test("tells the game and the login page from others", () => {
  for (const path of ["/game", "/prefix/game/", "/game?x=1"]) expect(isPage(`https://vtt.example.com${path}`, "game")).toBe(true);
  for (const path of ["/games", "/join", "/game/x"]) expect(isPage(`https://vtt.example.com${path}`, "game")).toBe(false);
  expect(isPage("https://vtt.example.com/join", "join")).toBe(true);
});
