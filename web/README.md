# web

The hub's web app: a plain, working shell for the owner to redesign. React 19 on Vite, with
TanStack Router, WorkOS AuthKit for sign-in, and `useEveAgent` from `eve/react` for chat.

## Run it

From the repository root, once: `pnpm install`. Then:

```sh
pnpm --filter @oryxa-hub/web dev
```

That one command starts the agent beside the app (`eveVite` from `eve/vite`) and proxies
`/eve/v1/*` to it, so the browser talks to one address. The agent reads its own settings from the
environment as usual (see `.env.example` at the root).

Checks: `pnpm --filter @oryxa-hub/web check` (lint, types, tests) and `... build`.

## Settings it reads

| Name | What |
| --- | --- |
| `VITE_WORKOS_CLIENT_ID` | WorkOS client id. Configuration, not a secret, but never committed. Unset in development (`vite`): a marked stand-in person is signed in, so every page can be built and tested. Unset in a production build: the app shows only "Sign-in is not configured." |

Put it in `web/.env.local`. In WorkOS, register `<origin>/sign-in` as a redirect URI and the
origin as an allowed origin.

Real sign-in end to end is not verified yet. It needs the hub to verify the WorkOS token
(ORY-370, in progress) and the owner to set up the WorkOS application.

## What the hub answers, and what the app does

Every `/eve/v1` call carries `Authorization: Bearer <WorkOS access token>`, fetched fresh for each
request. eve's `ClientError` gives the HTTP status and the top-level `code` of the JSON body.

| Answer | What the app does |
| --- | --- |
| `401 invalid_token` | Refreshes the token once and retries; refused again, signs in again and comes back |
| `403 organization_required` | "Your account is not part of an organization yet. Ask your admin to add you." |
| `403 person_removed` | "Not available." and only Sign out; no retry |
| `503 auth_unavailable` | Treated as the hub being unreachable: one line and "Try again"; never signs out |

Only Chat calls the hub today, so these are handled there. Pages move to the same handling when
their data modules call the hub.

## Conversations in the browser

Until the hub can list conversations, this browser keeps each conversation's text and its eve
session cursor in `localStorage`, keyed by the signed-in person. Signing out removes that person's
conversations, so the next person on the same browser sees none of them.

## Dependencies beyond React and the router

- `@workos-inc/authkit-react`: sign-in.
- `react-markdown` and `remark-gfm`: the agent replies in Markdown (lists, links, tables, code).
  They never render raw HTML, and links are limited to http and https.

## Where to restyle

`src/tokens.css` holds every colour, size and space, and the few rules that use them. Markup is
plain and semantic; the shared pieces (approval card, agent-state marker, run-mode and permission
controls, empty line, "cannot reach the hub", confirm dialog) live once in `src/ui.tsx`.

## Layout

```
src/auth.tsx      who is signed in: WorkOS, or the stand-in person
src/router.tsx    the routes; "/" opens a new conversation
src/frame.tsx     navigation, inbox count, agent state, account
src/pages/        one file per page; each exports a page and a view that takes its state
src/data/         one module per page: today the stand-ins, later the hub's API
```

## Real and stand-in

| What | Real or stand-in |
| --- | --- |
| Sign in and sign out | Real with WorkOS; stand-in person without a client id |
| Who is signed in (email) | Real |
| Bearer token on every agent request | Real with WorkOS; the agent under `eve dev` accepts the local stand-in caller until the hub verifies tokens |
| Hub reachable ("Cannot reach the hub") | Real: `/eve/v1/health` |
| Chat: send, streamed replies, steps, stop, approvals and questions, new conversation, reconnect after reload | Real |
| List of older conversations | Stand-in: kept in this browser, per person, cleared on sign-out |
| Your chosen name, organization name, inbox count, agent state | Stand-in |
| Today, Inbox, Agents, Agent | Stand-in |
| Settings: account and Sign out | Real |
| Settings: profile, quiet hours, export, delete | Stand-in |

Stand-in data is marked on screen. It lives in memory and resets on reload.
