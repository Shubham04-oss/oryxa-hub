// The Mac app's own Browser beside the chat: its bar, the room for its page, and the small window that
// shows what an agent does there. The page is the app's to draw (desktop/src/browser.ts), over this one, so
// it steps aside for whatever opens on top of it.
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type AgentView, useAgents } from "./agents.tsx";
import type { MacBrowserBridge, MacPage } from "./data/this-mac.ts";
import { isOver } from "./over.ts";
import { ToolEmpty, ToolFoot, ToolSheet, usePanel, usePlan } from "./panel.tsx";
import { Face } from "./parts/people.tsx";
import { SmallWindow, useWatched } from "./small-window.tsx";
import { pathOf, site } from "./tool-row.tsx";
import { Button, IconButton, Loading, Mascot } from "./ui.tsx";

/** The page in the app's own Browser, now and at every change; null without one, or without the app. */
export function useMacPage(): MacPage | null {
  const [now, setNow] = useState<MacPage | null>(null);
  const browser = window.thisMac?.browser;
  useEffect(() => browser?.watch(setNow), [browser]);
  return now;
}

/**
 * Whose agent's the open page is, for the open chat: its own or one of a job of it. `busy` while it is at
 * work there. Without `of` it is another chat's, or one of an agent that is gone.
 */
export function useWhoBrowses(page: MacPage | null): { of?: AgentView; busy: boolean } {
  const { doing, onMac, workers } = usePanel();
  const { all, open } = useAgents();
  // An app before 0.7.0 does not say whose it is, so only this chat's own steps do.
  if (!page?.agent) return { of: open, busy: onMac && doing === "working" };
  const worker = workers.find(({ session }) => session === page.agent?.session);
  const of = worker && (worker.agent ? all?.find(({ id }) => id === worker.agent) : open);
  return { of, busy: !!worker?.works && page.agent.busy };
}

export function MacBrowser() {
  const { doing, onMac, you } = usePanel();
  const tool = usePlan()?.tool;
  const now = useMacPage();
  const { of, busy } = useWhoBrowses(now);
  const [typed, setTyped] = useState<string>();
  const [refused, setRefused] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const browser = window.thisMac?.browser;
  useEffect(() => {
    if (!isAsked) return;
    isAsked = false;
    field.current?.focus();
  }, []);
  if (!browser) return null;

  const act = (what: Parameters<MacBrowserBridge["act"]>[0]) => () => void browser.act(what);
  const type = (text: string | undefined) => {
    setTyped(text);
    setRefused(false);
  };
  const go = async () => {
    const text = field.current?.value ?? "";
    if (await browser.go(text).catch(() => false)) {
      type(undefined);
      field.current?.blur();
    } else setRefused(true);
  };
  const agents = now?.whose === "agent";
  const waits = agents && onMac && doing === "waiting";
  const name = of?.name ?? "Another agent";
  // Two of them give way where the address would be left with no room.
  const isLong = !tool || (tool.bar.w >= 340 && tool.w >= 576);
  const bar = (
    <form
      className="browser-bar"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
    >
      <IconButton
        {...{ label: "Back", icon: "back", iconSize: 15, tip: "native" }}
        disabled={!now?.back}
        onClick={act("back")}
      />
      {isLong && (
        <IconButton
          {...{ label: "Forward", icon: "forward", iconSize: 15, tip: "native" }}
          disabled={!now?.forward}
          onClick={act("forward")}
        />
      )}
      {now?.loading ? (
        <IconButton label="Stop" icon="close" iconSize={13} tip="native" onClick={act("stop")} />
      ) : (
        <IconButton
          {...{ label: "Reload", icon: "reload", iconSize: 14, tip: "native" }}
          disabled={!now}
          onClick={act("reload")}
        />
      )}
      <div className="address-box">
        <input
          ref={field}
          className="field"
          aria-label="Address"
          aria-invalid={refused || undefined}
          placeholder="Search or type an address"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={typed ?? now?.url ?? ""}
          onChange={(event) => type(event.target.value)}
          onFocus={(event) => event.target.select()}
          // Hidden with the keyboard in it, as the window is made small, it keeps what was typed.
          onBlur={(event) => refused || !event.target.checkVisibility() || type(undefined)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || typed === undefined) return;
            // The first one is for what was typed, the next for the window that the page fills.
            event.preventDefault();
            type(undefined);
          }}
        />
        {/* The address as it reads best, until the person is in the field. */}
        {now && typed === undefined && (
          <span className="address cut" aria-hidden="true">
            <strong>{site(now.url) || now.url}</strong>
            {pathOf(now.url)}
          </span>
        )}
      </div>
      {isLong && (
        <IconButton
          {...{ label: "Open in your browser", icon: "open", iconSize: 14, tip: "native" }}
          disabled={!now}
          onClick={act("outside")}
        />
      )}
    </form>
  );
  const foot = now && (
    <ToolFoot
      face={
        agents ? (
          <Mascot
            {...{ character: of?.character, size: 34, whole: true }}
            state={busy ? "Working" : waits ? "Needs you" : "Idle"}
          />
        ) : (
          <Face name={you} size={28} tone={0} />
        )
      }
      title={
        !agents
          ? "Your page"
          : busy
            ? `${name} is reading this page`
            : waits
              ? `${name} waits for you`
              : `${name}’s page`
      }
      line={
        agents
          ? "In the Browser on your Mac"
          : now.other
            ? `${name} has a page open too`
            : "Only you see it"
      }
    >
      {now.other && (
        <Button size={34} onClick={() => void browser.show(agents ? "person" : "agent")}>
          <span className="cut">{agents ? "Your page" : `See ${name}’s`}</span>
        </Button>
      )}
    </ToolFoot>
  );
  return (
    <ToolSheet title="Browser" bar={bar} foot={foot}>
      {refused && (
        <p className="error browser-refused" role="alert">
          Could not open that.
        </p>
      )}
      {!now && (
        <ToolEmpty
          title="No page open"
          line="Links from the chat open here. You can also type an address or a search."
        />
      )}
      {now && !now.failed && <Page browser={browser} loading={now.loading} />}
      {now?.failed &&
        (now.loading ? (
          <Loading />
        ) : (
          <ToolEmpty
            title={<span role="alert">Could not open this page</span>}
            state="Did not work"
          >
            <Button size={36} kind="do" onClick={act("reload")}>
              Try again
            </Button>
          </ToolEmpty>
        ))}
    </ToolSheet>
  );
}

