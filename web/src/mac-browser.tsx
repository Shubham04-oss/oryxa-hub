// The Mac app's own Browser in the panel: its bar, and the room for its page. The page is the app's to
// draw (desktop/src/browser.ts), over this one, so it steps aside for whatever opens on top of it.
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { MacBrowserBridge, MacPage } from "./data/this-mac.ts";
import { usePanel } from "./panel.tsx";
import { pathOf, site } from "./tool-row.tsx";
import { Button, IconButton, Loading, Mascot, Notice, PanelCard } from "./ui.tsx";

export function MacBrowser() {
  const { wide, setWide, setSlot, doing, onMac } = usePanel();
  const [now, setNow] = useState<MacPage | null>(null);
  const [typed, setTyped] = useState<string>();
  const [refused, setRefused] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const composer = useCallback((el: HTMLElement | null) => setSlot("composer", el), [setSlot]);
  const browser = window.thisMac?.browser;
  useEffect(() => browser?.watch(setNow), [browser]);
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
  const lost = now?.failed && !now.loading;
  const agents = now?.whose === "agent";
  const using = agents && onMac && doing === "working";
  let words = agents ? "Your agent’s page." : "Your agent has a page open.";
  if (using) words = "Your agent is using this page, on your Mac.";
  else if (agents && onMac && doing === "waiting") words = "Your agent is waiting for you.";
  return (
    <div className="page-slot">
      <form
        className="panel-bar"
        onSubmit={(event) => {
          event.preventDefault();
          void go();
        }}
      >
        <IconButton label="Back" icon="back" disabled={!now?.back} onClick={act("back")} />
        <IconButton
          label="Forward"
          icon="forward"
          disabled={!now?.forward}
          onClick={act("forward")}
        />
        {now?.loading ? (
          <IconButton label="Stop" icon="close" onClick={act("stop")} />
        ) : (
          <IconButton label="Reload" icon="reload" disabled={!now} onClick={act("reload")} />
        )}
        <div className="address-box">
          <input
            ref={field}
            className="field"
            aria-label="Address"
            placeholder="Search or type an address"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed ?? now?.url ?? ""}
            onChange={(event) => type(event.target.value)}
            onFocus={(event) => event.target.select()}
            onBlur={() => refused || type(undefined)}
            onKeyDown={(event) => {
              if (event.key === "Escape") type(undefined);
            }}
          />
          {/* The address as it reads best, until the person is in the field. */}
          {now && typed === undefined && (
            <span className="address trunc" aria-hidden="true">
              <strong>{site(now.url)}</strong>
              {pathOf(now.url)}
            </span>
          )}
        </div>
        <IconButton
          label="Open in your browser"
          icon="open"
          disabled={!now}
          onClick={act("outside")}
        />
        <IconButton
          label={wide ? "Back beside the chat" : "Expand"}
          icon={wide ? "shrink" : "expand"}
          onClick={() => setWide(!wide, "browser")}
        />
      </form>
      {refused && (
        <p className="error panel-line" role="alert">
          Could not open that.
        </p>
      )}
      {!now && (
        <PanelCard
          title="No page open"
          line="Links from the chat open here. You can also type an address or a search."
        />
      )}
      {now && !now.failed && <Page browser={browser} />}
      {now?.failed && (
        <div className="browser-page browser-away">
          {lost ? (
            <Notice role="alert" loud={{ label: "Try again", onPick: act("reload") }}>
              Could not open this page.
            </Notice>
          ) : (
            <Loading />
          )}
        </div>
      )}
      {(wide || agents || now?.other) && (
        <div className="browser-foot" data-wide={wide || undefined}>
          {agents || now?.other ? (
            <p role="status" className="browser-now">
              <Mascot size={26} className={`mascot ${using ? "nod" : ""}`} />
              <span className="trunc">{words}</span>
            </p>
          ) : (
            <span />
          )}
          {wide && <div className="browser-composer" ref={composer} />}
          {now?.other && (
            <Button small onClick={() => void browser.show(agents ? "person" : "agent")}>
              {agents ? "Your page" : "See it"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** What can lie over the page: menus, questions, Settings, the computer's small window, the sidebar. */
const OVER = ".popup, .dim, .settings-backdrop, .small-window";

/** The room for the page, which the app draws there. */
function Page({ browser }: { browser: MacBrowserBridge }) {
  const { side, pip } = usePanel();
  const box = useRef<HTMLButtonElement>(null);
  const said = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks again when the sidebar or the small window comes or goes.
  useEffect(() => {
    let frame = 0;
    const look = () => {
      cancelAnimationFrame(frame);
      if (!box.current) return;
      const { x, y, width, height } = box.current.getBoundingClientRect();
      const covered = [...document.querySelectorAll(`${OVER}, #side`)].some((el) => {
        const over = el.getBoundingClientRect();
        return (
          over.width > 0 &&
          over.left < x + width &&
          over.right > x &&
          over.top < y + height &&
          over.bottom > y
        );
      });
      const at = covered ? null : { x, y, width, height };
      if (said.current !== JSON.stringify(at)) {
        said.current = JSON.stringify(at);
        void browser.place(at);
      }
      // They move as they open, and the small window whenever it is dragged; nothing says when.
      if (document.querySelector(OVER)) frame = requestAnimationFrame(look);
    };
    look();
    const size = new ResizeObserver(look);
    if (box.current) size.observe(box.current);
    const opens = new MutationObserver(look);
    opens.observe(document.body, { childList: true });
    addEventListener("resize", look);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      opens.disconnect();
      removeEventListener("resize", look);
    };
  }, [browser, side, pip]);
  useEffect(() => () => void browser.place(null), [browser]);
  return (
    // Without a mouse, Return goes into the page, and ⌘L comes back out of it.
    <button
      type="button"
      className="mac-page"
      ref={box}
      aria-label="Go into the page"
      onClick={() => void browser.act("focus")}
    />
  );
}

/**
 * Links in the chat and in a document open in the app's own Browser. With ⌘ held they open outside, as
 * every other does.
 * File → Open Location brings the Browser up with the cursor in its address, from its page too.
 */
export function useMacBrowser() {
  const panel = usePanel();
  const show = useRef(panel.show);
  show.current = panel.show;
  useEffect(() => {
    const click = (event: MouseEvent) => {
      const browser = window.thisMac?.browser;
      const link = (event.target as Element).closest<HTMLAnchorElement>(
        ":is(.thread, .doc-body) a[target=_blank]",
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
      if (!window.thisMac?.browser || document.querySelector(".dim, .settings-backdrop")) return;
      flushSync(() => show.current("browser"));
      document.querySelector<HTMLInputElement>(".address-box input")?.focus();
    };
    document.addEventListener("click", click);
    addEventListener("oryxa-hub:address", address);
    return () => {
      document.removeEventListener("click", click);
      removeEventListener("oryxa-hub:address", address);
    };
  }, []);
}
