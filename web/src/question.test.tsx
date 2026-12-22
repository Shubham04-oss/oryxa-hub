// @vitest-environment happy-dom
// The one question: which way it was answered, and what it takes to say yes.
import { Dialog } from "@base-ui/react/dialog";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { Question } from "./question.tsx";
import { draw, key, named, press, type } from "./test-kit.tsx";

const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

const show = async (props: Partial<Parameters<typeof Question>[0]> = {}) => {
  const [onNo, onYes] = [vi.fn(), vi.fn()];
  await draw(
    <Question
      title="Let it do anything?"
      line="It will make changes without asking you first."
      no="Keep asking"
      yes="Allow"
      onNo={onNo}
      onYes={onYes}
      {...props}
    />,
  );
  await settle();
  return { onNo, onYes, told: () => [onNo.mock.calls.length, onYes.mock.calls.length] };
};

describe("a question", () => {
  it("says what it asks, and starts on the safe answer", async () => {
    await show();
    const asked = document.querySelector("[role=alertdialog]");
    const by = (attribute: string) =>
      document.getElementById(asked?.getAttribute(attribute) ?? "")?.textContent;
    expect(by("aria-labelledby")).toBe("Let it do anything?");
    expect(by("aria-describedby")).toBe("It will make changes without asking you first.");
    expect(document.activeElement).toBe(named("button", "Keep asking"));
  });

  it("is answered once, whichever button is pressed", async () => {
    const no = await show();
    await press("button", "Keep asking");
    await settle();
    expect(no.told()).toEqual([1, 0]);
  });

  it("yes is said once, however often it is pressed while it closes", async () => {
    const yes = await show();
    const button = named("button", "Allow");
    await act(async () => {
      button?.click();
      button?.click();
    });
    await settle();
    expect(yes.told()).toEqual([0, 1]);
  });

  it("Escape is a no, and the window it was asked in stays open", async () => {
    const [onNo, onClose] = [vi.fn(), vi.fn()];
    await draw(
      <Dialog.Root open onOpenChange={onClose}>
        <Dialog.Portal>
          <Dialog.Popup>
            <Question title="Sure?" no="No" yes="Yes" onNo={onNo} onYes={() => {}} />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>,
    );
    await settle();
    await key(document.activeElement ?? document.body, "Escape");
    await settle();
    expect(onNo).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("waits for its word before yes does anything, Enter included", async () => {
    const asked = await show({
      word: "delete",
      yes: "Delete my data",
      danger: true,
      facts: [["Goes", "Your chats."]],
    });
    const field = document.querySelector("form input") as HTMLInputElement;
    const form = field.form as HTMLFormElement;
    expect(form.textContent).toContain("Type “delete” to confirm");
    expect(form.textContent).toContain("Your chats.");
    const yes = () => named("button", "Delete my data")?.getAttribute("aria-disabled");
    expect(yes()).toBe("true");
    await press("button", "Delete my data");
    await act(async () => form.requestSubmit());
    await settle();
    expect(asked.told()).toEqual([0, 0]);
    await type(field, " Delete ");
    expect(yes()).toBeNull();
    await act(async () => form.requestSubmit());
    await settle();
    expect(asked.told()).toEqual([0, 1]);
  });
});
