import type { ToolHandlers, ToolName } from "@foundryvtt-client-mcp/contract";
import { htmlToText, stripSecrets } from "./data.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

/** A window that stays open this long during a call is waiting for a person. SWADE's card pickers get three seconds in combat.ts. */
const GRACE_MS = 4000;
const POLL_MS = 100;
const ANSWER_MS = 10_000;
const MAX_LISTED = 60;

type Call = { tool: ToolName; done?: { result: unknown } | { error: string } };
/** Calls that were answered early because a window held them up. They go on in the page. */
const heldUp = new Set<Call>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Older windows wrap theirs in jQuery. Not told apart by [0], which on a form is its first field. */
const elementOf = (app: any): HTMLElement | undefined => (app.element?.jquery ? app.element[0] : app.element) ?? undefined;
/** A form's own id can be hidden by a field called "id". */
const idOf = (app: any) => elementOf(app)!.getAttribute("id") ?? "";
const same = (a: unknown, b: unknown) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Open windows that ask something. Sheets, Foundry's own tools and settings menus have tools of their own, or are the user's business. */
function openDialogs({ foundry, game }: FoundryEnv): any[] {
  const { sidebar = {}, settings = {}, apps = {}, api = {} } = foundry.applications ?? {};
  const menus = [...(game.settings?.menus?.values() ?? [])].map((m: any) => m.type);
  const notAsking = [
    ...[sidebar, sidebar.apps ?? {}, settings, settings.menus ?? {}, apps].flatMap((group: object) => Object.values(group)),
    ...menus, api.DocumentSheetV2, foundry.appv1?.api?.DocumentSheet,
  ].filter((c) => typeof c === "function" && c.prototype);
  const newer = [...(foundry.applications?.instances?.values() ?? [])].filter((app: any) => app.hasFrame);
  const older = Object.values(foundry.ui?.windows ?? {});
  return [...new Set<any>([...newer, ...older])].filter(
    (app) => app.rendered && elementOf(app) && !notAsking.some((c) => app instanceof c),
  );
}

/** Svelecte, the searchable drop-down Pathfinder uses for long lists. Its choices exist only while it is open. */
const SEARCHABLE = ".svelecte";
const choicesIn = (control: Element) =>
  [...control.querySelectorAll<HTMLElement>(".sv_dropdown [data-pos]")].map((el) => ({ label: el.textContent!.trim(), el }));

async function toggleChoices(control: Element, open: boolean) {
  if (!!control.querySelector(".sv_dropdown.is-open") === open) return;
  control.querySelector<HTMLElement>("[data-action=toggle]")?.click();
  await sleep(POLL_MS);
}

const contentOf = (app: any) => elementOf(app)!.querySelector<HTMLElement>(".window-content") ?? elementOf(app)!;

function textOf(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const control of copy.querySelectorAll(`button, select, textarea, datalist, script, style, ${SEARCHABLE}`)) control.remove();
  return htmlToText(stripSecrets(copy.innerHTML));
}

/** Repeated labels get a number, so that each names one thing. */
function unique<T extends { label: string }>(list: T[]): T[] {
  const seen = new Map<string, number>();
  return list.map((entry) => {
    const n = (seen.get(entry.label.toLowerCase()) ?? 0) + 1;
    seen.set(entry.label.toLowerCase(), n);
    return n > 1 ? { ...entry, label: `${entry.label} (${n})` } : entry;
  });
}

function labelOf(input: any, content: Element): string {
  const own = [...content.querySelectorAll("label")].find((l) => input.id && l.htmlFor === input.id) ?? input.closest("label");
  const said = (own && textOf(own)) || input.getAttribute("aria-label") || input.getAttribute("placeholder");
  if (said) return said;
  // Often just the text of its row, as in Pathfinder's list of modifiers.
  for (let el = input.parentElement; el && el !== content; el = el.parentElement) {
    const text = textOf(el);
    if (text) return text.slice(0, 100);
  }
  return input.name || input.type || "field";
}

type Field = { label: string; name?: string; type: string; inputs: any[] };

function fieldsOf(app: any): Field[] {
  const content = contentOf(app);
  const inputs = [...content.querySelectorAll<any>("input, select, textarea")].filter(
    (i) => !i.disabled && !i.readOnly && !["hidden", "submit", "button", "reset", "file", "password"].includes(i.type),
  );
  const fields: Field[] = [];
  for (const input of inputs) {
    const group = input.type === "radio" && input.name && fields.find((f) => f.type === "radio" && f.name === input.name);
    const searchable = input.closest(SEARCHABLE);
    if (group) group.inputs.push(input);
    else if (searchable) fields.push({ label: labelOf(input, content), type: "searchable list", inputs: [searchable] });
    else {
      const legend = input.type === "radio" ? input.closest("fieldset")?.querySelector("legend")?.textContent.trim() : undefined;
      const label = input.type === "radio" ? legend || input.name || "choice" : labelOf(input, content);
      fields.push({ label, name: input.name || undefined, type: input.tagName === "SELECT" ? "select" : input.type || "text", inputs: [input] });
    }
  }
  return unique(fields);
}

