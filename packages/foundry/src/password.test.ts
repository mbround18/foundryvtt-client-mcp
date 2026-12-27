import { expect, test } from "vitest";
import { makePassword } from "./password.ts";

test("generated passwords are five capitalised words and three digits, and differ", () => {
  const made = Array.from({ length: 200 }, makePassword);
  for (const password of made) expect(password).toMatch(/^([A-Z][a-z]{2,4}-){5}\d{3}$/);
  expect(new Set(made).size).toBe(200);
});
