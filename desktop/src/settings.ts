// What the person chose for this Mac, kept in settings.json in the app's own folder. Free of Electron,
// so it is tested without it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateWorkspacePath } from "./rules.ts";
import { defaultShortcut, isShortcut, type Shortcut } from "./tray.ts";

export type Settings = {
  /** Everything the agent makes. A folder of the person's own, so it outlives the app. */
  workspace: string;
  /** What opens a new chat from any app. */
  shortcut: Shortcut;
};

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
  };
}

export const saveSettings = (file: string, settings: Settings) =>
  writeFileSync(file, JSON.stringify(settings));
