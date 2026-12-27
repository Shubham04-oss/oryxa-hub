// The app's own Browser: one page from the web, in the panel beside the chat. The page is a view of its
// own over the window, with its own session and no bridge, so the web app says only where it goes and
// hears only its address. browsing.ts has the rules.
import { type BrowserWindow, type Session, session, shell, WebContentsView } from "electron";
import {
  isPublic,
  mayLoad,
  partitionOf,
  plainAgent,
  type Rules,
  typedPage,
  webPage,
} from "./browsing.ts";
import { isRect, type Rect } from "./rules.ts";

/** The page as the panel's bar shows it. */
export type PageNow = {
  url: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  /** It did not open, or it crashed. */
  failed: boolean;
};

export type BrowserAct = "back" | "forward" | "reload" | "stop" | "outside";

/** As --radius-card in web/src/styles/tokens.css: the page's corners are the panel's. */
const RADIUS = 14;

export type MacBrowser = ReturnType<typeof macBrowser>;

export function macBrowser({
  hub,
  window,
  onChange,
}: {
  /** The hub's own origin, which this never opens. */
  hub: string;
  /** The app's window, while it is open. */
  window: () => BrowserWindow | undefined;
  /** Told of every change; null once no page is open. */
  onChange: (now: PageNow | null) => void;
}) {
  /** Whose sign-ins these are: the hub says who is signed in, never a page. */
  let person: string | undefined;
  let view: WebContentsView | undefined;
  /** Where the web app shows it, or nowhere. */
  let at: Rect | undefined;
  let url = "";
  let failed = false;
  const typed = new Set<string>();

  const rulesFor = (own: Session): Rules & { typed: Set<string> } => ({
    hub,
    typed,
    resolve: async (host) => (await own.resolveHost(host)).endpoints.map(({ address }) => address),
  });

  /** The signed-in person's own session, closed to everything a page has no need of. */
  function sessionOf(whose: string): Session {
    const own = session.fromPartition(partitionOf(whose));
    const rules = rulesFor(own);
    own.setUserAgent(plainAgent(own.getUserAgent()));
    // A copy button works. No camera, place, notices, or links into other apps.
    const allowed = "clipboard-sanitized-write";
    own.setPermissionRequestHandler((_page, permission, grant) => grant(permission === allowed));
    own.setPermissionCheckHandler((_page, permission) => permission === allowed);
    const urls = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];
    own.webRequest.onBeforeRequest({ urls }, ({ url, resourceType, frame }, answer) => {
      const asked = { url, main: resourceType === "mainFrame", on: frame?.top?.url ?? "" };
      void mayLoad(asked, rules).then(
        (may) => answer({ cancel: !may }),
        () => answer({ cancel: true }),
      );
    });
    return own;
  }

  const now = (): PageNow | null => {
    const page = view?.webContents;
    if (!page || !url) return null;
    const { navigationHistory: past } = page;
    return {
      url,
      loading: page.isLoadingMainFrame(),
      back: past.canGoBack(),
      forward: past.canGoForward(),
      failed,
    };
  };
  const changed = () => onChange(now());

  function create(own: Session): WebContentsView {
    const made = new WebContentsView({
      webPreferences: {
        session: own,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Chromium's own viewer for a PDF.
        plugins: true,
        // ponytail: a page's alert() would hold the whole app, so none shows, and a page that asks
        // "are you sure?" that way hears no. "Open in your browser" is the way round.
        disableDialogs: true,
      },
    });
    made.setBackgroundColor("#ffffff");
    made.setBorderRadius(RADIUS);
    made.setVisible(false);
    const page = made.webContents;
    // One page at a time: what would open a window opens here.
    page.setWindowOpenHandler(({ url }) => {
      const to = webPage(url, hub);
      if (to) void load(to);
      return { action: "deny" };
    });
    page.on("will-navigate", (event) => {
      if (!webPage(event.url, hub)) event.preventDefault();
    });
    // A page never keeps the person on it.
    page.on("will-prevent-unload", (event) => event.preventDefault());
    page.on("did-navigate-in-page", (_event, to, isMainFrame) => {
      if (!isMainFrame) return;
      url = to;
      changed();
    });
    // The address is said once the page is there: one that a rule stopped never is.
    page.on("did-navigate", (_event, to) => {
      url = to;
      failed = false;
      changed();
    });
    page.on("did-fail-load", (_event, code, _words, to, isMainFrame) => {
      // -3: another page took its place, or it became a download.
      if (!isMainFrame || code === -3) return changed();
      url = to;
      failed = true;
      changed();
    });
    page.on("render-process-gone", () => {
      failed = true;
      changed();
    });
    page.on("did-start-loading", changed);
    page.on("did-stop-loading", changed);
    return made;
  }

  async function load(to: string) {
    if (!person) return;
    view ??= create(sessionOf(person));
    url = to;
    draw();
    // What went wrong comes as did-fail-load.
    await view.webContents.loadURL(to).catch(() => undefined);
  }

  /** Puts the page where the web app has room for it, or out of sight. */
  function draw() {
    const win = window();
    if (!view || !win || win.isDestroyed()) return;
    if (!at) {
      // Else the keys would go on going to a page nobody sees.
      if (view.webContents.isFocused()) win.webContents.focus();
      return view.setVisible(false);
    }
    if (!win.contentView.children.includes(view)) win.contentView.addChildView(view);
    // The web app counts in its own pixels, which View → Zoom In makes larger.
    const zoom = win.webContents.getZoomFactor();
    const [x, y, width, height] = [at.x, at.y, at.width, at.height].map((n) =>
      Math.round(n * zoom),
    ) as [number, number, number, number];
    view.setBounds({ x, y, width, height });
    view.setVisible(true);
  }

  function close() {
    if (!view) return;
    const win = window();
    if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
    view.webContents.close();
    view = undefined;
    url = "";
    failed = false;
    changed();
  }

  return {
    now,

    /** The person the hub says is signed in, or nobody: the page of whoever was before closes. */
    setPerson(next: string | undefined) {
      if (next === person) return;
      close();
      typed.clear();
      person = next;
    },

    /**
     * Opens a link, here if it may: true. Else in the person's own browser, as one to this Mac or its
     * network does, and every one while the hub has not said who is signed in.
     */
    async open(link: unknown): Promise<boolean> {
      if (typeof link !== "string" || !/^https?:/i.test(link) || !URL.canParse(link)) return false;
      const [whose, page] = [person, webPage(link, hub)];
      const here =
        !!whose && !!page && (await isPublic(new URL(page), rulesFor(sessionOf(whose)).resolve));
      if (whose !== person) return false;
      if (here) void load(page);
      else void shell.openExternal(link);
      return here;
    },

    /** Opens what the person typed in the bar. False when it is nothing to open. */
    async go(text: unknown): Promise<boolean> {
      const whose = person;
      if (typeof text !== "string" || !whose) return false;
      const page = await typedPage(text, rulesFor(sessionOf(whose)));
      if (!page || whose !== person) return false;
      void load(page);
      return true;
    },

    act(what: BrowserAct) {
      const page = view?.webContents;
      if (!page) return;
      if (what === "back") page.navigationHistory.goBack();
      if (what === "forward") page.navigationHistory.goForward();
      if (what === "reload") page.reload();
      if (what === "stop") page.stop();
      if (what === "outside" && webPage(url, hub)) void shell.openExternal(url);
    },

    /** Where the web app has room for the page, in its own pixels; nothing to put it out of sight. */
    place(rect: unknown) {
      at = isRect(rect) ? rect : undefined;
      draw();
    },

    /** Reloads the page if the person is in it. */
    reloaded(): boolean {
      const page = view?.webContents;
      if (!page?.isFocused()) return false;
      page.reload();
      return true;
    },
  };
}
