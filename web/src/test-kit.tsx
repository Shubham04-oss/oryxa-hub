// What the tests share: a view rendered inside a router so links work, as markup (`render`) or on a
// page to use (`draw`, in happy-dom), and the states every data-backed page has.
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { onTestFinished } from "vitest";
import type { Load } from "./ui.tsx";

// React's own switch for tests that act outside a test library.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function inRouter(node: ReactNode, at = "/") {
  const root = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  await router.load();
  return <RouterProvider router={router} />;
}

export const render = async (node: ReactNode): Promise<string> =>
  renderToStaticMarkup(await inRouter(node));

/** Marks this test's DOM as running inside the Oryxa Hub Mac app, restored when the test finishes. */
export function asMacApp(): void {
  const had = document.documentElement.classList.contains("mac-app");
  document.documentElement.classList.add("mac-app");
  onTestFinished(() => {
    if (!had) document.documentElement.classList.remove("mac-app");
  });
}

/** How each thing that is drawn goes from the page. */
const drawn = new Set<() => void>();

/** A place of its own on the page, with a root of React's in it, for this test alone. */
export function place(): { page: HTMLElement; root: Root } {
  const page = document.body.appendChild(document.createElement("div"));
  const broke: unknown[] = [];
  // The router draws a page of its own over one that broke, of which a test need not hear otherwise.
  const root = createRoot(page, { onCaughtError: (error) => broke.push(error) });
  const go = () => {
    if (!drawn.delete(go)) return;
    // What a page puts off as it goes would come in the middle of a later test, or after the last one.
    const { setTimeout } = globalThis;
    globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
    try {
      act(() => root.unmount());
    } finally {
      globalThis.setTimeout = setTimeout;
      page.remove();
    }
    if (broke.length) throw broke[0];
  };
  drawn.add(go);
  onTestFinished(go);
  return { page, root };
}

/**
 * Takes away all that is drawn, as a window does that closes. A page that is only emptied lives on, and
 * looks for its place there in the middle of what comes next.
 */
export function clear() {
  for (const go of drawn) go();
}

/** Draws `node` on the page for this test alone, at the address `at`, and gives back what it is drawn in. */
export async function draw(node: ReactNode, at?: string): Promise<HTMLElement> {
  const { page, root } = place();
  const app = await inRouter(node, at);
  await act(async () => root.render(app));
  return page;
}

/**
 * What was asked for has come, and is drawn: in some turns of the loop, and not in a time alone. A busy
 * computer comes to a single turn in 20 ms, and an answer takes one, as does each that is asked for after it.
 */
export async function settled() {
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  for (let n = 0; n < 10; n++) await act(async () => new Promise((done) => setImmediate(done)));
}

function Reads({ read }: { read: () => void }) {
  read();
  return null;
}

/** What a page inside `Provider` gets from the hook `use`, now. */
export async function inside<T>(
  Provider: ComponentType<{ children: ReactNode }>,
  use: () => T,
  at?: string,
): Promise<() => T> {
  let seen!: T;
  await draw(
    <Provider>
      <Reads
        read={() => {
          seen = use();
        }}
      />
    </Provider>,
    at,
  );
  return () => seen;
}

/** What a person would call it, anywhere on the page: pop-ups are drawn outside what opened them. */
export const named = (role: string, name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>(role === "button" ? "button" : `[role=${role}]`)].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === name,
  );

export const press = (role: string, name: string, within?: ParentNode) =>
  act(async () => {
    const el = named(role, name, within);
    if (!el) throw new Error(`no ${role} "${name}" in: ${document.body.textContent}`);
    el.click();
  });

/** ⌘T, as the Mac app's menu says it: a separate chat. */
export const newTab = () =>
  act(async () => void dispatchEvent(new CustomEvent("oryxa-hub:tab", { detail: "new" })));

/** Opens what the message box picks who answers with, unless it is open: it stays so for another pick. */
export async function openSeats(at: ParentNode, now: string) {
  const button = `Who answers: ${now}`;
  if (!named("dialog", "Who answers")) await press("button", button, at);
  if (!named("button", button, at)) throw new Error(`"${button}" is not what it says`);
}
/** Has another one answer than `now`, both as their button says it. */
export async function pickSeat(at: ParentNode, now: string, next: string) {
  await openSeats(at, now);
  const all = named("radiogroup", "Who answers");
  await press("radio", next === "Our cloud" ? "Cloud" : next, all);
}
export const pickWork = (next: "Cloud" | "This Mac") =>
  press("radio", next, named("radiogroup", "Works on"));
/** Why the one that is shown there does not answer, or what else there is to say of it. */
export const seatSays = () => document.querySelector(".seat-says")?.textContent;

/** What the open chat is called: the name of its tab. */
export const openTab = () =>
  document.querySelector("[role=tab][aria-selected=true]")?.getAttribute("aria-label") ?? undefined;

/** Types over what a field holds. */
export const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    // React listens to the element's own setter, so go round it, as typing does.
    const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value");
    own?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

export const key = (on: Element, name: string) =>
  act(async () => {
    on.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });

/** A browser that will not write or remove what it keeps: full, or told not to. For this test alone. */
export function keepsNothing() {
  const no = () => {
    throw new DOMException("no room", "QuotaExceededError");
  };
  for (const name of ["localStorage", "sessionStorage"] as const) {
    const kept = globalThis[name];
    const stuck = {
      getItem: (key: string) => kept.getItem(key),
      key: (n: number) => kept.key(n),
      length: kept.length,
      setItem: no,
      removeItem: no,
    };
    Object.defineProperty(globalThis, name, { value: stuck, configurable: true, writable: true });
    onTestFinished(() => {
      Object.defineProperty(globalThis, name, { value: kept, configurable: true, writable: true });
    });
  }
}

export const noop = () => {};
export const loading = { state: "loading" } as const;
export const unreachable = { state: "unreachable" } as const;
export const notAvailable = { state: "not-available" } as const;
export const ready = <T,>(data: T): Load<T> => ({ state: "ready", data });
