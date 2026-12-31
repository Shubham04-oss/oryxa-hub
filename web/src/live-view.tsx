// The live picture of the agent's browser, streamed from the person's Cloudflare Container VM over
// RFB/WebSocket and drawn by noVNC. Loaded lazily when first shown (web/src/browser-pane.tsx).
import type RFB from "@novnc/novnc";
import { type ClipboardEvent, useEffect, useRef } from "react";
import type { Control } from "./data/browser.ts";

export type LiveViewProps = {
  url: string;
  protocol: string;
  control: Control;
  /** It is there: its width by its height. */
  onConnect?: (shape: number) => void;
  onLost: () => void;
};

export type LiveSession = {
  setControl: (control: Control) => void;
  paste: (text: string) => void;
  disconnect: () => void;
};

const XK_CONTROL_L = 0xffe3;
const XK_V = 0x0076;
/**
 * Keys that no keyboard has (`vm/daemon/rfb.ts`), only ever let go: so a machine from before this takes
 * no notice. The machine knows which window has the keys, and does there what these ask for.
 */
const SELECT_ALL = 0x1fe00001;
const COPY = 0x1fe00002;
const PASTE_OWN = 0x1fe00003;
/** How long after ⌘C its text may come, and how much of it. */
const COPY_MS = 5_000;
const MOST_COPIED = 256 * 1024;

function sendPasteShortcut(client: RFB) {
  client.sendKey(XK_CONTROL_L, "ControlLeft", true);
  client.sendKey(XK_V, "KeyV", true);
  client.sendKey(XK_V, "KeyV", false);
  client.sendKey(XK_CONTROL_L, "ControlLeft", false);
}

/**
 * Lazily imports `@novnc/novnc` and opens one RFB WebSocket connection into `target`, sending the
 * single-use ticket solely through `Sec-WebSocket-Protocol` (`wsProtocols: [protocol]`).
 */
