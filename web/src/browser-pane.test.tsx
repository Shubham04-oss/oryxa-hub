// @vitest-environment happy-dom
// The person's cloud computer: who has it, asleep or awake, and one live picture wherever it is shown.
import { act, useEffect, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { AgentBrowser, Away, BrowserView, lastBrowser } from "./browser-pane.tsx";
import type { Control } from "./data/browser.ts";
import { FrameView } from "./frame.tsx";
import type { LiveViewProps } from "./live-view.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, key, named, noop, press, ready } from "./test-kit.tsx";

// noVNC can only draw a real framebuffer against a live VNC server: what counts here is how often
// it connects, which protocol/control it receives, and how sleep/visibility transitions behave.
const picture = vi.hoisted(() => ({
  connects: 0,
  open: 0,
  lastProtocol: "",
  lastControl: "agent" as Control,
  connect: () => {},
  lose: () => {},
}));
vi.mock("./live-view.tsx", () => ({
  default: function LiveView({ url, protocol, control, onConnect, onLost }: LiveViewProps) {
    picture.lastControl = control;
    useEffect(() => {
      picture.connects += 1;
      picture.open += 1;
      picture.lastProtocol = protocol;
      picture.connect = () => onConnect?.();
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
function Computer({ first, onGivenBack }: { first?: string; onGivenBack: () => void }) {
  const [step, setStep] = useState(first);
  use = setStep;
  return (
    <AgentBrowser
      used={step !== undefined}
      step={step}
      using={false}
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

  const pane = (props: Partial<Parameters<typeof BrowserView>[0]>) =>
    renderToStaticMarkup(
      <BrowserView
        state="live"
        control="agent"
        using={false}
        asking={false}
        failed={false}
        onHand={noop}
        away={
          <Away
            state={props.state ?? "live"}
            waking={false}
            failed={false}
            onRetry={noop}
            onWake={noop}
          />
        }
        {...props}
      >
        <p>picture</p>
      </BrowserView>,
    );

  it("says who has it", () => {
    const using = pane({ using: true });
    expect(using).toContain("Your agent is using the computer.");
    expect(using).toContain("Take over");
    expect(pane({ using: true, asking: true })).toContain("Your agent is waiting for your yes.");
    const mine = pane({ control: "person", using: true });
    expect(mine).toContain("You have the computer.");
    expect(mine).toContain("Give back");
    expect(mine).not.toContain("Take over");
  });

  it("keeps the keyboard on its button while it changes hands, or stops", () => {
    const button = pane({ busy: "hand" }).match(/<button[^>]*>Take over/)?.[0];
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toContain('disabled=""');
    expect(pane({})).not.toContain("aria-disabled");
    expect(pane({ busy: "stop" })).toContain("Saving your files, then it stops.");
  });

  it("takes no click or key from the person until the page is theirs", () => {
    expect(pane({})).toMatch(/class="browser-page"[^>]*inert/);
    expect(pane({ control: "person" })).not.toContain("inert");
    // What they did on it while it is saved to stop would be lost.
    expect(pane({ control: "person", busy: "stop" })).toMatch(/class="browser-page"[^>]*inert/);
  });

  it("says when it cannot be shown, and offers nothing that would not work", () => {
    const failed = pane({ state: "failed" });
    expect(failed).toContain("Cannot show the computer.");
    expect(failed).toContain("Try again");
    expect(failed).not.toContain("Take over");
    expect(failed).not.toContain("picture");
    expect(pane({ failed: true })).toContain("That did not work. Try again.");
    // It can be stopped without a picture too.
    expect(pane({ state: "failed", busy: "stop" })).toContain("Saving your files, then it stops.");
    expect(pane({ busy: "wake" })).not.toContain("Saving your files");
    expect(pane({ state: "failed", failed: true })).toContain("That did not work. Try again.");
    // The message box stays under the page, whatever became of the picture.
    expect(pane({ state: "failed", composer: <p>message box</p> })).toContain("message box");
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
      <AgentsProvider>
        <PanelProvider>
          <FrameView
            person={person}
            frame={ready({ displayName: "Ada", inboxCount: 0 })}
            reachable
            chats={[]}
            onRetry={noop}
            onSignOut={noop}
          >
            <Seen />
            <Computer first={used ? "call_1" : undefined} onGivenBack={given} />
          </FrameView>
        </PanelProvider>
      </AgentsProvider>,
    );
    return { page, calls, given };
  }
  const watch = () => act(async () => panel.show("computer"));
  /** The place the picture is in now, by what is round it. */
  const where = () => {
    const el = document.querySelector("#live");
    return el?.closest(".small-window")
      ? "small window"
      : el?.closest("aside")
        ? document.querySelector("[data-wide]")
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
    await press("button", "Expand");
    expect(where()).toBe("expanded");
    expect(panel.composerSlot?.isConnected).toBe(true);
    await press("button", "Back beside the chat");
    expect(where()).toBe("panel");
    expect(panel.composerSlot).toBeNull();
    await press("button", "Small window");
    expect(where()).toBe("small window");
    await press("button", "Expand");
    expect(where()).toBe("expanded");
    await press("button", "Small window");
    await press("button", "Back to the panel");
    expect(where()).toBe("panel");
    expect(document.querySelector("#live")).toBe(first);
    expect(picture.connects).toBe(1);
  });

  it("disconnects while nobody can see it, and connects anew with a fresh ticket when they can", async () => {
    await show();
    await watch();
    const firstProtocol = picture.lastProtocol;
    await act(async () => panel.pick("job"));
    expect(picture.open).toBe(0);
    await watch();
    expect(picture).toMatchObject({ open: 1, connects: 2 });
    expect(picture.lastProtocol).not.toBe(firstProtocol);
    // The small window is seen whether the panel is open or not.
    await press("button", "Small window");
    await press("button", "Your agent");
    expect(where()).toBe("small window");
    expect(picture).toMatchObject({ open: 1, connects: 2 });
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
    expect(document.querySelector("aside")?.textContent).toContain("Cannot show the computer.");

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

  it("the panel says the agent waits while the person has the page, whatever it shows", async () => {
    let control: Control = "agent";
    const { page } = await show(() => live(control));
    const state = () => page.querySelector(".face-state")?.textContent;
    expect(state()).toBe("Idle");
    await watch();
    control = "person";
    await press("button", "Take over");
    await act(async () => panel.pick("job"));
    expect(state()).toBe("Needs you");
    await watch();
    control = "agent";
    await press("button", "Give back");
    await act(async () => panel.pick("job"));
    expect(state()).toBe("Idle");
    // Opened again, before anyone has looked at the page.
    control = "person";
    const again = await show(() => live(control));
    expect(again.page.querySelector(".face-state")?.textContent).toBe("Needs you");
  });

  it("the panel says nothing waits while the person has it where no agent uses it", async () => {
    const { page } = await show(() => live("person"), vi.fn(), { used: false });
    await watch();
    expect(named("button", "Give back")).toBeDefined();
    await act(async () => panel.pick("job"));
    expect(page.querySelector(".face-state")?.textContent).toBe("Idle");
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
    await act(async () => named("button", "Back to the panel")?.focus());
    await press("button", "Back to the panel");
    expect(document.activeElement).toBe(named("button", "Small window"));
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

  const says = () => document.querySelector("aside")?.textContent;

  it("says that it is waking up for as long as that takes, and asks again if it did not", async () => {
    let answer: (hub: Response) => void = noop;
    const turned = () => new Promise<Response>((done) => (answer = done));
    await show(() => refused(404, "browser_not_found"), vi.fn(), { turned });
    await watch();
    await act(async () => named("button", "Wake it")?.focus());
    await press("button", "Wake it");
    expect(says()).toContain("Waking up");
    expect(says()).not.toContain("Asleep");
    expect(named("button", "Wake it")).toBeUndefined();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Your cloud computer");
    await act(async () => answer(refused(503, "browser_unavailable")));
    expect(says()).toContain("Asleep");
    expect(says()).toContain("That did not work. Try again.");
    expect(named("button", "Wake it")).toBeDefined();
  });

  it("says that it is in the small window, or asleep", async () => {
    vi.useFakeTimers();
    let asleep = false;
    await show(() => (asleep ? refused(404, "browser_not_found") : live()));
    await watch();
    expect(says()).toContain("Your cloud computer");
    await press("button", "Small window");
    await act(async () => panel.pick("computer"));
    expect(says()).toContain("Your computer is still live there.");
    await press("button", "Bring it back");
    expect(where()).toBe("panel");
    asleep = true;
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(says()).toContain("Asleep");
    expect(says()).toContain("Your files are kept. Some sites may ask you to sign in again.");
    expect(says()).toContain("It sleeps after 10 minutes without use.");
    // Nothing that would not work.
    for (const name of ["Take over", "Stop the computer", "Expand", "Small window"])
      expect(named("button", name)).toBeUndefined();
    expect(where()).toBe("nowhere");
  });

  it("is called live in the small window only while its picture is", async () => {
    let answer: Answer = live;
    await show(() => answer());
    await watch();
    await press("button", "Small window");
    await act(async () => panel.pick("computer"));
    expect(says()).toContain("Your computer is still live there.");
    answer = () => refused(502, "browser_unavailable");
    vi.useFakeTimers();
    await act(async () => picture.lose());
    expect(says()).toContain("It is in the small window.");
    expect(says()).not.toContain("live");
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(document.querySelector(".small-window")?.textContent).toContain(
      "Cannot show the computer.",
    );
    expect(says()).toContain("It is in the small window.");
  });

  it("asleep while in the small window, it says so there, and wakes there", async () => {
    vi.useFakeTimers();
    let asleep = false;
    const { calls } = await show(() => (asleep ? refused(404, "browser_not_found") : live()));
    await watch();
    await press("button", "Small window");
    asleep = true;
    await act(async () => picture.lose());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const small = document.querySelector(".small-window") as HTMLElement;
    expect(small.textContent).toContain("Asleep");
    await act(async () => panel.pick("computer"));
    expect(says()).toContain("Your computer is asleep.");
    expect(says()).not.toContain("still live");
    expect(small.querySelector("[inert]")).toBeNull();
    expect(named("button", "Expand")).toBeUndefined();
    asleep = false;
    await press("button", "Wake it", small);
    expect(calls).toContain('PUT {"on":true}');
    expect(where()).toBe("small window");
  });

  it("waking in the small window, it says so and keeps the keyboard, also when it did not", async () => {
    let asleep = true;
    let answer: (hub: Response) => void = noop;
    const turned = () => new Promise<Response>((done) => (answer = done));
    await show(() => (asleep ? refused(404, "browser_not_found") : live()), vi.fn(), { turned });
    await watch();
    await act(async () => panel.setPip(true));
    const small = document.querySelector(".small-window") as HTMLElement;
    const said = () => small.querySelector("[role=status]")?.textContent;
    expect(said()).toBe("Asleep");
    await act(async () => named("button", "Wake it")?.focus());
    await press("button", "Wake it", small);
    const box = small.querySelector(".asleep");
    expect(said()).toBe("Waking up");
    expect(document.activeElement).toBe(box);
    await act(async () => answer(refused(503, "browser_unavailable")));
    expect(said()).toBe("Asleep");
    expect(document.activeElement).toBe(box);
    await press("button", "Wake it", small);
    asleep = false;
    await act(async () => answer(Response.json({ ok: true })));
    expect(where()).toBe("small window");
    expect(document.activeElement).toBe(named("button", "Move the small window"));
  });

  it("waking in the small window takes the keyboard from nowhere else", async () => {
    const turned = () => new Promise<Response>(noop);
    await show(() => refused(404, "browser_not_found"), vi.fn(), { turned });
    await watch();
    await act(async () => panel.setPip(true));
    const back = named("button", "Back to the panel");
    await act(async () => back?.focus());
    await press("button", "Wake it");
    expect(document.querySelector(".small-window")?.textContent).toContain("Waking up");
    expect(document.activeElement).toBe(back);
  });

  it("an old conversation's computer is known to be asleep before anyone looks", async () => {
    const { page } = await show(() => refused(404, "browser_not_found"));
    await watch();
    expect(page.textContent).toContain("Asleep");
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
    expect(says()).toContain("Asleep");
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
    expect(says()).toContain("Asleep");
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
    expect(says()).toContain("Your agent has it.");
  });

  it("stays asleep when it did not wake, and says so until it does", async () => {
    let up = false;
    await show(() => (up ? live() : refused(404, "browser_not_found")), vi.fn(), {
      turned: () => (up ? Response.json({ ok: true }) : refused(503, "browser_unavailable")),
    });
    await watch();
    await press("button", "Wake it");
    expect(says()).toContain("Asleep");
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
    expect(says()).toContain("Asleep");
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
    expect(page.textContent).toContain("Asleep");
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
    expect(document.querySelector("aside")?.textContent).toContain("Cannot show the computer.");
    down = false;
    await press("button", "Try again");
    expect(where()).toBe("panel");
    expect(picture.connects).toBe(2);
  });
});
