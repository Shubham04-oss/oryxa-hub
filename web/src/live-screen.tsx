// The cloud computer in a card: a small picture that moves, to look at and nothing else. It connects while
// it is in sight. browser-pane.tsx has the one that can be taken over.
import { type CSSProperties, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { type LiveViewInfo, loadBrowser } from "./data/browser.ts";
import type { LiveViewProps } from "./live-view.tsx";

const LiveView = lazy<(props: LiveViewProps) => ReactNode>(() =>
  import("./live-view.tsx").catch(() => ({ default: () => null })),
);

export function LiveScreen({ on }: { on: boolean }) {
  const [view, setView] = useState<LiveViewInfo>();
  /** As wide as it is high, once it is there. */
  const [shape, setShape] = useState<number>();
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
      setShape(undefined);
    };
  }, [on]);
  return (
    <div
      className="live-screen"
      data-shown={shape !== undefined || undefined}
      style={shape ? ({ "--shape": shape } as CSSProperties) : undefined}
      role="img"
      aria-label="The cloud computer, live"
    >
      {view && (
        <Suspense fallback={null}>
          <LiveView
            {...view}
            control="agent"
            onConnect={setShape}
            onLost={() => {
              setView(undefined);
              setShape(undefined);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
