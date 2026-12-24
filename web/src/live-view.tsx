// The live picture of the agent's browser, streamed from the person's Cloudflare Container VM over
// RFB/WebSocket and drawn by noVNC. Loaded lazily when first shown (web/src/browser-pane.tsx).
import type RFB from "@novnc/novnc";
import { type ClipboardEvent, useEffect, useRef } from "react";
import type { Control } from "./data/browser.ts";

export type LiveViewProps = {
  url: string;
  protocol: string;
  control: Control;
  onConnect?: () => void;
  onLost: () => void;
};

export type LiveSession = {
  setControl: (control: Control) => void;
  paste: (text: string) => boolean;
  disconnect: () => void;
};

const XK_CONTROL_L = 0xffe3;
const XK_V = 0x0076;
const XK_SUPER_L = 0xffeb;
const XK_SUPER_R = 0xffec;

function sendPasteShortcut(client: RFB, releaseMeta = false) {
  // Release Super/Meta when macOS Cmd+V triggered paste so Linux Chromium sees pure Ctrl+V.
  if (releaseMeta) {
    client.sendKey(XK_SUPER_L, "MetaLeft", false);
    client.sendKey(XK_SUPER_R, "MetaRight", false);
  }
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
  onConnect?: () => void;
  onLost: () => void;
}): LiveSession {
  let active = true;
  let connected = false;
  let pausedForHidden = false;
  let currentControl: Control = params.control;
  let rfb: RFB | null = null;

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
        const client = new RFBClient(params.target, params.url, {
          wsProtocols: [params.protocol],
          shared: true,
        });
        client.viewOnly = currentControl !== "person";
        client.scaleViewport = true;
        client.focusOnClick = true;
        client.background = "transparent";
        client.addEventListener("connect", () => {
          if (active && !pausedForHidden && rfb === client) {
            connected = true;
            params.onConnect?.();
          }
        });
        client.addEventListener("disconnect", () => lose());
        client.addEventListener("securityfailure", () => lose());
        rfb = client;
      },
      () => lose(),
    );
  };

  // Intercept Ctrl+V / Cmd+V in capture phase before noVNC's canvas keydown handler prevents the
  // browser paste event, sync the host clipboard over RFB, then trigger Ctrl+V in the Linux VM.
  const onKeyDown = (event: KeyboardEvent) => {
    if (currentControl !== "person" || !connected || !rfb) return;
    if (event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "v") {
      return;
    }
    const readText = navigator.clipboard?.readText;
    if (typeof readText !== "function") return;

    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();

    const usedMeta = event.metaKey;
    const finishPaste = (text?: string) => {
      if (!active || currentControl !== "person" || !connected || !rfb) return;
      if (text) rfb.clipboardPasteFrom(text);
      sendPasteShortcut(rfb, usedMeta);
    };

    try {
      void Promise.resolve(readText.call(navigator.clipboard)).then(
        (text) => finishPaste(text),
        () => finishPaste(),
      );
    } catch {
      finishPaste();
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
      if (rfb) rfb.viewOnly = next !== "person";
    },
    paste(text: string) {
      if (currentControl !== "person" || !rfb || !text) return false;
      rfb.clipboardPasteFrom(text);
      if (connected) sendPasteShortcut(rfb);
      return true;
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
      onConnect: () => callbacks.current.onConnect?.(),
      onLost: () => callbacks.current.onLost(),
    });
    session.current = live;
    return () => {
      live.disconnect();
      if (session.current === live) session.current = null;
    };
  }, [url, protocol]);

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!text) return;
    if (session.current?.paste(text)) {
      event.preventDefault();
    }
  };

  return <div className="browser-picture" ref={box} onPaste={onPaste} />;
}
