// @vitest-environment happy-dom
// Escape, which goes to the topmost of what lies over the page and to nothing under it.
import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { stillThere, useEscape } from "./over.ts";
import { draw, key } from "./test-kit.tsx";

function Sheet({ onEscape }: { onEscape(): void }) {
  const place = useRef<HTMLDivElement>(null);
  useEscape(onEscape, true, place);
  return (
    <div data-over ref={place}>
      <input />
    </div>
  );
}

it("is for what lies over the page once nothing lies over that, and no field took it", async () => {
  const act = vi.fn();
  const page = await draw(<Sheet onEscape={act} />);
  const field = page.querySelector("input") as HTMLInputElement;
  // A menu that closes by the key, and is gone before the window hears it.
  const menu = document.createElement("div");
  menu.className = "popup";
  document.body.append(menu);
  document.addEventListener("keydown", () => menu.remove(), { once: true });
  await key(field, "Escape");
  expect(act).not.toHaveBeenCalled();
  // One that is still fading out is none.
  const closing = Object.assign(document.createElement("div"), { className: "popup" });
  closing.dataset.closed = "";
  document.body.append(closing);
  await key(field, "Escape");
  expect(act).toHaveBeenCalledTimes(1);
  page.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
  await key(field, "Escape");
  await key(field, "Enter");
  expect(act).toHaveBeenCalledTimes(1);
});

it("the keyboard goes back to what had it, or to the button of the drawer that this went with", async () => {
  const page = await draw(
    <>
      <button type="button" className="drawer-button" />
      <a href="/settings">Settings</a>
    </>,
  );
  const [button, link] = page.children as unknown as HTMLElement[];
  expect(stillThere(link)).toBe(link);
  link.style.display = "none";
  expect(stillThere(link)).toBe(button);
  expect(stillThere(undefined)).toBeUndefined();
});
