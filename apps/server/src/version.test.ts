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
