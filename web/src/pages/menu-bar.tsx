// The small window under the Mac's menu bar icon (Mac app 0.7.0): a page of its own, outside the frame. Its
// window is the frost itself, so this draws none. ponytail: what waits and the way into the app; the drawn
// one (OutBar) is for who builds what is outside the window.
import { useEffect, useRef } from "react";
import { useSession } from "../auth.tsx";
import { loadFrame } from "../data/frame.ts";
import { Loaded, useFresh } from "../ui.tsx";

/** What the app gives this page alone (desktop/src/mac-preload.ts). */
type Bridge = { menuBar?: { fit(height: number): Promise<void> } };

export function MenuBarPage() {
  const { person } = useSession();
  const [load, retry] = useFresh(loadFrame);
  const page = useRef<HTMLElement>(null);
  // It shows once its height was said.
  useEffect(() => {
    const el = page.current;
    if (!el) return;
    const bridge = window.thisMac as (typeof window.thisMac & Bridge) | undefined;
    const watch = new ResizeObserver(() => void bridge?.menuBar?.fit(el.offsetHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <main className="menu-bar" ref={page}>
      {person && (
        <Loaded load={load} retry={retry}>
          {({ inboxCount }) => (
            <h1>{inboxCount ? `${inboxCount} waiting for you` : "Nothing needs you"}</h1>
          )}
        </Loaded>
      )}
      {/* Any link in it opens in the app's own window. */}
      <a className="btn other" href={person ? "/inbox" : "/sign-in"}>
        Open Oryxa Hub
      </a>
    </main>
  );
}
