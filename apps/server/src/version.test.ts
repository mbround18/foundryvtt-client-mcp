import { expect, test } from "vitest";
import { updateNotice } from "./version.ts";

test("speaks up only when the server is the older one", () => {
  expect(updateNotice("0.1.9", "0.1.10")).toMatch(/server is version 0\.1\.9, but their browser extension is 0\.1\.10/);
  expect(updateNotice("0.1.9", "0.1.10", "0.1.10")).toMatch(/updated itself from 0\.1\.9 to 0\.1\.10.*reconnect/);
  expect(updateNotice("0.1.10", "0.1.10")).toBeUndefined();
  expect(updateNotice("0.2.0", "0.1.10")).toBeUndefined();
});

test("says nothing for a build from the repository, or an extension that does not give its version", () => {
  expect(updateNotice("0.1.0-dev", "0.2.0")).toBeUndefined();
  expect(updateNotice("0.1.0", undefined)).toBeUndefined();
});
