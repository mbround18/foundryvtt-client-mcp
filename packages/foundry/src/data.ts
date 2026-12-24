type Obj = Record<string, unknown>;

export const isPlainObject = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length > 0;

export function getPath(source: unknown, path: string): unknown {
  return path.split(".").reduce<any>((at, key) => at?.[key], source);
}

/**
 * Values under `path` that the game works out itself and that differ from the saved ones, as dot paths. Only plain
 * values, and never through another document, which this user might not be allowed to read.
 */
export function calculated(live: any, saved: unknown, path: string, clean: <T>(value: T) => T): Obj {
  const found: Obj = {};
  const visit = (value: any, at: string, above: unknown[]) => {
    if (typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) {
      const shown = clean(value);
      if (shown !== getPath(saved, at)) found[at] = shown;
    } else if (typeof value === "object" && value && !value.documentName && !value[Symbol.iterator] && !above.includes(value)) {
      for (const key of Object.keys(value)) if (!key.startsWith("_")) visit(value[key], `${at}.${key}`, [...above, value]);
    }
  };
  let start = live;
  for (const [i, key] of path.split(".").entries()) {
    if (typeof start !== "object" || !start || (i && (start.documentName || !Object.hasOwn(start, key)))) return found;
    start = start[key];
  }
  visit(start, path, []);
  return found;
}

/** Every leaf as a dot path. Arrays count as leaves because Foundry replaces them whole. */
export function leafPaths(value: Obj, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, v]) =>
    isPlainObject(v) ? leafPaths(v, `${prefix}${key}.`) : [`${prefix}${key}`],
  );
}

// DOMParser documents are inert: no scripts run and no images load.
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html").body;

function stripSecretsFromHtml(html: string): string {
  if (!/secret/i.test(html)) return html;
  const body = parse(html);
  for (const el of body.querySelectorAll("section.secret:not(.revealed)")) el.remove();
  return body.innerHTML;
}

/** Foundry hides unrevealed secret blocks when rendering, but they are present in the raw data. */
export function stripSecrets<T>(value: T): T {
  if (typeof value === "string") return stripSecretsFromHtml(value) as T;
  if (Array.isArray(value)) return value.map(stripSecrets) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripSecrets(v)])) as T;
  }
  return value;
}

export const htmlToText = (html: string) => (parse(html).textContent ?? "").replace(/\s+/g, " ").trim();

/** Whether `value` contains `wanted`: text ignoring case, objects by the keys given, lists by any one entry. */
export function matchesPartly(value: unknown, wanted: unknown): boolean {
  if (Array.isArray(value) && !Array.isArray(wanted)) return value.some((v) => matchesPartly(v, wanted));
  if (Array.isArray(wanted)) return wanted.every((w) => matchesPartly(value, w));
  if (isPlainObject(wanted)) return Object.entries(wanted).every(([k, w]) => matchesPartly((value as Obj | undefined)?.[k], w));
  if (typeof value === "string" && typeof wanted === "string") return value.toLowerCase() === wanted.toLowerCase();
  return value === wanted;
}

/** The words around the first mention of `query`. Systems keep descriptions as a string or as `{ value }`. */
export function excerpt(description: unknown, query: string): string | undefined {
  const html = isPlainObject(description) ? description.value : description;
  if (typeof html !== "string" || !query) return undefined;
  const text = htmlToText(
    html
      .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1") // @UUID[...]{Name}
      .replace(/&(?:amp;)?reference\[([^\]\s]*)[^\]]*\]/gi, "$1") // &Reference[prone apply=false]
      .replace(/@Embed\[[^\]]*\]|\[\[lookup [^\]]*\]\]/gi, "")
      .replace(/<\/(p|h\d|li|td|div)>/g, "$& "),
  );
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return undefined;
  const [from, to] = [Math.max(at - 80, 0), at + query.length + 120];
  return `${from ? "…" : ""}${text.slice(from, to)}${to < text.length ? "…" : ""}`;
}
