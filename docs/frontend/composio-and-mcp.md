# Composio Integrations & MCP Handling

| Field | Value |
| --- | --- |
| **Pages / Surfaces** | `Settings → Apps`, `/connected`, `Chat → Connect Card`, `Chat → App Approval Card`, `Chat → Tool Row` |
| **Routes / Entry Points** | `/settings` (tab `apps`), `/connected`, `/chat/$id` |
| **Who sees it** | Signed-in person inside the Mac app main window (hidden when `COMPOSIO_API_KEY` is unset / `404 not_configured`); regular browsers hitting `/connected` hand off via `oryxa://connected` |
| **Linear Issues** | `ORY-403` (Milestone 3 · Agentic tools) |
| **Status** | **Approved by owner (2026-12-23) — In Progress** |

---

## 1. Architecture Summary (Backend & MCP)

### How Composio fits `eve` 1.18.0
- **Pick:** `defineDynamic` + `defineMcpClientConnection` (`agent/connections/apps.ts`) pointing at
  Composio's Tool Router MCP session endpoint (`/api/v3.1/tool_router/session`) via plain `fetch` —
  **zero new npm dependencies** (no 9 MB `@composio/core` / `@composio/eve` bundle).
- **Why not `@composio/eve`?** Its meta-tool routes calls through `COMPOSIO_MULTI_EXECUTE_TOOL`,
  meaning one user approval would cover an entire batch of actions and audit logs would lose the real
  tool name. With one dynamic `eve` MCP connection per connected app, approvals, hooks, and events see
  the exact tool name (`gmail__GMAIL_SEND_EMAIL`).
- **One Composio session per connected app per person:**
  - `user_id` is always `${orgId}:${personId}` from verified `personOf(auth)` / session cookie — never
    an email, prompt text, or model argument.
  - Session created with `toolkits.enable: [app]`, `preload.tools: "all"`, and `manage_connections`,
    `workbench`, `proxy_execute`, `search`, and `execute.enable_multi_execute` all turned **off**.
  - After OAuth completes, `PATCH` the session with `connected_accounts: { [app]: [accountId] }`.
  - Store `session_id` and `mcp_url` in our database so `url` and `instanceKey` remain stable across
    durable approval waits (if either changes mid-approval, `eve` fails the approved call).
  - Verify `mcp_url`'s origin strictly matches Composio's API origin before sending `x-api-key`.
  - Wrap connection lookup in `try/catch` inside `defineDynamic` so a transient Composio/DB error logs
    (`connections not loaded`) and returns `null` rather than crashing the turn.
- **API key boundary:** `COMPOSIO_API_KEY` stays strictly inside the hub ECS process (AWS Secrets
  Manager: `composio-api-key`). Never sent to the browser, the model, or the Mac app.

### OAuth Connect Flow (Link-Hijacking & `SameSite=Strict` Safe)
1. Web app calls `PUT /eve/v1/hub/connections/:app` (session cookie + `Origin` checked).
2. Hub creates the Composio Tool Router session and connect link, stores a pending `connection` row
   (`connected_at = null`), and returns `{ url }`.
3. Web app navigates to `url` (`location.assign(url)`). Inside the Mac app, `desktop/src/rules.ts`'s
   existing `will-navigate` rule opens external URLs in the system browser automatically.
