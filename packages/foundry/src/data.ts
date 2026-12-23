type Obj = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length > 0;

export function getPath(source: unknown, path: string): unknown {
  return path.split(".").reduce<any>((at, key) => at?.[key], source);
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
