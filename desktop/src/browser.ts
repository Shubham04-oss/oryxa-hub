// The app's own Browser: one page from the web, in the panel beside the chat. The page is a view of its
// own over the window, with its own session and no bridge, so the web app says only where it goes and
// hears only its address. The agent has a page of its own, with the person's sign-ins, which can show in
// its place: it never touches the person's. browsing.ts has the rules, gate.ts what its pages connect
// through, and agent-page.ts what the agent does on one.
import {
  BaseWindow,
  type BrowserWindow,
  type Session,
  session,
  shell,
  WebContentsView,
  webContents,
} from "electron";
import { type BrowseAnswer, type PageStep, partly, placeOf } from "../../agent/lib/mac-link.ts";
import {
  act as actOn,
  answers,
  BETWEEN_MS,
  DOWNLOAD,
  GONE,
  LEADS_MS,
  onPage,
  Refused,
  read,
  type Send,
  scrollDown,
} from "./agent-page.ts";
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
import { changes, cut } from "./page-text.ts";
import { isRect, type Rect } from "./rules.ts";
import { giveTextMenu } from "./text-menu.ts";

/** Whose page it is: the person's own, or their agent's. */
export type Whose = "person" | "agent";
const notThe = (whose: Whose): Whose => (whose === "agent" ? "person" : "agent");

/** The page as the panel's bar shows it. */
export type PageNow = {
  whose: Whose;
  /** The other of the two has a page open too. */
  other: boolean;
  url: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  /** It did not open, or it crashed. */
  failed: boolean;
  /** The agent's page, whichever of the two shows: the chat it is for, and whether it is at work there. */
  agent: { session: string; url: string; busy: boolean } | null;
};

export type BrowserAct = "back" | "forward" | "reload" | "stop" | "outside" | "focus";

/** The agent's page while it does not show: as large as a small laptop's window. */
const ASIDE = { width: 1100, height: 800 };
/** After its last step the agent's page closes by itself. */
const IDLE_MS = 30 * 60_000;
/** For so long after a step it still counts as at work there: it thinks between two. */
const AT_IT_MS = 60_000;
/** How wide the small picture of its page is: twice what the web app shows, for a sharp screen. */
const SMALL = 720;
/** One step of the agent's, whatever the page does. Under what the hub waits (agent/lib/mac-link.ts). */
const STEP_MS = 40_000;
const NOBODY = "Nobody is signed in to the app on the Mac now.";

/** A page as it was read. */
type Read = { url: string; title: string; text: string };
/** One with no more on it than this may be about to go on to another by itself, as after a sign-in. */
const BARE = 200;
/** Told with how many of several steps were done: agent/lib/browser.ts has the words for one alone. */
const SLOW = "The page took too long. Look at it again.";
const FAILED = "That did not work in the browser. Look at the page again.";

/** One of the two pages. `came` once there is any page in its view. */
type Tab = { view?: WebContentsView; url: string; failed: boolean; came: boolean };
const noTab = (): Tab => ({ url: "", failed: false, came: false });

/** As --radius-box in web/src/styles/tokens.css: the page's corners are those of its place (`.mac-page`). */
const RADIUS = 12;

export type MacBrowser = ReturnType<typeof macBrowser>;

