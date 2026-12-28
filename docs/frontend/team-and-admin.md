# Teammates, Invitations, Team Handling & Admin

| Field | Value |
| --- | --- |
| **Pages / Surfaces** | `/invite`, `Settings → Team`, `Settings → Organization`, `Settings → Usage & Audit`, `Settings → You` (`title` field) |
| **Routes / Entry Points** | `/invite`, `/settings` (tabs `team`, `org`, `activity`) |
| **Who sees it** | `/invite`: anyone with token; `Team`: all members (`owner`/`admin` manage); `Organization` & `Usage & Audit`: `owner` & `admin` only |
| **Linear Issues** | `ORY-405` (Milestone 4 · Teams and network) |
| **Status** | **Approved by owner (2026-12-23)** |

---

## 1. Role & Authorization Model (`owner` / `admin` / `member`)

### Source of Truth & Fail-Closed Enforcement
- **Single source of truth:** PostgreSQL `person.role` (`'owner' | 'admin' | 'member'`). WorkOS owns
  authentication, emails, sessions, and active/inactive org membership; WorkOS memberships stay on its
  built-in `member` slug so there is zero manual WorkOS RBAC setup and zero dual-master drift.
- **Immediate effect:** `hub.personOf(session)` queries `person.role` and `person.removed_at` fresh on
  every request — role demotions and removals take effect immediately without waiting for JWT expiry.
- **Fail-closed middleware (`requireRole`):** Checks `Origin`, sealed cookie, verified JWT + fresh DB
  row, and role allowlist. Sensitive mutations re-read the caller's row inside the SQL transaction
  (`for share`) to prevent TOCTOU races.
- **Race-free last-owner invariant:** Any role demotion or removal of an `'owner'` locks all active
  owners in deterministic order (`select id from person where role = 'owner' and removed_at is null order by id for update`)
  and refuses with `409 last_owner` if `count <= 1`.

### Capability Matrix

