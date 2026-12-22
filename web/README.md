# web

The hub's web app, in the owner's design (the claude.ai design artifact "Oryxa Hub home"). React 19
on Vite, with TanStack Router, our own sign-in and sign-up screens, and `useEveAgent` from
`eve/react` for chat.

## Run it

From the repository root, once: `pnpm install`. Then:

```sh
pnpm --filter @oryxa-hub/web dev
```

That one command starts the agent beside the app (`eveVite` from `eve/vite`) and proxies
`/eve/v1/*` to it, so the browser talks to one address. The agent reads its own settings from the
environment as usual (see `.env.example` at the root).

Checks: `pnpm --filter @oryxa-hub/web check` (lint, types, tests) and `... build`.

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
| `POST /eve/v1/auth/code/start` | Send code, Send a new code |
| `POST /eve/v1/auth/code/verify` | Sign in / Continue; answers `done`, `name_team` or `choose_organization` |
| `POST /eve/v1/auth/team` | Name your team |
| `POST /eve/v1/auth/organization` | Choose an organization |
| `GET /eve/v1/auth/me` | Who is signed in: drives the frame and keys the conversations kept here |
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
| `403 person_removed` | "Not available." and only Sign out; no retry |
| `503 auth_unavailable` | Treated as the hub being unreachable: one line and "Try again"; never signs out |
| `401 unauthorized` | eve's own answer when there is no session cookie: goes to Sign in |
| `403 cross_site_request` | Treated as the hub being unreachable (a same-origin browser always sends `Origin`) |

Only Chat calls the hub today, so these are handled there. Pages move to the same handling when
their data modules call the hub.

## Conversations in the browser

Until the hub can list conversations, this browser keeps each conversation's text and its eve
session cursor in `localStorage`, keyed by the signed-in person. Signing out removes that person's
conversations (before telling the hub), so the next person on the same browser sees none of them.

## Dependencies beyond React and the router

- `@base-ui/react`: how controls behave (windows, tabs, switches): keyboard, focus and screen
  readers. It ships no styles, so every look stays in `src/styles/`. The owner's choice, 22 Dec;
  no second component library beside it.
- `react-markdown` and `remark-gfm`: the agent replies in Markdown (lists, links, tables, code).
  They never render raw HTML, and links are limited to http and https.

## Where to restyle

`src/styles/` is the one home for design values: the Oryxa Hub design system's tokens (dark only,
in neutral greys and black, never blue, by the owner's call on 19 Dec; gold only for what needs you),
then the rules that use them. Motion runs only when the person has not
asked for less. The shared pieces (approval card, agent-state marker, run-mode and permission
controls, switch, empty line, "cannot reach the hub", confirm dialog) live once in `src/ui.tsx`.

Type is Inter when it is installed and the system face otherwise (San Francisco on a Mac). No web
font is loaded, so no third party sees a visit.

The pictures in `public/` are the design's own, copied byte for byte from the artifact's assets:

| File | What | Artifact asset |
| --- | --- | --- |
| `agent-main.svg` | The main agent (the planet) | `ef9ae6f58622fe1d6c6345bd68811d86` |
| `agent-specialist.svg` | A specialist (the moon) | `86b61e9ce563d041c405b49c06a4260a` |
| `comet.svg` | The comet mark | `881e4b9750859dbdaf3debfe2ccba94a` |

## Inside the Mac app

The Mac app's window adds ` OryxaHubMac/<version>` to the user agent and hides its title bar.
`src/main.tsx` then marks `<html class="mac-app">`, and `src/styles/frame.css` leaves 78px at the header's left
for the window buttons and lets the header drag the window, every control in it excepted. Sign in and
Sign up, which have no header, get a thin strip along the top to drag by.

Signed in, the page's background is see-through there, so the window's own translucent material
shows through the sidebar and the header; the page (`.app-main`) stays solid. The frame sets the Dock
badge to the open inbox count with `navigator.setAppBadge` (`dockBadge` in `src/data/frame.ts`
checks it), and opens or closes the sidebar on the app's View → Toggle Sidebar, which sends an
`oryxa-hub:toggle-sidebar` event. See `desktop/README.md`.

## Layout

```
src/auth.tsx      who is signed in, as the hub's `me` answers
src/router.tsx    the routes; "/" opens a new conversation
src/frame.tsx     header and sidebar: navigation, the main agent, its chats, account
src/pages/        one file per page; each exports a page and a view that takes its state
src/data/         one module per page (stand-ins until the hub serves them), and auth.ts
public/           the design's pictures (see "Where to restyle")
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
| List of older conversations | Stand-in: kept in this browser, per person, cleared on sign-out |
| Your chosen name, inbox count, agent state | Stand-in |
| Agents, Agent | Stand-in |
| Today, Inbox | Hidden: their addresses open a new chat. The pages and their stand-in data stay in `src/pages/` and `src/data/` |
| Settings: profile, account, Sign out, This Mac | Real |
| Settings: quiet hours | Stand-in |
| Settings: export, delete | Export holds only these settings; delete is refused until the hub can do it (ORY-377) |

Stand-in data is marked on screen. It lives in memory and resets on reload.
