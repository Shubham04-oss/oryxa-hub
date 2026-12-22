# Oryxa Hub for Mac

A window onto the hub's web app, built with Electron (ORY-383). It loads the web app from the web
app's own origin, the address that also serves the hub's routes, so the session cookie (host-only,
`SameSite=Strict`) and the hub's Origin check work exactly as in a browser. Nothing from `web/` is
bundled, and the Mac keeps only what a browser profile keeps (cookies and cache, in
`~/Library/Application Support/Oryxa Hub`). Every web deploy reaches the app without an app update.

What it adds over a browser tab (ORY-384, as the design's Mac window draws it):

- **The window.** Dark always (`nativeTheme.themeSource`). The Mac's own translucent material
  (`vibrancy: "sidebar"`) shows through the web app's panel and header; the page itself stays
  solid. The window buttons sit in the web app's 40px header, centred on it, 16px from the left;
  the header leaves them 86px. The window opens where it was last, moved back onto a screen that
  still exists and shrunk to fit it (`window.json` in the folder above), and is never smaller than
  800×600, which keeps the panel beside the page.
- **The menu bar.** Oryxa Hub (About, Settings… ⌘,, Hide, Quit), File (New Chat ⌘N, Close
  Window), Edit, View (Reload, Show or Hide Panel ⌃⌘S, zoom, Full Screen), Window and Help. macOS
  names the app menu after the app, so the design's "oryxa" reads "Oryxa Hub". A page item moves the
  web app's own router to a route it has (`pages` in `src/rules.ts`), the way a link inside it does,
  so nothing reloads. Show or Hide Panel sends the page an `oryxa-hub:toggle-sidebar` event, named
  for what stood there before, which the web app's frame listens for.
- **The Dock.** The comet as the app icon, and the open inbox count on the Dock icon. The web app
  sets the count with the web's own Badging API (`navigator.setAppBadge`), which Electron shows on
  the Dock, so no bridge of ours is needed. It sends only a whole number from 0 to 999 (`dockBadge`
  in `web/src/data/frame.ts`), and Chromium itself refuses anything that isn't a whole number. The
  count is always 0, since the hub serves no inbox and the Inbox page is hidden, so the badge stays
  empty.

The page knows it is in the app by ` OryxaHubMac/<version>` at the end of its user agent. When it
sees that, the web app leaves room for the buttons, lets its header drag the window, and lets the
window's material show through (ORY-382, ORY-384).

## Rules (`src/rules.ts`, tested in `src/rules.test.ts`)

- **Links.** The web app's own pages stay in the window, `target=_blank` and `window.open`
  included. Any other http or https page opens in the default browser (`shell.openExternal`).
  Every other scheme (`file:`, `javascript:`, `data:`, `mailto:`, other apps' links) is refused.
  Look-alike hosts, the same host over plain http, and the same host on another port are other
  sites. Server redirects are judged in the same way. Only the window's main frame is guarded:
  frames inside the page are the web app's business, as they are in a browser.
- **Permissions.** Only notifications, copying to the clipboard (`clipboard-sanitized-write`) and
  full screen are granted, and only to the web app's origin. Camera, microphone, location,
  clipboard reading, screen capture, devices and everything else are refused.
- **The menu.** Every page item opens a route the web app has, on its origin; tested against
  `web/src/router.tsx`.
- **The page.** No Node integration, context isolation on, sandboxed renderer, and no preload: the
  page needs nothing from the Mac. Main sends it two fixed scripts, for the menu's page items and
  Show or Hide Panel. The page reaches the Mac only through the web's Badging API, for the Dock count. In the built app, Electron's fuses turn off running as Node,
  `NODE_OPTIONS` and the inspector flags, encrypt cookies, and check the app archive's integrity.

## The web app's origin

| Run | Origin |
| --- | --- |
| `pnpm start` | `HUB_WEB_ORIGIN` from the environment, else `http://localhost:5173` |
| A built app | The `HUB_WEB_ORIGIN` the build was given, else `https://hub.oryxa.in`. The environment is ignored, so nothing on the Mac can point a built app elsewhere |

It must be an https address, or http on `localhost` or `127.0.0.1`. Use the same value as the hub's
own `HUB_WEB_ORIGIN` (`.env.example`): the hub refuses state-changing requests from any other
origin. The deployed one is `https://hub.oryxa.in` (ORY-380).

## Develop

From the repository root:

```sh
pnpm install
pnpm --filter @oryxa-hub/web dev         # the web app on http://localhost:5173, with the agent
pnpm --filter @oryxa-hub/desktop start   # the Mac app, onto it
pnpm --filter @oryxa-hub/desktop check   # lint, types and the rules' tests
```

The first `start` downloads Electron's binary: Electron 45 has no install script, and fetches its
binary when it first runs. `check` never runs it, so CI downloads none.

## Build

```sh
pnpm --filter @oryxa-hub/desktop dist:mac                                     # onto https://hub.oryxa.in
HUB_WEB_ORIGIN=http://localhost:5173 pnpm --filter @oryxa-hub/desktop dist:mac  # onto the local web app
```

This builds `desktop/release/Oryxa-Hub-<version>-universal.dmg` and `.zip`, for Apple silicon and
Intel. The origin is written into the built app's `package.json` as `hubWebOrigin`.

A local build is ad-hoc signed, so macOS refuses to open it the first time. Open it from System
Settings → Privacy & Security → Open Anyway.

The app has no runtime dependencies, and `files` excludes every `node_modules`. electron-builder
26 otherwise climbs from an app with none to the workspace root and packs the hub's own
dependencies into the app (fixed only in 27, still an alpha).

The icon is `build/icon.icns`, made from the design's comet (`web/public/comet.svg`) on a graphite tile
in the Mac's icon shape by `pnpm --filter @oryxa-hub/desktop icon` (`build/icon.mjs`, with Electron,
`sips` and `iconutil`). Run it again if the comet changes.

## Releases, signing and updates

A `desktop-v<version>` tag releases the app from `.github/workflows/desktop-release.yml`. With the
owner's Developer ID it signs under the hardened runtime (`build/entitlements.mac.plist`, V8's JIT
only), notarises, and gives the app a feed. A signed app then updates itself from the latest GitHub
release with Electron's own updater (`selfUpdate` in `src/main.ts`). `package.json`'s defaults stay
ad-hoc, for builds without a Developer ID. The owner's runbook, from the Apple account to
installing, is [docs/mac-release.md](../docs/mac-release.md).

## Not now

- A tray icon, and a menu item to check for updates or restart into one now.
- Running chats on the person's own Claude or Codex (milestone 2, "Local eve").
- ⌘K search: the design draws it, but there is no screen for it yet.
- Notifications while the app is closed: the web app sends them, through the web's own API, only
  while its window is open.
- A page of its own for when the hub can't be reached: the window stays blank, and View → Reload
  tries again.
