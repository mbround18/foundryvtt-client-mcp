import { searchedBy } from "./search.ts";
import { expect, test } from "vitest";
import { updateNotice } from "./version.ts";

test("speaks up only when the server is the older one", () => {
  expect(updateNotice("0.1.9", "0.1.10")).toMatch(/server is version 0\.1\.9, but their browser extension is 0\.1\.10/);
  const update = { version: "0.1.10", date: "2027-01-04" };
  expect(updateNotice("0.1.9", undefined, { state: "available", ...update })).toMatch(/0\.1\.10.*is available.*Only they can/);
  expect(updateNotice("0.1.9", "0.1.10", { state: "installed", ...update })).toMatch(/0\.1\.10.*is installed.*reconnect/);
  expect(updateNotice("0.1.9", "0.1.10", { state: "blocked", problem: "Refused." })).toMatch(/Refused.*stays at 0\.1\.9/);
  expect(updateNotice("0.1.10", "0.1.10")).toBeUndefined();
  expect(updateNotice("0.2.0", "0.1.10")).toBeUndefined();
});

test("says nothing for a build from the repository, or an extension that does not give its version", () => {
  expect(updateNotice("0.1.0-dev", "0.2.0")).toBeUndefined();
  expect(updateNotice("0.1.0", undefined)).toBeUndefined();
});

test("extensions from before lists of names get one name at a time, and always a limit", async () => {
  const asked: any[] = [];
  const send = async (args: any) => (asked.push([args.query, args.limit]), { total: 1, results: [args.query] });
  const names = { query: ["Fire Bolt", "Mage Armor"], offset: 0 };
  const answer = { searches: names.query.map((query) => ({ query, total: 1, results: [query] })) };
  for (const old of ["0.1.3", undefined]) expect(await searchedBy(old, names, send)).toEqual(answer);
  expect(asked.splice(0)).toEqual([["Fire Bolt", 10], ["Mage Armor", 10], ["Fire Bolt", 10], ["Mage Armor", 10]]);
  await searchedBy("0.1.3", { query: "Bolt" }, send);
  // A build from the repository calls itself 0.1.0; the released one sent no version.
  for (const now of ["0.1.4", "0.1.0"]) await searchedBy(now, names, send);
  expect(asked).toEqual([["Bolt", 50], [names.query, 10], [names.query, 10]]);
  await expect(searchedBy("0.1.3", { query: "Bolt", offset: 50 }, send)).rejects.toThrow("Update the extension");
});
