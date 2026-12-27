// The desktop on the machine's screen: the wallpaper, the bar at the top, the dock, and the two
// programs a person or their agent can open beside the browser.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { chmod, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** What the dock's icons touch, and all they can do. Only `vm` can enter it. */
export const DOCK_DIR = "/home/vm/.oryxa/dock";
/** The keys to the screens, one file each. `main` is the limited one, for `screen` alone. */
const KEYS_DIR = "/var/lib/oryxa-screens";
const LOOK_DIR = fileURLToPath(new URL("../desktop", import.meta.url).href);

export const APPS = {
  terminal: {
    title: "Terminal",
    display: ":98",
    size: "720x430",
    run: [
      "xfce4-terminal",
      "--disable-server",
      "--hide-menubar",
      "--hide-scrollbar",
      "--working-directory=/workspace",
      "--font=Liberation Mono 11",
      "--color-bg=#161618",
      "--color-text=#d6d6d6",
      `--command=/bin/bash --rcfile ${LOOK_DIR}/bashrc`,
    ],
  },
  files: { title: "Files", display: ":97", size: "620x400", run: ["thunar", "/workspace"] },
} as const;

export type AppName = keyof typeof APPS;

/**
 * Terminal and Files belong to `agent`, as its commands do, so each gets a small screen of its own
 * that shows as a window. On the main screen they could read the browser's titles and its clipboard.
 * That small screen runs as `screen`, a user that holds nothing: `agent` talks to it, so a hole in
 * it must not lead to the browser's logins. It has a limited key to the main screen, which gives no
 * keys typed elsewhere and no pictures.
 */
export function screenCommand(name: AppName): string[] {
  const { title, display, size } = APPS[name];
  return [
    ...["sudo", "-n", "-u", "screen", "-g", "screen", "--"],
    ...["/usr/bin/env", "-i", "PATH=/usr/bin:/bin", "DISPLAY=:99", `XAUTHORITY=${KEYS_DIR}/main`],
    ...["/usr/bin/Xephyr", display, "-auth", `${KEYS_DIR}/${name}`, "-nolisten", "tcp"],
    ...["-screen", size, "-resizeable", "-title", title, "-name", name],
    // Otherwise Ctrl+Shift, as in Ctrl+Shift+C, holds the mouse and the keys in this window.
    "-no-host-grab",
    ...["-terminate", "-displayfd", "1"],
  ];
}

/** Offline, as the agent's own commands are until the person says yes: it is the same user. */
export function appCommand(name: AppName): string[] {
  const { display, run } = APPS[name];
  return [
    ...["sudo", "-n", "-u", "agent", "-g", "agent", "--"],
    ...["/usr/bin/env", "-i", "-C", "/workspace", "PATH=/usr/local/bin:/usr/bin:/bin"],
    ...["HOME=/home/agent", "LANG=C.UTF-8", "GTK_THEME=Adwaita:dark", "NO_AT_BRIDGE=1"],
    // Plain cursors: to show any other, the small screen would need more than its limited key gives.
    "XCURSOR_CORE=1",
    ...[`DISPLAY=${display}`, `XAUTHORITY=${KEYS_DIR}/${name}`],
    ...["/usr/bin/unshare", "-cn", "--", "/usr/bin/dbus-run-session", "--"],
    // The small window manager keeps the program as large as its screen when that is resized.
    ...["/bin/sh", "-c", 'matchbox-window-manager -use_titlebar no & exec "$@"', "sh"],
    ...run,
  ];
}

/** One that a signal ended has no exit code. */
export const alive = (child: ChildProcess | null | undefined) =>
  child != null && child.exitCode === null && child.signalCode === null;

