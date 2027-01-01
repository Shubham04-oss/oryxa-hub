// @vitest-environment happy-dom
// The person's cloud computer: who has it, asleep or awake, and one live picture wherever it is shown.
import { act, useEffect, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import { AgentBrowser, ComputerView, lastBrowser } from "./browser-pane.tsx";
import type { Control } from "./data/browser.ts";
import { FrameView } from "./frame.tsx";
import type { LiveViewProps } from "./live-view.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, key, named, noop, press, ready, render } from "./test-kit.tsx";

// noVNC can only draw a real framebuffer against a live VNC server: what counts here is how often
// it connects, which protocol/control it receives, and how sleep/visibility transitions behave.
const picture = vi.hoisted(() => ({
  connects: 0,
  open: 0,
  lastProtocol: "",
  lastControl: "agent" as Control,
  connect: (_shape = 1.6) => {},
  lose: () => {},
}));
vi.mock("./live-view.tsx", () => ({
  default: function LiveView({ url, protocol, control, onConnect, onLost }: LiveViewProps) {
    picture.lastControl = control;
    useEffect(() => {
      picture.connects += 1;
      picture.open += 1;
      picture.lastProtocol = protocol;
      picture.connect = (shape = 1.6) => onConnect?.(shape);
      picture.lose = onLost;
      return () => {
        picture.open -= 1;
      };
    }, [protocol, onConnect, onLost]);
    return (
      <p id="live" data-protocol={protocol} data-control={control}>
        {url}
      </p>
    );
  },
}));

let panel!: Panel;
function Seen() {
  panel = usePanel();
  return null;
}

/** The computer, and the agent's next step on it; without a first one, it has not used it here. */
let use!: (step: string) => void;
let work!: (is: boolean) => void;
function Computer({ first, onGivenBack }: { first?: string; onGivenBack: () => void }) {
  const [step, setStep] = useState(first);
  const [using, setUsing] = useState(false);
  use = setStep;
  work = setUsing;
  return (
    <AgentBrowser
      used={step !== undefined}
      step={step}
      using={using}
      asking={false}
      onGivenBack={onGivenBack}
    />
  );
}

describe("the cloud computer", () => {
  type Messages = Parameters<typeof lastBrowser>[0];
  const call = (name: string, output?: unknown, hidden = false) => ({
    type: "tool",
    callId: name,
    name,
    label: name,
    state: output ? "completed" : "running",
    hidden,
    output,
  });
  const said = (...parts: unknown[]) =>
    [{ id: "m", role: "assistant", parts }] as unknown as Messages;

  it("is the one its last finished step was in, housekeeping included", () => {
    expect(lastBrowser([])).toBeUndefined();
    expect(lastBrowser(said(call("read_page", { url: "https://a.com", browser: "x" })))).toBe(
      undefined,
    );
    const messages = [
      ...said(call("browser_open", { browser: "vm_01a", url: "https://a.com/x" })),
      ...said(
        call("browser_open", { browser: "vm_01b", url: "https://b.com/" }),
        call("browser_look", { browser: "vm_01b", url: "https://b.com/in" }, true),
        call("browser_act"),
      ),
    ] as Messages;
    expect(lastBrowser(messages)).toEqual({ id: "vm_01b", step: "browser_look" });
    // The computer as a whole is the same machine, shown in the same place.
    expect(
      lastBrowser([...messages, ...said(call("computer", { browser: "vm_01b" }))] as Messages),
    ).toEqual({ id: "vm_01b", step: "computer" });
    // What came back is the web's and the hub's: anything odd is no browser, not a crash.
    for (const odd of [null, "x", {}, { browser: 1, url: "https://a.com" }])
      expect(lastBrowser(said(call("browser_open", odd)))).toBeUndefined();
  });

  const pane = (props: Partial<Parameters<typeof ComputerView>[0]>) =>
    renderToStaticMarkup(
      <PanelProvider you="Riya">
        <ComputerView
          state="live"
          shape={1.6}
          name="Juno"
          control="agent"
          using={false}
          asking={false}
          failed={false}
          onHand={noop}
          {...props}
        >
          <p>picture</p>
        </ComputerView>
      </PanelProvider>,
    );

  it("says who has it, and what they are on", () => {
    const using = pane({ using: true, task: "Sorting receipts" });
    for (const says of ["Juno is using it", "Juno is using the computer", "Sorting receipts"])
      expect(using).toContain(says);
    expect(using).toContain("Take over");
    expect(pane({ using: true, asking: true })).toContain("Juno waits for your yes");
    const idle = pane({});
    expect(idle).toContain("Nobody is using it");
    expect(idle).toContain("Your agents have it");
    const mine = pane({ control: "person", using: true });
    expect(mine).toContain("You have the computer");
    expect(mine).toContain("Your mouse and keys work here");
    expect(mine).toContain("Give back");
    expect(mine).not.toContain("Take over");
    expect(pane({ control: "person", waits: true })).toContain("Juno waits until you give it back");
  });

  it("has what the agent did there under it, the oldest first", async () => {
    const step = (id: string, name: string, more = {}) =>
      ({ id, of: "m", name, mark: { icon: "terminal" }, isThere: true, ...more }) as const;
    const did = [
      step("1", "Read 37 receipts", { where: "Files", at: "2026-12-31T08:54:00" }),
      step("2", "Sorting them", { where: "Terminal", tone: "live" }),
    ];
    const view = (state: "live" | "closed") =>
      render(
        <AgentsProvider>
          <PanelProvider>
            <ComputerView
              {...{ state, shape: 1.6, name: "Juno", control: "agent", using: true, did }}
              {...{ asking: false, failed: false, onHand: noop }}
            >
              <p>picture</p>
            </ComputerView>
          </PanelProvider>
        </AgentsProvider>,
      );
    const text = (await view("live")).replaceAll(/<[^>]+>/g, " ");
    expect(text).toMatch(
      /What Juno does there .*Read 37 receipts .*Files.*08:54.*Sorting them.*Now/,
    );
    // Nothing goes on where it is asleep.
    expect(await view("closed")).not.toContain("What Juno does there");
  });

  it("keeps the keyboard on its button while it changes hands, or stops", () => {
    const button = pane({ busy: "hand" }).match(/<button[^>]*>Take over/)?.[0];
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toContain('disabled=""');
    expect(pane({ stop: noop })).not.toContain("aria-disabled");
    expect(pane({ busy: "stop" })).toContain("Saving your files, then it stops");
  });

  it("takes no click or key from the person until the page is theirs", () => {
    expect(pane({})).toMatch(/class="computer-screen"[^>]*inert/);
    expect(pane({ control: "person" })).not.toContain("inert");
    // What they did on it while it is saved to stop would be lost.
    expect(pane({ control: "person", busy: "stop" })).toMatch(/class="computer-screen"[^>]*inert/);
  });

  it("says when it cannot be shown, and offers nothing that would not work", () => {
    const failed = pane({ state: "failed" });
    expect(failed).toContain("Cannot show the computer");
    expect(failed).toContain("Try again");
    expect(failed).not.toContain("Take over");
    expect(failed).not.toContain("picture");
    expect(pane({ failed: true })).toContain("That did not work. Try again.");
    // It can be stopped without a picture too.
    expect(pane({ state: "failed", busy: "stop" })).toContain("Saving your files, then it stops");
    expect(pane({ busy: "wake" })).not.toContain("Saving your files");
    expect(pane({ state: "failed", failed: true })).toContain("That did not work. Try again.");
  });
});

describe("where the computer is shown", () => {
  let ticketSeq = 0;

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    picture.connects = 0;
    picture.lastProtocol = "";
    picture.lastControl = "agent";
    ticketSeq = 0;
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
  });

  type Answer = () => Response;
  const live = (control: Control = "agent") =>
    Response.json({
      url: "wss://hub.example/live/vm_0123456789abcdef0123456789abcdef",
      protocol: `oryxa-live.ticket_${++ticketSeq}`,
      control,
    });
  const refused = (status: number, code: string) =>
    Response.json({ ok: false, code, error: "No." }, { status });

  /** The frame round a conversation whose agent last used the computer in `first`. */
  async function show(
    answer: Answer = live,
    given = vi.fn(),
    { used = true, turned = (): Response | Promise<Response> => Response.json({ ok: true }) } = {},
  ) {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/hub/computer")) {
        calls.push(`${init.method} ${init.body}`);
        return turned();
      }
      if (!url.endsWith("/browser/current")) return refused(404, "not_configured");
      calls.push(`${init.method} ${init.body ?? ""}`.trim());
      return init.method === "PUT" ? Response.json({ ok: true }) : answer();
    });
    const person = { id: "u", email: "a@b.c", organizationName: "", role: "", standIn: false };
    const page = await draw(
      <SessionProvider value={{ status: "signed-in", person } as unknown as Session}>
        <AgentsProvider>
          <PanelProvider>
            <FrameView
              person={person}
              frame={ready({ displayName: "Ada", inboxCount: 0 })}
              reachable
              chats={[]}
              onRetry={noop}
            >
              <Seen />
              <Computer first={used ? "call_1" : undefined} onGivenBack={given} />
            </FrameView>
          </PanelProvider>
        </AgentsProvider>
      </SessionProvider>,
      "/chat/c1",
    );
    return { page, calls, given };
  }
  const watch = () => act(async () => panel.show("computer"));
  /** The place the picture is in now, by what is round it. */
  const where = () => {
    const el = document.querySelector("#live");
    return el?.closest(".small-window")
      ? "small window"
      : el?.closest(".tool")
        ? document.querySelector(".app[data-wide]")
          ? "expanded"
          : "panel"
        : "nowhere";
  };

  it("connects once, and the same picture moves between the panel, expanded and the small window", async () => {
    await show();
    expect(picture.connects).toBe(0);
    await watch();
    const first = document.querySelector("#live");
    expect(where()).toBe("panel");
    await press("button", "Fill the window");
    expect(where()).toBe("expanded");
    await press("button", "Back beside the chat");
    expect(where()).toBe("panel");
    await press("button", "Small window");
    expect(where()).toBe("small window");
    await press("button", "Watch");
    expect(where()).toBe("panel");
    expect(document.querySelector("#live")).toBe(first);
    expect(picture.connects).toBe(1);
  });

  it("disconnects while nobody can see it, and connects anew with a fresh ticket when they can", async () => {
    await show();
    await watch();
    const firstProtocol = picture.lastProtocol;
    await act(async () => panel.show("agent"));
    expect(picture.open).toBe(0);
    await watch();
    expect(picture).toMatchObject({ open: 1, connects: 2 });
    expect(picture.lastProtocol).not.toBe(firstProtocol);
    // The small window waits behind another tool, which has the chat's place for it.
    await press("button", "Small window");
    expect(picture).toMatchObject({ open: 1, connects: 2 });
    await press("button", "Files");
    expect([where(), picture.open]).toEqual(["nowhere", 0]);
    await press("button", "Files");
    expect(where()).toBe("small window");
    expect(picture).toMatchObject({ open: 1, connects: 3 });
  });

  it("disconnects in hidden tabs and reconnects with a fresh ticket when visible again", async () => {
    await show();
    await watch();
    expect(picture).toMatchObject({ open: 1, connects: 1 });
    const firstProtocol = picture.lastProtocol;

    await act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(picture.open).toBe(0);

    await act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(picture).toMatchObject({ open: 1, connects: 2 });
    expect(picture.lastProtocol).not.toBe(firstProtocol);
  });

  it("backs off up to 3 automatic reconnects, stops rapid open->close loops, and resets only after 5s healthy", async () => {
    vi.useFakeTimers();
    await show();
    await watch();
    expect(picture).toMatchObject({ open: 1, connects: 1 });
    const firstProtocol = picture.lastProtocol;

    // Rapid connect -> immediate drop (<5s) does NOT reset retry counter: backs off 1s, 2s, 4s, then stops.
    await act(async () => picture.connect());
    await act(async () => picture.lose());
    expect(where()).toBe("nowhere");

    // Backoff 1: 1s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(picture.connects).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(where()).toBe("panel");
    expect(picture).toMatchObject({ open: 1, connects: 2 });
    expect(picture.lastProtocol).not.toBe(firstProtocol);

    // Connect then drop immediately again -> Backoff 2: 2s
    await act(async () => picture.connect());
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_999);
    });
    expect(picture.connects).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(picture.connects).toBe(3);

    // Connect then drop immediately again -> Backoff 3: 4s
    await act(async () => picture.connect());
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_999);
    });
    expect(picture.connects).toBe(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(picture.connects).toBe(4);

    // 4th rapid drop exceeds max 3 retries -> surfaces permanent failure instead of looping forever.
    await act(async () => picture.connect());
    await act(async () => picture.lose());
    expect(document.querySelector(".tool")?.textContent).toContain("Cannot show the computer");

    // Manual Try again resets retries; staying connected >= 5s resets the retry counter cleanly.
    await press("button", "Try again");
    expect(where()).toBe("panel");
    expect(picture.connects).toBe(5);
    await act(async () => picture.connect());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(where()).toBe("panel");
    expect(picture.connects).toBe(6);
  });

  it("the agent's page says that it waits while the person has the page, whatever it shows", async () => {
    let control: Control = "agent";
    const { page } = await show(() => live(control));
    const state = () => page.querySelector(".agent-state")?.textContent;
    await act(async () => panel.show("agent"));
    expect(state()).toBe("Chief of staff, ready");
    await watch();
    control = "person";
    await press("button", "Take over");
    await act(async () => panel.show("agent"));
    expect(state()).toBe("Chief of staff, needs you");
    await watch();
    control = "agent";
    await press("button", "Give back");
    await act(async () => panel.show("agent"));
    expect(state()).toBe("Chief of staff, ready");
    // Opened again, before anyone has looked at the page.
    control = "person";
    const again = await show(() => live(control));
    await act(async () => panel.show("agent"));
    expect(again.page.querySelector(".agent-state")?.textContent).toBe("Chief of staff, needs you");
  });

  it("the agent's page says that nothing waits while the person has it where no agent uses it", async () => {
    const { page } = await show(() => live("person"), vi.fn(), { used: false });
    await watch();
    expect(named("button", "Give back")).toBeDefined();
    await act(async () => panel.show("agent"));
    expect(page.querySelector(".agent-state")?.textContent).toBe("Chief of staff, ready");
  });

  it("is taken over and given back live without reconnecting, and the chat hears of the second", async () => {
    const { calls, given } = await show();
    await watch();
    expect(picture.lastControl).toBe("agent");
    await press("button", "Take over");
    expect(picture.lastControl).toBe("person");
    expect(picture.connects).toBe(1);
    expect(given).not.toHaveBeenCalled();
    await press("button", "Give back");
    expect(picture.lastControl).toBe("agent");
    expect(picture.connects).toBe(1);
    expect(given).toHaveBeenCalledOnce();
    expect(calls.filter((call) => call.startsWith("PUT"))).toEqual([
      'PUT {"control":"person"}',
      'PUT {"control":"agent"}',
    ]);
  });

  it("the keyboard follows a button that goes away, and the arrow keys move the small window", async () => {
    await show();
    await watch();
    const small = named("button", "Small window");
    await act(async () => small?.focus());
    await press("button", "Small window");
    expect(document.activeElement).toBe(named("button", "Move the small window"));
    const pressed = await act(async () => {
      const arrow = new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        bubbles: true,
        cancelable: true,
      });
      return document.activeElement?.dispatchEvent(arrow);
    });
    expect(pressed).toBe(false);
    await key(document.activeElement as Element, "Tab");
    for (const name of ["Watch", "Hide"]) {
      if (where() === "panel") await press("button", "Small window");
      await act(async () => named("button", name)?.focus());
      await press("button", name);
      expect(where()).toBe(name === "Watch" ? "panel" : "nowhere");
      expect(document.activeElement, name).toBe(named("button", "Cloud computer"));
    }
  });

  it("the keyboard is on the computer itself once it wakes, whoever woke it", async () => {
    let asleep = true;
    await show(() => (asleep ? refused(404, "browser_not_found") : live()));
    for (const wakes of [() => press("button", "Wake it"), () => act(async () => use("call_2"))]) {
      asleep = true;
      await watch();
      await act(async () => named("button", "Wake it")?.focus());
      asleep = false;
      await wakes();
      expect(where()).toBe("panel");
      const here = document.activeElement;
      expect(here?.getAttribute("aria-label")).toBe("Your cloud computer");
      expect(here?.contains(document.querySelector("#live"))).toBe(true);
      // Nothing is pressed by Space or Return there, and the page's `inert` would let go of it.
      expect(here?.closest("button, [inert]")).toBeNull();
      await press("button", "Stop the computer");
      await press("button", "Stop");
    }
  });

  const says = () => document.querySelector(".tool")?.textContent;

  it("says that it is waking up for as long as that takes, and asks again if it did not", async () => {
    let answer: (hub: Response) => void = noop;
    const turned = () => new Promise<Response>((done) => (answer = done));
    await show(() => refused(404, "browser_not_found"), vi.fn(), { turned });
    await watch();
    await act(async () => named("button", "Wake it")?.focus());
    await press("button", "Wake it");
    expect(says()).toContain("Waking up");
    expect(says()).not.toContain("asleep");
    expect(named("button", "Wake it")).toBeUndefined();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Your cloud computer");
    await act(async () => answer(refused(503, "browser_unavailable")));
    expect(says()).toContain("asleep");
    expect(says()).toContain("That did not work. Try again.");
    expect(named("button", "Wake it")).toBeDefined();
  });

  it("comes back from the small window by its button, and says that it is asleep", async () => {
    vi.useFakeTimers();
    let asleep = false;
    await show(() => (asleep ? refused(404, "browser_not_found") : live()));
    await watch();
    expect(says()).toContain("Cloud computer");
    await press("button", "Small window");
    expect(where()).toBe("small window");
    // Its own button on the strip brings it back.
    await press("button", "Cloud computer");
    expect(where()).toBe("panel");
    asleep = true;
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(says()).toContain("asleep");
    expect(says()).toContain(
      "Your files are kept. It wakes up when an agent needs it, or when you do.",
    );
    // Nothing that would not work.
    for (const name of ["Take over", "Stop the computer", "Small window"])
      expect(named("button", name)).toBeUndefined();
    expect(where()).toBe("nowhere");
  });

  it("lost while in the small window, it says so there", async () => {
    let answer: Answer = live;
    await show(() => answer());
    await watch();
    await press("button", "Small window");
    answer = () => refused(502, "browser_unavailable");
    vi.useFakeTimers();
    await act(async () => picture.lose());
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(document.querySelector(".small-window")?.textContent).toContain(
      "Cannot show the computer",
    );
  });

  it("asleep, it leaves the small window: there is nothing to watch", async () => {
    vi.useFakeTimers();
    let asleep = false;
    await show(() => (asleep ? refused(404, "browser_not_found") : live()));
    await watch();
    await press("button", "Small window");
    asleep = true;
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(document.querySelector(".small-window")).toBeNull();
    expect(panel.pip).toBe(false);
  });

  it("is in the small window by itself while the agent works there, where the chat has room", async () => {
    vi.stubGlobal("innerWidth", 1280);
    await show();
    expect(where()).toBe("nowhere");
    await act(async () => work(true));
    expect(where()).toBe("small window");
    const small = document.querySelector(".small-window");
    expect(small?.getAttribute("aria-label")).toBe("Your agent is on the computer");
    // It took the keyboard from nobody.
    expect(document.activeElement).toBe(document.body);
    await act(async () => work(false));
    expect(where()).toBe("nowhere");
    await act(async () => work(true));
    await press("button", "Hide");
    await act(async () => work(false));
    await act(async () => work(true));
    expect(where()).toBe("nowhere");
  });

  it("asked for, it stays as the work there is over, also after it had come by itself", async () => {
    vi.stubGlobal("innerWidth", 1280);
    await show();
    await act(async () => work(true));
    await press("button", "Watch");
    await press("button", "Small window");
    await act(async () => work(false));
    expect(where()).toBe("small window");
  });

  it("does not come by itself over the words of a chat that has no room for it", async () => {
    vi.stubGlobal("innerWidth", 840);
    await show();
    await act(async () => work(true));
    expect(where()).toBe("nowhere");
    // Asked for, it is there all the same.
    await watch();
    await press("button", "Small window");
    expect(where()).toBe("small window");
  });

  it("an old conversation's computer is known to be asleep before anyone looks", async () => {
    const { page } = await show(() => refused(404, "browser_not_found"));
    await watch();
    expect(page.textContent).toContain("asleep");
    expect(picture.connects).toBe(0);
  });

  it("is there for a chat that never used it, which asks nothing about it until it is shown", async () => {
    const { calls } = await show(live, vi.fn(), { used: false });
    expect(calls).toEqual([]);
    await watch();
    expect(where()).toBe("panel");
    expect(calls).toEqual(["GET"]);
    expect(named("button", "Take over")).toBeDefined();
    // Its agent's first step on it leaves the picture alone.
    await act(async () => use("call_1"));
    expect(picture.connects).toBe(1);
  });

  it("stops once the person has said yes, and is asleep at once", async () => {
    const { calls } = await show();
    await watch();
    await press("button", "Stop the computer");
    const question = () => document.querySelector("[role=alertdialog]");
    expect(question()?.textContent).toContain(
      "Your files are kept, but some sites may ask you to sign in again.",
    );
    expect(question()?.textContent).toContain("Your agent can wake it again.");
    await press("button", "Keep it on");
    expect(calls).toEqual(["GET", "GET"]);
    expect(where()).toBe("panel");
    await press("button", "Stop the computer");
    await press("button", "Stop");
    expect(calls.at(-1)).toBe('PUT {"on":false}');
    expect(says()).toContain("asleep");
    expect(picture.open).toBe(0);
  });

  it("stays on when it did not stop, and says so", async () => {
    let asleep = false;
    await show(() => (asleep ? refused(404, "browser_not_found") : live()), vi.fn(), {
      turned: () => refused(503, "browser_unavailable"),
    });
    await watch();
    await press("button", "Stop the computer");
    await press("button", "Stop");
    expect(where()).toBe("panel");
    expect(says()).toContain("That did not work. Try again.");
    vi.useFakeTimers();
    // The picture that drops for a second changes nothing about that.
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(says()).toContain("That did not work. Try again.");
    // It sleeps by itself later: there is nothing left to try again.
    asleep = true;
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(says()).toContain("asleep");
    expect(says()).not.toContain("That did not work.");
  });

  it("that it did not stop is no news to who comes back to it later", async () => {
    await show(live, vi.fn(), { turned: () => refused(503, "browser_unavailable") });
    await watch();
    await press("button", "Stop the computer");
    await press("button", "Stop");
    expect(says()).toContain("That did not work. Try again.");
    for (const hidden of [true, false]) {
      await act(async () => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
    expect(says()).toContain("Your agents have it");
  });

  it("stays asleep when it did not wake, and says so until it does", async () => {
    let up = false;
    await show(() => (up ? live() : refused(404, "browser_not_found")), vi.fn(), {
      turned: () => (up ? Response.json({ ok: true }) : refused(503, "browser_unavailable")),
    });
    await watch();
    await press("button", "Wake it");
    expect(says()).toContain("asleep");
    expect(says()).toContain("That did not work. Try again.");
    up = true;
    await press("button", "Wake it");
    expect(where()).toBe("panel");
    expect(says()).not.toContain("That did not work.");
  });

  it("notices by itself that it is awake again", async () => {
    vi.useFakeTimers();
    let asleep = true;
    await show(() => (asleep ? refused(404, "browser_not_found") : live()));
    await watch();
    expect(says()).toContain("asleep");
    asleep = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(where()).toBe("panel");
  });

  it("shows it again once the agent has used it again", async () => {
    let asleep = true;
    const { page } = await show(() => (asleep ? refused(404, "browser_not_found") : live()));
    await watch();
    expect(page.textContent).toContain("asleep");
    asleep = false;
    await act(async () => use("call_2"));
    expect(where()).toBe("panel");
    // Its next steps leave the picture alone.
    await act(async () => use("call_3"));
    expect(picture.connects).toBe(1);
  });

  it("a hub that did not answer before anyone looked is asked again, not blamed first", async () => {
    let down = true;
    await show(() => (down ? refused(503, "auth_unavailable") : live()));
    expect(panel.page?.state).toBe("loading");
    down = false;
    await watch();
    expect(where()).toBe("panel");
  });

  it("lost but not over, it can be tried again", async () => {
    vi.useFakeTimers();
    let down = false;
    await show(() => (down ? refused(503, "auth_unavailable") : live()));
    await watch();
    down = true;
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(document.querySelector(".tool")?.textContent).toContain("Cannot show the computer");
    down = false;
    await press("button", "Try again");
    expect(where()).toBe("panel");
    expect(picture.connects).toBe(2);
  });
});