| Action | `owner` | `admin` | `member` | Notes |
| --- | :---: | :---: | :---: | --- |
| View active teammates | Yes | Yes | Yes | Never touches private `profile`, `agent`, `conversation` |
| Edit own name & role/title | Yes | Yes | Yes | Via `PUT /hub/profile` |
| View pending invites & removed members | Yes | Yes | No | `403 insufficient_role` |
| Invite `member` / resend & revoke `member` invites | Yes | Yes | No | Checks `invitation.organizationId === workosOrgId` |
| Invite `admin` / resend & revoke `admin` invites | Yes | No | No | Prevents admin privilege escalation |
| Change member roles (`member`/`admin`/`owner`) | Yes | No | No | Enforces `409 last_owner` |
| Transfer ownership | Yes | No | No | Atomic promote target → `owner` (+ optional demote self → `admin`) |
| Remove member | Any non-self | `member` only | No | Never self-remove (`409 cannot_remove_self`), enforces `409 last_owner` |
| Reactivate removed member | As `member` or `admin` | As `member` only | No | Defaults to `member` (least privilege) |
| Rename organization | Yes | Yes *(Dec #5)* | No | Updates WorkOS org first, then Postgres `org` |
| View org-wide Usage & Audit Log | Yes | Yes | No | Enforced in **both** hub route and Postgres RLS |

---

## 2. Invitations End-to-End (WorkOS v12.6.0 + Amazon SES)

### Creating, Resending & Revoking
- **Create (`POST /hub/team/invitations` `{ email, role }`)**:
  - Rate-limited: 20/org/hr, 3/recipient-email-hash/hr, and 100/hr globally when `HUB_EMAIL_FROM` is set.
  - O(1) duplicate/conflict check via WorkOS `listUsers({ email })` + memberships + `listInvitations`:
    returns `409 already_member`, `409 member_removed` (with `personId` so UI offers Reactivate), or
    `409 invitation_exists` (with `invitationId` so UI offers Resend).
  - Calls `workos.userManagement.sendInvitation({ email, organizationId, expiresInDays: 7, inviterUserId })`.
  - Saves minimal metadata row in `org_invitation (org_id, workos_invitation_id, role, invited_by)` —
    **zero email addresses stored in Postgres**.
  - When `own_email = true` (`HUB_EMAIL_FROM` + `HUB_EMAIL_SET_ARN`), sends plain-text invite email via
    SES pointing at `https://hub.<domain>/invite?token=<token>` (never WorkOS's hosted AuthKit UI).
    Locally, `workos-stand-in.ts` prints the invite URL to stdout.
  - Create and resend wait for the email and answer `emailed`: `false` when it did not go, though the
    invitation is saved.
  - An invitation counts as open for 7 days after it was last sent.
  - Resend & revoke always verify `inv.organizationId === workosOrgId` (`404 invitation_not_found` on
    mismatch — cross-org IDOR guard).

### Accepting an Invitation (Both Entry Paths)
- **Path A — Invitee opens `https://hub.<domain>/invite?token=…` (also accepts `?invitation_token=`):**
  1. Page immediately strips `token` from the URL bar (`history.replaceState`) and posts `{ token }` to
     `POST /eve/v1/auth/invite/lookup` (token stays in JSON body, out of access logs and tunnel path
     regexes).
  2. *Outside the Mac app (regular browser):* Never calls `/eve/v1/auth/me`, signs in, or accepts in
     the browser. For a pending invite, renders **Open in Oryxa Hub** (`oryxa://invite?token=…`) and
     **Download for Mac**; for invalid or already-accepted invites, renders **Open Oryxa Hub**
     (`oryxa://open`) and **Download for Mac**. Clicking **Open in Oryxa Hub** hands the token into
     the Mac app at `/invite?token=…`.
  3. *Inside the Mac app — not signed in:* Pre-fills read-only email →
     `POST /auth/code/start { email, invitationToken }` → 6-digit code →
     `POST /auth/code/verify { email, code, invitationToken }` → WorkOS `authenticateWithMagicAuth`
     accepts the invite and issues org-scoped tokens → `personFor` applies `org_invitation.role`,
     marks accepted, publishes `invitation.accepted`, sets `__Host-hub_session`.
  4. *Inside the Mac app — already signed in (same email):* One click **Join team** →
     `POST /auth/invite/accept { token }` → verifies email match (`403 email_mismatch` otherwise),
     calls WorkOS `acceptInvitation` + `authenticateWithRefreshToken` into the new org, creates
     `person` with `org_invitation.role`, and rotates `__Host-hub_session`.
  5. *Inside the Mac app — already signed in (different email):* Prompts to **Sign out and switch
     account** while keeping the in-memory token.
- **Path B — Invitee ignores the link and goes straight to `/sign-in` in the Mac app:**
  - After `code/verify` proves email ownership, if the user has no active org yet, the hub checks
    `workos.userManagement.listInvitations({ email })` **before** checking `HUB_SIGNUP_ALLOW`:
    - 1 pending invite → auto-accepts, refreshes into that org, signs in.
    - 2+ pending invites → seals `__Host-hub_pending` and shows `choose_organization`.
    - 0 pending invites, and removed from a team before (an `inactive` WorkOS membership) →
      `403 person_removed`: "You are no longer in this team."
    - 0 pending invites otherwise → falls through to `HUB_SIGNUP_ALLOW`.
- **`HUB_SIGNUP_ALLOW` integrity:** Invited users join **only** the inviting organization; they never
  reach `name_team` or `POST /auth/team`, so closed sign-up stays airtight.

---

## 3. Privacy, RLS, Member Lifecycle & Admin Observability

### Zero Emails in Postgres + Teammate Directory Separation
- **Recommended (Decision #1):** Keep **zero emails in Postgres** (preserving `docs/schema.md`).
  `GET /hub/team/members` queries `person` + `identity` in Postgres and joins WorkOS
  `listOrganizationMemberships` (which includes `user.email`) by `identity.subject` in memory — degrading
  cleanly (`email: null, emailsUnavailable: true`) if WorkOS is unreachable, with zero WorkOS calls on
  chat turns.
- **Strict `profile` isolation:** Never relax `profile`'s person-only RLS (`org_id = app_org() and person_id = app_person()`).
  Add org-visible directory fields to `person` (beside existing `person.time_zone`):
  `display_name` (backfilled from `profile.name` under Decision #4), `title`, and `updated_at`.
  `profile` then holds strictly private agent context (`content`, working & quiet hours).

### Member Removal & Reactivation
- **Remove (`DELETE /hub/team/members/:id`):**
  - Single atomic DB transaction scoped to `{ orgId: caller.orgId, personId: targetId }`: re-verifies
    caller role, checks `last_owner`, sets `person.removed_at = now()`, pauses target's active `agent`s,
    disables target's `schedule`s, and marks target's active `connection`s removed (from `0007`).
  - Immediate lockout on the very next HTTP call (`personFor` rejects `removed_at is not null`).
  - Post-commit WorkOS cleanup: `deactivateOrganizationMembership` + revokes active WorkOS sessions
    **strictly filtered to `session.organizationId === workosOrgId`** (never touching the user's
    sessions in other organizations).
  - Then it erases what they leave outside our database: their app sign-ins, their cloud computer and
    their memory. The answer names what failed (`failed: ["apps" | "files" | "memory"]`), and
    `POST /hub/team/members/:id/erase` tries it all again for as long as they are removed.
  - A reply of theirs still running stops at its next step and is not kept in memory
    ([auth.md](../auth.md), 3.3).
- **Reactivate (`POST /hub/team/members/:id/reactivate`):**
  - Explicit reactivation (rather than re-inviting) preserves `identity`'s unique key, `agent_one_main`,
    and existing history.
  - Defaults to `role: "member"` (least privilege). Reactivates WorkOS membership **first** (fail-closed),
    then clears `person.removed_at`, unpauses the agents that the removal paused (one paused before it
    stays paused), and leaves schedules disabled until the person re-enables them.

### Database Migrations
- **`db/migrations/0008_team_and_invitations.sql`:**
  - `org.updated_at`; `person.role` check widens to `('owner', 'admin', 'member')`; adds
    `person.display_name`, `person.title`, `person.updated_at` (backfilling `display_name` from
    `profile.name`); index `person_org_active`.
  - Table `org_invitation (id, org_id, workos_invitation_id, role, invited_by, accepted_person_id, revoked_by, created_at, accepted_at, revoked_at, updated_at)`
    with forced org-scoped RLS (`org_id = app_org()`) and `select, insert, update` for `hub_app`.
- **`db/migrations/0009_admin_usage_audit_read.sql`:**
  - Composite indexes on `usage_ledger (org_id, occurred_at desc, event_id desc)` and
    `audit_log (org_id, occurred_at desc, event_id desc)` + `(org_id, type, occurred_at desc, event_id desc)`.
  - `SELECT`-only grant + forced RLS policies for `hub_app`: `usage_ledger` visible to own person or
    active `owner`/`admin` in `app_org()`; `audit_log` visible **only** to active `owner`/`admin` in
    `app_org()`. Zero write/delete grants (`hub_events` remains insert-only).

---

## 4. Hub Routes & New Events

### Auth Routes (`/eve/v1/auth/*`)
- `POST invite/lookup` `{ token }` → `{ ok, state, organizationName, email?, expiresAt? }` (`404 invitation_invalid`, `429 slow_down`)
- `POST invite/accept` `{ token }` → `{ ok, next: "done" }` + rotated session cookie (`403 email_mismatch`, `404 invitation_invalid`, `409 invitation_not_pending`)
- Extended `POST code/start` & `POST code/verify` (optional `invitationToken` + Path B pending-invite lookup)
- Extended `GET me` → includes `organization: { id, name }` and typed `role: "owner" | "admin" | "member"`

### Hub Data Routes (`/eve/v1/hub/*`)

| Route | Min Role | Request | Response | Event |
| --- | --- | --- | --- | --- |
| `GET team/members` | `member` (`?status=removed` → `admin`) | — | `{ members: [{ id, displayName, title, email, role, timeZone, status, createdAt, removedAt }], emailsUnavailable? }` | — |
| `PATCH team/members/:id` | `owner` | `{ role }` | `{ ok, member }` (`409 last_owner`, `409 already_removed`) | `member.role_changed` |
| `DELETE team/members/:id` | `admin` (`member` only) / `owner` | — | `{ ok, failed }` (`409 cannot_remove_self`, `409 last_owner`) | `member.removed` (+ `sandbox.wiped`, `memory.cleared`) |
| `POST team/members/:id/erase` | `admin` (`member` only) / `owner` | — | `{ ok, failed }` (`409 member_already_active`) | `sandbox.wiped`, `memory.cleared` |
| `POST team/members/:id/reactivate` | `admin` (`member` only) / `owner` | `{ role? }` | `{ ok, member }` (`409 already_active`) | `member.reactivated` |
| `GET team/invitations` | `admin` | — | `{ invitations: [{ id, email, role, state, invitedBy, inviterName, expiresAt, createdAt }] }` | — |
| `POST team/invitations` | `admin` (`member` only) / `owner` | `{ email, role? }` | `201 { ok, invitation, emailed }` (`409 already_member`, `409 member_removed`, `409 invitation_exists`, `429 slow_down`) | `invitation.created` |
| `POST team/invitations/:id/resend` | `admin` / `owner` | — | `{ ok, invitation, emailed }` (`404 invitation_not_found`, `409 invitation_not_pending`) | `invitation.resent` |
| `DELETE team/invitations/:id` | `admin` / `owner` | — | `{ ok }` | `invitation.revoked` |
| `GET org` / `PATCH org` | `admin` *(or `owner`, Dec #5)* | `{ name }` | `{ organization: { id, name, createdAt } }` | `org.changed` |
| `POST org/transfer-ownership` | `owner` | `{ targetPersonId, demoteSelfTo? }` | `{ ok }` (`409 target_is_self`, `409 already_removed`) | `ownership.transferred` |
| `GET org/usage` | `admin` | `?from=&to=` (max 90d) | `{ from, to, totals, byPerson, byModel, byDay }` | — |
| `GET org/audit` | `admin` | `?type=&personId=&before=&limit=` | `{ events, nextCursor }` | — |

**New `HubEvent` types (ids & enums only — never emails or org/person names):**
`invitation.created`, `invitation.resent`, `invitation.revoked`, `invitation.accepted`,
`member.role_changed`, `member.removed`, `member.reactivated`, `org.changed`,
`ownership.transferred`. All added to `infra/envs/dev/events.tf` and `test/writes.test.ts`.

---

## 5. Notion-Ready Frontend Requirements Spec

### A. Invite Acceptance Page (`/invite`)
- Standalone auth screen matching `web/src/pages/sign-in.tsx` (in the Mac app, `/invite` is in
  `windowMode()` in `desktop/src/rules.ts` so it opens as the `920×680` pop-up).
- Strips `token` / `invitation_token` from URL bar immediately on mount.
- **Outside the Mac app (regular browser):** Calls only public `POST /eve/v1/auth/invite/lookup`
  (never `/eve/v1/auth/me`, sign-in, or accept) and hands off to the Mac app via `oryxa://`.

| State | Copy & UI | Action |
| --- | --- | --- |
| Loading | `<Loading />` while calling `POST /auth/invite/lookup` | None |
| Invalid / expired / revoked (`404`) | `"This invitation is no longer valid. Ask your team admin for a new one."` | Mac app: **Sign in** (`/sign-in`); browser: **Open Oryxa Hub** (`oryxa://open`), **Download for Mac** |
| Already accepted | `"This invitation to <OrgName> has already been accepted."` | Mac app: **Sign in** (`/sign-in`); browser: **Open Oryxa Hub** (`oryxa://open`), **Download for Mac** |
| Pending · regular browser | `"Join <OrgName>"`, `"Open this invitation in Oryxa Hub on your Mac."` | **Open in Oryxa Hub** (`oryxa://invite?token=…`), **Download for Mac** |
| Pending · Mac app + signed out | `"Join <OrgName>"`, read-only email, **Send sign-in code** → 6-digit `OTPField` | Completes & redirects to `/` |
| Pending · Mac app + signed in (same email) | `"Join <OrgName>"`, `"Signed in as <email>."` | **Join team** → reloads session → `/` |
| Pending · Mac app + signed in (different email) | `"This invitation is for <invite.email>. You are signed in as <me.email>."` | **Sign out and switch account** (keeps token in memory) |

### B. Settings → Team (`/settings`, tab `team`)
- **Active Members (all roles):** Avatar initial, `displayName` (fallback `email` / `"Unnamed"`),
  `title`, `email` (quiet `"Email unavailable"` note if `emailsUnavailable`), `timeZone`, role text
  (`Owner` / `Admin` / `Member`), `"You"` label on self.
  - *Owner only:* Role `Menu` (`PATCH /team/members/:id`; disabled on self if sole owner; inline error on
    `409 last_owner`).
  - *Owner (any non-self) & Admin (`member` only):* **Remove** → `<Question danger>` explaining:
    `"Signs them out immediately, pauses their agents, disables their schedules, and disconnects their apps. What their agent remembers and the files on their cloud computer are erased for good. Their history stays."`
    When something could not be erased, a notice stays: `"Noor is removed, but their memory could not be erased."` + **Try again**.
- **Invite Teammate (`owner` & `admin`):** Email input + role `Menu` (`Member`; `Admin` shown to `owner`
  only) + **Send invite**.
  - `409 already_member`: `"Already on the team."`
  - `409 member_removed`: `"This person was removed."` + inline **Reactivate** button.
  - `409 invitation_exists`: `"An invite is already pending for this email."` + inline **Resend** button.
  - `429 slow_down`: `"Too many invites sent. Wait a few minutes."`
  - `emailed: false`: `"The invitation was saved, but the email did not go."` + inline **Resend** button.
- **Pending Invitations (`owner` & `admin`):** Email, role, inviter name, relative expiry
  (`"Expires in 5 days"`), **Resend**, and **Revoke** (`<Question>`). Empty: `"No pending invitations."`
- **Removed Members (collapsible, `owner` & `admin`):** Loads `GET /team/members?status=removed`; shows
  name, email, removed date, and **Reactivate** (`<Question>` defaulting to `Member`).

### C. Settings → Organization (`/settings`, tab `org` — `owner` & `admin` only)
- **Organization name:** Text input (`1..100` chars) + save (reloads session so header/Account updates).
- **Transfer ownership (`owner` only):** Teammate picker + `"Step down to Admin after transferring"`
  toggle → `<Question danger word="transfer">` → `POST /org/transfer-ownership` + session reload.

### D. Settings → Usage & Audit (`/settings`, tab `activity` — `owner` & `admin` only)
- **Usage:** Counts stopped and failed replies too. Range selector (`7d`, `30d`, `90d`), summary counters (turns, input/output/cached tokens),
  daily trend, breakdown by teammate (`(Removed)` label when applicable) and by model. Empty:
  `"No usage recorded in this period."`
- **Audit Log:** Filters for event group & teammate, newest-first list (timestamp in viewer's timezone,
  actor name, plain-English action summary), **Load older** keyset pagination. Empty:
  `"No activity matching these filters."`

### E. Settings → You (Small Addition)
- Optional **Role / Title** input (`maxLength={100}`, e.g. `"Product Design"`) saved with `PUT /hub/profile`.

---

## 6. Phased Delivery Plan

| PR | Scope |
| --- | --- |
| **PR 1: Schema, Roles & Stand-In** | `0008_team_and_invitations.sql`, shared `agent/lib/workos.ts`, `Role` union, `requireRole`, extended `test/workos-stand-in.ts`, RLS tests |
| **PR 2: Invitations End-to-End** | `sendInvitation` in `agent/lib/email.ts`, `/hub/team/invitations` CRUD+resend, `/auth/invite/lookup` & `accept`, Magic Auth Path A & B, `invitation.*` events + `events.tf` |
| **PR 3: Team Directory, Lifecycle & Org** | `/hub/team/members` list/role/remove/reactivate, `/hub/org` & `transfer-ownership`, last-owner lock, WorkOS membership deactivation & org-scoped session revocation, `member.*` & `org.*` events |
| **PR 4: Admin Usage & Audit** | `0009_admin_usage_audit_read.sql`, `/hub/org/usage` & `/hub/org/audit`, RLS isolation tests |
| **PR 5: Web & Mac Frontend** | `/invite` (+ `desktop/src/rules.ts` `windowMode`), `web/src/data/{team,org}.ts`, Settings `Team`, `Organization`, `Usage & Audit` tabs, tests |

---

## 7. Open Decisions for the Owner

1. **Zero emails in Postgres vs storing email column?**
   *Recommended pick:* **Zero emails in Postgres** (join WorkOS memberships in memory on Team/Admin
   pages; preserves our privacy invariant and one-home-per-fact).
2. **Invitation email sender address when `own_email = true`?**
   *Recommended pick:* Reuse `HUB_EMAIL_FROM` (`signin@<domain>`) for zero IAM/SES changes in
   `infra/envs/dev/email.tf` (alternative: add `team@<domain>`).
3. **Should regular `member`s see teammates' email addresses?**
   *Recommended pick: **Yes*** (standard workspace directory; alternative: `owner`/`admin` only).
4. **Unified display name (`person.display_name`) vs separate private agent nickname (`profile.name`)?**
   *Recommended pick:* **Unify on `person.display_name`** (backfilled from `profile.name`; one place
   for your name).
5. **Can `admin` rename the organization?**
   *Recommended pick: **Yes*** (only `owner` can change roles, invite/remove admins, or transfer
   ownership).
6. **Email-only invite links vs one-time copyable link in Admin UI?**
   *Recommended pick:* **Email-only** (never expose raw invite tokens to the browser).
7. **Multiple `owner`s (with race-free last-owner lock + transfer shortcut) vs strictly 1 `owner`?**
   *Recommended pick:* **Allow 1+ owners** with the last-owner lock and explicit Transfer Ownership flow.
8. **Settings scaling for `Usage & Audit`:** decided: it stays in the Settings window, now `1000×700`
   (ORY-413).
