// The app's own Browser: one page from the web, in the panel beside the chat. The page is a view of its
// own over the window, with its own session and no bridge, so the web app says only where it goes and
// hears only its address. browsing.ts has the rules, and gate.ts what its pages connect through.
import {
  type BrowserWindow,
  type Session,
  session,
  shell,
  WebContentsView,
  webContents,
} from "electron";
import {
  isPublic,
  isTheirs,
  mayLoad,
  partitionOf,
  plainAgent,
  theNet,
  typedPage,
  webPage,
} from "./browsing.ts";
import { openGate } from "./gate.ts";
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

export type BrowserAct = "back" | "forward" | "reload" | "stop" | "outside" | "focus";

/** As --radius-card in web/src/styles/tokens.css: the page's corners are the panel's. */
const RADIUS = 14;

export type MacBrowser = ReturnType<typeof macBrowser>;

export function macBrowser({
  hub,
  window,
  onChange,
  net = theNet,
}: {
  /** The hub's own origin, which this never opens. */
  hub: string;
  /** The app's window, while it is open. */
  window: () => BrowserWindow | undefined;
  /** Told of every change; null once no page is open. */
  onChange: (now: PageNow | null) => void;
  net?: typeof theNet;
}) {
  /** Whose sign-ins these are: the hub says who is signed in, never a page. */
  let person: { id: string; session: Promise<Session> } | undefined;
  /** What they typed on this Mac or its network, each host with its port. */
  let typed = new Set<string>();
  let view: WebContentsView | undefined;
  /** Where the web app shows it, or nowhere. */
  let at: Rect | undefined;
  let url = "";
  let failed = false;
  /** The page gets the keys once it shows: the person opened it from the bar. */
  let keys = false;
  /** Counts what was asked for: a slow answer never opens over a newer one. */
  let asked = 0;
  let gate: ReturnType<typeof openGate> | undefined;

  /** The signed-in person's own session, closed to everything a page has no need of. */
  async function sessionOf(whose: string, theirs: Set<string>): Promise<Session> {
    gate ??= openGate({ isTyped: (host, port) => isTheirs(host, port, typed), net });
    const { port } = await gate;
    const own = session.fromPartition(partitionOf(whose));
    own.setUserAgent(plainAgent(own.getUserAgent()));
    // Chromium goes straight to this Mac's own names unless told otherwise.
    // ponytail: straight out, past a company's own proxy, where the Browser then opens nothing.
    await own.setProxy({
      proxyRules: `socks5://127.0.0.1:${port}`,
      proxyBypassRules: "<-loopback>",
    });
    // A copy button works. No camera, place, notices, or links into other apps.
    const allowed = "clipboard-sanitized-write";
    own.setPermissionRequestHandler((_page, permission, grant) => grant(permission === allowed));
    own.setPermissionCheckHandler((_page, permission) => permission === allowed);
    /** Each request under way, by where it is now: one that is sent on keeps its number. */
    const under = new Map<number, string>();
    const urls = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];
    own.webRequest.onBeforeRequest({ urls }, (request, answer) => {
      const { id, url, resourceType, frame, initiatorOrigin } = request;
      const by =
        under.get(id) ??
        (resourceType === "mainFrame" ? initiatorOrigin : (frame?.top?.url ?? "a worker"));
      under.set(id, url);
      answer({ cancel: !mayLoad({ url, by }, { hub, typed: theirs, net }) });
    });
    own.webRequest.onCompleted({ urls }, ({ id }) => under.delete(id));
    own.webRequest.onErrorOccurred({ urls }, ({ id }) => under.delete(id));
    // Only one the person asked for, in the page they see: then it asks them where to keep it.
    own.removeAllListeners("will-download");
    own.on("will-download", (event, item) => {
      if (!at || !item.hasUserGesture()) event.preventDefault();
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
        // Else a page would take the keyboard as it loads, and get what the person types in the chat.
        focusOnNavigation: false,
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
    // Calls connect only through the gate, which these would otherwise go round.
    page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    // A page may close itself, as many do once a sign-in is over.
    page.on("destroyed", () => {
      if (view !== made) return;
      forget();
      changed();
    });
    // No site is told which certificates this Mac holds.
    page.on("select-client-certificate", (event, _url, _certificates, answer) => {
      event.preventDefault();
      (answer as () => void)();
    });
    // One page at a time: what would open a window opens here. Asked about first: what is loaded from here
    // looks as if the person had opened it.
    page.setWindowOpenHandler(({ url }) => {
      const to = webPage(url, hub);
      const may = to && mayLoad({ url: to, by: page.getURL() }, { hub, typed, net });
      if (may) load(to, own);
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

  function load(to: string, own: Session) {
    view ??= create(own);
    // The bar goes on naming the page that shows until this one does: a page could ask for another's
    // address that never comes, and look like it.
    url ||= to;
    draw();
    // A page that asks for more than ever comes would keep the next one waiting.
    view.webContents.stop();
    // What went wrong comes as did-fail-load.
    view.webContents.loadURL(to).catch(() => undefined);
  }

  /** Puts the page where the web app has room for it, or out of sight. */
  function draw() {
    const win = window();
    // With its window closed there is nobody to hear it, nor a way to stop it.
    view?.webContents.setAudioMuted(!win);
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
    if (keys) view.webContents.focus();
    keys = false;
  }

  function forget() {
    const win = window();
    if (view && win && !win.isDestroyed()) {
      win.contentView.removeChildView(view);
      const focused = webContents.getFocusedWebContents();
      if (!focused || focused === view.webContents) win.webContents.focus();
    }
    view = undefined;
    url = "";
    failed = false;
  }

  function close() {
    if (!view) return;
    const { webContents: page } = view;
    forget();
    page.close();
    changed();
  }

  return {
    now,

    /** The person the hub says is signed in, or nobody: the page of whoever was before closes. */
    setPerson(next: string | undefined) {
      if (next === person?.id) return;
      close();
      typed = new Set();
      person = next === undefined ? undefined : { id: next, session: sessionOf(next, typed) };
      // Said when something is opened, which then doesn't.
      person?.session.catch(() => undefined);
    },

    /**
     * Opens a link, here if it may: true. Else in the person's own browser, as one to this Mac or its
     * network does, and every one while the hub has not said who is signed in.
     */
    async open(link: unknown): Promise<boolean> {
      if (typeof link !== "string" || !/^https?:/i.test(link) || !URL.canParse(link)) return false;
      const [whose, mine] = [person, ++asked];
      const page = whose && webPage(link, hub);
      const here = !!page && (await isPublic(new URL(page), net));
      const own = here && (await whose.session.catch(() => undefined));
      if (whose !== person) return false;
      if (!own) void shell.openExternal(link);
      else if (mine === asked) {
        keys = false;
        load(page, own);
      }
      return !!own;
    },

    /** Opens what the person typed in the bar. False when it is nothing to open. */
    async go(text: unknown): Promise<boolean> {
      const [whose, mine] = [person, ++asked];
      if (typeof text !== "string" || !whose) return false;
      const to = typedPage(text, hub, net);
      const own = await whose.session.catch(() => undefined);
      if (!to || !own || whose !== person || mine !== asked) return false;
      if (to.near) typed.add(to.near);
      keys = true;
      load(to.page, own);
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
      if (what === "focus" && at) page.focus();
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