export function connectLiveView(params: {
  target: HTMLElement;
  url: string;
  protocol: string;
  control: Control;
  onConnect?: (shape: number) => void;
  onLost: () => void;
}): LiveSession {
  let active = true;
  let connected = false;
  let pausedForHidden = false;
  let currentControl: Control = params.control;
  let rfb: RFB | null = null;
  /** Until when each ⌘C that is not answered yet may be. */
  let asked: number[] = [];
  /** The keys that went down on the computer since the last ⌘. */
  const pressed = new Set<string>();

  // The machine's answer to ⌘C, the only text it sends: the picture's own messages are never text. The
  // clipboard noVNC tells of is not used, since any page on the computer can fill that by itself.
  const onMessage = (event: MessageEvent) => {
    if (typeof event.data !== "string") return;
    event.stopImmediatePropagation();
    const now = performance.now();
    asked = asked.filter((until) => until > now);
    if (!asked.shift() || !event.data || event.data.length > MOST_COPIED) return;
    void navigator.clipboard.writeText(event.data).catch(() => {});
  };

  const detachRfb = () => {
    connected = false;
    const existing = rfb;
    rfb = null;
    existing?.disconnect();
  };

  const lose = () => {
    if (!active || pausedForHidden) return;
    detachRfb();
    params.onLost();
  };

  const start = () => {
    if (!active || document.hidden || rfb) return;
    void import("@novnc/novnc").then(
      ({ default: RFBClient }) => {
        if (!active || document.hidden || rfb) return;
        asked = [];
        const socket = new WebSocket(params.url, [params.protocol]);
        socket.addEventListener("message", onMessage);
        const client = new RFBClient(params.target, socket, { shared: true });
        client.viewOnly = currentControl !== "person";
        client.scaleViewport = true;
        client.focusOnClick = true;
        client.background = "transparent";
        client.addEventListener("connect", () => {
          if (active && !pausedForHidden && rfb === client) {
            connected = true;
            const screen = params.target.querySelector("canvas");
            params.onConnect?.(screen ? screen.width / screen.height : 0);
          }
        });
        client.addEventListener("disconnect", () => lose());
        client.addEventListener("securityfailure", () => lose());
        rfb = client;
      },
      () => lose(),
    );
  };

  // ⌘ and what is pressed with it are the Mac's: Quit, Close, and Paste, which then brings the text
  // (`onPaste` below). noVNC would send them on with Alt, and cancel them here.
  const onKeyDown = (event: KeyboardEvent) => {
    if (currentControl !== "person") return;
    if (!event.metaKey) {
      // Of these the Mac says when they are let go, also while ⌘ is down.
      if (!/^(Shift|Control|Alt|CapsLock)$/.test(event.key)) pressed.add(event.code);
      return;
    }
    event.stopPropagation();
    // Of any other it does not, and it would stay down on the computer. noVNC skips those that are up.
    for (const code of pressed)
      event.target?.dispatchEvent(new KeyboardEvent("keyup", { code, bubbles: true }));
    pressed.clear();
    const key = event.key.toLowerCase();
    const alone = !event.shiftKey && !event.ctrlKey && !event.altKey;
    // The Mac's Select All would mark the whole app, its Undo change what is in the message box, and its
    // Copy take what is marked in the app.
    if (key === "a" || key === "z" || (key === "c" && alone)) event.preventDefault();
    if (!alone || event.repeat || !connected) return;
    if (key === "a") rfb?.sendKey(SELECT_ALL, "", false);
    if (key === "c" && rfb) {
      asked.push(performance.now() + COPY_MS);
      rfb.sendKey(COPY, "", false);
    }
  };

  const onVisibility = () => {
    if (!active) return;
    if (document.hidden) {
      // Disconnect cleanly in hidden tabs so idle containers can sleep instead of staying pinned.
      pausedForHidden = true;
      detachRfb();
    } else if (pausedForHidden) {
      // Single-use ticket was already consumed on the previous connect: ask parent for a fresh one.
      pausedForHidden = false;
      params.onLost();
    }
  };

  params.target.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("visibilitychange", onVisibility);
  if (document.hidden) {
    pausedForHidden = true;
  } else {
    start();
  }

  return {
    setControl(next: Control) {
      currentControl = next;
      asked = [];
      if (rfb) rfb.viewOnly = next !== "person";
    },
    paste(text: string) {
      if (currentControl !== "person" || !rfb) return;
      // With a picture on the Mac's clipboard, or nothing: what was copied in Files is still there.
      if (!text) return rfb.sendKey(PASTE_OWN, "", false);
      rfb.clipboardPasteFrom(text);
      if (connected) sendPasteShortcut(rfb);
    },
    disconnect() {
      active = false;
      params.target.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("visibilitychange", onVisibility);
      detachRfb();
    },
  };
}

export default function LiveView({ url, protocol, control, onConnect, onLost }: LiveViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const session = useRef<LiveSession | null>(null);
  const controlRef = useRef<Control>(control);
  const callbacks = useRef({ onConnect, onLost });
  callbacks.current = { onConnect, onLost };

  useEffect(() => {
    controlRef.current = control;
    session.current?.setControl(control);
  }, [control]);

  useEffect(() => {
    const target = box.current;
    if (!target) return;
    const live = connectLiveView({
      target,
      url,
      protocol,
      control: controlRef.current,
      onConnect: (shape) => callbacks.current.onConnect?.(shape),
      onLost: () => callbacks.current.onLost(),
    });
    session.current = live;
    return () => {
      live.disconnect();
      if (session.current === live) session.current = null;
    };
  }, [url, protocol]);

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (controlRef.current !== "person") return;
    event.preventDefault();
    session.current?.paste(event.clipboardData?.getData("text/plain") ?? "");
  };

  return <div className="computer-picture" ref={box} onPaste={onPaste} />;
}