export function macBrowser({
  hub,
  window,
  onChange,
  net = theNet,
  stepMs = STEP_MS,
  atItMs = AT_IT_MS,
}: {
  /** The hub's own origin, which this never opens. */
  hub: string;
  /** The app's window, while it is open. */
  window: () => BrowserWindow | undefined;
  /** Told of every change; null once no page is open. */
  onChange: (now: PageNow | null) => void;
  net?: typeof theNet;
  stepMs?: number;
  atItMs?: number;
}) {
  /** Whose sign-ins these are: the hub says who is signed in, never a page. */
  let person: { id: string; session: Promise<Session> } | undefined;
  /** What they typed on this Mac or its network, each host with its port. */
  let typed = new Set<string>();
  const tabs: Record<Whose, Tab> = { person: noTab(), agent: noTab() };
  /** The one the web app shows, where it has room for it: nowhere, without `at`. */
  let shown: Whose = "person";
  let at: Rect | undefined;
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
    own.on("will-download", (event, item, page) => {
      if (atWork && page === tabs.agent.view?.webContents) atWork.download = true;
      else if (at && item.hasUserGesture() && page === tabs[shown].view?.webContents) return;
      event.preventDefault();
    });
    return own;
  }

  const now = (): PageNow | null => {
    const { view, url, failed } = tabs[shown];
    const page = view?.webContents;
    if (!page || !url) return null;
    return {
      whose: shown,
      other: !!tabs[notThe(shown)].view,
      url,
      loading: page.isLoadingMainFrame(),
      back: canGo(page, -1),
      forward: canGo(page, 1),
      failed,
      agent: chat && tabs.agent.url ? { session: chat, url: tabs.agent.url, busy: isAtIt } : null,
    };
  };
  /** Chromium leaves out the pages nobody clicked on, which are all of the agent's. */
  const canGo = ({ navigationHistory: past }: Electron.WebContents, by: 1 | -1) =>
    shown === "agent" ? past.canGoToOffset(by) : by < 0 ? past.canGoBack() : past.canGoForward();
  const changed = () => onChange(now());

  function create(own: Session, whose: Whose): WebContentsView {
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
        // The agent's works on out of sight, where Chromium would slow it down.
        backgroundThrottling: whose === "person",
      },
    });
    // Until there is a page, the web app's own "Loading" shows through.
    made.setBackgroundColor("#00000000");
    made.setVisible(false);
    const page = made.webContents;
    giveTextMenu(page, hub);
    // Calls connect only through the gate, which these would otherwise go round.
    page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    // A page may close itself, as many do once a sign-in is over.
    page.on("destroyed", () => {
      if (tabs[whose].view !== made) return;
      forget(whose);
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
      if (may) load(to, own, whose);
      return { action: "deny" };
    });
    page.on("will-navigate", (event) => {
      if (!webPage(event.url, hub)) event.preventDefault();
    });
    // A page never keeps the person on it.
    page.on("will-prevent-unload", (event) => event.preventDefault());
    page.on("did-navigate-in-page", (_event, to, isMainFrame) => {
      if (!isMainFrame) return;
      tabs[whose].url = to;
      changed();
    });
    // There is no way back to the blank one an agent's page begins with, once another has come or failed to.
    const dropBlank = () => {
      const { navigationHistory: past } = page;
      if (past.length() > 1 && past.getEntryAtIndex(0).url === "about:blank") past.clear();
    };
    // The address is said once the page is there: one that a rule stopped never is.
    page.on("did-navigate", (_event, to) => {
      if (to === "about:blank") return;
      Object.assign(tabs[whose], { url: to, failed: false, came: true });
      // A page with no colour of its own stands on white.
      made.setBackgroundColor("#ffffff");
      dropBlank();
      changed();
    });
    page.on("did-fail-load", (_event, code, _words, to, isMainFrame) => {
      // -3: another page took its place, or it became a download.
      if (!isMainFrame || code === -3) return changed();
      Object.assign(tabs[whose], { url: to, failed: true });
      dropBlank();
      changed();
    });
    page.on("render-process-gone", () => {
      tabs[whose].failed = true;
      changed();
    });
    page.on("did-start-loading", changed);
    page.on("did-stop-loading", changed);
    return made;
  }

  function load(to: string, own: Session, whose: Whose) {
    const tab = tabs[whose];
    tab.view ??= create(own, whose);
    // The bar goes on naming the page that shows until this one does: a page could ask for another's
    // address that never comes, and look like it.
    tab.url ||= to;
    draw();
    // A page that asks for more than ever comes would keep the next one waiting.
    tab.view.webContents.stop();
    // What went wrong comes as did-fail-load.
    return tab.view.webContents.loadURL(to).catch(() => undefined);
  }

  /** Where the agent's page is while it does not show: with no window at all, no click reaches it. */
  let aside: BaseWindow | undefined;

  /** Puts the page that shows where the web app has room for it, and the rest out of sight. */
  function draw() {
    const open = window();
    const win = open?.isDestroyed() ? undefined : open;
    for (const whose of ["person", "agent"] as const) {
      const { view } = tabs[whose];
      if (!view) continue;
      const page = view.webContents;
      const room = win && whose === shown ? at : undefined;
      // With its window closed there is nobody to hear it, nor a way to stop it.
      page.setAudioMuted(whose === "agent" ? !room : !win);
      if (win && room) {
        show(view, win, room);
        continue;
      }
      // Else the keys would go on going to a page nobody sees.
      if (win && page.isFocused()) win.webContents.focus();
      if (whose === "person") view.setVisible(false);
      else setAside(view);
    }
  }

  function show(view: WebContentsView, win: BrowserWindow, room: Rect) {
    aside?.contentView.removeChildView(view);
    if (!win.contentView.children.includes(view)) win.contentView.addChildView(view);
    // The web app counts in its own pixels, which View → Zoom In makes larger.
    const zoom = win.webContents.getZoomFactor();
    const [x, y, width, height] = [room.x, room.y, room.width, room.height].map((n) =>
      Math.round(n * zoom),
    ) as [number, number, number, number];
    view.setBounds({ x, y, width, height });
    view.setBorderRadius(Math.round(RADIUS * zoom));
    view.setVisible(true);
    if (keys) view.webContents.focus();
    keys = false;
  }

  function setAside(view: WebContentsView) {
    aside ??= new BaseWindow({ ...ASIDE, show: false });
    if (aside.contentView.children.includes(view)) return;
    window()?.contentView.removeChildView(view);
    aside.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, ...ASIDE });
    view.setVisible(true);
  }

  function forget(whose: Whose) {
    const { view } = tabs[whose];
    tabs[whose] = noTab();
    const win = window();
    if (view && win && !win.isDestroyed()) {
      win.contentView.removeChildView(view);
      const focused = webContents.getFocusedWebContents();
      // Not while the person is in another app: this one would come to the front.
      if (win.isFocused() && (!focused || focused === view.webContents)) win.webContents.focus();
    }
    if (whose === "agent") {
      clearTimeout(idle);
      clearTimeout(rests);
      isAtIt = false;
      chat = given = undefined;
      aside?.destroy();
      aside = undefined;
    }
    if (shown === whose && tabs[notThe(whose)].view) {
      shown = notThe(whose);
      draw();
    }
  }

  function close(whose: Whose) {
    const { view } = tabs[whose];
    if (!view) return;
    const { webContents: page } = view;
    forget(whose);
    page.close();
    changed();
  }

  // ---- The agent's page

  /** The hub's chat whose page it is: no other one reads it, or acts on it. */
  let chat: string | undefined;
  /** What that chat last got of it to read, whole. */
  let given: Read | undefined;
  let idle: NodeJS.Timeout | undefined;
  /** Whether it is at work there, and when that is over. */
  let isAtIt = false;
  let rests: NodeJS.Timeout | undefined;
  const atIt = (is: boolean) => {
    clearTimeout(rests);
    if (isAtIt === is) return;
    isAtIt = is;
    changed();
  };
  /** A step under way there, and whether it began a download, which none of its steps may. */
  let atWork: { download: boolean } | undefined;
  /** One step at a time: there is one page. */
  let lastStep: Promise<unknown> = Promise.resolve();

  /** Makes ready to open an address there, if it leads out to the internet and is not the hub's own. */
  async function openForAgent(address: string, session: string) {
    const whose = person;
    const to = webPage(address, hub);
    const own = await whose?.session.catch(() => undefined);
    const out = to && (await isPublic(new URL(to), net));
    if (!whose || !own || whose !== person) throw new Refused(NOBODY);
    if (!out)
      throw new Refused(
        "Only the person opens that address: it is the hub’s own, or on their Mac or its network.",
      );
    // Another chat's page goes, with the way back to it: this one may never come, and leave that one there.
    const [showed, old] = [shown, tabs.agent.view?.webContents];
    if (old && chat !== session) {
      forget("agent");
      old.close();
    }
    chat = session;
    // Nothing of theirs is taken away: their own page goes on showing.
    if (!tabs.person.view || showed === "agent") shown = "agent";
    // Someone else may be signed in by then, or nobody.
    const go = async () => whose === person && load(to, own, "agent");
    if (tabs.agent.view) return go;
    // One that never held a page can't be told how to treat its first: a blank one goes before.
    tabs.agent.view = create(own, "agent");
    // At once, so that the panel does not blink where it takes another chat's place.
    tabs.agent.url = to;
    draw();
    const { webContents: page } = tabs.agent.view;
    await page.loadURL("about:blank").catch(() => undefined);
    if (whose !== person) throw new Refused(NOBODY);
    return go;
  }

  /** How many of several steps asked for at once were done, for the agent to hear if the rest goes wrong. */
  let done = 0;

  /**
   * Does what is asked of the page, one thing after the other. Says how many were left out, as another page
   * came: they were asked for the one that was there, and a thing there can have the same name.
   */
  async function doAll(
    { act, more = [] }: Extract<PageStep, { do: "act" }>,
    page: Electron.WebContents,
    stopped: AbortSignal,
    send: Send,
    settled: (quiet: number) => Promise<unknown>,
    leaves: () => boolean,
  ): Promise<number> {
    const acts = [act, ...more];
    const place = placeOf(page.getURL());
    let [nth, gone] = [0, false];
    const stays = (here = page.getURL()) => {
      gone = nth > 0 && (leaves() || placeOf(here) !== place);
      return !gone;
    };
    for (const one of acts) {
      try {
        if (nth > 0) await settled(BETWEEN_MS);
        if (!stays()) return acts.length - nth;
        if (atWork?.download) throw new Refused(DOWNLOAD);
        await actOn(send, one, () => page.getURL(), stays);
      } catch (error) {
        if (stopped.aborted || (!gone && stays())) throw error;
        return acts.length - nth;
      }
      nth++;
      if (more.length > 0) done = nth;
    }
    return 0;
  }

  async function doStep(step: PageStep, session: string, stopped: AbortSignal) {
    done = 0;
    stopped.throwIfAborted();
    let goes = step.do === "open" ? await openForAgent(step.url, session) : undefined;
    const page = tabs.agent.view?.webContents;
    if (!page || chat !== session || (!goes && page.isCrashed())) throw new Refused(GONE);
    if (step.do === "back") {
      const { navigationHistory: past } = page;
      if (!past.canGoToOffset(-1)) throw new Refused("There is no page before this one.");
      goes = async () => past.goToOffset(-1);
    }
    clearTimeout(idle);
    const mine = { download: false };
    atWork = mine;
    atIt(true);
    try {
      return await onPage(page, stopped, goes, async (send, settled, leaves) => {
        const undone =
          step.do === "act" ? await doAll(step, page, stopped, send, settled, leaves) : 0;
        if (step.do === "scroll") await scrollDown(send);
        for (let [tries, waits] = [1, 0]; ; ) {
          const came = await settled();
          if (mine.download) throw new Refused(DOWNLOAD);
          let seen: Read;
          try {
            const text = await read(send);
            seen = { url: page.getURL(), title: page.getTitle(), text };
          } catch (error) {
            // It went on to another page just then.
            if (stopped.aborted || tries++ === 3) throw error;
            continue;
          }
          // ponytail: a page that shows a lot at once, and what matters a moment later without fetching it,
          // is read too early. The agent looks again.
          const early = seen.text.length < BARE && Date.now() - came < LEADS_MS;
          // Not for ever: one may send itself on without end.
          if (early && waits++ < 20) continue;
          const news = "changes" in step && given ? changes(given.text, seen.text) : undefined;
          given = seen;
          return {
            // As much as the hub takes of each.
            url: seen.url.slice(0, 20_000),
            title: seen.title.slice(0, 1_000),
            ...cut(news ?? seen.text),
            ...(news !== undefined && { changes: true as const }),
            ...(undone > 0 && { undone }),
          };
        }
      });
    } finally {
      atWork = undefined;
      const rest = () => {
        // Not while the person looks at it.
        if (at && shown === "agent") idle = setTimeout(rest, IDLE_MS);
        else close("agent");
      };
      if (tabs.agent.view) {
        idle = setTimeout(rest, IDLE_MS);
        rests = setTimeout(atIt, atItMs, false);
      }
    }
  }

  return {
    now,

    /** The person the hub says is signed in, or nobody: the page of whoever was before closes. */
    setPerson(next: string | undefined) {
      if (next === person?.id) return;
      close("agent");
      close("person");
      shown = "person";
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
        shown = "person";
        load(page, own, "person");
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
      shown = "person";
      load(to.page, own, "person");
      return true;
    },

    /** Shows the person's own page or their agent's, if it has one. */
    show(whose: unknown) {
      if ((whose !== "person" && whose !== "agent") || !tabs[whose].view) return;
      shown = whose;
      draw();
      changed();
    },

    /** Does one step for the agent of one of the hub's chats, on its own page. Never throws. */
    step(step: PageStep, session: string, stopped: AbortSignal): Promise<BrowseAnswer> {
      const mine = lastStep.then(async (): Promise<BrowseAnswer> => {
        const late = AbortSignal.timeout(stepMs);
        try {
          return { page: await doStep(step, session, AbortSignal.any([stopped, late])) };
        } catch (error) {
          const { name, message } = error instanceof Error ? error : new Error();
          const after = done;
          const refused = (words: string): BrowseAnswer => ({
            error: { why: "refused", words: after > 0 ? partly(after, words) : words },
          });
          if (error instanceof Refused) return refused(message);
          if (late.aborted || name === "TimeoutError") {
            const page = tabs.agent.view?.webContents;
            if (page && !(await answers(page))) close("agent");
            return after > 0 ? refused(SLOW) : { error: { why: "slow" } };
          }
          // Only Chromium's code for it: the rest of what it says can hold words of the page.
          const [words = ""] = /net::ERR_[A-Z0-9_]+/.exec(message) ?? [];
          if (after > 0) return refused(words ? `The page did not open (${words}).` : FAILED);
          return { error: { why: "failed", words } };
        }
      });
      lastStep = mine;
      return mine;
    },

    act(what: BrowserAct) {
      const { view, url } = tabs[shown];
      const page = view?.webContents;
      if (!page) return;
      const { navigationHistory: past } = page;
      if (what === "back") shown === "agent" ? past.goToOffset(-1) : past.goBack();
      if (what === "forward") shown === "agent" ? past.goToOffset(1) : past.goForward();
      if (what === "reload") page.reload();
      if (what === "stop") page.stop();
      if (what === "outside" && webPage(url, hub)) void shell.openExternal(url);
      if (what === "focus" && at) page.focus();
    },

    /**
     * How the agent's page looks now, small, whether it shows or not: for the web app's small window. Of the
     * agent's alone, whose words the hub has anyway. Null without one, or while it can't be seen.
     */
    async picture(): Promise<string | null> {
      const { view, came } = tabs.agent;
      const seen = came ? await view?.webContents.capturePage().catch(() => undefined) : undefined;
      if (!seen || seen.isEmpty()) return null;
      const small = seen.resize({ width: Math.min(SMALL, seen.getSize().width) });
      return `data:image/jpeg;base64,${small.toJPEG(75).toString("base64")}`;
    },

    /** Where the web app has room for the page, in its own pixels; nothing to put it out of sight. */
    place(rect: unknown) {
      at = isRect(rect) ? rect : undefined;
      draw();
    },

    /** Reloads the page if the person is in it. */
    reloaded(): boolean {
      const page = tabs[shown].view?.webContents;
      if (!page?.isFocused()) return false;
      page.reload();
      return true;
    },
  };
}
