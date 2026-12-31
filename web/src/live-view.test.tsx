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
  socket: FakeSocket;
  options: { shared?: boolean } | undefined;
  instance: FakeRFB;
};

const created = vi.hoisted(() => [] as Constructed[]);

class FakeSocket extends EventTarget {
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    super();
  }
}
vi.stubGlobal("WebSocket", FakeSocket);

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

  constructor(target: HTMLElement, socket: FakeSocket, options?: { shared?: boolean }) {
    super();
    created.push({ target, socket, options, instance: this });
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
    vi.unstubAllGlobals();
    vi.stubGlobal("WebSocket", FakeSocket);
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
    expect(first.socket.url).toBe(URL_);
    expect(new URL(first.socket.url).search).toBe("");
    expect(first.socket.protocols).toEqual([PROTOCOL]);
    expect(first.options).toEqual({ shared: true });
    expect(first.instance.scaleViewport).toBe(true);
    expect(first.instance.viewOnly).toBe(true);

    first.instance.dispatchEvent(new CustomEvent("connect"));
    // With the shape of the computer's screen, once there is one.
    expect(onConnect).toHaveBeenCalledExactlyOnceWith(0);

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
    const picture = root.querySelector(".computer-picture") as HTMLElement;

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

  it("leaves ⌘ to the Mac, and sends what its Paste brings with Ctrl+V", async () => {
    let setControl!: (next: Control) => void;
    const root = await draw(
      <LiveViewHarness
        onLost={vi.fn()}
        bindSetControl={(set) => {
          setControl = set;
        }}
      />,
    );
    await act(flush);
    const rfb = created[0]?.instance;
    if (!rfb) throw new Error("expected RFB instance");
    // noVNC's own canvas takes every key it hears, and cancels it: the Mac's menu would then do nothing.
    const canvas = document.createElement("canvas");
    const heard: string[] = [];
    canvas.addEventListener("keydown", (event) => {
      heard.push(event.key);
      event.preventDefault();
    });
    root.querySelector(".computer-picture")?.append(canvas);
    rfb.dispatchEvent(new CustomEvent("connect"));

    const press = (key: string, more: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", {
        ...{ key, bubbles: true, cancelable: true },
        ...more,
      });
      canvas.dispatchEvent(event);
      return event.defaultPrevented ? "taken" : "the Mac's";
    };
    await act(async () => setControl("person"));
    // Paste, close, quit, settings: and ⌘ by itself, which the computer would take for Alt.
    for (const key of ["Meta", "v", "V", "w", "q", ","])
      expect(press(key, { metaKey: true })).toBe("the Mac's");
    // Select All would mark the whole app, and Undo take back what was typed in the message box.
    for (const key of ["a", "z", "Z"]) expect(press(key, { metaKey: true })).toBe("taken");
    expect(heard).toEqual([]);
    expect(rfb.actions.splice(0)).toEqual(["key:1fe00001::false"]);
    // The computer's own copy and paste, and every other key.
    expect(press("v", { ctrlKey: true })).toBe("taken");
    expect(press("a", {})).toBe("taken");
    expect(heard).toEqual(["v", "a"]);
    expect(rfb.actions).toEqual([]);

    const paste = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
      clipboardData: { getData: () => "from the Mac" },
    });
    canvas.dispatchEvent(paste);
    expect(rfb.actions).toEqual([
      "paste:from the Mac",
      "key:ffe3:ControlLeft:true",
      "key:76:KeyV:true",
      "key:76:KeyV:false",
      "key:ffe3:ControlLeft:false",
    ]);
  });

  /** The picture in the person's hands, its canvas, what the machine says, and the Mac's clipboard. */
  async function takenOver() {
    let setControl!: (next: Control) => void;
    const root = await draw(
      <LiveViewHarness
        onLost={vi.fn()}
        bindSetControl={(set) => {
          setControl = set;
        }}
      />,
    );
    await act(flush);
    const made = created[0];
    if (!made) throw new Error("expected RFB instance");
    const canvas = document.createElement("canvas");
    root.querySelector(".computer-picture")?.append(canvas);
    made.instance.dispatchEvent(new CustomEvent("connect"));
    await act(async () => setControl("person"));
    const onMac: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (text: string) => void onMac.push(text) },
    });
    const press = (key: string, more: KeyboardEventInit = { metaKey: true }) => {
      const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
      const event = new KeyboardEvent("keydown", {
        ...{ key, code, bubbles: true, cancelable: true },
        ...more,
      });
      canvas.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const say = (data: unknown) => {
      const event = new MessageEvent("message", { data, cancelable: true });
      const drawn = vi.fn();
      // noVNC listens after the page does.
      made.socket.addEventListener("message", drawn, { once: true });
      made.socket.dispatchEvent(event);
      made.socket.removeEventListener("message", drawn);
      return drawn.mock.calls.length ? "noVNC's" : "ours";
    };
    return { canvas, rfb: made.instance, setControl, onMac, press, say };
  }

  it("asks the computer on ⌘A and ⌘C, and puts one answer to each ⌘C on the Mac", async () => {
    const { rfb, onMac, press, say } = await takenOver();
    expect(say("by itself")).toBe("ours");
    expect(press("a")).toBe(true);
    say("not for ⌘A");
    expect(onMac).toEqual([]);

    expect(press("c")).toBe(true);
    // Held down, it is still one press. With Shift it is not Copy.
    press("c", { metaKey: true, repeat: true });
    press("c", { metaKey: true, shiftKey: true });
    expect(rfb.actions).toEqual(["key:1fe00001::false", "key:1fe00002::false"]);
    expect(say(new ArrayBuffer(4))).toBe("noVNC's");
    say("copied");
    say("once more");
    expect(onMac).toEqual(["copied"]);

    // Each answer goes with its own press, also one that says that nothing was copied.
    press("c");
    press("c");
    say("");
    say("second");
    say("third");
    expect(onMac).toEqual(["copied", "second"]);
    press("c");
    say("x".repeat(256 * 1024 + 1));
    expect(onMac).toEqual(["copied", "second"]);
  });

  it("takes no answer that comes late, or once the agent has the computer", async () => {
    const { onMac, press, say, setControl, rfb } = await takenOver();
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    press("c");
    now.mockReturnValue(7_000);
    say("late");
    press("c");
    say("in time");
    expect(onMac).toEqual(["in time"]);
    now.mockRestore();

    press("c");
    await act(async () => setControl("agent"));
    say("after Give back");
    await act(async () => setControl("person"));
    say("and later");
    expect(onMac).toEqual(["in time"]);
    await act(async () => setControl("agent"));
    rfb.actions.length = 0;
    expect(press("c")).toBe(false);
    expect(press("a")).toBe(false);
    expect(rfb.actions).toEqual([]);
  });

  it("asks for what was copied in Files where the Mac has no text to paste", async () => {
    const { canvas, rfb } = await takenOver();
    canvas.dispatchEvent(
      Object.assign(new Event("paste", { bubbles: true }), {
        clipboardData: { getData: () => "" },
      }),
    );
    expect(rfb.actions).toEqual(["key:1fe00003::false"]);
  });

  it("lets go of the keys that are down as ⌘ is pressed: the Mac never says when they are", async () => {
    const { canvas, press } = await takenOver();
    const up: string[] = [];
    canvas.addEventListener("keyup", (event) => up.push(event.code));
    press("a", {});
    press("Backspace", {});
    press("Shift", {});
    press("Meta");
    // The Mac does say so for Shift.
    expect(up).toEqual(["KeyA", "Backspace"]);
    press("c");
    expect(up).toHaveLength(2);
  });
});
