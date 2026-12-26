// @vitest-environment happy-dom
// Text that saves itself, when what it is about changes under it: another agent is picked.
import { act, useState } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { type Draft, useDraft } from "./draft.ts";
import { draw } from "./test-kit.tsx";

const saved: Record<string, string> = { scout: "Finds things", ledger: "Adds up" };

let draft: Draft;
let pick: (of: string) => void;

function Field({ save }: { save: (of: string, text: string) => Promise<void> }) {
  const [of, setOf] = useState("scout");
  pick = setOf;
  draft = useDraft(of, saved[of] ?? "", (text) => save(of, text));
  return null;
}

async function show(save: (of: string, text: string) => Promise<void>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  await draw(<Field save={save} />);
}

it("what was typed about one is never shown as, or saved to, another", async () => {
  const save = vi.fn(async () => {});
  await show(save);
  await act(async () => draft.type("Finds trains"));
  await act(async () => pick("ledger"));
  expect(draft).toMatchObject({ text: "Adds up", held: false });
  await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  expect(save.mock.calls).toEqual([["scout", "Finds trains"]]);
});

it("what did not save is still there when the person comes back to it", async () => {
  await show(async () => {
    throw new Error("the hub is away");
  });
  await act(async () => draft.type("Finds trains"));
  await act(async () => pick("ledger"));
  await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  expect(draft).toMatchObject({ text: "Adds up", failed: false });
  await act(async () => pick("scout"));
  expect(draft).toMatchObject({ text: "Finds trains", held: true, failed: true });
});
