# Oryxa Hub: Frontend & Product Requirements Plan

Date: 2026-12-23. Status: **Approved by owner (2026-12-23) — tracked in Linear (`ORY-403`, `ORY-404`, `ORY-405`), ready for Notion sync.**

This folder mirrors the Notion database (**"Oryxa Hub: web app plan"**) in Markdown so the owner can
review, paste into Notion, and design screens while backend and execution work run in parallel.
Per `AGENTS.md`: **the owner decides features** — no production code lands until the open decisions in
each spec get a yes and the matching Linear issues exist.

## Master Surface Index ("Oryxa Hub: web app plan")

| Page / Surface | Route / Entry Point | Who sees it | Spec | Target Order | Status |
| --- | --- | --- | --- | --- | --- |
| **Settings → Apps** | `/settings` (tab `apps`) | Signed-in person | [composio-and-mcp.md](composio-and-mcp.md) | **Now (Today · ORY-403)** | In Progress |
| **OAuth Return Page** | `/connected` | Signed-in person | [composio-and-mcp.md](composio-and-mcp.md) | **Now (Today · ORY-403)** | In Progress |
| **Chat → Connect Card** | `/chat/$id` (inline card) | Signed-in person | [composio-and-mcp.md](composio-and-mcp.md) | **Now (Today · ORY-403)** | In Progress |
| **Chat → App Approval Card & Tool Row** | `/chat/$id` (inline) | Signed-in person | [composio-and-mcp.md](composio-and-mcp.md) | **Now (Today · ORY-403)** | In Progress |
| **Agent Panel → Tools** | Right panel (`tools` view) | Signed-in person (Web & Mac) | [tools-and-mac.md](tools-and-mac.md) | Next (`ORY-404` / `ORY-394`) | Approved |
| **Settings → This Mac** (expanded) | `/settings` (tab `mac`) | Mac app only (`window.thisMac`) | [tools-and-mac.md](tools-and-mac.md) | Next (`ORY-404` / `ORY-394`) | Approved |
| **Mac Unified Chat / Local Agent Window** | Main chat (ORY-394) / `⌘2` | Mac app only | [tools-and-mac.md](tools-and-mac.md) | Next (`ORY-404` / `ORY-394`) | Approved |
| **Mac Window: Your Own Tools** | Mac native window | Mac app only | [tools-and-mac.md](tools-and-mac.md) | Later (`ORY-404`) | Approved |
| **Settings → Memory** | `/settings` (tab `memory`) | Signed-in person | [tools-and-mac.md](tools-and-mac.md) | After `ORY-363` spike (`ORY-399`) | Approved |
| **Invite Acceptance** | `/invite` | Anyone with invite token | [team-and-admin.md](team-and-admin.md) | Track C (`ORY-405`) | Approved |
| **Settings → Team** | `/settings` (tab `team`) | All (`owner`/`admin` manage) | [team-and-admin.md](team-and-admin.md) | Track C (`ORY-405`) | Approved |
| **Settings → Organization** | `/settings` (tab `org`) | `owner` & `admin` | [team-and-admin.md](team-and-admin.md) | Track C (`ORY-405`) | Approved |
| **Settings → Usage & Audit** | `/settings` (tab `activity`) | `owner` & `admin` | [team-and-admin.md](team-and-admin.md) | Track C (`ORY-405`) | Approved |

## Linear & Design Ground Truth Checked (2026-12-23)

Three recent owner decisions in Linear supersede earlier lines in [docs/design.md](../design.md):

1. **Run modes are gone for the main agent** (22 Dec: *"one agent, one chat, nothing to choose"*).
   `laptopPaired`, `hybrid`, and `local` run modes are no longer the main-agent path; **ORY-394**
   (*"One chat: the Mac app's agent and the hub's chat become the same"*) replaces them.
2. **The web app never uses the Mac** (23 Dec). No device pairing or laptop-key table is needed now.
3. **Linear issues created (2026-12-23):**
   - `ORY-403` (*In Progress*, Milestone 3 · Agentic tools): Connected apps (Gmail, Google Calendar, Slack, Notion, Linear) through Composio
   - `ORY-404` (*Todo*, Milestone 2 · Local eve): One set of tools on the web and the Mac, plus immediate Mac/hub hardening
   - `ORY-405` (*Todo*, Milestone 4 · Teams and network): Teammates, roles, invitations, the team page, and admin

## Shared Shell & Design System Rules

Every screen across all three specs inherits these rules from [web/README.md](../../web/README.md) and
[desktop/README.md](../../desktop/README.md):

- **Single headless library:** `@base-ui/react` only (`Dialog`, `AlertDialog`, `Tabs`, `Switch`,
  `Menu`, `Combobox`, `Collapsible`, `RadioGroup`, `OTPField`). All styles live in `web/src/styles/`
  in fixed import order: `tokens.css` → `ui.css` → `frame.css` → `chat.css` → `settings.css` →
  `sign-in.css` → `pages.css`.
