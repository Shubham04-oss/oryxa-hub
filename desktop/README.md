# Oryxa Hub for Mac

A window onto the hub's web app, built with Electron (ORY-383). It loads the web app from the web
app's own origin, the address that also serves the hub's routes, so the session cookie (host-only,
`SameSite=Strict`) and the hub's Origin check work exactly as in a browser. Nothing from `web/` is
bundled, and the Mac keeps only what a browser profile keeps (cookies and cache, in
`~/Library/Application Support/Oryxa Hub`). Every web deploy reaches the app without an app update.

What it adds over a browser tab: its own Dock icon and window, the Mac menus, and the window
buttons inset over the web app's header. The page knows it is in the app by ` OryxaHubMac/<version>`
at the end of its user agent. When it sees that, the web app leaves room for the buttons and lets
its header drag the window (ORY-382).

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
- **The page.** No Node integration, context isolation on, sandboxed renderer, and no preload: the
  page needs nothing from the Mac. In the built app, Electron's fuses turn off running as Node,
  `NODE_OPTIONS` and the inspector flags, encrypt cookies, and check the app archive's integrity.

## The web app's origin

| Run | Origin |
| --- | --- |
| `pnpm start` | `HUB_WEB_ORIGIN` from the environment, else `http://localhost:5173` |
| A built app | The `HUB_WEB_ORIGIN` the build was given, else `http://localhost:5173`. The environment is ignored, so nothing on the Mac can point a built app elsewhere |

It must be an https address, or http on `localhost` or `127.0.0.1`. Use the same value as the hub's
own `HUB_WEB_ORIGIN` (`.env.example`): the hub refuses state-changing requests from any other
origin. The deployed one is `https://hub.<domain>` (ORY-380).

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
pnpm --filter @oryxa-hub/desktop dist:mac                                    # onto localhost:5173
HUB_WEB_ORIGIN=https://hub.<domain> pnpm --filter @oryxa-hub/desktop dist:mac  # onto the deployed web app
```

This builds `desktop/release/Oryxa Hub-<version>-universal.dmg`, for Apple silicon and Intel. The
origin is written into the built app's `package.json` as `hubWebOrigin`.

The app is ad-hoc signed only, so macOS refuses to open it the first time. Open it from System
Settings → Privacy & Security → Open Anyway.

The app has no runtime dependencies, and `files` excludes every `node_modules`. electron-builder
26 otherwise climbs from an app with none to the workspace root and packs the hub's own
dependencies into the app (fixed only in 27, still an alpha).

## Signing and notarisation (the owner, later)

These need the owner's Apple Developer account, which no agent holds.

1. Put a "Developer ID Application" certificate in the login keychain, or give it to the build as
   `CSC_LINK` and `CSC_KEY_PASSWORD`.
2. In `package.json`, under `build.mac`, remove `"identity": "-"` (electron-builder then finds the
   Developer ID) and set `"hardenedRuntime": true`.
3. Give the build notarisation credentials in the environment: preferably an App Store Connect API
   key (`APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`), or `APPLE_ID`,
   `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. electron-builder notarises whenever they are
   set. Keep them out of the repository and Linear.
4. Build with the production origin, as above, then check it:
   `spctl -a -vvv -t install "desktop/release/mac-universal/Oryxa Hub.app"` should answer
   `source=Notarized Developer ID`.

## Not now

- Signing and notarisation (above), auto-update and a tray icon.
- Running chats on the person's own Claude or Codex (milestone 2, "Local eve").
- An app icon: the build uses Electron's default.
- A page of its own for when the hub can't be reached: the window stays blank, and View → Reload
  tries again.
