// What the app's window shows while the web app itself does not come, as at a start without a network, and
// what has it come back by itself. The page is the app's own: nothing of it is from the network, and it has
// no script. The words are the web app's for a hub that is away (AppFrame in web/src/frame.tsx).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, type BrowserWindow } from "electron";
import { backoff } from "./local/link.ts";
import { route } from "./rules.ts";

/** The handset of the drawing that the web app has there (web/src/parts/drawing.tsx). */
const PHONE =
  "M10 5L13.5 10.5L10.9 13.4C12 16.6 15.2 20 18.7 21.3L21.5 18.6L27 22C27 25 24.8 27.2 21.9 26.9C13 26 5.5 18.5 5 9.9C4.9 7.1 7.1 4.9 10 5Z";
const RINGS = "M18.5 5.5C22.7 6 26 9.3 26.5 13.5M18.5 10.3C20.2 10.7 21.4 11.9 21.7 13.6";

/** The logo beside the name, as Sign in has it (build/bundle.mjs brings it). */
const logo = () => readFileSync(join(app.getAppPath(), "dist", "logo-tiny.svg"), "utf8");

/** The colours are the design's (web/src/styles/tokens.css), and the sizes those of `.stairs` there. */
const noAnswerPage = (origin: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Oryxa Hub</title>
<style>
  :root {
    color-scheme: light dark;
    --page: light-dark(#f5f5f6, #1b1b1e);
    --ink: light-dark(#1d1d1f, #f5f5f7);
    --mute: light-dark(#66666c, #adadb5);
    --btn: light-dark(#1d1d1f, #f5f5f7);
    --btnink: light-dark(#ffffff, #1d1d1f);
    --focus: light-dark(#1f6fe5, #6ea8ff);
    --spot: light-dark(#a5dcc6, #2a9068);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 400 15px/22px Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    color: var(--ink);
    cursor: default;
    user-select: none;
  }
  /* As the web app's strip, which drags the window. */
  body::before { position: fixed; inset: 0 0 auto; height: 48px; content: ""; -webkit-app-region: drag; }
  main {
    position: fixed;
    inset: 8px;
    display: grid;
    grid-template: 1fr auto 1fr / min(440px, 100% - 48px);
    justify-content: center;
    overflow: hidden auto;
    background: var(--page);
    border-radius: 18px;
  }
  header {
    display: flex;
    gap: 9px;
    align-items: center;
    height: 24px;
    margin-top: 22px;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.03em;
  }
  header > svg { width: 28px; height: 28px; margin: -2px 0; }
  .phone { display: block; margin: 16px 0 16px -5px; }
  h1 { margin: 0; font-size: 52px; font-weight: 700; line-height: 1.0385; letter-spacing: -0.05em; }
  h1 > span { display: block; }
  h1 > :last-child { padding-left: 44px; }
  p { margin: 13px 0 44px; color: var(--mute); text-wrap: pretty; }
  a {
    display: inline-flex;
    gap: 14px;
    align-items: center;
    height: 46px;
    margin-bottom: 24px;
    padding: 0 5px 0 18px;
    font-size: 14px;
    font-weight: 600;
    color: var(--btnink);
    text-decoration: none;
    cursor: default;
    background: var(--btn);
    border-radius: 999px;
    -webkit-user-drag: none;
  }
  a > svg { padding: 10px; color: var(--btn); background: var(--btnink); border-radius: 50%; }
  a:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  /* Clear of the window's own buttons, and without what a low window has no room for. */
  @media (max-width: 640px) { header { margin-top: 36px; } }
  @media (max-height: 560px) { .phone { display: none; } h1 { font-size: 40px; } p { margin-bottom: 24px; } }
</style>
<main>
  <header>
    ${logo().replace("<svg", '<svg aria-hidden="true"')}
    Oryxa
  </header>
  <section>
    <svg class="phone" width="58" height="58" viewBox="0 0 32 32" aria-hidden="true"><path fill="var(--spot)" transform="translate(1.7 1.5)" d="${PHONE}"/><path fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" d="${PHONE}${RINGS}"/></svg>
    <h1><span>No</span> <span>answer</span></h1>
    <p role="status">Cannot reach the hub. Oryxa tries again by itself.</p>
    <a href="${origin}" role="button">Try again<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v4h-4"/></svg></a>
  </section>
</main>`;

/**
 * Shows that page in the window whenever the web app does not come, and goes where the window was going as
 * soon as there is an answer: it is looked for more and more seldom, and at once as the person comes back.
 */
export function comesBack(win: BrowserWindow, origin: string, isThere: () => Promise<boolean>) {
  const page = win.webContents;
  /** Where the window was going, while it shows that page. */
  let to: string | undefined;
  let tries = 0;
  let next: NodeJS.Timeout | undefined;
  const later = () => {
    clearTimeout(next);
    next = setTimeout(look, backoff(tries++));
  };
  /** Goes there now. False when the window is where it was going. */
  const again = () => {
    if (!to) return false;
    // What fails again comes as did-fail-load.
    page.loadURL(to).catch(() => undefined);
    return true;
  };
  /** Asked for first, so that the page does not blink at every try. */
  async function look() {
    const was = to;
    if (!was) return;
    const is = await isThere();
    if (to !== was) return;
    if (is) again();
    else later();
  }
  function show(url: string) {
    to = url;
    const own = `data:text/html;charset=utf-8,${encodeURIComponent(noAnswerPage(origin))}`;
    page.loadURL(own).catch(() => undefined);
    later();
  }
  // -3: another page took its place.
  page.on("did-fail-load", (_event, code, _words, url, isMainFrame) => {
    if (isMainFrame && code !== -3) show(url);
  });
  page.on("did-navigate", (_event, url, status) => {
    if (route(url, origin) !== "window") return;
    // What stands before the web app answers in its place.
    if (status >= 500) return show(url);
    clearTimeout(next);
    to = undefined;
    tries = 0;
  });
  // "Try again", its only link.
  page.on("will-navigate", (event) => {
    if (!to) return;
    event.preventDefault();
    again();
  });
  win.on("focus", look);
  win.on("closed", () => {
    clearTimeout(next);
    to = undefined;
  });
  return { again, look };
}
