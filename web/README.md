# web

The hub's web app, in the owner's design (see "The design"). React 19 on Vite, with TanStack Router,
our own sign-in and sign-up screens, and `useEveAgent` from `eve/react` for chat.

## Run it

From the repository root, once: `pnpm install`. Then:

```sh
pnpm --filter @oryxa-hub/web dev
```

That one command starts the agent beside the app (`eveVite` from `eve/vite`) and proxies
`/eve/v1/*` to it, so the browser talks to one address. The agent reads its own settings from the
environment as usual (see `.env.example` at the root).

Checks: `pnpm --filter @oryxa-hub/web check` (lint, types, tests) and `... build`.

[visual/](visual/README.md) draws any screen against a stand-in hub and measures it against its drawing.

Deployed, Cloudflare serves the built files (`web/dist`) at the hub's own address,
`https://hub.<domain>`, and sends `/eve/v1/*` on to the hub ([docs/deploy.md](../docs/deploy.md)).

## Sign-in

Our own screens, `/sign-in` and `/sign-up`: an email, then a one-time code, then naming a team or
choosing an organization when the hub asks. No password. The hub talks to WorkOS and keeps the
session in a cookie the browser's scripts cannot read, so the web app holds no token and reads no
setting. Requests are same-origin and carry the cookie on their own.

The hub's routes live behind one module, `src/data/auth.ts`:

| Route | Used for |
| --- | --- |
| `POST /eve/v1/auth/code/start` | Send code, Send a new code (optional `invitationToken`) |
| `POST /eve/v1/auth/code/verify` | Sign in / Continue (optional `invitationToken`); answers `done`, `name_team` or `choose_organization` |
| `POST /eve/v1/auth/invite/lookup` | Look up an invitation by token in the JSON body on `/invite` |
| `POST /eve/v1/auth/invite/accept` | Accept a pending invitation for a signed-in person whose email matches |
| `POST /eve/v1/auth/team` | Name your team |
| `POST /eve/v1/auth/organization` | Choose an organization |
| `GET /eve/v1/auth/me` | Who is signed in: drives the frame, and keys what this browser keeps |
| `POST /eve/v1/auth/refresh` | Renewing the session after the agent answers `401 invalid_token` |
| `POST /eve/v1/auth/sign-out` | Sign out |

Under `eve dev` with no WorkOS, the hub answers `me` with its stand-in person (`standIn: true`,
no email), and the frame marks it; every other sign-in route then answers `404 not_configured`.
When `me` answers `401 invalid_token`, the app calls `refresh` once and asks again; only
`sign_in_required`, or a refused refresh, means signed out. `403 person_removed` shows "Not
available." with only Sign out. The web app never invents a person: in every build it shows only what `me`
answers. The email and code are kept only in the page's memory, never in browser storage.

The hub sets two cookies; the app never touches them: `__Host-hub_session` (30 days) and
`__Host-hub_pending` (10 minutes, between the code and the team or organization step). Both are
HttpOnly, Secure, `SameSite=Strict`, host-only and encrypted. Every error body is
`{ ok: false, code, error }`, and the app branches on `code` only.

## What the hub answers, and what the app does

Every `/eve/v1` call carries the hub's session cookie. eve's `ClientError` gives the HTTP status
and the top-level `code` of the JSON body.

| Answer | What the app does |
| --- | --- |
| `401 invalid_token` | Calls `refresh` once and retries; refused again, goes to Sign in and comes back |
| `403 organization_required` | "Your account is not part of an organization yet. Ask your admin to add you." |
| `403 person_removed` | "You are no longer in this team." and only Sign out; no retry |
| `503 auth_unavailable` | Treated as the hub being unreachable: one line and "Try again"; never signs out |
| `401 unauthorized` | eve's own answer when there is no session cookie: goes to Sign in |
| `409 mac_not_connected` | "Your Mac app isn't connected right now." with "Carry on in our cloud", which picks our cloud and sends the message again. Never by itself |
| `409 not_asked` | Nothing: the answer came after its question had closed, which says so and goes as the page hears of that |
| `409 agent_paused` | "Your agent is off.", or its name, with "Turn on"; the message stays in the box |
| `403 cross_site_request` | Treated as the hub being unreachable (a same-origin browser always sends `Origin`) |

Chat calls eve's own routes and handles these in `src/pages/chat.tsx`. Every other page calls the
hub's data routes through `src/data/hub.ts`, which renews a session once, for everyone who waits.

## What this browser keeps