- **Dark-only monochrome palette:** Neutral greys/black (`#000`, `#0b0b0b`, `#141414`, `#1a1a1a`,
  `#242424`) with hairlines (`--line-card`, `--line-float`, `--line-row`), never drop shadows. Red
  (`--status-refused`, `--danger`) is the **only** semantic colour (errors & irreversible actions).
  Third-party brand marks (e.g. Claude, Gmail, Linear) are the sole colour exception on icons only.
- **No sample or placeholder data:** Unbuilt tabs/sections stay hidden until backed by real hub routes.
  Never invent people, counts, or statuses.
- **Shared primitives:** Reuse `Button` (`waiting` keeps focus via `aria-disabled`), `IconButton`,
  `Icon`, `Switch`, `Notice`, `AskCard`, `Loading`, `Empty`, `NotSaved`, `Unreachable` (`web/src/ui.tsx`),
  `Menu` / `SearchMenu` (`web/src/menu.tsx`), `Question` (`web/src/question.tsx`), and `ToolRow`
  (`web/src/tool-row.tsx`).
- **Settings modal scaling (Owner Design Call):** Settings is currently `620px × 480px` with a `164px`
  vertical nav. Adding `Apps`, `Team`, `Organization`, and `Usage & Audit` grows it to up to 8 tabs for
  a Mac Owner. Recommended layout: group the nav under two quiet headings (**Personal**: `You`,
  `Notifications`, `Apps`, `Account`, `This Mac`; **Team**: `Team`, `Organization`, `Usage & Audit`),
  widen to ~`720px × 540px`, and confirm whether dense `Usage & Audit` tables fit inside the dialog or
  deserve a full-page route inside `.app-main`.

## Shared Data & Auth Conventions (`web/src/data/*`)

- **One module per domain** (`connections.ts`, `team.ts`, `org.ts`, etc.). Pages never call `fetch()`
  directly; all `/eve/v1/hub/*` calls go through `hub<T>()` in `web/src/data/hub.ts` (which handles
  single-flight `POST /eve/v1/auth/refresh` on `401 invalid_token`), and all `/eve/v1/auth/*` calls go
  through `hubFetch` in `web/src/data/auth.ts`.
- **Small prerequisite:** add `"POST"` to `hub()`'s method union in `web/src/data/hub.ts` (currently
  `"GET" | "PUT" | "PATCH" | "DELETE"`).
- **Same-origin cookies + strict bodies:** Every state-changing route enforces
  `Origin === HUB_WEB_ORIGIN` (`403 cross_site_request`) and rejects unknown JSON keys (`strictKeys`).
- **Standard error codes inherited by every hub route:** `401 sign_in_required`, `401 invalid_token`,
  `403 person_removed`, `403 cross_site_request`, `503 auth_unavailable`, `404 not_configured`.
  Clients branch strictly on `err.code` (`isCode()`), never message prose. Role-gated read modules
  convert `403 insufficient_role` to `NotAvailable` so `useLoad` doesn't show "Cannot reach the hub."
- **Mac app boundaries:**
  - `window.thisMac` (`desktop/src/mac-preload.ts`) is exposed to the remote web app and MUST NEVER
    carry shell commands, arbitrary file access, credentials, or agent messages. Feature-detect any
    new method (`typeof mac.foo === "function"`) so older Mac binaries keep working after web deploys.
  - `desktop/src/rules.ts` guards links, permissions, `pages` (tested against `web/src/router.tsx`),
    and `windowMode()` (update `windowMode()` when `/invite` is added).
  - Every modal/popover/control inside `.app-header` sets `-webkit-app-region: no-drag`.

## Cross-Track Database Migration & Event Sequence

| Migration | Track | Adds |
| --- | --- | --- |
| `0007_connections.sql` | Track B (Composio) | `connection` table + `connection_own` RLS (zero tokens in DB) |
| `0008_team_and_invitations.sql` | Track C (Teams) | `person.role` adds `'admin'`, `person.display_name`/`title`/`updated_at`, `org.updated_at`, `org_invitation` + RLS |
| `0009_admin_usage_audit_read.sql` | Track C (Admin) | `SELECT`-only RLS policies & composite indexes on `usage_ledger` and `audit_log` for `hub_app` |

**Cross-track invariants:**
- When a member is removed (`DELETE /hub/team/members/:id`), the hub immediately blocks requests via
  `person.removed_at`, pauses their agents, disables their schedules, and marks their `connection` rows
  removed (with best-effort revocation at Composio).
- Every SQL write is registered in `test/writes.test.ts`; every new `HubEvent` type is added to
  `infra/envs/dev/events.tf` (enforced by `test/subscribers.test.ts`); every new hub `console.error`
  line is registered in `HUB_LINES` (`agent/lib/telemetry.ts`).
- None of the planned routes require changes to Cloudflare Tunnel ingress rules in
  `infra/envs/dev/edge.tf` (all live under `/eve/v1/hub/*` or `/eve/v1/auth/*`).