/** How often a small picture of the page is looked at again. */
const LOOK_MS = 1000;

/** The page an agent has open there, in small, with its site over it. It looks for as long as it is drawn. */
export function SmallPage({ url }: { url: string }) {
  const [picture, setPicture] = useState<string>();
  const browser = window.thisMac?.browser;
  useEffect(() => {
    let live = true;
    let next: ReturnType<typeof setTimeout>;
    // The next one only after this one has come, however long that takes.
    const look = async () => {
      const seen = document.hidden ? undefined : await browser?.picture?.().catch(() => undefined);
      if (!live) return;
      if (seen) setPicture(seen);
      next = setTimeout(look, LOOK_MS);
    };
    void look();
    return () => {
      live = false;
      clearTimeout(next);
    };
  }, [browser]);
  return (
    <div className="mini-page">
      <p className="mini-bar">
        <i />
        <i />
        <i />
        <span className="cut">{site(url)}</span>
      </p>
      {picture && <img src={picture} alt="" />}
    </div>
  );
}

/**
 * The page an agent of the open chat works on, small and over the chat, for as long as it does. Nothing with
 * an app before 0.7.0, which has no picture of it.
 */
export function BrowserSmall() {
  const { pip } = usePanel();
  const page = useMacPage();
  const { of, busy } = useWhoBrowses(page);
  const browser = window.thisMac?.browser;
  const url = page?.agent?.url;
  const small = useWatched("browser", !!browser?.picture && busy && !!url);
  const isShown = pip === "browser";
  if (!isShown || !url) return null;
  return (
    <SmallWindow
      title={busy ? `${of?.name ?? "An agent"} is browsing` : `${of?.name ?? "An agent"}’s page`}
      line={site(url)}
      working={busy}
      {...small.asks}
      onWatch={() => {
        small.asks.onWatch();
        void browser?.show("agent");
      }}
    >
      <SmallPage url={url} />
    </SmallWindow>
  );
}

/** What can lie over the page: menus, questions, Settings, Search, the drawer, a toast, and the sidebar. */
const OVER = ".popup, .dim, [data-over], .toast:not([data-visible=false]), .side";
/** Longer than any of those takes to come or go: the drawer has 0.3 s, a toast 0.4 s. */
const MOVES_MS = 500;

