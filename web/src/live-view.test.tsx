// @vitest-environment happy-dom
// The live picture's connection to noVNC (web/src/live-view.tsx), with @novnc/novnc mocked:
// RFB can only render a real framebuffer against a live VNC server.
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Control } from "./data/browser.ts";
import LiveView, { connectLiveView } from "./live-view.tsx";
import { draw } from "./test-kit.tsx";

type Constructed = {
  target: HTMLElement;
  url: string;
  options: { wsProtocols?: string[]; shared?: boolean } | undefined;
  instance: FakeRFB;
};

const created = vi.hoisted(() => [] as Constructed[]);

class FakeRFB extends EventTarget {
  background = "";
  clipViewport = false;
  compressionLevel = 2;
  dragViewport = false;
  focusOnClick = false;
  qualityLevel = 6;
  resizeSession = false;
  scaleViewport = false;
  viewOnly = false;
  disconnected = 0;
  pasted: string[] = [];
  keys: [number, string, boolean | undefined][] = [];
  actions: string[] = [];

  constructor(
    target: HTMLElement,
    url: string,
    options?: { wsProtocols?: string[]; shared?: boolean },
  ) {
    super();
    created.push({ target, url, options, instance: this });
  }

  clipboardPasteFrom(text: string) {
    this.pasted.push(text);
    this.actions.push(`paste:${text}`);
  }

  sendKey(keysym: number, code: string, down?: boolean) {
    this.keys.push([keysym, code, down]);
    this.actions.push(`key:${keysym.toString(16)}:${code}:${String(down)}`);
  }

  disconnect() {
    this.disconnected += 1;
  }

  focus() {}
  blur() {}
}

vi.mock("@novnc/novnc", () => ({
  default: FakeRFB,
}));

const URL_ = "wss://hub.example/live/vm_0123456789abcdef0123456789abcdef";
const PROTOCOL = "oryxa-live.eyJhbGciOiJIUzI1NiJ9.payload.sig";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

function LiveViewHarness({
  onLost,
  bindSetControl,
}: {
  onLost: () => void;
  bindSetControl: (set: (next: Control) => void) => void;
}) {
  const [control, setControl] = useState<Control>("agent");
  bindSetControl(setControl);
  return <LiveView url={URL_} protocol={PROTOCOL} control={control} onLost={onLost} />;
}