/** Runs one to its end. */
async function done(command: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const [program, ...args] = command as [string, ...string[]];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { env, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${program} ended with ${code}.`)),
    );
  });
}

export function createDesktop(options: {
  /** What a program needs to use the main screen as `vm`. */
  env(): NodeJS.ProcessEnv;
  /** Opens the browser if it is not, for its icon in the dock. */
  openBrowser(): Promise<unknown>;
  /** Ends a program of the agent's, and all it started. */
  kill(child: ChildProcess): void;
}) {
  const panels = new Map<string, ChildProcess>();
  const apps = new Map<AppName, Promise<void>>();
  const running = new Set<ChildProcess>();
  let dock: FSWatcher | undefined;
  let timeZone: string | undefined;

  function panel(name: "bar" | "dock", wait = 500): void {
    if (alive(panels.get(name))) return;
    const child = spawn("tint2", ["-c", `${LOOK_DIR}/${name}.tint2rc`], {
      env: { ...options.env(), ...(timeZone ? { TZ: timeZone } : {}) },
      stdio: "ignore",
    });
    child.on("error", () => {});
    const since = Date.now();
    // One that falls over is drawn again: without the dock there is no way to open anything. One
    // that cannot stay up is tried less and less often.
    child.once("exit", () => {
      const pause = Date.now() - since > 60_000 ? 500 : wait;
      const next = Math.min(pause * 2, 60_000);
      setTimeout(() => panels.get(name) === child && panel(name, next), pause).unref();
    });
    panels.set(name, child);
  }

  /** Brings a window to the front, also one that was put away. */
  const raise = (windowClass: string) =>
    done(["wmctrl", "-x", "-a", windowClass], options.env()).catch(() => {});

  async function run(name: AppName): Promise<void> {
    const key = `${KEYS_DIR}/${name}`;
    await rm(key, { force: true });
    await done(
      ["xauth", "-q", "-f", key, "add", APPS[name].display, ".", randomBytes(16).toString("hex")],
      options.env(),
    );
    await chmod(key, 0o644);

    const [sudo, ...screenArgs] = screenCommand(name) as [string, ...string[]];
    const screen = spawn(sudo, screenArgs, { stdio: ["ignore", "pipe", "ignore"] });
    const screenGone = new Promise<void>((resolve) => {
      screen.once("error", () => resolve());
      screen.once("exit", () => resolve());
    });
    // It writes its number once it takes programs.
    await Promise.race([new Promise((ready) => screen.stdout?.once("data", ready)), screenGone]);
    if (!alive(screen)) return;

    const [, ...appArgs] = appCommand(name);
    const app = spawn(sudo, appArgs, { detached: true, stdio: "ignore" });
    running.add(app);
    const appGone = new Promise<void>((resolve) => {
      app.once("error", () => resolve());
      app.once("exit", () => resolve());
    });
    // Closing the window ends its screen, `exit` ends the program: either takes the other with it.
    await Promise.race([screenGone, appGone]);
    options.kill(app);
    running.delete(app);
    await screenGone;
  }

  async function open(name: string): Promise<void> {
    if (name === "browser") {
      await options.openBrowser();
      return raise("chromium");
    }
    if (!Object.hasOwn(APPS, name)) return;
    const app = name as AppName;
    if (apps.has(app)) return raise(`${app}.Xephyr`);
    const ends = run(app).finally(() => apps.delete(app));
    apps.set(app, ends);
    ends.catch((error) => console.error(`[desktop] ${app}:`, error));
  }

  return {
    open,

    /** Draws what is not there. The main screen and its window manager are up by now. */
    async start(): Promise<void> {
      if (!dock) {
        await rm(DOCK_DIR, { recursive: true, force: true });
        await mkdir(DOCK_DIR, { recursive: true, mode: 0o700 });
        dock = watch(DOCK_DIR, (_, name) => {
          if (name) open(name).catch((error) => console.error("[desktop] dock:", error));
        });
      }
      await rm(`${KEYS_DIR}/main`, { force: true });
      const drawn = await Promise.allSettled([
        done(["hsetroot", "-cover", `${LOOK_DIR}/wallpaper.png`], options.env()),
        done(
          ["xauth", "-q", "-f", `${KEYS_DIR}/main`, "generate", ":99", ".", "untrusted", "timeout", "0"],
          options.env(),
        ).then(() => chmod(`${KEYS_DIR}/main`, 0o640)),
      ]);
      panel("bar");
      panel("dock");
      // Without its picture it is still a desktop.
      for (const part of drawn) if (part.status === "rejected") console.error("[desktop]", part.reason);
    },

    /** The clock shows the time where the person is, not where the machine is. */
    setTimeZone(zone: string): void {
      if (zone === timeZone) return;
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
      } catch {
        return;
      }
      timeZone = zone;
      const old = panels.get("bar");
      if (!old) return;
      panels.delete("bar");
      panel("bar");
      // Not before the new one is drawn: with no bar, the browser's window would jump up and back.
      setTimeout(() => old.kill(), 1_500).unref();
    },

    stop(): void {
      dock?.close();
      dock = undefined;
      const drawn = [...panels.values()];
      panels.clear();
      for (const child of drawn) child.kill();
      for (const child of running) options.kill(child);
    },
  };
}