const optionsOf = ({ type, inputs }: Field, content: Element): { label: string; value: string; el: any }[] =>
  type === "radio"
    ? inputs.map((el) => ({ label: labelOf(el, content), value: el.value, el }))
    : type === "select" ? [...inputs[0].options].map((el: any) => ({ label: el.textContent.trim(), value: el.value, el })) : [];

function valueOf(field: Field, content: Element) {
  const [input] = field.inputs;
  if (field.type === "checkbox") return input.checked;
  if (field.type === "radio") return optionsOf(field, content).find((o) => o.el.checked)?.label ?? null;
  if (field.type === "searchable list") return [...input.querySelectorAll(".in-selection")].map((el: any) => el.textContent.trim()).join(", ") || null;
  if (field.type !== "select") return input.value;
  const chosen = optionsOf(field, content).filter((o) => o.el.selected).map((o) => o.label);
  return input.multiple ? chosen : (chosen[0] ?? null);
}

function buttonsOf(app: any): { label: string; el: HTMLElement }[] {
  const all = contentOf(app).querySelectorAll<any>("button, input[type=submit], input[type=button], [role=button], a[data-action], a[data-button]");
  const usable = [...all].filter((b) => !b.disabled && !b.closest(SEARCHABLE) && b.checkVisibility?.() !== false);
  return unique(usable.map((el) => ({
    label: htmlToText(el.innerHTML) || el.value || el.getAttribute("aria-label") || el.dataset.tooltip || el.title || el.dataset.action || "button",
    el,
  })));
}

async function describe(app: any) {
  const content = contentOf(app);
  const buttons = buttonsOf(app).map((b) => b.label);
  const fields: object[] = [];
  for (const field of fieldsOf(app)) {
    const [control] = field.inputs;
    if (field.type === "searchable list") await toggleChoices(control, true);
    const options = (field.type === "searchable list" ? choicesIn(control) : optionsOf(field, content)).map((o) => o.label);
    if (field.type === "searchable list") await toggleChoices(control, false);
    fields.push({ label: field.label, type: field.type, value: valueOf(field, content), options: options.length ? options.slice(0, MAX_LISTED) : undefined });
  }
  return {
    window: idOf(app),
    title: app.title,
    text: textOf(content).slice(0, 1500),
    fields: fields.slice(0, MAX_LISTED),
    buttons: buttons.slice(0, MAX_LISTED),
    notListed: Math.max(0, fields.length - MAX_LISTED) + Math.max(0, buttons.length - MAX_LISTED) || undefined,
  };
}

/** Every window described, one at a time as drop-downs open and close along the way. */
async function describeAll(apps: any[]) {
  const all = [];
  for (const app of apps) all.push(await describe(app));
  return all;
}

async function setField(field: Field, wanted: unknown, content: Element) {
  const [input] = field.inputs;
  const announce = () => ["input", "change"].forEach((type) => input.dispatchEvent(new input.ownerDocument.defaultView.Event(type, { bubbles: true })));
  if (field.type === "checkbox") {
    if (typeof wanted !== "boolean") throw new Error(`"${field.label}" takes true or false.`);
    if (input.checked !== wanted) input.click();
    return;
  }
  if (field.type === "searchable list") {
    const search = input.querySelector("input");
    const type = async (text: string) => {
      search.value = text;
      search.dispatchEvent(new input.ownerDocument.defaultView.Event("input", { bubbles: true }));
      await sleep(2 * POLL_MS);
    };
    await toggleChoices(input, true);
    await type(String(wanted)); // Long lists show only the part in view until they are narrowed down.
    const choice = choicesIn(input).find((c) => same(c.label, wanted));
    if (choice) return choice.el.click();
    await type("");
    const labels = choicesIn(input).map((c) => c.label).slice(0, MAX_LISTED);
    await toggleChoices(input, false);
    throw new Error(`"${field.label}" has no option "${wanted}". Options: ${labels.join(", ")}. No button was pressed.`);
  }
  if (field.type !== "radio" && field.type !== "select") {
    input.value = String(wanted);
    return announce();
  }
  const options = optionsOf(field, content);
  const picked = (Array.isArray(wanted) ? wanted : [wanted]).map((w) => {
    const option = options.find((o) => same(o.label, w)) ?? options.find((o) => same(o.value, w));
    if (!option) throw new Error(`"${field.label}" has no option "${w}". Options: ${options.map((o) => o.label).join(", ")}. No button was pressed.`);
    return option;
  });
  if (picked.length !== 1 && !input.multiple) throw new Error(`"${field.label}" takes one option.`);
  if (field.type === "radio") return picked[0]!.el.click();
  for (const o of options) o.el.selected = picked.includes(o);
  announce();
}

