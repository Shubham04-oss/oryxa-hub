// The cloud computer in a card: a small picture that moves, to look at and nothing else. It connects while
// it is in sight. browser-pane.tsx has the one that can be taken over.
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { type LiveViewInfo, loadBrowser } from "./data/browser.ts";
import type { LiveViewProps } from "./live-view.tsx";

const LiveView = lazy<(props: LiveViewProps) => ReactNode>(() =>
  import("./live-view.tsx").catch(() => ({ default: () => null })),
);

export function LiveScreen({ on }: { on: boolean }) {
  const [view, setView] = useState<LiveViewInfo>();
  const [isShown, setIsShown] = useState(false);
  useEffect(() => {
    if (!on) return;
    let live = true;
    // ponytail: asked for once. One that is asleep or breaks off leaves the empty screen; its page tells more.
    loadBrowser().then(
      (view) => live && setView(view),
      () => undefined,
    );
    return () => {
      live = false;
      setView(undefined);
      setIsShown(false);
    };
  }, [on]);
  return (
    <div
      className="live-screen"
      data-shown={isShown || undefined}
      role="img"
      aria-label="The cloud computer, live"
    >
      {view && (
        <Suspense fallback={null}>
          <LiveView
            {...view}
            control="agent"
            onConnect={() => setIsShown(true)}
            onLost={() => {
              setView(undefined);
              setIsShown(false);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
