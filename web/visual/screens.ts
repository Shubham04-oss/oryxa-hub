// The drawn screens: where each is in the app, what its world has otherwise, and the way to that state.
import type { Page } from "playwright";
import type { World } from "./world.ts";

export type Look = "dark" | "light";
/** "dark", "light" or "both". */
export function looksIn(word: string): Look[] {
  if (word === "both") return ["dark", "light"];
  if (word === "dark" || word === "light") return [word];
  throw new Error(`--look is dark, light or both, not ${word}`);
}

export type Screen = {
  path: string;
  world?: Partial<World>;
  steps?: (page: Page) => Promise<unknown>;
  /** The window, where it is not 1280x820. */
  size?: [number, number];
  /** Where the window's three buttons are; none on what is no window. */
  buttons?: { x: number; y: number };
  /** What has to be built before the app can show it. */
  later?: string;
  /** A sheet that explains, and no screen of the app. */
  board?: true;
};

const BESIDE = { x: 18, y: 17.5 };
export const SCREENS: Record<string, Screen> = {
  Home: { path: "/", buttons: BESIDE },
  Mates: { path: "/teammates", buttons: BESIDE },
  MainTalk: { path: "/chat/main", buttons: BESIDE },
  SetModels: { path: "/settings?tab=models", buttons: BESIDE },
};