The hub keeps the conversations, the profile and the agent. The browser keeps only:

| What | Where | Gone when |
| --- | --- | --- |
| A message sent while the agent is off, until it is turned on, or while another one is still being stopped | `sessionStorage`, this tab, for that person | It is sent, the tab closes, or the person signs out in this tab |
| Which of those left this browser, by id, so none goes twice | `localStorage` | The person signs out |
| Which notifications the person turned on here | `localStorage`, for that person | They sign out |
| Who answers in the Mac app, Claude, Codex or our cloud, where their commands and files go, and until when our cloud stands in for a used-up plan (`oryxa.seat`) | `localStorage`, for that person | They sign out |
| The panel's width, whether it is open, and whether the sidebar is | `localStorage`, for that person | Never: it says nothing about them |
| Where to return after connecting an app (`oryxa.connectReturn:<person>`) | `sessionStorage`, this tab, for that person | OAuth returns on `/connected`, the tab closes, or the person signs out in this tab |

## The design

The owner's design canvas, [Oryxa Hub: web and Mac](https://claude.ai/artifact/3YuEm6S9brzxcUqK9tvrwT),
is the design truth: sizes, colours, words and icon paths are copied from its source, not judged by
eye. This app follows version `1797951402-7b7b`, and the sidebar version `1798315903-2a19`. What the canvas draws with no data behind it is left
out, never filled with samples. The Mac app's sign-in screens are not built yet and keep the look
they have, whose values and rules stay in `src/styles/sign-in.css`.

The next look is drawn and not built: [the redesign](../docs/redesign/README.md).

## Dependencies beyond React and the router

- `@base-ui/react`: how controls behave (windows, menus, tabs, switches, the boxes for a sign-in
  code): keyboard, focus and screen readers. It ships no styles, so every look stays in
  `src/styles/`. The owner's choice, 22 Dec; no second component library beside it.
- `react-resizable-panels`: the panel's edge, dragged or moved by keys. A splitter that also works for
  touch, the keyboard and screen readers is much more than a pointer handler.
- `motion`: dragging the browser's small window, held inside the app's own.
- `@novnc/novnc`: lazy-loaded RFB/WebSocket client for the agent's live browser (`src/live-view.tsx`).
- `@fontsource-variable/inter`: Inter, the canvas's typeface, served with the app, so no third party
  sees a visit.
- `react-markdown` and `remark-gfm`: the agent replies in Markdown (lists, links, tables, code).
  They never render raw HTML, and links are limited to http and https.

## Where to restyle

`src/styles/` holds every look, one file per part. `src/main.tsx` imports them in this order, and a
later one may lean on an earlier one:

| File | What |
| --- | --- |
| `tokens.css` | The one home for design values: grounds, ink, hairlines, type, radii; and plain elements |
| `ui.css` | The shared pieces: buttons, fields, the switch, notices, the card that asks, menus, the question |
| `frame.css` | The header, the sidebar, the page, the panel beside it, the cloud computer and its small window |
| `chat.css` | The thread, the tool row, the message box and the question on top of it, with its choices |
| `shared.css` | Chats that people share: a beta, until the owner designs it |
| `settings.css` | The settings window and the day dial |
| `sign-in.css` | Sign in and Sign up |
| `pages.css` | The day under a new chat, and Inbox |

Dark only, in neutral greys and black. Red is for what can't be undone or went wrong; only agents
and teammates' faces have another colour, and what needs the person says so in words. A hairline marks what floats, never a shadow.
Motion runs only when the person has not asked for less.

The shared pieces are in `src/ui.tsx` (buttons, icons, notices, the card that asks), `src/menu.tsx`
and `src/question.tsx`. A link that does a button's work takes the button's classes, `btn do small`.

`public/comet.svg`, the comet mark, is the design's own, copied byte for byte from its first canvas,
"Oryxa Hub home" (asset `881e4b9750859dbdaf3debfe2ccba94a`).

How the agents look is newer than the canvas, and lives in `mascot/`: six characters, each in six
states, big and small (`3-waiting.webp`, `3-waiting-small.webp`), the first one large (`hero.webp`) and
the little ball beside it (`drop.webp`). `mascot/render.py` draws them all and says how to run it: by
hand, when a state or a character is new, never in the build. `src/agents.tsx` gives each agent its
character, and `Mascot` in `src/ui.tsx` shows the picture for what it is doing.

## Inside the Mac app

