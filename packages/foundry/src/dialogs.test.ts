// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import { tools, type ToolName } from "@foundryvtt-client-mcp/contract";
import { runTool, type History } from "./index.ts";

class Sheet {}
let env: any;
let history: History;
let instances: Map<string, any>;
const call = (tool: ToolName, args: any = {}): Promise<any> => runTool(env, tool, tools[tool].input.parse(args), history);

function open(id: string, html: string, onPress: (label: string, app: any) => void = () => {}, app: any = {}) {
  const element = document.createElement("div");
  element.id = id;
  element.innerHTML = `<header><button data-action="close">X</button></header><div class="window-content">${html}</div>`;
  document.body.append(element);
  Object.assign(app, { id, title: `Title of ${id}`, element, rendered: true, hasFrame: true });
  app.close = vi.fn(async () => { app.rendered = false; instances.delete(id); element.remove(); });
  for (const b of element.querySelectorAll<HTMLElement>(".window-content button")) b.onclick = () => onPress(b.textContent!, app);
  instances.set(id, app);
  return app;
}

beforeEach(() => {
  document.body.innerHTML = "";
  history = [];
  instances = new Map();
  env = {
    game: { ready: true, user: {}, system: { id: "pf2e" }, settings: { menus: new Map() } },
    foundry: { applications: { instances, api: { DocumentSheetV2: Sheet } }, ui: { windows: {} } },
    CONFIG: {}, CONST: {},
  };
});

const FORM = `<p>Roll it?</p>
  <div><span>Bless</span><label><input type="checkbox"></label></div>
  <label>Bonus <input name="bonus" value="0"></label><input type="password" name="key" value="hunter2">
  <fieldset><legend>Penalty</legend><input type="radio" id="a" name="map" value="0" checked><label for="a">None</label>
  <input type="radio" id="b" name="map" value="-2"><label for="b">Second</label></fieldset>
  <label>Mode <select name="mode"><option value="pub">Public</option><option value="gm">GM only</option></select></label>
  <button type="button">Roll</button><button type="button">Roll</button>`;

test("reads a window, but not sheets or passwords", async () => {
  open("ask", FORM);
  open("sheet", "<button>Delete</button>", undefined, new Sheet());
  const { dialogs } = await call("list_dialogs");
  expect(dialogs).toHaveLength(1);
  expect(dialogs[0]).toMatchObject({
    window: "ask",
    buttons: ["Roll", "Roll (2)"],
    fields: [
      { label: "Bless", value: false },
      { label: "Bonus", value: "0" },
      { label: "Penalty", value: "None", options: ["None", "Second"] },
      { label: "Mode", value: "Public", options: ["Public", "GM only"] },
    ],
  });
  expect(JSON.stringify(dialogs)).not.toContain("hunter2");
});

test("fills in a window and presses the button", async () => {
  let sent: any;
  const app = open("ask", FORM, (_label, app) => {
    const get = (s: string) => app.element.querySelector(s);
    sent = [get("[type=checkbox]").checked, get("[name=bonus]").value, get("#b").checked, get("select").value];
    void app.close();
  });
  await expect(call("answer_dialog", { button: "Dance" })).rejects.toThrow('Buttons: Roll, Roll (2)');
  await expect(call("answer_dialog", { fields: { Mode: "Nobody" }, button: "Roll" })).rejects.toThrow("Public, GM only");
  await expect(call("answer_dialog", {})).rejects.toThrow("either a button");
  const answer = await call("answer_dialog", { fields: { Bless: true, Bonus: 2, Penalty: "Second", Mode: "gm only" }, button: "roll" });
  expect(answer).toMatchObject({ answered: "Title of ask", dialogs: [] });
  expect(sent).toEqual([true, "2", true, "gm"]);
  expect(app.close).toHaveBeenCalled();
  expect(history.at(-1)?.impossible).toBeTruthy();
  await expect(call("answer_dialog", { close: true })).rejects.toThrow("No window");
});

test("a call held up by a window says so, and its result comes with the answer", async () => {
  env.CONST.CHAT_MESSAGE_STYLES = { OOC: 1 };
  env.CONFIG.ChatMessage = {
    documentClass: {
      getSpeaker: () => ({}),
      create: () => new Promise((resolve) => open("sure", "<button>Yes</button>", (_l, app) => { void app.close(); resolve({ uuid: "ChatMessage.1" }); })),
    },
  };
  const held = await call("send_chat", { content: "hi" });
  expect(held).toMatchObject({ unfinished: expect.stringContaining("answer_dialog"), dialogs: [{ window: "sure", buttons: ["Yes"] }] });
  expect(await call("list_dialogs")).toMatchObject({ stillWaiting: ["send_chat"] });
  const answer = await call("answer_dialog", { button: "Yes" });
  expect(answer.finished).toMatchObject([{ tool: "send_chat" }]);
  expect(answer.finished[0].error).toBeUndefined();
  expect((await call("list_dialogs")).finished).toBeUndefined();
}, 15_000);

test("closes a window without pressing anything", async () => {
  const pressed = vi.fn();
  open("one", "<button>Go</button>", pressed);
  open("two", "<button>Go</button>", pressed);
  await expect(call("answer_dialog", { close: true })).rejects.toThrow("Say which window: one");
  expect(await call("answer_dialog", { window: "one", close: true })).toMatchObject({ dialogs: [{ window: "two" }] });
  expect(pressed).not.toHaveBeenCalled();
});
