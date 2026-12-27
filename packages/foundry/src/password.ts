import type { FoundryEnv } from "./env.ts";
import { WORDS } from "./words.ts";

/** A fair number below `limit`; plain `%` would favour the low ones. */
function randomBelow(limit: number): number {
  const fair = 2 ** 32 - (2 ** 32 % limit);
  const [value] = crypto.getRandomValues(new Uint32Array(1));
  return value! < fair ? value! % limit : randomBelow(limit);
}

/** Such as Amber-Fable-Kiosk-Raven-Tulip-482: about 61 bits, and easy to read out to a player. */
export function makePassword(): string {
  const words = WORDS.split(" ");
  const picked = Array.from({ length: 5 }, () => words[randomBelow(words.length)]!);
  return [...picked.map((w) => w[0]!.toUpperCase() + w.slice(1)), String(randomBelow(1000)).padStart(3, "0")].join("-");
}

/**
 * Puts a Generate button next to the password in Foundry's user window. The password is made and shown in the tab only:
 * nothing here is returned to a tool, so it never reaches Claude.
 */
export function addPasswordButton({ game, Hooks }: FoundryEnv, signal: AbortSignal): void {
  const hook = Hooks.on("renderUserConfig", (_app: unknown, element: HTMLElement) => {
    const input = element.querySelector<HTMLInputElement>("input[name=password]");
    if (!input || element.querySelector("[data-claude-generate]")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.claudeGenerate = "";
    button.textContent = "Generate";
    const shown = document.createElement("p");
    shown.className = "hint";
    shown.setAttribute("role", "status");
    button.addEventListener("click", async () => {
      const wipe = element.querySelector<HTMLInputElement>("input[id$=-wipePassword]");
      if (wipe) wipe.checked = false;
      input.disabled = false;
      const password = (input.value = makePassword());
      const code = document.createElement("strong");
      code.textContent = password;
      code.style.userSelect = "all";
      shown.replaceChildren(code, " Save this window to set it.");
      await game.clipboard.copyPlainText(password).then(
        () => shown.append(" It is on your clipboard."),
        () => {}, // It can still be copied by hand.
      );
      shown.scrollIntoView({ block: "nearest" }); // The window is often too short to show it.
    });
    // What is shown must be what gets saved.
    input.addEventListener("input", () => shown.replaceChildren());
    input.after(button);
    input.closest(".form-group")?.append(shown);
  });
  signal.addEventListener("abort", () => Hooks.off("renderUserConfig", hook));
}
