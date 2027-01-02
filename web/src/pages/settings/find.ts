// What "Find a setting" knows: every row of every page by its name, and by other words for it.
import type { SettingsTab } from "../settings.tsx";

/** The name is the row's own, so that it can be marked there (`useMark` in parts.tsx). */
export type Setting = readonly [
  name: string,
  tab: SettingsTab,
  words: string,
  /** Whom the page shows it, where that is not everyone. */
  only?: "admin" | "owner",
];

export const SETTINGS: readonly Setting[] = [
  ["Name", "you", "who"],
  ["What you do", "you", "role title job"],
  ["Work", "you", "working hours day calendar"],
  ["Quiet", "you", "hours silent night do not disturb"],
  ["Time zone", "you", "city clock"],
  ["Away until", "you", "holiday vacation leave out of office absent"],
  ["Appearance", "you", "look light dark theme"],
  ["Memory", "memory", "remember facts"],
  ["Forget everything", "memory", "delete erase"],
  ["From Oryxa", "skills", "install ready-made steps how to"],
  ["Needs your yes", "notify", "notifications approval ring"],
  ["Morning brief", "notify", "notifications"],
  ["Finished a task", "notify", "notifications"],
  ["Waits for an hour", "notify", "email mail needs your yes"],
  ["Nothing rings between", "notify", "quiet hours silent"],
  ["Sign out", "account", "log out"],
  ["Your role", "account", ""],
  ["Export", "account", "data download file"],
  ["Claude", "models", "own plan anthropic who answers sign in"],
  ["Codex", "models", "own plan openai who answers sign in"],
  ["Our cloud", "models", "who answers"],
  ["Model", "models", "opus sonnet haiku fable"],
  ["Effort", "models", "think reasoning"],
  ["Commands and files", "models", "cloud computer this mac place"],
  ["When the plan is used up", "models", "limit"],
  ["Used so far", "models", "usage limit session five hours week weekly plan left cloud fable"],
  ["Workspace", "mac", "folder files"],
  ["Your own tools", "mac", "mcp servers connectors plugins allow read-only ask"],
  ["Quick ask", "mac", "shortcut keys"],
  ["Open at login", "mac", "start"],
  ["Shortcuts", "mac", "keys keyboard"],
  ["Invite someone", "team", "invitation teammate member", "admin"],
  ["Roles", "team", "admin member owner permission"],
  ["Removed members", "team", "reactivate bring back", "admin"],
  ["Organization name", "org", "rename team company"],
  ["New owner", "org", "transfer ownership hand over", "owner"],
  ["Audit", "audit", "activity log changes history"],
  ["Team usage", "audit", "replies tokens models days"],
];

/** Those with a word that begins with what is typed, in the name, the page's name or the other words. */
export function find(
  typed: string,
  settings: readonly Setting[],
  pageOf: (tab: SettingsTab) => string,
): readonly Setting[] {
  const wanted = ` ${typed.trim().toLowerCase()}`;
  return settings.filter(([name, tab, words]) =>
    ` ${name} ${pageOf(tab)} ${words}`.toLowerCase().includes(wanted),
  );
}
