import type { ToolHandlers } from "@foundryvtt-client-mcp/contract";
import { readable } from "./access.ts";
import type { FoundryEnv } from "./env.ts";
import type { recorder } from "./undo.ts";

export function findUser({ game }: FoundryEnv, nameOrId: string): any {
  const wanted = nameOrId.trim().toLowerCase();
  const user = game.users.find((u: any) => u.id === nameOrId) ?? game.users.find((u: any) => u.name.toLowerCase() === wanted);
  if (!user) throw new Error(`No user "${nameOrId}". Users: ${game.users.map((u: any) => u.name).join(", ")}. Nothing was done.`);
  return user;
}

export function userHandlers(
  env: FoundryEnv,
  undo: ReturnType<typeof recorder>,
): Pick<ToolHandlers, "list_users" | "save_user" | "open_password_window"> {
  const { game, CONFIG, CONST } = env;
  const roleName = (role: number) => Object.entries(CONST.USER_ROLES).find(([, value]) => value === role)?.[0].toLowerCase();
  const describe = (user: any) => ({
    id: user.id,
    name: user.name,
    role: roleName(user.role),
    color: user.toObject().color,
    pronouns: user.pronouns || undefined,
    character: user.character ? { uuid: user.character.uuid, name: user.character.name } : null,
    online: !!user.active,
    self: user.id === game.user.id || undefined,
  });

  return {
    list_users: () => game.users.map(describe),

    async save_user({ user: who, characterUuid, role, ...fields }) {
      const cls = CONFIG.User.documentClass;
      let user = who === undefined ? undefined : findUser(env, who);
      if (!user) {
        if (!fields.name) throw new Error("A new user needs a name. To change someone, say who with user.");
        // cls.canUserCreate always says no: it tries with a sample user, which lacks a name.
        if (!new cls({ name: fields.name }).canUserModify(game.user, "create")) throw new Error("Only a GM can add users.");
        if (game.users.some((u: any) => u.name.toLowerCase() === fields.name!.toLowerCase())) throw new Error(`There already is a user "${fields.name}".`);
      }
      const isSelf = user?.id === game.user.id;
      if (isSelf && role) throw new Error("Foundry logs a user out when their own role changes, so they have to do that themselves. Nothing was changed.");

      const changes: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      if (role) changes.role = CONST.USER_ROLES[role.toUpperCase()];
      let actor: any;
      if (characterUuid) {
        actor = await readable(env, characterUuid);
        if (actor.documentName !== "Actor" || actor.parent || actor.pack) throw new Error(`${characterUuid} is not an actor in this world's Actors tab.`);
        const other = game.users.find((u: any) => u.id !== user?.id && u.character?.id === actor.id);
        if (other) throw new Error(`${actor.name} is already ${other.name}'s character. Release it there first.`);
      }
      if (characterUuid !== undefined) changes.character = actor?.id ?? null;
      if (user && !Object.keys(changes).length) throw new Error("Nothing to change was given.");
      if (user && !user.canUserModify(game.user, "update", changes)) {
        throw new Error(`This user may not make that change to ${isSelf ? "themselves" : user.name}. Nothing was changed.`);
      }

      const isNew = !user;
      const before = user?.toObject();
      if (user) await user.update(changes);
      else if (!(user = await cls.create(changes))) throw new Error("Foundry cancelled the creation.");
      user = findUser(env, user.id); // A new role makes Foundry replace the user object.
      const parts = [isNew ? undo.created(user) : undo.updated(user, before)];

      // Without this the player could not open the sheet of their own character.
      const giveOwnership = actor && game.user.isGM && !actor.testUserPermission(user, "OWNER");
      try {
        if (giveOwnership) {
          const actorBefore = actor.toObject();
          await actor.update({ [`ownership.${user.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
          parts.push(undo.updated(actor, actorBefore));
        }
      } finally {
        undo.record(`${isNew ? "add" : "edit"} user ${user.name}`, parts);
      }
      return {
        ...describe(user),
        nowOwns: giveOwnership ? actor.name : undefined,
        note: isNew ? `${user.name} has no password yet, so anyone who can open the game can join as them. open_password_window lets the user set one.` : undefined,
      };
    },

    async open_password_window({ user: who }) {
      const user = findUser(env, who);
      const allowed =
        user.id === game.user.id || game.user.role === CONST.USER_ROLES.GAMEMASTER || (game.user.isGM && game.user.role > user.role);
      if (!allowed) throw new Error(`This user may not change ${user.name}'s password.`);
      await user.sheet.render({ force: true });
      return {
        opened: user.name,
        next: "Tell the user to type a new password in that window in their Foundry tab, or press Generate there for one to pass on, and save it. If that person is online, Foundry logs them out.",
      };
    },
  };
}
