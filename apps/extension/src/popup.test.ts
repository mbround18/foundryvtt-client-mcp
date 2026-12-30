// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import type { ServerInfo } from "@foundryvtt-client-mcp/contract";
import type { FromPopup, Report } from "./messages.ts";

const html = readFileSync(join(import.meta.dirname, "../static/popup.html"), "utf8");
const sent: FromPopup[] = [];
let report: Report;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  sent.length = 0;
  document.body.innerHTML = /<body>([\s\S]*)<script/.exec(html)![1]!;
  vi.stubGlobal("browser", {
    runtime: { connect: () => {}, sendMessage: async (message: FromPopup) => (sent.push(message), report) },
    storage: { local: { get: async (defaults: object) => defaults } },
    tabs: { query: async () => [] },
  });
});

async function open(server?: Omit<ServerInfo, "type">) {
  report = server ? { state: "connected", server: { type: "server", ...server } } : { state: "no-tab" };
  await import("./popup.ts");
  await vi.advanceTimersByTimeAsync(10);
}
async function becomes(server: Omit<ServerInfo, "type">) {
  report = { state: "connected", server: { type: "server", ...server } };
  await vi.advanceTimersByTimeAsync(1_000);
}
const text = (id: string) => document.getElementById(id)!.textContent;
const menu = () => document.getElementById("version") as HTMLSelectElement;
const button = () => document.getElementById("install") as HTMLButtonElement;
const date = "2027-01-04";
const list = ["0.1.4", "0.1.3", "0.1.2"].map((version) => ({ version, date }));

test("shows the section and the button while nothing is connected", async () => {
  await open();
  expect(text("update-title")).toBe("Server: not connected");
  expect([button().disabled, menu().disabled]).toEqual([true, true]);
});

test("shows the running version, asks once for the others, and names what the button does", async () => {
  await open({ version: "0.1.3", versions: { list: [] } });
  expect(text("update-title")).toBe("Server 0.1.3");
  expect(button().disabled).toBe(true);
  await becomes({ version: "0.1.3", versions: { list } });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(sent.filter((m) => m.type === "list_versions")).toHaveLength(1);
  expect([menu().value, button().disabled, button().textContent]).toEqual(["0.1.4", false, "Update server"]);
  for (const [version, action, hint] of [["0.1.3", "Reinstall 0.1.3", ""], ["0.1.2", "Switch to 0.1.2", "Older than"], ["0.1.4", "Update server", ""]] as const) {
    menu().value = version;
    menu().dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect([menu().value, button().textContent]).toEqual([version, action]);
    expect(text("update-hint")).toContain(hint);
  }
  button().click();
  expect(sent.at(-1)).toEqual({ type: "install_update", version: "0.1.4" });
  await becomes({ version: "0.1.3", versions: { list }, update: { state: "installing", version: "0.1.4", date } });
  expect(button().disabled).toBe(true);
  await becomes({ version: "0.1.3", versions: { list }, update: { state: "installed", version: "0.1.4", date } });
  expect([text("update-title"), button().textContent]).toEqual(["Server 0.1.4 is installed", "Reinstall 0.1.4"]);
});

test("a server up to 0.1.2, which knows no list, can still be updated", async () => {
  await open({ version: "0.1.2" });
  expect(text("update-hint")).toContain("too old for the menu");
  expect([menu().textContent, button().disabled]).toEqual(["Not available", true]);
  await becomes({ version: "0.1.2", update: { state: "available", version: "0.1.4", date } });
  expect([menu().value, button().disabled, button().textContent]).toEqual(["0.1.4", false, "Update server"]);
  expect(text("update-hint")).toBe("");
  expect(text("update-trust")).toContain("Signed by the developer");
});

test("says to reconnect when the session runs a build from before the menu", async () => {
  await open({ version: "0.1.0-dev" });
  expect(text("update-hint")).toContain("Reconnect it with /mcp");
  expect([menu().textContent, button().textContent, button().disabled]).toEqual(["Not available", "Install latest", true]);
});

test("warns that a build from source is replaced, and shows why a version was not installed", async () => {
  await open({ version: "0.1.0-dev", versions: { list, problem: "0.1.3 was not installed." } });
  expect([menu().value, button().textContent]).toEqual(["0.1.4", "Install latest (0.1.4)"]);
  expect(text("update-hint")).toContain("built from source");
  expect(text("update-problem")).toBe("0.1.3 was not installed.");
});

test("offers versions on the login page, and says to join the game", async () => {
  await open();
  expect(text("update-hint")).toContain("Start a Claude session");
  report = { state: "login", server: { type: "server", version: "0.1.3", versions: { list } } };
  await vi.advanceTimersByTimeAsync(1_000);
  expect(text("status")).toContain("login page");
  expect([menu().value, button().disabled]).toEqual(["0.1.4", false]);
  report = { state: "reload" };
  await vi.advanceTimersByTimeAsync(1_000);
  expect(text("status")).toContain("Reload");
});
