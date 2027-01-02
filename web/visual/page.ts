// What the stand puts into the page before the app: the Mac app's bridge, what this browser keeps, eve's
// streams that stay open, and the window's frost. It runs in the browser, so it uses nothing of this file.
import type { Appearance, MacPage, ThisMac } from "../src/data/this-mac.ts";
import type { Mac } from "./world.ts";

export type Given = {
  mac: Mac;
  look: "dark" | "light";
  storage: Record<string, unknown>;
  /** The page of the Mac app's own Browser, as HTML, and as the small picture that is drawn of it. */
  site: string;
  seen: string;
  /** Where the window's three buttons are, from its corner, until the app says it. */
  buttons: { x: number; y: number } | null;
  /** `styles`, below. */
  css: string;
};

declare global {
  interface Window {
    /** Gives an open stream of eve's more lines (`shoot.ts`). */
    standTells?: (session: string, lines: readonly string[]) => void;
  }
}

export function prepare({ mac, look, storage, site, seen, buttons, css }: Given): void {
  // An address that is no page of the app's, as about:blank, has no storage.
  if (!location.protocol.startsWith("http")) return;
  for (const [key, value] of Object.entries(storage))
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value));

  // The document has no element yet, and the app's first script has to find these there.
  const html = new Promise<HTMLElement>((found) => {
    const watch = new MutationObserver(() => {
      const root = document.documentElement;
      if (!root) return;
      watch.disconnect();
      root.dataset.look = look;
      const style = document.createElement("style");
      style.textContent = css;
      root.append(style);
      found(root);
    });
    watch.observe(document, { childList: true });
  });

  // ---- The Mac app's bridge
  const wait = () => new Promise<void>((done) => setTimeout(done));
  let page: MacPage | null = mac.page;
  const watchers = new Set<(now: MacPage | null) => void>();
  const turn = (next: MacPage | null) => {
    page = next;
    for (const tell of watchers) tell(page);
  };
  const open = (url: string): MacPage => ({
    whose: "person",
    other: false,
    url,
    loading: false,
    back: false,
    forward: false,
    failed: false,
  });
  const view = document.createElement("div");
  view.id = "stand-site";
  const three = document.createElement("div");
  three.id = "stand-buttons";
  three.innerHTML = "<i></i><i></i><i></i>";
  const now = { x: 0, y: 0, ...buttons };
  const stands = () => {
    three.style.left = `${now.x}px`;
    three.style.top = `${now.y}px`;
  };
  stands();
  const thisMac: ThisMac = {
    version: async () => mac.version,
    check: async (app) => mac.checks[app],
    signIn: async (app) => {
      mac.checks[app] = { status: "ready" };
      return mac.checks[app];
    },
    workspace: async () => mac.workspace,
    openWorkspace: wait,
    chooseWorkspace: async () => ({ path: "~/Work" }),
    shortcut: async () => mac.shortcut,
    setShortcut: async (value) => {
      mac.shortcut.value = value;
      return mac.shortcut;
    },
    opensAtLogin: async () => mac.opensAtLogin,
    openAtLogin: async (on) => {
      mac.opensAtLogin = on;
    },
    browser: {
      watch(tell) {
        watchers.add(tell);
        tell(page);
        return () => void watchers.delete(tell);
      },
      open: async (link) => {
        turn(open(link));
        return true;
      },
      go: async (typed) => {
        turn(open(typed.includes("://") ? typed : `https://${typed}`));
        return true;
      },
      act: wait,
      place: async (at) => {
        view.hidden = !at;
        if (!at) return;
        const { x, y, width, height } = at;
        view.style.cssText = `left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
        if (!view.isConnected) document.body.append(view);
      },
      show: async (whose) => turn(page && { ...page, whose }),
      picture: async () => (page?.agent ? seen : null),
    },
    setLook: async (next: Appearance) => {
      if (next !== "mac") document.documentElement.dataset.look = next;
    },
    models: async (app) => mac.models[app] ?? [],
    usage: async (app) => mac.usage[app] ?? null,
    menu: async () => null,
    // Half a pixel lower, as they are drawn: they are 13 high there and 14 on a Mac.
    placeButtons: async ({ x, y }) => {
      Object.assign(now, { x, y: y + 0.5 });
      stands();
    },
    menuBar: { fit: wait, open: wait, quit: wait },
    ...(mac.skills && { skills: async () => mac.skills ?? [], copySkill: async () => [] }),
  };
  // What an older app does not have (web/src/data/this-mac.ts).
  const [, minor] = mac.version.split(".").map(Number);
  if (minor < 7)
    for (const what of ["setLook", "models", "usage", "menu", "placeButtons"] as const)
      delete thisMac[what];
  if (minor < 6) delete thisMac.browser;
  window.thisMac = thisMac;
  // The Mac app allows them, and Chromium without a window refuses them all, whatever it is told.
  Object.defineProperty(Notification, "permission", { value: "granted", configurable: true });
  Notification.requestPermission = async () => "granted";

  // ---- eve's streams: Playwright answers a request whole, and a session that goes on has no end
  const readers = new Map<string, Set<ReadableStreamDefaultController<Uint8Array>>>();
  const encoder = new TextEncoder();
  const usual = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const address = input instanceof Request ? input.url : String(input);
    const url = new URL(address, location.href);
    const [, session] = /\/session\/([^/]+)\/stream$/.exec(url.pathname) ?? [];
    const answer = await usual(input, init);
    if (!session || !answer.ok || url.searchParams.get("follow") === "false") return answer;
    const had = new Uint8Array(await answer.arrayBuffer());
    const mine = readers.get(session) ?? new Set();
    readers.set(session, mine);
    let me: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        me = controller;
        if (had.length) controller.enqueue(had);
        mine.add(controller);
        init?.signal?.addEventListener("abort", () => {
          if (mine.delete(controller)) controller.error(init.signal?.reason);
        });
      },
      cancel: () => void mine.delete(me),
    });
    return new Response(body, { status: answer.status, headers: answer.headers });
  };
  window.standTells = (session, lines) => {
    const chunk = encoder.encode(lines.join(""));
    for (const reader of readers.get(session) ?? []) reader.enqueue(chunk);
  };
  /** Nothing changes in a shared chat while it is drawn. */
  class Quiet extends EventTarget {
    readyState = 1;
    onopen: (() => void) | null = null;
    constructor() {
      super();
      setTimeout(() => {
        this.onopen?.();
        this.dispatchEvent(new Event("open"));
      });
    }
    close() {}
  }
  window.EventSource = Quiet as unknown as typeof EventSource;

  // ---- What the Mac draws of the window
  void html.then((root) => {
    view.innerHTML = site;
    if (buttons) root.append(three);
  });
}

/**
 * Takes the look of focus out of every style: the drawings show nothing in focus, and taking the focus
 * itself away would close a menu. It runs in the page too.
 */
export function hideFocus(): void {
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && rule.selectorText.includes(":focus"))
        rule.selectorText = rule.selectorText.replace(/:focus(-visible|-within)?/g, ":not(*)");
      if ("cssRules" in rule) walk(rule.cssRules as CSSRuleList);
    }
  };
  for (const sheet of document.styleSheets) walk(sheet.cssRules);
  // The browser has a ring of its own.
  const none = document.createElement("style");
  none.textContent = ":focus { outline: none !important; }";
  document.head.append(none);
}

/** Over the app's own styles: the drawing's frost for the Mac's, nothing that moves, and no caret. */
export const styles = (frost: string | null) => `
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    caret-color: transparent !important;
  }
  ${frost ? `html { background: url("${frost}") 0 0 / 100% 100% no-repeat !important; } body { background: transparent !important; }` : ""}
  #stand-buttons { position: fixed; z-index: 35; display: flex; gap: 8px; pointer-events: none; }
  #stand-buttons i { width: 13px; height: 13px; border-radius: 50%; box-shadow: inset 0 0 0 1px #00000024; background: #ff5f57; }
  #stand-buttons i:nth-child(2) { background: #febc2e; }
  #stand-buttons i:nth-child(3) { background: #28c840; }
  #stand-site { position: fixed; z-index: 5; overflow: hidden; border-radius: 12px; background: #f7f6f3; color: #1d1d1f; font: 400 14px/20px Inter, "Inter Variable", sans-serif; container-type: inline-size; }
  #stand-site * { box-sizing: content-box; }
  #stand-site[hidden] { display: none; }
`;
