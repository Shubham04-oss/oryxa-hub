// What the person chose for this Mac, kept in settings.json in the app's own folder. Free of Electron,
// so it is tested without it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "./local/driver.ts";
import { validateWorkspacePath } from "./rules.ts";
import { defaultShortcut, isShortcut, type Shortcut } from "./tray.ts";

export type Settings = {
  /** Everything the agent makes. A folder of the person's own, so it outlives the app. */
  workspace: string;
  /** What opens the small window under the menu bar's icon from any app. */
  shortcut: Shortcut;
  /** What the window, its frost and the Mac's own menus look like. */
  look: Look;
  /** The small model of each app: one of its models, or "off". Without it, the one the app's driver knows. */
  small: Partial<Record<App, string>>;
};

/** Light, dark, or whichever the Mac has at the moment, as Electron names them. */
const looks = { light: "light", dark: "dark", mac: "system" } as const;
export type Look = keyof typeof looks;
export const isLook = (value: unknown): value is Look =>
  typeof value === "string" && Object.hasOwn(looks, value);
const smallIn = (saved: unknown): Settings["small"] =>
  Object.fromEntries(
    Object.entries(Object(saved)).filter(
      ([app, model]) =>
        ["claude", "codex"].includes(app) &&
        typeof model === "string" &&
        model.length > 0 &&
        model.length <= 200,
    ),
  );
/** For `nativeTheme.themeSource`. */
export const themeOf = (look: Look) => looks[look];

/**
 * The settings as last saved. Each one that is missing, or no longer allowed, is the default: a folder
 * may since have gone, or lead somewhere private.
 */
export function loadSettings(file: string, home: string): Settings {
  let saved: Partial<Record<keyof Settings, unknown>> = {};
  try {
    saved = Object(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    // None saved yet, or unreadable.
  }
  const folder = validateWorkspacePath(saved.workspace, home);
  return {
    workspace: "path" in folder ? folder.path : join(home, "Oryxa", "Workspace"),
    shortcut: isShortcut(saved.shortcut) ? saved.shortcut : defaultShortcut,
    // Until the web app says otherwise: one from before the light look is dark, and says nothing.
    look: isLook(saved.look) ? saved.look : "dark",
    small: smallIn(saved.small),
  };
}

export const saveSettings = (file: string, settings: Settings) =>
  writeFileSync(file, JSON.stringify(settings));