/** What held-up calls came to. Each is told once. */
function finished() {
  const done = [...heldUp].filter((c) => c.done);
  for (const call of done) heldUp.delete(call);
  return done.length ? done.map(({ tool, done }) => ({ tool, ...done })) : undefined;
}

/** Wait for a tool, but not for as long as a person may take to answer a window it opened. */
export async function untilHeldUp(env: FoundryEnv, tool: ToolName, start: () => unknown): Promise<unknown> {
  const before = new Set(openDialogs(env));
  const call: Call = { tool };
  const work = (async () => start())();
  const settled = work.then(
    (result) => void (call.done = { result }),
    (error) => void (call.done = { error: error instanceof Error ? error.message : String(error) }),
  );
  let since: number | undefined;
  while (!call.done) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([settled, new Promise((resolve) => (timer = setTimeout(resolve, POLL_MS)))]);
    clearTimeout(timer);
    if (call.done) break;
    const opened = openDialogs(env).filter((app) => !before.has(app));
    if (!opened.length) since = undefined;
    else if (Date.now() - (since ??= Date.now()) >= GRACE_MS) {
      heldUp.add(call);
      return {
        unfinished: `${tool} has not finished: Foundry opened a window that needs an answer. Do not call ${tool} again. Use answer_dialog, which also returns the result.`,
        dialogs: await describeAll(opened),
      };
    }
  }
  return work;
}

export function dialogHandlers(env: FoundryEnv, undo: ReturnType<typeof recorder>): Pick<ToolHandlers, "list_dialogs" | "answer_dialog"> {
  const report = async () => ({
    dialogs: await describeAll(openDialogs(env)),
    stillWaiting: heldUp.size ? [...heldUp].filter((c) => !c.done).map((c) => c.tool) : undefined,
    finished: finished(),
  });

  return {
    list_dialogs: report,

    async answer_dialog({ window: id, fields, button, close }) {
      const open = openDialogs(env);
      const app = id ? open.find((a) => idOf(a) === id) : open.length === 1 ? open[0] : undefined;
      if (!app) {
        const names = open.map((a) => `${idOf(a)} (${a.title})`).join(", ");
        throw new Error(open.length ? `Say which window: ${names}.` : "No window is waiting for an answer.");
      }
      if (close === (button !== undefined)) throw new Error("Give either a button to press or close: true.");
      const title = app.title;
      const forCall = [...heldUp].some((c) => !c.done);

      const findButton = () => {
        const all = buttonsOf(app);
        const found = all.find((b) => same(b.label, button));
        if (!found) throw new Error(`"${title}" has no button "${button}". Buttons: ${all.map((b) => b.label).join(", ")}.`);
        return found.el;
      };
      const findField = (label: string) => {
        const all = fieldsOf(app);
        const found = all.find((f) => same(f.label, label)) ?? all.find((f) => f.name === label);
        if (!found) throw new Error(`"${title}" has no field "${label}". Fields: ${all.map((f) => f.label).join(", ") || "none"}.`);
        return found;
      };

      if (close) await app.close();
      else {
        for (const label of Object.keys(fields)) findField(label);
        for (const [label, value] of Object.entries(fields)) {
          await setField(findField(label), value, contentOf(app));
          await sleep(POLL_MS); // Some windows draw themselves again after each change.
        }
        findButton().click();
      }

      // The window may stay open, lead to another, or let a held-up call finish.
      const deadline = Date.now() + ANSWER_MS;
      const before = new Set(open);
      let quietSince = Date.now();
      while (Date.now() < deadline) {
        await sleep(POLL_MS);
        const now = openDialogs(env);
        const calls = [...heldUp];
        if (forCall && !now.includes(app) && calls.every((c) => c.done)) break;
        const settledHere = now.includes(app) || now.some((a) => !before.has(a)) || !forCall;
        if (!settledHere) quietSince = Date.now();
        else if (Date.now() - quietSince >= 1000) break;
      }
      if (!close && !forCall) undo.recordImpossible(`answering "${title}"`, "what a window does is not tracked.");
      return { answered: title, stillOpen: openDialogs(env).includes(app) || undefined, ...(await report()) };
    },
  };
}
