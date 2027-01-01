// @vitest-environment happy-dom
import { act, useRef } from "react";
import { expect, it } from "vitest";
import { useFade } from "./fade.ts";
import { draw } from "./test-kit.tsx";

function Place() {
  const at = useRef<HTMLDivElement>(null);
  useFade(at);
  // Nothing has a size in happy-dom, so this one says its own: 100 high, with 130 in it.
  const sized = (el: HTMLDivElement | null) => {
    at.current = el;
    if (el)
      Object.defineProperties(el, { scrollHeight: { value: 130 }, clientHeight: { value: 100 } });
  };
  return <div ref={sized} id="place" />;
}

it("a place that scrolls fades at each end where it goes on, and as far as it does", async () => {
  await draw(<Place />);
  const place = document.querySelector("#place") as HTMLElement;
  const fades = () =>
    ["--fade-top", "--fade-foot"].map((name) => place.style.getPropertyValue(name));
  expect(place.hasAttribute("data-goes-on")).toBe(true);
  expect(fades()).toEqual(["0px", "30px"]);
  place.scrollTop = 30;
  await act(async () => void place.dispatchEvent(new Event("scroll")));
  expect(fades()).toEqual(["30px", "0px"]);
});
