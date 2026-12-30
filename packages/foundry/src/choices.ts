import { sameName } from "./d20.ts";

/** A choice still to be made. `options` holds names, or more where a name alone is not enough. */
export type Need = { choice: string; choose: number | string; options?: unknown[]; more?: string; problem?: string };
export type Option = { value: string; label: string; prerequisites?: string };

const MAX_OPTIONS = 80;

export const isUuid = (text: string) => text.includes(".");
export const list = (names: string[]) => names.join(", ") || "none";
export const asOptions = (docs: any[]): Option[] => docs.map((d) => ({ value: d.uuid, label: d.name }));

export function shown(options: Option[]) {
  const twice = (label: string) => options.filter((o) => sameName(o.label, label)).length > 1;
  return {
    options: options.slice(0, MAX_OPTIONS).map((o) => {
      const uuid = twice(o.label) ? o.value : undefined;
      return uuid || o.prerequisites ? { name: o.label, uuid, prerequisites: o.prerequisites } : o.label;
    }) as unknown[],
    more: options.length > MAX_OPTIONS ? `${options.length - MAX_OPTIONS} more. Find them with search_compendiums and give the UUID.` : undefined,
  };
}

export function find(options: Option[], pick: string): Option {
  const found = options.filter((o) => sameName(o.value, pick));
  if (!found.length) found.push(...options.filter((o) => sameName(o.label, pick)));
  if (found.length > 1) throw new Error(`Several are called ${pick}. Give the UUID.`);
  if (!found.length) throw new Error(`${pick} is not one of the options.`);
  return found[0]!;
}

export function exactly(count: number, picks: string[]) {
  if (picks.length !== count) throw new Error(`Choose ${count}, not ${picks.length}.`);
}

/** Matches the caller's choices to what a level up asks for, and lists what is missing. */
export function choiceSheet(choices: Record<string, string[]>) {
  const needs: Need[] = [];
  const chosen: Record<string, string[]> = {};
  const notes: string[] = [];
  const given = Object.keys(choices);
  const asked = new Set<string>();

  /** The caller's picks for a choice. Those of the same name are numbered. */
  function ask(name: string): { title: string; picks?: string[] } {
    let title = name;
    for (let n = 2; asked.has(title.toLowerCase()); n++) title = `${name} ${n}`;
    asked.add(title.toLowerCase());
    const key = given.find((k) => sameName(k, title));
    return { title, picks: key === undefined ? undefined : choices[key] };
  }

  return {
    needs,
    chosen,
    notes,
    unknown: () => given.filter((k) => !asked.has(k.toLowerCase())),

    /** Settles one choice. `read` throws what is wrong with the picks; without good ones it goes on the list. */
    async settle<T>(name: string, need: Omit<Need, "choice" | "problem">, read: (picks: string[]) => Promise<{ value: T; labels: string[] }>): Promise<T | undefined> {
      const { title, picks } = ask(name);
      let problem: string | undefined;
      if (picks) {
        try {
          const { value, labels } = await read(picks);
          chosen[title] = labels;
          return value;
        } catch (error) {
          problem = (error as Error).message;
        }
      }
      needs.push({ choice: title, ...need, problem });
    },
  };
}
