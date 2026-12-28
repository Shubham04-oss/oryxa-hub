// @vitest-environment happy-dom
// The shared pieces, as a person uses them: buttons, a notice and the card that asks.
import { describe, expect, it, vi } from "vitest";
import { draw, named, press, type } from "./test-kit.tsx";
import { AskCard, Button, IconButton, Notice, waited } from "./ui.tsx";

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
    expect(named("button", "Expand")?.title).toBe("Expand");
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
