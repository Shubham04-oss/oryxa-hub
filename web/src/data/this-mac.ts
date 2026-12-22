// What the Mac app tells Settings → This Mac, through its bridge (desktop/src/mac-preload.ts). In a
// browser, and in an older Mac app, there is no bridge and no tab.

/** Whether the person's own Claude can answer. */
export type Check = {
  status: "ready" | "not_installed" | "too_old" | "signed_out" | "limit";
  /** The plan's name, such as "Max". Not shown: the owner's call. */
  plan?: string;
  /** When a used-up plan comes back, if Claude says. */
  until?: string;
};

export type ThisMac = {
  version(): Promise<string>;
  /** Looks at the person's Claude again. Can take a second. */
  claude(): Promise<Check>;
  /** Opens Claude Code's own sign-in in the browser. Over when the person is done: minutes, maybe. */
  signIn(): Promise<Check>;
  openWorkspace(): Promise<void>;
  opensAtLogin(): Promise<boolean>;
  openAtLogin(on: boolean): Promise<void>;
};

declare global {
  interface Window {
    thisMac?: ThisMac;
  }
}

/** The sign-in under way, so leaving the tab or Settings doesn't lose it or start a second one. */
let underWay: Promise<Check> | undefined;
export const signInUnderWay = () => underWay;

export function signIn(mac: ThisMac): Promise<Check> {
  underWay ??= mac.signIn().finally(() => {
    underWay = undefined;
  });
  return underWay;
}

/** "Tue 18:00", or "29 Dec 18:00" once a day's name could mean today. Null when it isn't a time. */
export function comesBack(until: string | undefined, now = Date.now()): string | null {
  const at = new Date(until ?? "");
  if (Number.isNaN(at.getTime())) return null;
  const near = at.getTime() - now < 6 * 24 * 3_600_000;
  const day = at.toLocaleDateString(
    "en-GB",
    near ? { weekday: "short" } : { day: "numeric", month: "short" },
  );
  return `${day} ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}
