// What the page tests share: a view rendered inside a router so links work, and the states every
// data-backed page has.
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect } from "vitest";
import type { Load } from "./ui.tsx";

export async function render(node: ReactNode): Promise<string> {
  const root = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

export const noop = () => {};
export const loading = { state: "loading" } as const;
export const unreachable = { state: "unreachable" } as const;
export const notAvailable = { state: "not-available" } as const;
export const ready = <T,>(data: T): Load<T> => ({ state: "ready", data });

/** The loading, unreachable and not-available states every data-backed page shares. */
export async function sharedStates(view: (load: Load<never>) => ReactNode) {
  expect(await render(view(loading))).toContain("Loading");
  expect(await render(view(unreachable))).toContain("Cannot reach the hub.");
  expect(await render(view(unreachable))).toContain("Try again");
  expect(await render(view(notAvailable))).toContain("Not available.");
}
