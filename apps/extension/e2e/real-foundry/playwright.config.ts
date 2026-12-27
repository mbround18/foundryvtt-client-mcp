import { defineConfig } from "@playwright/test";

const system = process.env.FOUNDRY_SYSTEM ?? "swade";

export default defineConfig({
  testDir: ".",
  testMatch: ["gm.spec.ts", ...(system === "swade" ? ["play.spec.ts", "screenshots.spec.ts"] : [`${system}.spec.ts`])],
  globalSetup: "./setup.ts",
  // One world and one Gamemaster login, so tests take turns.
  workers: 1,
  timeout: 60_000,
  outputDir: "../../../../dist/real-foundry",
  use: {
    baseURL: "http://localhost:30300",
    viewport: { width: 1600, height: 900 },
    screenshot: "only-on-failure",
    // Foundry's map needs WebGL, which headless Chromium only has in software.
    launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
});