Oryxa Hub runs inside its macOS Electron app (`desktop/`). The app's window adds
` OryxaHubMac/<version>` to the user agent, hides its title bar, and exposes `window.thisMac`.
`src/main.tsx` marks `<html class="mac-app">`, and `isMacApp()` in `src/data/this-mac.ts` detects
the Mac app from either `.mac-app` or `window.thisMac`. `src/styles/frame.css` leaves 86px at the
header's left for the window buttons and lets the header drag the window, every control in it
excepted. Sign in and Sign up, which have no header, get a thin strip along the top to drag by.

**Outside the Mac app (regular browsers):** standalone browser access is gated. `src/auth.tsx` skips
`/eve/v1/auth/me` outside the Mac app, and `src/router.tsx` renders `src/pages/mac-only.tsx`
("Oryxa Hub runs on macOS.", with "Download for Mac" and `oryxa://open`) for every route except
`/connected` and `/invite`. `oryxa://open` focuses the Mac app window without navigating away from
the person's open chat.

- `/connected` strips `session_uri` from the URL bar right away, attempts
  `oryxa://connected?session_uri=…` once, and offers "Open in Oryxa Hub" and "Download for Mac"
  (no browser finish path). When `session_uri` is missing, it shows an expired notice with
  "Open Oryxa Hub" (`oryxa://open`) and "Download for Mac". Inside the Mac app, `/connected`
  completes the connection automatically and returns to the saved path or `/settings?tab=apps`.
- `/invite` strips `token` / `invitation_token` from the URL bar right away, calls public
  `POST /eve/v1/auth/invite/lookup` to display the organization name (or invalid / accepted state),
  and renders only "Open in Oryxa Hub" (`oryxa://invite?token=…`) and "Download for Mac" — no
  browser sign-in or join flow. Inside the Mac app, `/invite` runs the full sign-in and acceptance
  flow.

Signed in, the page's background is see-through there, so the window's own translucent material
shows through the panel and the header; the page (`.app-main`) stays solid. The frame sets the Dock
badge to the open inbox count with `navigator.setAppBadge` (`dockBadge` in `src/data/frame.ts`
checks it), and shows or hides the panel on the app's View → Show or Hide Panel, which sends an
`oryxa-hub:toggle-sidebar` event. A page the app's menu or an `oryxa://` link opens arrives as
`oryxa-hub:navigate`, query included, which a click on a notification sends too. See
`desktop/README.md`.

The message box has a pick of who answers (`SeatPicker` in `src/composer.tsx`): Claude, Codex or our
cloud, which it is until they pick. The Mac looks at both as the app opens and whenever the person comes
back to the window, so the menu waits for nothing, and says beside its name why one can't answer. What
the Mac said is kept once for the page (`src/data/this-mac.ts`); `src/own-app.tsx` has the words and the
buttons for it, which Settings → This Mac and the chat share. A message for one of their own carries `x-oryxa-seat: claude` or `codex`, and one for our cloud carries nothing. The
app's own process adds the proof that it comes from that Mac, so the page never holds it. A browser, and
an app without the bridge (see "Layout"), shows no pick and never sends the header.

The same menu then says where that agent's commands and files go: the cloud computer, which it is until
they switch it, or this Mac, sent as `x-oryxa-work: mac`. An app without a Browser has no such choice.

A line above the box says when the one they picked can't go on, with the button that helps:

- **Signed out, not installed or too old:** Sign in, Get it or Check again. What they write waits in the
  box until then, and a question it asked takes no answer.
- **Its plan is used up:** "Use our cloud", the only thing that has our cloud stand in, since that costs
  us. It then does until the plan is back, or until Stop or another pick. An app that was started again
  has forgotten until when, so the page reads it from the reply that ran into the limit.
- **Their last reply broke off on either:** the line says it for the reply, and goes on with it.

A message goes to the one picked as Send was pressed, also when it waits for the agent to be turned on.
One to another than is writing first stops that one, and goes once this page sees that it has stopped;
after 20 seconds without that it is back in the box, with "Cannot reach your agent." The row over the
stopped reply says "You switched to Codex" only where this page did that: after a reload it says "You
stopped it". A plan that is back while our cloud still writes lets it finish. In a chat that more than one
has written in, each reply is marked with who did, read from the model names eve saves (`writersIn` in
`src/pages/chat.tsx`).

## Layout

