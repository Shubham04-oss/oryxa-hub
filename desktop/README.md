# Oryxa Hub for Mac

A window onto the hub's web app, built with Electron (ORY-383), and an agent that works on this Mac
([below](#the-agent-on-this-mac), ORY-390). The main window loads the web app from the web
app's own origin, the address that also serves the hub's routes, so the session cookie (host-only,
`SameSite=Strict`) and the hub's Origin check work exactly as in a browser. That window bundles
nothing from `web/`, and the Mac keeps only what a browser profile keeps (cookies and cache, in
`~/Library/Application Support/Oryxa Hub`). Every web deploy reaches the app without an app update.

What it adds over a browser tab (ORY-384, as the design's Mac window draws it):

- **The window.** Dark always (`nativeTheme.themeSource`). The Mac's own translucent material
  (`vibrancy: "sidebar"`) shows through the web app's panel and header; the page itself stays
  solid. The window buttons sit in the web app's 40px header, centred on it, 16px from the left;
  the header leaves them 86px. The window opens where it was last, moved back onto a screen that
  still exists and shrunk to fit it (`window.json` in the folder above), and is never smaller than
  800×600, which keeps the panel beside the page.
- **The menu bar.** Oryxa Hub (About, Settings… ⌘,, Hide, Quit), File (New Chat ⌘N, Open
  Location… ⌘L, Close Window), Edit, View (Reload, Show or Hide Panel ⌃⌘S, zoom, Full Screen), Window and Help. macOS
  names the app menu after the app, so the design's "oryxa" reads "Oryxa Hub". A page item moves the web app's own router to a route it has (`pages` in
  `src/rules.ts`), the way a link inside it does, so nothing reloads. Show or Hide Panel sends the
  page an `oryxa-hub:toggle-sidebar` event, named for what stood there before, which the web app's
  frame listens for.
- **The Dock.** The comet as the app icon, and the open inbox count on the Dock icon. The web app
  sets the count with the web's own Badging API (`navigator.setAppBadge`), which Electron shows on
  the Dock, so no bridge of ours is needed. It sends only a whole number from 0 to 999 (`dockBadge`
  in `web/src/data/frame.ts`), and Chromium itself refuses anything that isn't a whole number.

- **The menu bar's item** (ORY-407, `src/tray.ts`). The comet, with the app's state on its first line:
  Ready, Working, Needs your answer (one of [its cards](#the-hubs-chat-on-this-mac) waits for a yes),
  Reconnecting or Signed out, as `link.ts` tells it (`onState`). Below it: Open Oryxa Hub, New chat, Open
  workspace, Settings and Quit. While another Mac has the line it says Reconnecting.
- **Quick ask.** ⌥⇧Space opens a new chat from any app, with the cursor in its box. An empty new chat
  that is already there keeps what was typed, and someone still signing in only gets the window. The
  person picks another shortcut, or Off, in Settings → This Mac, from a short list (`shortcuts` in
  `src/tray.ts`) with none of macOS's, Spotlight's or Raycast's own. When another app holds the one they
  picked, Settings says so.
- **Notifications from the app itself.** macOS shows "Your agent finished." when a reply made on this
  Mac is over, or "Your agent needs your answer." when it ended on a question, only while the window is
  closed: while it is open, that is the web app's to tell. For a yes on one of the app's own cards, which
  the web app knows nothing of, it shows the second whenever the window is not in front. Neither says what
  about. A click opens the window, and those left go once it is in front.
- **A Browser of its own** (ORY-411, `src/browser.ts`), in the panel beside the chat: an address box that
  also searches, Back, Forward, Reload, "Open in your browser" and Expand. Links in the chat open in it; with ⌘
  held they open in the person's own browser. One page for the person and one for their agent, on this Mac,
  with nothing in the cloud. The web app draws the bar and says where there is room; the app draws the page there, over the web
  app, so the page steps aside while a menu, a question or Settings lies over it. Sign-ins made in it are
  kept, apart for each person who signs in to the hub on this Mac. The agent's `browser_open`,
  `browser_look` and `browser_act` work in it for a chat sent from this app (`src/agent-page.ts`): on a page
  of its own, out of sight until the person looks, and never in the one they are using. [Its rules](#rules-srcrulests-tested-in-srcrulestestts)
  are below.

The page knows it is in the app by ` OryxaHubMac/<version>` at the end of its user agent. When it
sees that, the web app leaves room for the buttons, lets its header drag the window, and lets the
window's material show through (ORY-382, ORY-384).

## The agent on this Mac

The hub's own chat can be answered by an agent that has a shell and files here (ORY-390, ORY-342,
ORY-394; [below](#the-hubs-chat-on-this-mac)). It runs on the person's own installed, signed-in Claude
Code (through Anthropic's Claude Agent SDK), Codex (through its app server) or OpenCode (through the Agent
Client Protocol), picked in the message box for each message, and works in one folder,
[the workspace](#the-workspace). It is the person's own main
agent: its name, job and instructions, and their profile, come from the hub with each message. It had a
window of its own until the chat became one (ORY-407).

| File in `src/local/` | What it is |
| --- | --- |
| `driver.ts` | The adapter: all the app knows of an AI app. It checks it, opens its sign-in, holds a conversation |
| `claude.ts`, `codex.ts` | The drivers of these two |
| `acp.ts`, `acp-mcp.ts` | The driver of OpenCode, and the server that gives it the hub's tools. Antigravity is in it too, not offered yet |
| `common.ts` | What all need: finding the app, and what the agent is told |
| `agent.ts` | One conversation, moving between them, and the questions it waits on |
| `link.ts` | The hub's own chats, answered here: the line to the hub, and an agent for each chat |

What it may do:

- **In the workspace, anything, without asking.** It reads and changes files, and runs commands in
  the sandbox Claude Code gets from macOS: they can write only there, can't read the rest of the
  home folder, and have no network. [OpenCode](#opencode) has none, and asks.
- **Outside it, only with a yes.** A command that needs the network or the rest of the Mac waits on a
  dialog that shows it whole. A yes to a command covers it once; a yes to a site covers it for the
  conversation. Both ask on "do anything" too. A web server it starts is
  one of those: from inside the sandbox nothing else could reach it. Its file tools refuse other folders
  outright. With no sandbox to run in, a turn fails rather than run without one.
- **It searches the web, and reads what a search or the person named, without asking.** Any other
  address asks, since one it put together itself could carry the workspace's contents out.
- **It asks when the person should decide,** with choices they can also answer in their own words. It can
  show a plan and wait for a yes. Until that comes it runs no command, and where nobody could give one, as in
  a scheduled run, it makes no plan. Never a password or a key: what is typed in the chat is saved with it.
- **It can't widen this.** It loads none of the person's Claude Code setup (settings, hooks, skills,
  servers, memory), nor the workspace's own settings, which it could write itself.
- **The login stays Claude Code's.** The app starts `claude auth login` and asks `claude auth status`;
  it never reads, copies or sends the login. Claude Code must be 2.1.327 or newer, the first that
  takes these limits privately rather than on its command line.

A conversation is one Claude Code process, started by its first message. So a reply ends when the
answer does, even with a server left running; the agent can say unasked that something finished; and
Stop ends the reply but not that server. A change to the agent on the hub comes with the
next message, since Claude Code keeps the instructions a conversation began with. When the person's
model is too busy, Sonnet answers, then Haiku. A message that starts with "/" is just words: Claude
Code's own commands are off.

Known limit: the process stays in memory while the conversation is open.
The Agent SDK is Anthropic's, under its own terms, and ships inside the app; Claude Code, Codex and
OpenCode do not.

### The workspace

`~/Oryxa/Workspace` until the person picks another folder: Settings → This Mac → Change folder… opens
the Mac's own dialog. The app never asks for Full Disk Access. `validateWorkspacePath` in `src/rules.ts`
judges the folder by where it really is, links followed, and refuses:

- macOS's and its apps' folders (`/System`, `/Library`, `/Applications`, `/usr`, `/bin`, `/sbin`, `/etc`,
  `/var`, `/private`, `/tmp`, `/dev`, `/cores`), and anything in them;
- `/Volumes` itself, which holds every drive. A folder on another drive is fine;
- the person's whole home, and any folder that holds it;
- their logins, keys and other apps' data (`.ssh`, `.aws`, `.gnupg`, `.config`, `.claude`, `.codex`,
  `.local/share/opencode` and `Library` in their home), anything in them, and any folder that holds one.

The change holds from the next message. A reply under way ends in the old folder, and each chat goes on
in the new one with a new agent, told what was said. What an idle agent had left running ends.

The folder and the quick ask shortcut are in `settings.json`, in the app's data (`src/settings.ts`). Both
are checked again at each start. One that is missing, unreadable or no longer allowed is the default.

### Claude, Codex or OpenCode

Each keeps its own side of the conversation, so switching costs nothing. One answers at a time: sending
to another stops the first and says no to what it was asking. The one switched to is told, ahead of the
message, what was said while it was away.

What is said above holds for Codex too, with these differences:

- **Codex's folder is ours** (`codex/` in the app's data), so nothing of the person's own setup loads.
  It holds the settings `codex.ts` writes, Codex's own records, and links to the person's
  `~/.codex/auth.json` and its lock. We never read the login, and either Codex renews it for both.
- **Its limits are a permission profile,** which OpenAI calls beta. Its usual workspace mode reads the
  whole disk, so it isn't used. Programs on the person's PATH can be read and run, never the home
  folder itself. It must be 0.170.0 or newer, the oldest these limits were tried on.
- **No site can be allowed.** Codex blocks the network without asking. A command that needs it asks to
  leave the sandbox, and searches use OpenAI's index rather than live pages.
- **Its card says "It can reach your whole Mac"** for every command it asks about. It also asks about a
  few the sandbox would hold, such as `rm -rf`, and doesn't say which are which.
- **Its card has the folder and the address first,** then Codex's own reason, cut at 500 characters.
- **A tool connected to Codex gets no yes** through the chat: such a request is declined.
- **It doesn't speak up** when something it left running finishes.

Known limits: a Codex login kept in the Mac's keychain, or a Codex folder moved with `CODEX_HOME`,
looks signed out. Signing in here then keeps a login in `~/.codex`.

#### OpenCode

It has no sandbox of its own, so what is said above of the sandbox does not hold for it:

- **It asks for every command and every change of a file,** each on the app's sheet. Unasked it only reads
  and searches the workspace, and uses the hub's tools. On the cloud computer those tools are all it has.
- **Only our rules count.** It starts with a folder of ours (`opencode/` in the app's data) as its home and
  settings, with none of the person's `OPENCODE_*`, plugins, skills or notes, nor the workspace's. Before the
  first message the app asks it which rules it goes by, and gives it no work if they are not ours. The login
  stays OpenCode's, in `~/.local/share/opencode`.
- **Its own server is locked.** `opencode acp` also listens on this Mac. Each process gets a new random
  password, in its environment only, and a random port.
- It must be 1.18.30 or newer, the oldest these were tried on. It gets a minute to start. It has no
  [jobs or tasks](../docs/design.md) yet.
- **It ends with the app,** by force if need be, and so does what it started.

To leave it out, take it off `APPS` in `web/src/data/this-mac.ts`: no page then offers it.

### The hub's chat on this Mac

A message of the hub's own chat can be answered here, by the person's own app (ORY-394; the hub's side
is in [docs/design.md](../docs/design.md), section 4). Main holds a line open to the hub while someone
is signed in. Turns come down it, and the reply and its steps go back up. The person picks who answers
in the web app's message box; its `x-oryxa-seat` and `x-oryxa-work` headers are all the page says of
it.

- **One agent for each chat,** with the drivers, workspace and limits above. The five used last stay open,
  each for 30 minutes after its last word; after that the chat goes on with a new one, told what was said.
- **On this Mac or on the cloud computer** (ORY-412). A turn with `work: "cloud"` gets an agent without a
  shell or files here: Claude Code starts without those tools, and Codex without its shell and with no
  place to run one. It uses the hub's `bash` and file tools instead. When the person moves the switch,
  the chat goes on with a new agent, told what was said.
- **One step at a time in a chat.** A newer message stops the one under way.
- **Told twice, done once.** Each step keeps a log of what it said. When the line drops, or the hub
  restarts, the hub asks again and is told again from the log. The log is in memory, so a step does not
  outlive the app. A step whose log is gone answers that it failed, and never runs again.
- **Its cards are the app's own.** What would leave the workspace waits on a sheet that main draws, shows
  the whole command, and says no by default (`src/approval-sheet.ts`). Allow works once the sheet has been up
  for 0.4 seconds, so that a second click is no yes to the next one, and once the end of the command was there
  to see: by scrolling, or with the button that goes there. One over 200,000 characters is refused.
  The web app's page can neither show nor answer it. They show one at a time, on
  the hub's window; while that is closed, hidden or in the Dock they wait until it is back, and a
  notification asks the person to come. A reply that was stopped can't ask: that is a no at once.
- **It has the hub's tools too** (ORY-404), such as the person's connected apps. `Opening.tools` hands
  them to a driver: Claude Code and OpenCode get them from a server inside this app, `oryxa`, and Codex as its
  `dynamicTools`. A call goes up the line, the hub asks for a yes in the chat when one is needed and
  runs it, and the result comes back down. No cookie, key or app login reaches any of them.
- **A new site always asks once there,** even on "do anything", for what Claude Code reads and for its
  commands. What an app's tool reads, such as an email, could tell it to send the workspace out.
- **Codex keeps the tools its conversation began with,** so when they change it goes on with a new one,
  told what was said. What it had left running ends.
- **An action is never run twice by a lost answer.** The agent is then told that it may already have run,
  and to check before trying again.
- **Its questions, plans and forms are cards in the chat** (ORY-433), and it waits for the answer, which only
  this app may send. With an older hub a question ends the reply instead, and the answer is the next message.
- **The line closes** when the Mac sleeps and when the person signs out, which also ends every agent it
  started, as does signing in as someone else or into another organization. It opens again when the Mac
  wakes, when the window comes to the front, and by itself after a drop, waiting longer after each
  failure, up to a minute.
- **Sleep only pauses a reply.** What was under way goes on when the Mac wakes, and the hub adds the rest
  to the chat, unless the person went on without it: then the hub says stop, and it is dropped.

## Rules (`src/rules.ts`, tested in `src/rules.test.ts`)

- **Links.** The web app's own pages stay in the window, `target=_blank` and `window.open`
  included. Any other http or https page opens in the default browser (`shell.openExternal`), but for a
  link in the chat, which the web app hands to the Browser.
  Every other scheme (`file:`, `javascript:`, `data:`, `mailto:`, other apps' links) is refused.
  Look-alike hosts, the same host over plain http, and the same host on another port are other
  sites. Server redirects are judged in the same way. Only the window's main frame is guarded:
  frames inside the page are the web app's business, as they are in a browser.
- **The Browser's pages (`src/browsing.ts`, `src/gate.ts`).** They are strangers', so each runs in a view
  with a session of its own, sandboxed, with no preload and no `window.thisMac`.
  - Never the hub: signed in to it there, a page could give the person's yes for them.
  - Never this Mac or the network it is on, for the page or anything in it, calls included. Every
    connection goes through a small proxy in the app (`gate.ts`), which looks a name up once and connects to
    the address it checked, so a name can't answer one way to the check and another to the page. This
    Mac's own networks count too, since with IPv6 they have addresses the whole internet can name.
  - But for an address there that the person typed: it opens for them, with what that page asks for there. No
    other page can load it, lead to it or send a form to it. Only a name that nobody out there can own
    counts: `localhost`, an IP address, one word, or one that ends in `.localhost`, `.local`, `.internal` or
    `.home.arpa`. Any other leads where its owner says, so on this network it opens nowhere here.
  - Only http and https, and no address that carries a sign-in.
  - The bar names the page that shows, never one that was only asked for. A page never takes the keyboard:
    it is the page's once the person clicks in it, opens something from the bar, or presses Return on
    its room. ⌘L (File → Open Location…) brings it back to the bar.
  - No camera, microphone, location, notifications, screen or client certificates; a copy button works. A
    page's own `alert()` boxes don't show, what would open a window opens in the same place, and only a
    download the person clicked for asks where to be kept.
  - Whose sign-ins it uses is what the hub said of the line (`x-oryxa-person`), never what a page says.
    When someone else signs in, or nobody is, the page closes.
  - It goes straight out, so behind a company's own proxy it opens nothing, nor with a VPN that gives every
    name a made-up address; links then open in the person's own browser.
  - The agent's page has the same rules, and stricter ones: it opens nothing on this Mac or its network,
    typed or not. It clicks and types only while its page is on the site the hub names, the one the
    person's yes was for, and a frame of another site in it gets neither the click nor the words. A field for
    a password, a code or a card is the person's to fill in, and a page with one filled in is not read.
  - A click, words and Enter go to the thing itself, by the page's own scripts, never to a place on the screen
    that a page could put something else in. They don't count as a person's doing, so they never save a file
    or open the Mac's file box, then or later: those are the person's to do. A site that takes only a hand's
    own clicks gets none of the agent's.
  - A page's own `print()` does nothing there, not for the person either: "Open in your browser" is the way
    round. A frame's, that of a page it moves on to later, or `document.execCommand("print")` can still bring
    up the Mac's print box.
  - Several steps at once are for the page they were asked for: each is checked as one alone is, and the rest
    are left out when one is refused or another page comes.
  - Each of its steps ends within 40 seconds, a list of them included. A page that stopped answering by then
    is closed, so that it holds up nothing after it.
  - Both pages share the person's sign-ins, so the agent sees what they are signed in to in the Browser.
  - Any program on this Mac can use that small proxy, for no more than it could reach by itself. A call a
    stranger's page makes can knock on a typed address through it, but say nothing of its own there.
- **Links from outside (`oryxa://`).** The built app registers the scheme, and `deepLink` accepts
  three: `oryxa://open` (with no path, query, hash, userinfo or port — focuses the existing window
  without navigating, or creates it if closed), `oryxa://connected?session_uri=…` (an app sign-in
  that ended in the browser), and `oryxa://invite?token=…` or `?invitation_token=…`. Any site or app
  can send one, so anything beyond those exact shapes (with one value up to 2,000 characters and no
  control characters for `connected` / `invite`) is dropped silently, and the web app's path is built
  from the parsed value. Who is signed in still decides what the value can do. A link that starts the
  app waits for its first window. The value works once, so it is never logged: the built app turns off
  Node's printed warnings, which name an address that fails to load. A page in the window can't open
  an `oryxa:` link.
- **The pop-up.** Sign in, sign up and `/invite` show at the pop-up's size; every other page is the
  app's window.
- **Permissions.** Only notifications, copying to the clipboard (`clipboard-sanitized-write`) and
  full screen are granted, and only to the web app's origin. Camera, microphone, location,
  clipboard reading, screen capture, devices and everything else are refused.
- **This Mac's key (`macHeader`).** Main makes a random one at each start, and it proves to the hub that a
  message comes from this app ([docs/auth.md](../docs/auth.md), section 3.10). It goes only on a `POST` to
  `/eve/v1/session…` on the web app's origin, from the main window's own top page. On everything else a
  page or a worker sends, frames included, the header is removed. No page can read it, and
  `window.thisMac` has nothing of it.
- **The menu.** Every page item opens a route the web app has, on its origin; tested against
  `web/src/router.tsx`.
- **The web app's page.** No Node integration, context isolation on, sandboxed renderer. It reaches the
  Mac through the web's Badging API, for the Dock count, and through `window.thisMac`
  (`src/mac-preload.ts`), for Settings → This Mac: the state of the person's Claude, Codex and OpenCode
  (never whose they are), their sign-ins, the workspace folder, the quick ask shortcut, and opening at
  login; and for the Browser, each page's address, where to go, whose page shows, and where it has room. It is a page from the
  network, so that bridge never carries a command, a file, a message to the agent or a word of the Browser's
  page, and `src/this-mac.ts` answers only the web app's own top page. The page can open the dialog
  that picks a workspace, but never name a folder itself; it is told the folder with `~` for the
  person's home. A shortcut must be one from the list. Main sends the page four fixed scripts: a page to
  open (the menu's, or a link's), quick ask, Show or Hide Panel, and a request to renew its sign-in, so
  the line to the hub can open as the person.
  In the built app, Electron's fuses turn off running as Node,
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
pnpm --filter @oryxa-hub/desktop test:electron   # the Browser against hostile pages, in a real Electron
```

Electron 45 has no install script, and fetches its binary when it first runs: at the first `start` or
`test:electron`, never at `check`. CI runs both. `PART=person`, `agent`, `steps` or `guards` runs one
part of the Electron checks, so that all four can run at once.

## Build

```sh
pnpm --filter @oryxa-hub/desktop dist:mac                                     # onto https://hub.oryxa.in
HUB_WEB_ORIGIN=http://localhost:5173 pnpm --filter @oryxa-hub/desktop dist:mac  # onto the local web app
```

This builds `desktop/release/Oryxa-Hub-<version>-arm64.dmg` and `.zip`, for Apple silicon only. The
origin is written into the built app's `package.json` as `hubWebOrigin`.

A local build is ad-hoc signed, so macOS refuses to open it the first time. Open it from System
Settings → Privacy & Security → Open Anyway.

`build/bundle.mjs` bundles main and the page's bridge into `dist/`. So the app has
no runtime dependencies, and `files` excludes every `node_modules`. electron-builder
26 otherwise climbs from an app with none to the workspace root and packs the hub's own
dependencies into the app (fixed only in 27, still an alpha).

The icon is `build/icon.icns`, made from the design's comet (`web/public/comet.svg`) on a graphite tile
in the Mac's icon shape by `pnpm --filter @oryxa-hub/desktop icon` (`build/icon.mjs`, with Electron,
`sips` and `iconutil`). The same script draws the menu bar's `build/trayTemplate.png` and its `@2x`: the
comet's outline alone, which macOS colours itself. Run it again if the comet changes.

## Releases, signing and updates

A `desktop-v<version>` tag releases the app from `.github/workflows/desktop-release.yml`. With the
owner's Developer ID it signs under the hardened runtime (`build/entitlements.mac.plist`, V8's JIT
only), notarises, and gives the app a feed. A signed app then updates itself from the latest GitHub
release with Electron's own updater (`selfUpdate` in `src/main.ts`). `package.json`'s defaults stay
ad-hoc, for builds without a Developer ID. The owner's runbook, from the Apple account to
installing, is [docs/mac-release.md](../docs/mac-release.md).

## Not now

- A menu item to check for updates or restart into one now.
- Attached files, in a chat answered on this Mac: it is told their names, and that it did not get them.
- The person's own local MCP servers: waiting for the owner's go-ahead (ORY-407).
- More than one page each in the Browser, bookmarks, history, and a password manager.
- ⌘K search: the design draws it, but there is no screen for it yet.
- One set of notifications. The app's own don't know the person's switches or quiet hours, which the web
  app keeps. While a window is open the web app tells, of any chat, and only those who turned that on.
- A notification, with the window closed, for a yes that the hub asks for in the chat (its own tools and
  the person's apps): this Mac isn't told that the hub is asking.
- A page of its own for when the hub can't be reached: the window stays blank, and View → Reload
  tries again.
