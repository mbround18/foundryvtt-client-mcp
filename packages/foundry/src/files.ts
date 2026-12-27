import { isKind, kindOf, mimeOf, type ToolHandlers } from "@foundryvtt-client-mcp/contract";
import type { FoundryEnv } from "./env.ts";

const pickerOf = (env: FoundryEnv) => env.foundry.applications.apps.FilePicker.implementation;
const nameOf = (path: string) => {
  const name = path.split("/").at(-1)!;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

/** An upload replaces a file of the same name without asking, and something else may be using it. `wanted` has no extension. */
export async function freeName(env: FoundryEnv, wanted: string, source: string, folder: string, bucket = ""): Promise<string> {
  let files: string[];
  try {
    ({ files } = await pickerOf(env).browse(source, folder, { bucket }));
  } catch {
    return `${wanted}-${Date.now().toString(36)}`; // The user may upload but not look.
  }
  const taken = new Set(files.map((f) => nameOf(f).replace(/\.[^.]*$/, "").toLowerCase()));
  let name = wanted;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${wanted}-${n}`;
  return name;
}

export const cleanName = (name: string) => name.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "file";

export function fileHandlers(env: FoundryEnv): Pick<ToolHandlers, "browse_files" | "upload_files"> {
  const { game } = env;
  const picker = pickerOf;

  function folderPath(folder: string): string {
    const parts = folder.split("/").filter((p) => p && p !== ".");
    if (parts.includes("..") || /[\\:]/.test(folder)) throw new Error(`"${folder}" is not a folder inside Foundry's storage.`);
    return parts.join("/");
  }

  /** Foundry makes one level at a time. */
  async function ensureFolder(folder: string) {
    if (!game.user.can("FILES_BROWSE")) return;
    const parts = folder.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const level = parts.slice(0, i).join("/");
      try {
        await picker(env).browse("data", level);
      } catch {
        try {
          await picker(env).createDirectory("data", level);
        } catch (error) {
          throw new Error(`The folder "${level}" is not there and could not be made: ${(error as Error).message}`);
        }
      }
    }
  }

  return {
    async browse_files({ folder, kind, query, limit }) {
      if (!game.user.can("FILES_BROWSE")) throw new Error("This user may not browse files. The GM can allow it under Configure Permissions.");
      const { target, dirs, files, privateDirs = [] } = await picker(env).browse("data", folderPath(folder));
      const found = (files as string[]).filter(
        (f) => (kind ? isKind(nameOf(f), kind) : kindOf(nameOf(f))) && nameOf(f).toLowerCase().includes(query.toLowerCase()),
      );
      return {
        folder: target,
        folders: game.user.isGM ? dirs : dirs.filter((d: string) => !privateDirs.includes(d)),
        total: found.length,
        files: found.slice(0, limit),
      };
    },

    /** The server sends one file at a time. */
    async upload_files({ folder, file }) {
      if (!game.user.can("FILES_UPLOAD")) throw new Error("This user may not upload files. The GM can allow it under Configure Permissions.");
      const kind = kindOf(file.name);
      if (!kind) throw new Error(`${file.name} is not a sound, picture or video Foundry can use.`);
      const target = folderPath(folder ?? `worlds/${game.world.id}/${kind}`);
      if (!target) throw new Error("Name a folder to upload to.");
      if (/^(systems|modules)(\/|$)/.test(target)) throw new Error("Files there are lost when Foundry updates. Choose another folder.");
      await ensureFolder(target);

      const [, base, extension] = /^(.*)\.([^.]+)$/.exec(file.name)!;
      const wanted = cleanName(base!);
      const name = await freeName(env, wanted, "data", target);
      const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
      const upload = new File([bytes], `${name}.${extension!.toLowerCase()}`, { type: mimeOf(file.name) });
      const answer = await picker(env).upload("data", target, upload, {}, { notify: false });
      if (!answer?.path) throw new Error(`Foundry's server did not take ${file.name}. It may be larger than the server allows.`);
      return { path: answer.path, kind, renamed: name !== wanted || undefined };
    },
  };
}
