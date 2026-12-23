// The live picture of the agent's browser, drawn by Amazon DCV's web player: how AgentCore streams
// it. AWS's BrowserLiveView is this same player inside its Cloudscape kit; only the picture is
// wanted here. Loaded when first shown: the player is 2 MB (web/src/browser-pane.tsx).
import dcv, { type Connection } from "dcv";
import { useEffect, useRef, useState } from "react";

/** The browser's own size (VIEW in agent/lib/browser.ts), scaled to fit the pane. */
const WIDTH = 800;
const HEIGHT = 1080;
const TARGET = "agent-browser";

/**
 * Connects Amazon's player to the browser's live view, drawing into TARGET. `onLost` runs when it
 * cannot connect or the connection drops. Returns what disconnects it.
 */
export function play(url: string, origin: string, onLost: () => void): () => void {
  let shown = true;
  let signedIn = false;
  let connection: Connection | undefined;
  const lost = () => {
    if (shown) onLost();
  };
  // The address is signed as a whole: every request the player makes carries its signature.
  const httpExtraSearchParams = () => new URL(url).searchParams;
  dcv.setLogLevel(dcv.LogLevel.WARN);
  dcv.authenticate(url, {
    promptCredentials: lost,
    // Once signed in, AWS's player reports its sign-in closing as an error (code 10), which AWS's
    // own component ignores: only an error before then means it cannot connect.
    error: () => {
      if (!signedIn) lost();
    },
    httpExtraSearchParams,
    success: (_auth, [session]) => {
      signedIn = true;
      if (!shown) return;
      if (!session) return lost();
      dcv
        .connect({
          ...session,
          url,
          divId: TARGET,
          // Absolute: the player reads anything else as relative to the page it is on.
          baseUrl: `${origin}/dcvjs`,
          // Never the microphone, camera or files, which it turns on unless told.
          // ponytail: no pasting into the page. The player's clipboard takes every paste in the
          // whole window, the message box's too, and sends it to the page.
          enabledChannels: ["display", "input"],
          clipboardAutoSync: false,
          enableWebAuthN: false,
          observers: { httpExtraSearchParams, disconnect: lost },
        })
        .then((made) => {
          if (!shown) return made.disconnect();
          connection = made;
          // The remote screen at the page's own size, as AWS's component asks for it: a larger one
          // would show only its corner here.
          const rect = { x: 0, y: 0, width: WIDTH, height: HEIGHT };
          made
            .requestDisplayLayout([{ name: "Main Display", rect, primary: true }])
            ?.catch(() => {});
        }, lost);
    },
  });
  return () => {
    shown = false;
    connection?.disconnect();
  };
}

export default function LiveView({ url, onLost }: { url: string; onLost: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width = 0, height = 0 } = entry?.contentRect ?? {};
      setScale(Math.min(width / WIDTH, height / HEIGHT));
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => play(url, location.origin, onLost), [url, onLost]);
  return (
    <div className="browser-picture" ref={box}>
      <div style={{ width: WIDTH, height: HEIGHT, scale: String(scale) }}>
        {/* The player sizes what it draws from this element's own style. */}
        <div id={TARGET} style={{ width: WIDTH, height: HEIGHT }} />
      </div>
    </div>
  );
}
