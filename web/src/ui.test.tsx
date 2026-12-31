// @vitest-environment happy-dom
// The shared pieces, as a person uses them: buttons, a notice and the card that asks.
import { Dialog } from "@base-ui/react/dialog";
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { draw, key, named, press, render, type } from "./test-kit.tsx";
import {
  type AgentState,
  AskCard,
  Button,
  CapButton,
  drop,
  IconButton,
  Loaded,
  Mascot,
  NotAvailable,
  Notice,
  OpenAgent,
  preload,
  useFresh,
  useLoad,
  waited,
} from "./ui.tsx";

type Read = { read: () => Promise<string> };
const Once = ({ read }: Read) => {
  const [load, retry] = useLoad(read);
  return <Loaded {...{ load, retry }}>{(data) => <p>{data}</p>}</Loaded>;
};
const Fresh = ({ read }: Read) => {
  const [load, retry] = useFresh(read);
  return <Loaded {...{ load, retry }}>{(data) => <p>{data}</p>}</Loaded>;
};

describe("a page whose read failed", () => {
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const comeBack = () => act(async () => void dispatchEvent(new Event("focus")));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    return () => void vi.useRealTimers();
  });
  async function show(Page: typeof Once, read: Read["read"]) {
    return draw(<Page read={read} />);
  }
  const away = () => vi.fn(async (): Promise<string> => Promise.reject(new TypeError("away")));

  it("reads again by itself until it works, with the notice left as it is, and then no more", async () => {
    const read = away();
    const page = await show(Once, read);
    const notice = page.querySelector("[role=alert]");
    expect(notice?.textContent).toContain("Cannot reach the hub.");
    await pass(75_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(page.querySelector("[role=alert]")).toBe(notice);
    read.mockResolvedValue("Here it is");
    await pass(75_000);
    expect(page.textContent).toBe("Here it is");
    const asked = read.mock.calls.length;
    await pass(600_000);
    await comeBack();
    expect(read).toHaveBeenCalledTimes(asked);
  });

  it("reads again as the person comes back to the window", async () => {
    const read = away();
    const page = await show(Once, read);
    read.mockRejectedValueOnce(new NotAvailable());
    await comeBack();
    expect(page.textContent).toContain("Not available.");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not ask at the same moment as every other window", async () => {
    const random = vi.spyOn(Math, "random");
    onTestFinished(() => random.mockRestore());
    const [early, late] = [away(), away()];
    random.mockReturnValue(0);
    await show(Once, early);
    random.mockReturnValue(0.99);
    await show(Once, late);
    await pass(46_000);
    expect([early.mock.calls.length, late.mock.calls.length]).toEqual([2, 1]);
  });

  it("asks no more often where it is read by the minute anyway", async () => {
    const read = away();
    await show(Fresh, read);
    await comeBack();
    expect(read).toHaveBeenCalledTimes(2);
    await pass(60_000);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("waited", () => {
  it("uses the largest whole unit", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    expect(waited("2026-12-18T11:55:00Z", now)).toBe("5 min");
    // Never "0 min", which every sentence it is in would say oddly; a hub's clock may run ahead too.
    for (const since of ["2026-12-18T11:59:01Z", "2026-12-18T12:00:00Z", "2026-12-18T12:00:09Z"])
      expect(waited(since, now), since).toBe("1 min");
    expect(waited("2026-12-18T09:00:00Z", now)).toBe("3 h");
    expect(waited("2026-12-17T11:00:00Z", now)).toBe("1 day");
    expect(waited("2026-12-15T12:00:00Z", now)).toBe("3 days");
  });
});

/** Moves the pointer over it. */
const point = (at: HTMLElement) =>
  act(async () => {
    for (const kind of ["mouseenter", "mouseover", "mousemove"])
      at.dispatchEvent(new MouseEvent(kind, { bubbles: true, movementX: 1 }));
    await new Promise((done) => setTimeout(done, 20));
  });

describe("buttons", () => {
  it("one that waits does nothing, sends no form, and keeps the keyboard's place", async () => {
    const picked = vi.fn();
    const sent = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    const page = (waiting: boolean) => (
      <form onSubmit={sent}>
        <Button type="submit" kind="do" waiting={waiting} onClick={picked}>
          Answer
        </Button>
      </form>
    );
    await draw(page(true));
    const button = named("button", "Answer") as HTMLButtonElement;
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.disabled).toBe(false);
    await press("button", "Answer");
    expect(picked).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    const ready = await draw(page(false));
    await press("button", "Answer", ready);
    expect(picked).toHaveBeenCalledOnce();
    expect(sent).toHaveBeenCalledOnce();
    expect(named("button", "Answer", ready)?.hasAttribute("aria-disabled")).toBe(false);
  });

  it("submits a form only when told to be its submit button", async () => {
    const sent = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    await draw(
      <form onSubmit={sent}>
        <Button>Not now</Button>
        <IconButton label="Close" icon="close" />
      </form>,
    );
    await press("button", "Not now");
    await press("button", "Close");
    expect(sent).not.toHaveBeenCalled();
  });

  it("an icon alone says its name, to a screen reader and to a pointer", async () => {
    await draw(<IconButton label="Expand" icon="expand" />);
    const button = named("button", "Expand") as HTMLElement;
    // Ours and not the browser's yellow one, which comes late and looks like a page.
    expect(button.title).toBe("");
    expect(document.querySelector(".tip")).toBeNull();
    await point(button);
    expect(document.querySelector(".tip")?.textContent).toBe("Expand");
  });

  it("its word goes with Escape, which still closes the window it is in", async () => {
    const close = vi.fn();
    await draw(
      <Dialog.Root open onOpenChange={close}>
        <Dialog.Portal>
          <Dialog.Popup>
            <IconButton label="Close" icon="close" />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>,
    );
    await point(named("button", "Close") as HTMLElement);
    expect(document.querySelector(".tip")).not.toBeNull();
    await key(named("button", "Close") as HTMLElement, "Escape");
    expect(close).toHaveBeenCalledOnce();
    expect(document.querySelector(".tip:not([data-ending-style])")).toBeNull();
  });

  it("the long one with its ball is a button as any other", async () => {
    const picked = vi.fn();
    await draw(<CapButton onClick={picked}>Go on</CapButton>);
    await press("button", "Go on");
    expect(picked).toHaveBeenCalledOnce();
  });
});

it("a notice says how things stand, and offers its two ways on", async () => {
  const [quiet, loud] = [vi.fn(), vi.fn()];
  const page = await draw(
    <Notice
      icon="power"
      role="alert"
      quiet={{ label: "Not now", onPick: quiet }}
      loud={{ label: "Turn on", onPick: loud }}
    >
      Your agent is off.
    </Notice>,
  );
  expect(page.querySelector("[role=alert]")?.textContent).toContain("Your agent is off.");
  await press("button", "Turn on");
  expect([quiet.mock.calls.length, loud.mock.calls.length]).toEqual([0, 1]);
  await press("button", "Not now");
  expect(quiet).toHaveBeenCalledOnce();
});

describe("the card that asks", () => {
  const options = [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ];

  it("shows the whole of it before its buttons, and answers with the option picked", async () => {
    const answered = vi.fn();
    const page = await draw(
      <AskCard
        icon="terminal"
        title="Run this?"
        line="A yes covers it once."
        detail={<p>In your folder.</p>}
        code="npm install pdf-parse"
        options={options}
        onAnswer={answered}
      />,
    );
    const says = page.textContent ?? "";
    const order = [
      "Run this?",
      "A yes covers it once.",
      "In your folder.",
      "npm install",
      "Approve",
    ];
    const at = order.map((what) => says.indexOf(what));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThanOrEqual(0);
    await press("button", "Deny");
    expect(answered.mock.calls).toEqual([[{ optionId: "deny" }]]);
  });

  it("takes the person's own words, and nothing empty", async () => {
    const answered = vi.fn();
    const page = await draw(
      <AskCard icon="chat" title="Which one?" options={[]} freeform onAnswer={answered} />,
    );
    await press("button", "Answer");
    expect(answered).not.toHaveBeenCalled();
    await type(page.querySelector("input") as HTMLInputElement, "  The hub ");
    await press("button", "Answer");
    expect(answered.mock.calls).toEqual([[{ text: "The hub" }]]);
  });

  it("answers once while the answer is on its way, and can be tried again when it fails", async () => {
    const answered = vi.fn();
    const card = (state: "sending" | "failed" | "already" | "sent") => (
      <AskCard icon="chat" title="?" options={options} state={state} onAnswer={answered} />
    );
    const sending = await draw(card("sending"));
    expect(sending.textContent).toContain("Sending your answer");
    await press("button", "Approve", sending);
    expect(answered).not.toHaveBeenCalled();
    const failed = await draw(card("failed"));
    expect(failed.querySelector("[role=alert]")?.textContent).toContain("Try again.");
    await press("button", "Approve", failed);
    expect(answered).toHaveBeenCalledOnce();
    for (const [state, says] of [
      ["sent", "Answered."],
      ["already", "This is no longer waiting."],
    ] as const) {
      const over = await draw(card(state));
      expect(over.querySelector("[role=status]")?.textContent).toBe(says);
      expect(over.querySelector("button")).toBeNull();
    }
  });
});

describe("an agent's picture", () => {
  const src = async (node: ReactNode) => (await render(node)).match(/ src="([^"]*)"/)?.[1];

  it("is its character's for what it is doing, with a larger face where it is small", async () => {
    const states: [AgentState, string][] = [
      ["Idle", "idle"],
      ["Working", "working"],
      ["Needs you", "waiting"],
      ["Off", "off"],
      ["Cannot be reached", "gone"],
      ["Did not work", "bad"],
    ];
    for (const [state, name] of states) {
      const at = (size: number) => src(<Mascot character={3} state={state} size={size} />);
      expect(await at(26)).toContain(`/3-${name}-small.webp`);
      expect(await at(34)).toContain(`/3-${name}-small.webp`);
      expect(await at(84)).toContain(`/3-${name}.webp`);
    }
  });

  it("is the first one, at ease, where there is no agent, and has a finer one where it is large", async () => {
    expect(await src(<Mascot size={26} />)).toContain("/0-idle-small.webp");
    expect(await src(<Mascot size={84} />)).toContain("/0-idle.webp");
    expect(await src(<Mascot size={100} />)).toContain("/hero.webp");
    expect(await src(<Mascot size={112} state="Working" />)).toContain("/0-working.webp");
    expect(await src(<Mascot size={112} character={1} />)).toContain("/1-idle.webp");
    expect(drop).toContain("/drop.webp");
  });

  it("is the open agent's wherever none is named", async () => {
    const open = { character: 2, state: "Needs you" } as const;
    const at = (node: ReactNode) => src(<OpenAgent value={open}>{node}</OpenAgent>);
    expect(await at(<Mascot size={30} />)).toContain("/2-waiting-small.webp");
    expect(await at(<Mascot size={30} character={1} state="Idle" />)).toContain("/1-idle-small");
  });

  it("is said by the words beside it, and not a second time", async () => {
    expect(await render(<Mascot size={26} state="Working" />)).toContain('alt=""');
  });

  it("is there before its state is: an agent's own twelve are asked for, once", () => {
    const asked: string[] = [];
    vi.stubGlobal(
      "Image",
      class {
        set src(url: string) {
          asked.push(url);
        }
      },
    );
    onTestFinished(() => void vi.unstubAllGlobals());
    preload(4);
    preload(4);
    expect(asked).toHaveLength(12);
    expect(new Set(asked).size).toBe(12);
    expect(asked.every((url) => url.includes("/4-"))).toBe(true);
  });
});
