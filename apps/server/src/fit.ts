/** Claude Code shows Claude only the first 2,000 characters of a result over 50,000, so anything longer is lost. */
const MAX_CHARS = 45_000;
/** Kept free for the list of what was cut. */
const REPORT_CHARS = 5_000;
const MAX_LISTED = 20;
/** Below this, a value says too little to be worth showing. */
const MIN_ROOM = 40;
/** What each entry of a list gets at least. The rest of the list goes when there is not enough for all. */
const MIN_ENTRY = 300;

/** `shown` and `of` count characters of a text, or entries of a list. Without `shown`, all of it is missing. */
export type Cut = { path: string; shown?: number; of: number };
/** The parts of a call that say where its answer starts. */
export type Asked = { paths?: string[]; offset?: number };

const size = (value: unknown) => JSON.stringify(value)?.length ?? 0;

function cutText(text: string, room: number): string {
  let end = Math.min(text.length, room);
  // Quotes and line breaks take two characters once written as JSON.
  while (end > 0 && size(text.slice(0, end)) + 1 > room) end = Math.floor(end * 0.9);
  // Not through the middle of an emoji.
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
  return text.slice(0, end);
}

function shrink(value: any, room: number, path: string, cuts: Cut[]): any {
  if (size(value) <= room) return value;
  if (typeof value === "string") {
    const text = cutText(value, room);
    cuts.push({ path, shown: text.length, of: value.length });
    return `${text}…`;
  }

  const isList = Array.isArray(value);
  let keys = Object.keys(value);
  if (isList) {
    let left = room - 2;
    const all = keys.length;
    const end = value.findIndex((entry: unknown) => (left -= Math.min(size(entry), MIN_ENTRY) + 1) < 0);
    if (end >= 0) keys = keys.slice(0, end);
    if (keys.length < all) cuts.push({ path, shown: keys.length, of: all });
  }

  // Small values first: what they leave of their share goes to the large ones.
  const kept = new Map<string, unknown>();
  const bySize = keys.map((key) => ({ key, chars: size(value[key]) })).sort((a, b) => a.chars - b.chars);
  let left = room - 2;
  for (const [i, { key, chars }] of bySize.entries()) {
    const label = isList ? 1 : size(key) + 2;
    const share = Math.floor(left / (bySize.length - i)) - label;
    const at = path ? `${path}.${key}` : key;
    if (share < Math.min(chars, MIN_ROOM)) {
      cuts.push({ path: at, of: chars });
      continue;
    }
    const part = shrink(value[key], share, at, cuts);
    kept.set(key, part);
    left -= size(part) + label;
  }
  const inOrder = keys.filter((key) => kept.has(key)).map((key) => [key, kept.get(key)] as const);
  return isList ? inOrder.map(([, part]) => part) : Object.fromEntries(inOrder);
}

/** A search that lost results goes on from the last one shown, not from where its page would have ended. */
function correctNextOffset(shrunk: any, cuts: Cut[], offset: number) {
  for (const { path, shown } of cuts) {
    const found = path.match(/^(?:searches\.(\d+)\.)?results$/);
    if (!found || shown === undefined) continue;
    const search = found[1] ? shrunk.searches[found[1]] : shrunk;
    if (search.total !== undefined) search.nextOffset = offset + shown;
  }
}

/** A result as text. One that is too long keeps its shape and small values, and loses the most from its largest parts. */
export function fit(result: unknown, { offset = 0 }: Asked = {}): { text: string; cuts: Cut[] } {
  const text = JSON.stringify(result) ?? "null";
  if (text.length <= MAX_CHARS) return { text, cuts: [] };
  const cuts: Cut[] = [];
  const shrunk = shrink(result, MAX_CHARS - REPORT_CHARS, "", cuts);
  correctNextOffset(shrunk, cuts, offset);
  return { text: JSON.stringify(shrunk), cuts };
}

/** Tells Claude what is missing and how to read it. */
export function describeCuts(tool: string, cuts: Cut[], { paths = [], offset = 0 }: Asked = {}): string {
  const isDocument = tool === "get_document";
  const largest = cuts.sort((a, b) => b.of - (b.shown ?? 0) - (a.of - (a.shown ?? 0))).slice(0, MAX_LISTED);
  // The one path read from an offset came without its start, so what is counted here is too low by that much.
  const from = isDocument && offset ? `data.${paths[0]}` : undefined;
  const list = largest.map(({ path, shown, of }) => {
    if (path === from && shown !== undefined) return `${paths[0]}: up to ${offset + shown} of ${offset + of}`;
    const at = from && path.startsWith(`${from}.`) ? path.slice(from.length + 1).replace(/^\d+/, (i) => `${offset + Number(i)}`) : undefined;
    const whole = at === undefined ? path : `${from}.${at}`;
    const name = (isDocument ? whole.replace(/^(data|calculated)\./, "") : whole).slice(0, 150) || "result";
    return shown === undefined ? `${name}: left out` : `${name}: first ${shown} of ${of}`;
  });
  if (cuts.length > list.length) list.push(`and ${cuts.length - list.length} smaller parts`);
  const more = isDocument
    ? "To read one, ask for it alone in paths, with the same expand; offset continues a text or list from the first number given here."
    : "To see more, narrow the call, go on from nextOffset if there is one, or read one document with get_document.";
  return `The call worked, but its result was too long, so parts are cut short or left out. Never save a cut text back, and do not repeat a change.\n${more}\n${list.join("\n")}`;
}
