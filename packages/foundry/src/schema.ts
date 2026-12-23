export type FieldInfo = { type: string; required?: boolean; choices?: unknown[]; min?: number; max?: number };

function choicesOf(field: any): unknown[] | undefined {
  let choices = field.choices;
  if (typeof choices === "function") {
    try {
      choices = choices();
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(choices)) return choices;
  return choices && typeof choices === "object" ? Object.keys(choices) : undefined;
}

/** Flatten a Foundry SchemaField into dot paths; `[]` marks array elements. */
export function describeFields(schema: any, prefix = "system", depth = 0): Record<string, FieldInfo> {
  const out: Record<string, FieldInfo> = {};
  for (const [name, field] of Object.entries<any>(schema?.fields ?? {})) {
    const path = `${prefix}.${name}`;
    const node = field.element ?? field;
    const at = field.element ? `${path}[]` : path;
    if (node.fields && depth < 6) {
      Object.assign(out, describeFields(node, at, depth + 1));
      continue;
    }
    const info: FieldInfo = { type: node.constructor.name };
    const choices = choicesOf(node);
    if (node.required) info.required = true;
    if (choices) info.choices = choices;
    if (Number.isFinite(node.min)) info.min = node.min;
    if (Number.isFinite(node.max)) info.max = node.max;
    out[at] = info;
  }
  return out;
}