```
src/auth.tsx           who is signed in, as the hub's `me` answers
src/router.tsx         the routes; "/" opens a new conversation, and Settings opens over the last one
src/frame.tsx          the header, the page between the sidebar and the panel
src/side.tsx           the sidebar: the agents, the teammates, and the person's own menu
src/agents.tsx         the person's agents, loaded once and shared, and which the open chat is with
src/panel.tsx          what the panel shows and how wide it is, and whether the sidebar is there
src/agent-panel.tsx    the panel itself: the open chat's agent, then one of its six views
src/tools.tsx          its Tools: what the agent can use here, only shown
src/sessions.tsx       its conversations by day; draft.ts saves its text fields as the person stops
src/browser-pane.tsx   the agent's live page, one picture moved between the panel, the whole page and
                       small-window.tsx; live-view.tsx is the lazy noVNC RFB client
src/own-app.tsx        the person's own Claude and Codex: logos, how each stands, the button that helps
src/tool-row.tsx       what the agent did, in one line that opens into its steps
src/composer.tsx       the message box, and who answers in the Mac app; choice.tsx is a question with its
                       choices
src/shared.tsx         the chats that people share: the list, and the line that says when one changed;
                       shared-bar.tsx lets a teammate into one, pages/shared.tsx is one
src/shared-agent.tsx   one's own agent in such a chat: who asked it, how it stands, its answer to send
src/day.tsx            the day dial in Settings
src/notify.ts          the browser's notifications: a yes is needed, a task is done
src/pages/             one file per page; each exports a page and a view that takes its state (`mac-only.tsx` is the regular-browser gate)
src/data/              one module for each thing the hub keeps, and auth.ts
src/test-kit.tsx       what the tests share: draw a piece, find it by name, press it
mascot/                how the agents look, and what draws it (see "Where to restyle")
public/                the comet mark
```

Settings has a This Mac tab there, when the app gives the page its bridge, `window.thisMac`
(`src/data/this-mac.ts`; the app's side is `desktop/src/mac-preload.ts`). A browser, and an app
without the bridge, has no such tab.

## Real and stand-in

| What | Real or stand-in |
| --- | --- |
| Sign in, sign up, sign out | Real: the hub's routes (WorkOS behind them, or the hub's stand-in under `eve dev`) |
| Who is signed in: email, organization name | Real (`me`) |
| Hub reachable ("Cannot reach the hub") | Real: `/eve/v1/health` |
| Chat: send, streamed replies, steps, stop, approvals and questions, new conversation, reconnect after reload | Real |
| Who answers (Claude, Codex or our cloud), in the Mac app | Real |
| List of older conversations | Real |
| The agents: making and removing one; each one's name, job, instructions, permission, on or off | Real: the hub keeps them, and each turn reads the one its conversation is with. While it is off this app holds a message back, and the hub refuses one |
| The agent's live browser, Take over, Give back | Real |
| Inbox count, also the Dock badge | Real: read once a minute, when the window comes back, and after an answer |
| The day under a new chat's box, which `/today` opens too, and Inbox (`/inbox`), from the menu under the person's name | Real. The brief needs the hub's scheduler; without it the day says briefs are not switched on |
| Settings: profile (including Role / Title), working and quiet hours, account, Sign out, This Mac | Real |
| The panel's Tools, and whose plan answers | Real: `/eve/v1/hub/tools`, the connected apps, and the Mac app's bridge |
| Settings: Apps tab, `/connected` OAuth return, and in-chat app connect cards | Real: the hub's `/eve/v1/hub/connections*` routes (hidden when the hub answers `404 not_configured`) |
| Chats that people share (`/shared/<id>`) | Real, and only for an organization that has them: `shared` in the frame's answer. Without it the app shows nothing of them and asks for nothing. What is new comes on one line per window, `/eve/v1/hub/live`; which ones have something new is this page's memory alone. A teammate's ask starts nothing: the person's own press opens their agent's private chat and sends one fixed line there, and the answer goes to the others when the person sends it |
| Invitations (`/invite`) | Real: `/eve/v1/auth/invite/lookup`, `/invite/accept`, and `code/start` + `code/verify` with `invitationToken` (token stripped from URL bar on load) |
| Settings: Team, Organization, and Usage & Audit tabs | Real: `/eve/v1/hub/team/*` and `/eve/v1/hub/org/*` (`Team` for all roles; management, `Organization`, and `Usage & Audit` gated by `owner`/`admin` role) |
| Notifications | Real, from this browser while the app is open; silent in the quiet hours |
| Settings: export, delete | Export holds only these settings; delete is refused until the hub can do it (ORY-377) |