describe("the noVNC live picture", () => {
  afterEach(() => {
    created.length = 0;
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
  });

  it("connects lazily with wsProtocols=[protocol], scaleViewport=true, and updates viewOnly live", async () => {
    const target = document.createElement("div");
    const onConnect = vi.fn();
    const onLost = vi.fn();

    const session = connectLiveView({
      target,
      url: URL_,
      protocol: PROTOCOL,
      control: "agent",
      onConnect,
      onLost,
    });
    await flush();

    expect(created).toHaveLength(1);
    const first = created[0];
    if (!first) throw new Error("expected RFB instance");
    expect(first.target).toBe(target);
    expect(first.url).toBe(URL_);
    expect(new URL(first.url).search).toBe("");
    expect(first.options).toEqual({ wsProtocols: [PROTOCOL], shared: true });
    expect(first.instance.scaleViewport).toBe(true);
    expect(first.instance.viewOnly).toBe(true);

    first.instance.dispatchEvent(new CustomEvent("connect"));
    expect(onConnect).toHaveBeenCalledOnce();

    // Flipping control updates viewOnly on the existing RFB without reconnecting.
    session.setControl("person");
    expect(first.instance.viewOnly).toBe(false);
    expect(created).toHaveLength(1);

    session.setControl("agent");
    expect(first.instance.viewOnly).toBe(true);

    // Intentional disconnect never reports lost.
    session.disconnect();
    expect(first.instance.disconnected).toBe(1);
    expect(onLost).not.toHaveBeenCalled();
  });

  it("reports lost on unexpected disconnect or securityfailure", async () => {
    for (const eventName of ["disconnect", "securityfailure"] as const) {
      created.length = 0;
      const onLost = vi.fn();
      const session = connectLiveView({
        target: document.createElement("div"),
        url: URL_,
        protocol: PROTOCOL,
        control: "agent",
        onLost,
      });
      await flush();

      created[0]?.instance.dispatchEvent(new CustomEvent(eventName, { detail: { clean: false } }));
      expect(onLost).toHaveBeenCalledOnce();
      session.disconnect();
    }
  });

  it("forwards clipboard paste only when the person has control", async () => {
    const onLost = vi.fn();
    let setControl!: (next: Control) => void;

    const root = await draw(
      <LiveViewHarness
        onLost={onLost}
        bindSetControl={(set) => {
          setControl = set;
        }}
      />,
    );
    await act(flush);
    const rfb = created[0]?.instance;
    if (!rfb) throw new Error("expected RFB instance");
    const picture = root.querySelector(".browser-picture") as HTMLElement;

    const firePaste = (text: string) => {
      const event = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
        clipboardData: { getData: (type: string) => string };
      };
      event.clipboardData = { getData: (type: string) => (type === "text/plain" ? text : "") };
      picture.dispatchEvent(event);
      return event.defaultPrevented;
    };

    // Ignored while agent holds control.
    expect(firePaste("secret-ignored")).toBe(false);
    expect(rfb.pasted).toEqual([]);

    // Flip control to person and verify paste forwards to RFB clipboard without reconnecting.
    await act(async () => setControl("person"));
    await act(flush);
    expect(created).toHaveLength(1);
    expect(rfb.viewOnly).toBe(false);

    expect(firePaste("pasted-value")).toBe(true);
    expect(rfb.pasted).toEqual(["pasted-value"]);
  });

  it("disconnects cleanly when document becomes hidden and asks to reconnect when visible again", async () => {
    const onLost = vi.fn();
    const session = connectLiveView({
      target: document.createElement("div"),
      url: URL_,
      protocol: PROTOCOL,
      control: "agent",
      onLost,
    });
    await flush();
    const first = created[0]?.instance;
    if (!first) throw new Error("expected RFB instance");

    // Hiding the tab disconnects cleanly without treating it as an error.
    setDocumentHidden(true);
    expect(first.disconnected).toBe(1);
    expect(onLost).not.toHaveBeenCalled();

    // Returning to the tab requests a fresh reconnect ticket.
    setDocumentHidden(false);
    expect(onLost).toHaveBeenCalledOnce();
    session.disconnect();
  });

  it("intercepts Ctrl+V and Cmd+V in capture phase before noVNC canvas, syncs clipboard, then sends Ctrl+V in order", async () => {
    const onLost = vi.fn();
    let setControl!: (next: Control) => void;
    const readText = vi.fn(async () => "host-clipboard-secret");
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });

    try {
      const root = await draw(
        <LiveViewHarness
          onLost={onLost}
          bindSetControl={(set) => {
            setControl = set;
          }}
        />,
      );
      await act(flush);
      const rfb = created[0]?.instance;
      if (!rfb) throw new Error("expected RFB instance");
      const picture = root.querySelector(".browser-picture") as HTMLElement;

      // Simulate noVNC's canvas child listener that calls preventDefault() on every keydown.
      const canvas = document.createElement("canvas");
      const canvasSeen = vi.fn((e: Event) => e.preventDefault());
      canvas.addEventListener("keydown", canvasSeen);
      picture.appendChild(canvas);

      // Connect RFB.
      rfb.dispatchEvent(new CustomEvent("connect"));

      // 1. While viewOnly (control === "agent"), Ctrl+V does NOT intercept or paste anything.
      expect(rfb.viewOnly).toBe(true);
      const blockedEv = new KeyboardEvent("keydown", {
        key: "v",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      canvas.dispatchEvent(blockedEv);
      await act(flush);
      expect(readText).not.toHaveBeenCalled();
      expect(rfb.actions).toEqual([]);
      expect(canvasSeen).toHaveBeenCalledTimes(1);

      // 2. Flip control to person -> Ctrl+V stops propagation before canvas, syncs clipboard, then sends Ctrl+V in order.
      await act(async () => setControl("person"));
      await act(flush);
      canvasSeen.mockClear();

      const ctrlV = new KeyboardEvent("keydown", {
        key: "v",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      canvas.dispatchEvent(ctrlV);
      await act(flush);

      expect(ctrlV.defaultPrevented).toBe(true);
      expect(canvasSeen).not.toHaveBeenCalled();
      expect(readText).toHaveBeenCalledTimes(1);
      expect(rfb.actions).toEqual([
        "paste:host-clipboard-secret",
        "key:ffe3:ControlLeft:true",
        "key:76:KeyV:true",
        "key:76:KeyV:false",
        "key:ffe3:ControlLeft:false",
      ]);

      // 3. Cmd+V (macOS) stops propagation, syncs clipboard, releases Meta, and sends Ctrl+V in order.
      rfb.actions.length = 0;
      readText.mockResolvedValueOnce("mac-clipboard-text");
      const cmdV = new KeyboardEvent("keydown", {
        key: "V",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      canvas.dispatchEvent(cmdV);
      await act(flush);

      expect(cmdV.defaultPrevented).toBe(true);
      expect(canvasSeen).not.toHaveBeenCalled();
      expect(rfb.actions).toEqual([
        "paste:mac-clipboard-text",
        "key:ffeb:MetaLeft:false",
        "key:ffec:MetaRight:false",
        "key:ffe3:ControlLeft:true",
        "key:76:KeyV:true",
        "key:76:KeyV:false",
        "key:ffe3:ControlLeft:false",
      ]);

      // 4. Denied clipboard permission falls back cleanly to VM Ctrl+V without unhandled rejection.
      rfb.actions.length = 0;
      readText.mockRejectedValueOnce(new DOMException("Permission denied", "NotAllowedError"));
      const deniedCtrlV = new KeyboardEvent("keydown", {
        key: "v",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      canvas.dispatchEvent(deniedCtrlV);
      await act(flush);

      expect(rfb.actions).toEqual([
        "key:ffe3:ControlLeft:true",
        "key:76:KeyV:true",
        "key:76:KeyV:false",
        "key:ffe3:ControlLeft:false",
      ]);

      // 5. Missing navigator.clipboard lets Ctrl+V pass through cleanly to noVNC.
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      rfb.actions.length = 0;
      canvasSeen.mockClear();
      const noApiCtrlV = new KeyboardEvent("keydown", {
        key: "v",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      canvas.dispatchEvent(noApiCtrlV);
      await act(flush);
      expect(canvasSeen).toHaveBeenCalledTimes(1);
      expect(rfb.actions).toEqual([]);
    } finally {
      if (origClipboard) {
        Object.defineProperty(navigator, "clipboard", origClipboard);
      } else {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      }
    }
  });
});
