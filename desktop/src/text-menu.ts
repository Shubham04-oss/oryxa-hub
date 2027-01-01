// The Mac's own menu for text and fields: spelling, Look Up, Cut, Copy and Paste, and what macOS adds
// itself, such as Services and Writing Tools. A page of chrome has none, as in any app of the Mac's.
import type { WebContents } from "electron";
import contextMenu from "electron-context-menu";
import { hasTextMenu } from "./menus.ts";

/** Gives a page that menu. `origin` is the web app's: a link inside it is a button, not an address. */
export const giveTextMenu = (contents: WebContents, origin: string) =>
  contextMenu({
    window: contents,
    shouldShowMenu: (_event, what) => hasTextMenu(what, origin),
    showSearchWithGoogle: false,
    showCopyImage: false,
    showInspectElement: false,
    showServices: true,
  });