/** The room for the page, which the app draws there, its corners as round as `.mac-page`. */
function Page({ browser, loading }: { browser: MacBrowserBridge; loading: boolean }) {
  const place = usePlan()?.tool?.view(true);
  const at = JSON.stringify(place);
  const box = useRef<HTMLButtonElement>(null);
  const said = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks again when it stands elsewhere, or as large.
  useEffect(() => {
    let [frame, until] = [0, 0];
    const known = new WeakSet<Element>();
    const look = () => {
      cancelAnimationFrame(frame);
      if (!box.current) return;
      const { x, y, width, height } = box.current.getBoundingClientRect();
      const ours = [...document.querySelectorAll(OVER)];
      const covered = ours.some((el) => {
        const over = el.getBoundingClientRect();
        return (
          over.width > 0 &&
          over.left < x + width &&
          over.right > x &&
          over.top < y + height &&
          over.bottom > y
        );
      });
      // Without a width it waits, hidden, for a larger window.
      const now = covered || !width ? null : { x, y, width, height };
      if (said.current !== JSON.stringify(now)) {
        said.current = JSON.stringify(now);
        void browser.place(now);
      }
      for (const el of [box.current, ...ours]) {
        if (known.has(el)) continue;
        known.add(el);
        size.observe(el);
      }
      // They move as they come and go; nothing says when.
      if (performance.now() < until) frame = requestAnimationFrame(look);
    };
    const begin = () => {
      until = performance.now() + MOVES_MS;
      look();
    };
    // Also a menu that grows while it is open, and the sidebar as it is shown or hidden.
    const size = new ResizeObserver(begin);
    const isOurs = (node: Node) =>
      node instanceof Element && (node.matches(OVER) || !!node.querySelector(OVER));
    // Wherever they are drawn. What an agent writes meanwhile is no reason to look.
    const opens = new MutationObserver((changes) => {
      const all = changes.flatMap(({ type, target, addedNodes, removedNodes }) =>
        type === "attributes" ? [target] : [...addedNodes, ...removedNodes],
      );
      if (all.some(isOurs)) begin();
    });
    begin();
    // A toast is taken out only some time after it has begun to leave.
    const attributeFilter = ["hidden", "data-removed"];
    opens.observe(document.body, { childList: true, subtree: true, attributeFilter });
    addEventListener("resize", begin);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      opens.disconnect();
      removeEventListener("resize", begin);
    };
  }, [browser, at]);
  useEffect(
    () => () => {
      said.current = "";
      void browser.place(null);
    },
    [browser],
  );
  return (
    // Without a mouse, Return goes into the page, and ⌘L comes back out of it.
    <button
      type="button"
      className="mac-page"
      ref={box}
      aria-label="Go into the page"
      onClick={() => void browser.act("focus")}
    >
      {/* To be seen until the first page is there, which the app draws over it. */}
      {loading && <Loading />}
    </button>
  );
}

/** ⌘L was pressed on a page without tools: the cursor is for the address once that is there. */
let isAsked = false;

/**
 * Links in the chat and in a document open in the app's own Browser. With ⌘ held they open outside, as
 * every other does.
 * File → Open Location brings the Browser up with the cursor in its address, from its page too. `onShow`
 * opens it beside the chat, from whatever page.
 */
export function useMacBrowser(onShow: (view: "browser") => void) {
  const show = useRef(onShow);
  show.current = onShow;
  useEffect(() => {
    const click = (event: MouseEvent) => {
      const browser = window.thisMac?.browser;
      const link = (event.target as Element).closest<HTMLAnchorElement>(
        ":is(.thread, .doc-body, .steps) a[target=_blank]",
      );
      if (!browser || !link || event.defaultPrevented || event.button !== 0) return;
      // This app's own pages are not the Browser's.
      if (link.origin === location.origin) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void browser.open(link.href).then(
        (here) => here && show.current("browser"),
        () => undefined,
      );
    };
    const address = () => {
      // Settings, or a question, is in front of it.
      if (!window.thisMac?.browser || document.querySelector(".dim, .settings")) return;
      // Search, the drawer or a menu would be too, and goes by its own Escape.
      if (isOver()) {
        const key = new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        });
        flushSync(() => (document.activeElement ?? document.body).dispatchEvent(key));
      }
      flushSync(() => show.current("browser"));
      const field = document.querySelector<HTMLInputElement>(".address-box input");
      isAsked = !field;
      field?.focus();
    };
    document.addEventListener("click", click);
    addEventListener("oryxa-hub:address", address);
    return () => {
      document.removeEventListener("click", click);
      removeEventListener("oryxa-hub:address", address);
    };
  }, []);
}
