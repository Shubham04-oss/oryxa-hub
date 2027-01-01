// @vitest-environment happy-dom
// What waits in other chats, under the brief: a yes only where all that it covers can be read, no press for
// what has just moved, and where the keyboard goes.
import { act } from "react";
import { describe, expect, it } from "vitest";
import { LETTER, TRAIN } from "../../visual/world.ts";
import { AgentsProvider } from "../agents.tsx";
import type { OpenItem } from "../data/inbox.ts";
import { forStand, morning, seen, settled } from "../stand-kit.tsx";
import { draw, named, press } from "../test-kit.tsx";
import { Posts } from "./posts.tsx";

const stand = forStand();
const bill: OpenItem = { ...LETTER, id: "b1", title: "", tool: null, prompt: "Pay the bill?" };

async function show(...open: OpenItem[]) {
  stand.hub = morning({ open });
  const at = await draw(
    <AgentsProvider>
      <Posts chat="main" />
    </AgentsProvider>,
  );
  await settled();
  await seen();
  return at.querySelector(".posts") as HTMLElement;
}
const answers = () => stand.sent.filter(([route]) => route.startsWith("POST hub/inbox"));
const again = async () => {
  await act(async () => void dispatchEvent(new Event("focus")));
  await settled();
};

describe("what waits in other chats", () => {
  it("shows to whom and what a mail says before it can be sent", async () => {
    const at = await show({ ...LETTER, title: "" }, bill);
    await press("button", "Send", at);
    expect(answers()).toEqual([]);
    expect(at.textContent).toContain("Kiran Stores");
    expect(at.textContent).toContain("please ignore this.");
    await seen();
    await press("button", "Yes", at);
    expect(answers()).toEqual([["POST hub/inbox/b1", { optionId: "approve" }]]);
  });

  it("shows the question, and what each ticket means, before one is taken", async () => {
    const at = await show({ ...TRAIN, title: "", prompt: "Which one? It cannot be refunded." });
    await press("button", "Book it", at);
    expect(answers()).toEqual([]);
    expect(at.textContent).toContain("It cannot be refunded.");
    expect(at.textContent).toContain("09:35");
  });

  it("takes no press meant for a card that has gone", async () => {
    const at = await show(bill, { ...bill, id: "b2", prompt: "Pay the other one?" });
    expect(at.style.pointerEvents).toBe("");
    stand.hub.open = stand.hub.open.slice(1);
    await again();
    expect(at.textContent).not.toContain("Pay the bill?");
    expect(at.style.pointerEvents).toBe("none");
    await seen();
    expect(at.style.pointerEvents).toBe("");
  });

  it("keeps the keyboard on the card, as it opens and once it is answered", async () => {
    const at = await show({ ...LETTER, title: "" });
    await act(async () => named("button", "Send", at)?.focus());
    await press("button", "Send", at);
    expect(document.activeElement?.className).toBe("post-whole");
    await seen();
    await act(async () => named("button", "Send", at)?.focus());
    await press("button", "Send", at);
    await settled();
    expect(answers()).toHaveLength(1);
    expect(document.activeElement?.textContent).toContain("Send an email with Gmail?");
    expect(document.activeElement?.className).toContain("post-ask");
  });
});