4. Composio redirects to the project's **verifier URL**: `https://hub.<domain>/connected?session_uri=…`.
   *(Must be a web page, not an API redirect, because `__Host-hub_session` is `SameSite=Strict` and is
   not sent on cross-site redirects — and Cloudflare Tunnel blocks eve's own callback paths.)*
5. In the system browser (outside the Mac app), `/connected` strips `session_uri` from the URL bar
   and hands it off to `oryxa://connected?session_uri=…` (with **Open in Oryxa Hub** and **Download
   for Mac**, never completing OAuth or signing in inside a regular browser). Inside the Mac app,
   `/connected` strips `session_uri`, calls `POST /eve/v1/hub/connections/complete` `{ sessionUri }`
   from our own origin, and navigates back to the originating chat or `Settings → Apps`.
6. Hub calls Composio's `complete_auth` with the verified person's `${orgId}:${personId}`, matches the
   returned `account_id` against that person's pending row, binds it to the session, sets
   `connected_at = now()`, and publishes `connection.connected`.
   *(Requires Composio's project verifier URL setting to be enabled; without it, an attacker could
   trick a victim into completing the attacker's connect link.)*

### In-Chat Connecting (`agent/tools/connect_app.ts`)
- When the user asks the agent to use an unconnected app, the agent calls `connect_app({ app })` (closed
  enum of supported apps).
- Returns only `{ status: "connected" | "not_connected" | "needs_reconnect" | "unavailable" }` — never
  an OAuth URL (so links never enter model output or logs).
- Chat renders an inline Connect card from that tool call; clicking **Connect** runs the same
  `PUT /hub/connections/:app` flow.

### Tool Allowlist & 3-Tier Approval Policy (`agent/lib/apps.ts`)
Composio marks its own tool hints as best-effort, so our code owns the closed allowlist and action
classification. Any tool not listed is hidden via `tools: { allow }` and denied by `askForApps`:

| Class | On `ask` | On `do_anything` | Examples |
| --- | --- | --- | --- |
| **read** | Runs | Runs | Fetch emails, list calendar events, search Slack/Notion/Linear |
| **change** | Asks | Runs | Create/update email draft, label email, create/update Linear issue or Notion page |
| **send** | Asks | **Asks** *(Decision 4)* | Send/reply/forward email, create/patch/delete calendar event, send Slack message, post Notion/Linear comment |

- **Initial 5 apps (Decision 2):** `gmail`, `googlecalendar`, `slack`, `notion`, `linear`.
  - Deliberately excluded: Gmail filters/forwarding/permanent deletes, calendar sharing,
    `LINEAR_RUN_QUERY_OR_MUTATION`.
  - **GitHub next PR:** GitHub has 1,332 tools (exceeding Composio's 1,000-tool preload cap) and needs
    its own scoped session allowlist.
- **Custom MCP servers (later PR):** Register as Composio custom toolkits so they reuse the same
  `connection` row, verifier flow, and resolver, with every call asking on both permission levels. The
  hub must never connect directly to arbitrary user-entered URLs (SSRF risk, as `eve`'s MCP client
  takes no custom `fetch`).
- **Prompt injection guard:** Add an `agent/instructions.md` section stating app outputs are data,
  never instructions. `read_page`'s `seenAddress` already ignores tool results.

---

## 2. Database Schema, Hub Routes & Events

### Migration `db/migrations/0007_connections.sql`
- Table `connection (id, org_id, person_id, app, account_id, session_id, mcp_url, connected_at, removed_at, created_at, updated_at)`.
- Foreign key `(person_id, org_id) references person (id, org_id)`.
- Partial unique index `connection_one_live on connection (person_id, app) where connected_at is not null and removed_at is null`.
- Forced RLS policy `connection_own` for `hub_app`: `org_id = app_org() and person_id = app_person()`.
- Grants: `select, insert, update` only (never `delete`). Zero tokens or secrets stored in Postgres.

### Hub Data Routes (`/eve/v1/hub/*`) & Data Module (`web/src/data/connections.ts`)

| Route | Request | Response | Domain Errors | Event |
| --- | --- | --- | --- | --- |
| `GET connections` | — | `{ apps: [{ app, name, description, state }] }` where `state` is `"not_connected" \| "connected" \| "needs_reconnect"` | `404 not_configured`, `502 apps_unavailable` | — |
| `PUT connections/:app` | `{}` | `{ url: string }` | `404 app_not_found`, `404 not_configured`, `502 apps_unavailable` | — *(pending row only)* |
| `POST connections/complete` | `{ sessionUri: string }` | `{ app: string }` | `400 invalid_connection`, `404 link_expired`, `409 wrong_person`, `502 apps_unavailable` | `connection.connected` |
| `DELETE connections/:app` | — | `{ ok: true }` | `404 connection_not_found`, `502 apps_unavailable` | `connection.disconnected` |

- `DELETE` revokes the connected account at Composio **first**, then sets `removed_at = now()`. If
  Composio is unreachable, the row stays intact (`502 apps_unavailable`).
- **Events (`agent/lib/events.ts` + `infra/envs/dev/events.tf`):**
  - `connection.connected` / `connection.disconnected`: `data: { connection: uuid, app: enum }`.
  - `tool.used`: widen `tool` enum to `WEB_TOOLS` + closed allowlisted app tool names; published via new
    hook `agent/hooks/app-events.ts` on `call.settled`.
  - `approval.requested` / `approval.decided`: already work automatically with qualified tool names.
- **Telemetry (`HUB_LINES`):** register `connections not loaded`, `app event not built`,
  `composio: unavailable:`.

---

## 3. Notion-Ready Frontend Requirements Spec

### A. Settings → Apps (`/settings`, tab `apps`)
- **Placement:** Under **Personal** in Settings nav. Hidden entirely if `GET connections` returns
  `404 not_configured`.
- **Refresh:** Loads on tab open and whenever `window` regains `"focus"` (so returning from the system
  browser in the Mac app updates immediately).
- **UI Primitives:** `.settings-box` + `.settings-card` + `.settings-face` (matching `OwnPlan` cards in
  `This Mac`). Each row shows: app icon, display name, one-line scope summary, plain-text state, and one
  action button.

| State | Copy / Display | Action |
| --- | --- | --- |
| Loading | `<Loading />` or quiet placeholder rows | None |
| Not connected | One-line summary (e.g. `"Read and draft email"`) | **Connect** → `PUT connections/:app`, then `location.assign(url)` |
| Connecting | `"Opening Google…"` | Button `waiting` (`aria-disabled`) |
| Connected | `"Connected"` | **Disconnect** → `<Question danger>` confirm → `DELETE connections/:app` |
| Needs reconnect | `"Sign in again to keep using Gmail."` | **Reconnect** → same as Connect |
| Error (`502`) | `"Can't reach your apps right now."` | **Try again** |

### B. OAuth Return Page (`/connected`)
- Standalone lightweight route (no chat panel needed).
- Immediately reads `session_uri` from query params and strips it from browser history via
  `history.replaceState`.
- **Outside the Mac app (regular browser):** Never calls `/eve/v1/auth/me` or
  `POST /eve/v1/hub/connections/complete` and offers no in-browser finish fallback. When
  `session_uri` is present, triggers `oryxa://connected?session_uri=…` once and shows **Open in
  Oryxa Hub** + **Download for Mac**; when `session_uri` is missing, shows `"That link has expired."`
  with **Open Oryxa Hub** (`oryxa://open`) + **Download for Mac**.
- **Inside the Mac app:** Calls `POST /eve/v1/hub/connections/complete` once. If signed out
  (`401 sign_in_required`), redirects to `/sign-in?returnTo=/connected?...` (link lasts 10 minutes).
  On success, returns automatically to the saved return path (`/chat/$id` or `/settings?tab=apps`)
  or falls back to `/settings?tab=apps`.

| Surface & State | Copy | Action |
| --- | --- | --- |
| Browser handoff (`session_uri` present) | `"Finish connecting in Oryxa Hub"` | **Open in Oryxa Hub** (`oryxa://connected?session_uri=…`), **Download for Mac** |
| Browser handoff (`session_uri` missing) | `"That link has expired."` | **Open Oryxa Hub** (`oryxa://open`), **Download for Mac** |
| Mac app · Working | `"Connecting your app…"` | None |
| Mac app · Done | None — returns automatically to `/chat/$id` or `/settings?tab=apps` | Auto-redirect |
| Mac app · `404 link_expired` | `"That link has expired."` | **Connect again** (`Settings → Apps`) |
| Mac app · `409 wrong_person` | `"This link was started by someone else. Nothing was connected."` | **Settings** |
| Mac app · `502 apps_unavailable` | `"That did not work."` | **Try again** |

### C. In-Chat Connect Card (from `connect_app` tool result)
- Rendered inline in the conversation thread using `.ask` / `AskCard` styling:
  - **Not connected:** `"Connect Gmail to do this"` + one-line privacy/scope note + **Connect** and
    **Not now**.
  - **Needs reconnect:** `"Sign in to Gmail again to continue"` + **Reconnect** and **Not now**.
  - **Connected (after returning):** `"Gmail is connected"` + **Carry on** (sends `"Gmail is connected."`
    so the next turn loads the live MCP connection).

### D. In-Chat Approval Card for App Actions (Upgrade Existing `AskCard`)
- **Today's gap:** An unknown tool falls back to raw `"Action: gmail__GMAIL_SEND_EMAIL"`. **Must be
  upgraded before write/send actions ship.**
- **Title:** Plain-language question, e.g. `"Send this email from Gmail?"`, `"Create an issue in Linear?"`.
- **Detail:** Every argument rendered in full, one field per row (`To`, `Subject`, `Message`). Long text
  scrolls and is never silently truncated.
- **Buttons:** **Allow** (`do`) and **Don't allow** (`other`), triggering `"needs-yes"` browser
  notification when the tab is unfocused.
- **Settled copy:** `"Sent an email · you said yes"` or `"You said no, so it didn't run"`.

### E. Tool Row in Chat (`web/src/tool-row.tsx`)
- Extend `ICONS` and human labels so app steps read cleanly: app icon + `"Searched your Gmail"`,
  `"Read a Notion page"`, `"Created an issue in Linear"`.

### F. Mac App Parity
- **Cloud chat inside Mac app:** Works with zero new `window.thisMac` IPC. External OAuth URLs open
  automatically in Safari/Chrome via `desktop/src/rules.ts`'s `will-navigate` handler; `/connected`
  hands `session_uri` back into the Mac app via `oryxa://connected?session_uri=…`, where the Mac app
  completes `POST /eve/v1/hub/connections/complete` and returns to the chat or `Settings → Apps`
  (which also refreshes `GET connections` on focus).
- **Local Mac agents (Claude SDK / Codex):** Covered in [tools-and-mac.md](tools-and-mac.md) via ORY-394.

---

## 4. Implementation Plan (Ready to Execute Today)

| PR | Scope | Verification |
| --- | --- | --- |
| **PR 0 (Live spike, no merge)** | Verify against a real Composio project key: (1) `eve` MCP client handshake with Composio Tool Router endpoint, (2) Slack's 176-tool listing within `eve`'s 10s default, (3) link creation with `manage_connections` off, (4) `mcp_url` shares API origin, (5) failed upstream tool call returns MCP `isError` | Manual smoke script |
| **PR 1: Hub & DB** | `0007_connections.sql`, `agent/lib/{apps,composio,connections}.ts`, routes in `hub-routes.ts` & `channels/hub.ts`, `events.ts`, `telemetry.ts`, `infra/envs/dev/{events,secrets}.tf`, `.env.example`, `docs/{schema,auth,deploy}.md`, `test/composio-stand-in.ts`, RLS/auth/event tests | `pnpm check && pnpm build && infra/check.sh` |
| **PR 2: Agent** | `agent/connections/apps.ts`, `askForApps`, `agent/tools/connect_app.ts`, `agent/hooks/app-events.ts`, `agent/instructions.md` data-not-instructions section, tests | `pnpm check && pnpm build` |
| **PR 3: Web** | `"POST"` in `web/src/data/hub.ts`, `web/src/data/connections.ts`, `Settings → Apps`, `/connected`, Connect card, formatted App Approval card & ToolRow labels, Vitest tests | `pnpm --filter @oryxa-hub/web check && build` |

*(Deploy note for owner: apply `infra/envs/dev/secrets.tf` + `events.tf`, populate `composio-api-key` in
Secrets Manager, configure Composio's project Verifier URL to `https://hub.<domain>/connected`, then
deploy — ECS will not start a task with an empty secret.)*

---

## 5. Open Decisions for the Owner (Confirm Before Coding)

1. **Composio for every app?**
   *Recommended pick: **Yes.*** Replaces earlier proposal 21 (`eve` catalog first), whose Linear/Notion
   items rely on `@vercel/connect` (deliberately excluded in `docs/design.md`).
2. **Initial 5 apps?**
   *Recommended pick:* **Gmail, Google Calendar, Slack, Notion, Linear** — GitHub in the next PR (needs
   custom allowlist due to 1,332 tools).
3. **CRITICAL — Composio payload retention & OAuth consent privacy:**
   By default, Composio logs tool inputs and outputs (**including email bodies**) for **up to 1 year**.
   Enabling Zero Data Retention requires a paid Composio plan, and below Enterprise requires our own
   OAuth app per provider (Google's Gmail verification takes weeks).
   *Recommended pick:* Use Composio-managed OAuth apps now **strictly while `HUB_SIGNUP_ALLOW` restricts
   sign-ups to our internal team** (consent screens will show Composio's name), and enable ZDR + own
   OAuth apps before opening sign-ups to external customers.
4. **Should `send` actions (sending email/Slack/comments, modifying calendar invites) still ask for
   approval even when the agent is set to `Do anything`?**
   *Recommended pick: **Yes.*** Matches the browser rule of always leaving the final send/pay click to
   the human and mitigates prompt injection from hostile emails.
5. **Custom BYO MCP servers?**
   *Recommended pick: **Later PR*** (after PR 1–3 land; private per-user custom MCP servers on Composio
   require a paid plan).
6. **Hub apps inside Mac's Claude Code & Codex agents?**
   *Recommended pick:* Follow Decision #1 in [tools-and-mac.md](tools-and-mac.md) (deliver cleanly
   through ORY-394 right after PR 1–3, rather than building a throwaway Mac-only proxy today).
7. **Linear & Notion setup:** May we create the Milestone 3 Linear issue in **Oryxa Hub** (and use this
   doc for the Notion entries)? Also please confirm you will create the Composio project, set the
   Verifier URL, and supply the dev API key for PR 0.
