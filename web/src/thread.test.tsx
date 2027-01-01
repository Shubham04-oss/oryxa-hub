// @vitest-environment happy-dom
// How a chat scrolls, in a page that has sizes: a list that begins at its end, whose parts are twice as high
// at half the width. What a real browser makes of it is for web/visual/thread.check.ts.
import { act, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { draw } from "./test-kit.tsx";
import { useGlide, useInParts, useReadingPlace, useRises } from "./thread.ts";

const HIGH = 500;
const GAP = 20;
let wide = 800;
const changed = new Set<() => void>();
const heightOf = (el: Element) => (Number((el as HTMLElement).dataset.high) * 800) / wide;

/** The list is at 0 to 500 on the page; each part has its height, and those in it are in the same column. */
function sizes() {
  const rect = (top: number, height: number) => ({ top, height, bottom: top + height }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const list = this.closest("[data-list]") ?? this;
    if (this === list) return rect(0, HIGH);
    const inner = this.parentElement?.dataset.high ? this.parentElement : undefined;
    const part = inner ?? this;
    let top = HIGH - list.scrollTop + GAP;
    for (const one of [...(list.firstElementChild?.children ?? [])].toReversed()) {
      top -= heightOf(one) + GAP;
      if (one === part) break;
    }
    for (const one of inner?.children ?? []) {
      if (one === this) break;
      top += heightOf(one);
    }
    return rect(top, heightOf(this));
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => wide);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => HIGH);
}
const topOf = (el: Element | null) => Math.round(el?.getBoundingClientRect().top ?? Number.NaN);
const scroll = (list: HTMLElement, to: number) => {
  list.scrollTop = to;
  list.dispatchEvent(new Event("scroll"));
};
const resize = (list: HTMLElement, to: number) => {
  wide = to;
  for (const tell of changed) tell();
  // The browser tells of a scroll by script as well.
  list.dispatchEvent(new Event("scroll"));
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  changed.clear();
  wide = 800;
});

let go: (line?: Element) => void;
function List(props: { ids: readonly string[]; isOpen?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useReadingPlace(box);
  useRises(box, !!props.isOpen);
  go = useGlide(box);
  return (
    <div ref={box} data-list>
      <div>
        {props.ids.map((id) => (
          <article
            key={id}
            id={id}
            data-high={300}
            data-role={id.startsWith("mine") ? "user" : "agent"}
          >
            <p data-high={100} />
            <p data-high={200} />
          </article>
        ))}
        {props.isOpen && <div id="working" data-high={0} />}
      </div>
    </div>
  );
}
const TEN = Array.from({ length: 10 }, (_, i) => `m${i}`);
async function list() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      tell: () => void;
      constructor(tell: () => void) {
        this.tell = tell;
      }
      observe() {
        changed.add(this.tell);
      }
      disconnect() {
        changed.delete(this.tell);
      }
    },
  );
  sizes();
  const page = await draw(<List ids={TEN} />);
  const el = page.querySelector<HTMLElement>("[data-list]");
  if (!el) throw new Error("no list");
  return el;
}

it("keeps the line that is read at the top through every width, and comes back to the same one", async () => {
  const el = await list();
  // The edge, 36 down, is in the middle of the second paragraph of m5.
  scroll(el, -916);
  const line = document.querySelector("#m5 > :last-child");
  expect(topOf(line)).toBe(-64);
  for (const width of [700, 600, 500, 400]) resize(el, width);
  // Twice as high, and still in the middle of it.
  expect(topOf(line)).toBe(-164);
  for (const width of [500, 600, 700, 800]) resize(el, width);
  expect([topOf(line), Math.round(el.scrollTop)]).toEqual([-64, -916]);
});

it("keeps one that begins under the top as far under it", async () => {
  const el = await list();
  const line = document.querySelector("#m6");
  scroll(el, -810);
  expect(topOf(line)).toBe(50);
  resize(el, 400);
  expect(topOf(line)).toBe(50);
});

it("stays at the end through every width, and after going back to it", async () => {
  const el = await list();
  resize(el, 400);
  expect(el.scrollTop).toBe(0);
  scroll(el, -900);
  scroll(el, 0);
  resize(el, 800);
  expect(el.scrollTop).toBe(0);
});

it("goes to where a day begins, and to the end though more is written on the way", async () => {
  const el = await list();
  scroll(el, -2000);
  act(() => go(document.querySelector("#m6") ?? undefined));
  await vi.waitFor(() => expect(topOf(document.querySelector("#m6"))).toBe(44));
  act(() => go());
  const last = document.querySelector<HTMLElement>("#m9");
  if (last) last.dataset.high = "900";
  await vi.waitFor(() => expect(el.scrollTop).toBe(0));
});

it("leaves it to the person who scrolls on the way", async () => {
  const el = await list();
  scroll(el, -900);
  act(() => go());
  await vi.waitFor(() => expect(el.scrollTop).toBeGreaterThan(-900));
  el.dispatchEvent(new Event("wheel"));
  const at = el.scrollTop;
  expect(at).toBeLessThan(0);
  await new Promise((done) => setTimeout(done, 100));
  expect(el.scrollTop).toBe(at);
});

it("is there at once for who wants less motion", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const el = await list();
  scroll(el, -900);
  go();
  expect(el.scrollTop).toBe(0);
});

it("has what comes in the open chat rise in, and neither what was there nor what had waited", async () => {
  const rose: string[] = [];
  const rises = vi.fn(function (this: HTMLElement) {
    rose.push(this.id);
  });
  Object.assign(HTMLElement.prototype, { animate: rises });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(() => act(() => root.unmount()));
  const show = (ids: string[], isOpen = true) =>
    act(async () => root.render(<List ids={ids} isOpen={isOpen} />));
  // Read as it opens, in more than one piece.
  await show(["m0"], false);
  await show(["m0", "m1"], false);
  await show(["m0", "m1"]);
  expect(rose).toEqual([]);
  await show(["m0", "m1", "mine-waits"]);
  expect(rose).toEqual(["mine-waits"]);
  // It went: eve has it now, under an id of its own, and the reply to it comes.
  await show(["m0", "m1", "mine-sent", "m2"]);
  expect(rose).toEqual(["mine-waits", "m2"]);
});

/** Notes how many of `all` are left out, at each draw. */
function Parts({ all, left }: { all: number; left: number[] }) {
  const now = useInParts(all);
  useLayoutEffect(() => void left.push(now));
  return null;
}

it("draws a long chat in parts from its end, and never takes away what is there", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(() => act(() => root.unmount()));
  const show = async (all: number) => {
    const left: number[] = [];
    await act(async () => root.render(<Parts all={all} left={left} />));
    return left;
  };
  expect(await show(0)).toEqual([0]);
  expect(await show(700)).toEqual([500, 300, 100, 0]);
  for (let all = 701; all < 1000; all++) expect(await show(all)).toEqual([0]);
  // What was said before, which comes over it.
  expect(await show(1299)).toEqual([100, 0]);
});
