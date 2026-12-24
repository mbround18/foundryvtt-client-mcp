import { getPath, isPlainObject } from "./data.ts";
import type { FoundryEnv } from "./env.ts";

/** One reversible effect of a tool call. `conflict` explains why reverting would lose someone's later work. */
type Part = { conflict: () => Promise<string | null>; revert: () => Promise<unknown> };
type Step = { what: string; parts: Part[]; impossible?: string };

/** Kept by the page, so it lasts until the tab reloads. Oldest first. */
export type History = Step[];

const MAX_STEPS = 50;

/** Bookkeeping that Foundry or the game system rewrites on its own, so a difference there is not an edit. */
const comparable = (value: unknown) =>
  JSON.stringify(value ?? null, (key, v) => (key === "_stats" || key === "flags" ? undefined : v));

/** The update that turns `after` back into `before`, as dot paths. "-=" is Foundry's syntax for removing a key. */
export function reverseChanges(before: any, after: any, prefix = ""): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!prefix && key === "_stats") continue;
    if (!(key in before)) changes[`${prefix}-=${key}`] = null;
    else if (isPlainObject(before[key]) && isPlainObject(after[key])) {
      Object.assign(changes, reverseChanges(before[key], after[key], `${prefix}${key}.`));
    } else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes[`${prefix}${key}`] = before[key];
  }
  return changes;
}

export function recorder(env: FoundryEnv, history: History) {
  const find = (uuid: string) => env.foundry.utils.fromUuid(uuid);
  const push = (step: Step) => {
    history.push(step);
    if (history.length > MAX_STEPS) history.shift();
  };

  return {
    record(what: string, parts: (Part | null)[]) {
      const real = parts.filter((p) => p !== null);
      if (real.length) push({ what, parts: real });
    },

    /** Takes the place of a change that cannot be reversed, so that undo never skips past it to an older one. */
    recordImpossible(what: string, impossible: string) {
      push({ what, parts: [], impossible });
    },

    updated(doc: any, before: any): Part | null {
      const { uuid, name } = doc;
      const after = doc.toObject();
      const changes = reverseChanges(before, after);
      if (!Object.keys(changes).length) return null;
      const touched = Object.keys(changes).map((path) => path.replace("-=", ""));
      return {
        async conflict() {
          const now = (await find(uuid))?.toObject();
          if (!now) return `${name} no longer exists`;
          const moved = touched.filter((p) => JSON.stringify(getPath(now, p)) !== JSON.stringify(getPath(after, p)));
          return moved.length ? `${name} was changed again since (${moved.join(", ")})` : null;
        },
        revert: async () => (await find(uuid)).update(changes),
      };
    },

    created(doc: any): Part {
      const { uuid, name } = doc;
      const made = comparable(doc.toObject());
      return {
        async conflict() {
          const now = await find(uuid);
          return now && comparable(now.toObject()) !== made ? `${name} was edited after it was added` : null;
        },
        // Already gone is the state undo wants.
        revert: async () => (await find(uuid))?.delete(),
      };
    },

    /** Call with everything that vanished: deleting an item can take others with it, such as SWADE's granted items. */
    deleted(documentName: string, parent: any, sources: any[]): Part {
      const parentUuid = parent?.uuid;
      // isItemGrant stops SWADE granting an edge's items again; they are among the sources already.
      const options = { keepId: true, keepEmbeddedIds: true, isItemGrant: true };
      return {
        conflict: async () => (parentUuid && !(await find(parentUuid)) ? `${parent.name} no longer exists` : null),
        async revert() {
          const made = parentUuid
            ? await (await find(parentUuid)).createEmbeddedDocuments(documentName, sources, options)
            : await env.CONFIG[documentName].documentClass.createDocuments(sources, options);
          if (made.length !== sources.length) throw new Error("Foundry did not restore everything.");
        },
      };
    },

    async undo(overwrite: boolean) {
      const step = history.at(-1);
      if (!step) throw new Error("Nothing to undo. Only changes made with these tools since the tab was last loaded are kept.");
      const next = () => history.at(-1)?.what ?? null;
      if (step.impossible) {
        history.pop();
        throw new Error(`Cannot undo "${step.what}": ${step.impossible} It is off the list now; next would be: ${next() ?? "nothing"}.`);
      }
      const conflicts = (await Promise.all(step.parts.map((p) => p.conflict()))).filter(Boolean);
      if (conflicts.length && !overwrite) {
        throw new Error(`Not undone: "${step.what}". ${conflicts.join("; ")}. Ask the user, then set overwrite to undo it anyway.`);
      }
      // Each part leaves the list as it is reverted, so a failure half way can be retried without repeating work.
      while (step.parts.length) {
        await step.parts.at(-1)!.revert();
        step.parts.pop();
      }
      history.splice(history.indexOf(step), 1);
      return { undone: step.what, next: next() };
    },
  };
}
