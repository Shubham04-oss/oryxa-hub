# Authentication

Date: 2026-12-17. Status: accepted by the owner as fine for now. Web sign-in (section 3.2) rebuilt
on 2026-12-18 (ORY-373): our own screens, with WorkOS's server SDK on the hub.

Who each caller is, and how each hop proves it. Lines marked **(call)** are the author's choices,
made to keep the plan whole; the owner can overturn any of them.

## 1. Principles

1. **Identity comes from verified session auth.** Never from a prompt, a tool argument, a memory,
   or anything the model says.
2. **Fail closed.** A request nobody vouches for is refused. An unknown workspace, an unknown
   person and a missing setting all mean no.
3. **The model never sees or chooses a credential.** Tokens go straight from our code to the
   service they are for.
4. **No long-lived shared secret where IAM can do the job.** Inside AWS, services prove themselves
   with their roles.
5. **Every secret lives in AWS Secrets Manager.** Never in the repository, in Linear, in logs, in
   an event, or in a prompt.

## 2. Who is who

| Caller | How eve sees them | Notes |
| --- | --- | --- |
| A person in the web app | `principalType: "user"`, `principalId`: their person id, authenticator `workos` | Attributes `org_id`, `person_id` and `role`, from the sealed session's verified token and our database (section 3.2) |
| The hub, as it tells a person's chat what came of their jobs | As the person, but authenticator `hub-jobs` | So eve never joins it with a turn of theirs. It may only look ([design.md](design.md), section 8) |
| A person in Slack | `principalType: "user"`, `principalId: "slack:<team>:<user>"`, authenticator `slack-webhook` | We add `org_id`, `person_id` and `role` as attributes. Slack is postponed |
| A scheduled run (the brief, a reminder, a task) | The person who created the schedule | Their access is checked again each time it fires |
| An operator | `principalType: "service"`, from a short-lived signed token | For debugging only |
| An event consumer | An AWS IAM role | Never talks to eve |
| A laptop (second build) | `principalType: "service"`, tied to one person and one device | Outline in section 3.9 |

A person has one identity inside the hub, whatever channel they arrive through. Their WorkOS
sign-in is one row that points at it ([schema.md](schema.md), `identity`); Slack or Telegram later
adds another row for the same person.

## 3. Hop by hop

### 3.1 Slack to eve

- Slack signs every request with the app's signing secret. eve's Slack channel verifies the
  signature before anything else runs.
- Cloudflare forwards only `/eve/v1/slack` and `/eve/v1/health` to eve. Every other path is
  refused at the edge.
- A valid signature proves Slack sent the event, not that the sender may use the agent. Every
  inbound handler applies the same check, in one function:

  1. The event's workspace is one we have an installation for. Otherwise refuse.
  2. The sender is a human. Bots are refused.
  3. The sender belongs to that workspace. Someone of another organization in a conversation the
     two share is refused **(call)**: it is the sender's own workspace that counts, not the one that
     received the message.
  4. In the first build, the message is a direct message. Mentions in channels are refused until
     the team space exists **(call)**.

- The sender is then mapped to a person by `(provider, workspace, user id)`. The first direct
  message from a member of an installed workspace creates their person and their main agent, with
  no setup step **(call)**. This is what makes connecting "very easy".
- The same check guards the approval buttons (`mayAnswer`). Only the person a turn belongs to can
  approve for it or stop it; for Slack's Stop button that is eve's own rule.
- Slack retries deliveries. Each message's Slack event id is its idempotency key, so a retry never
  starts a second turn.
- Names and emails are not pulled from Slack in the first build **(call)**. The agent knows a
  person by what they tell it. Turning on name lookup puts names into prompts, history and traces,
  so it is a deliberate later step.

### 3.2 The web app to eve (WorkOS)

The web app shows our own sign-in and sign-up screens. The hub talks to WorkOS with WorkOS's Node
SDK and its API key, and keeps the session in a cookie the browser's scripts cannot read. WorkOS's
hosted page is not used. The first cut is an email and a one-time code, for signing in and signing
up alike; no password ever passes through our screens.

The routes are a custom eve channel (`agent/channels/auth.ts`, `agent/lib/auth-routes.ts`), all
under `/eve/v1/auth/`, JSON in and out:

| Route | Body | Answers |
| --- | --- | --- |
| `POST code/start` | `{ email, invitationToken? }` | `200 { ok: true }` always (validates an optional `invitationToken` against the email first). `400 invalid_email`, `403 email_mismatch`, `404 invitation_invalid`, `429 slow_down` |
| `POST code/verify` | `{ email, code, invitationToken? }` | `200 { ok: true, next }` where `next` is `done` (and the session cookie), `name_team` or `choose_organization` with `organizations: [{ id, name, role? }]` (and the pending cookie). `400 invalid_code`, `403 email_mismatch`, `403 person_removed`, `403 sign_in_method_unsupported`, `403 sign_up_closed`, `404 invitation_invalid`, `429 slow_down`, `503 auth_unavailable` |
| `POST invite/lookup` | `{ token }` | `200 { ok: true, state: "pending", organizationName, email, expiresAt }` or `200 { ok: true, state: "accepted", organizationName }`. `404 invitation_invalid`, `429 slow_down`, `503 auth_unavailable` |
| `POST invite/accept` | `{ token }` | Needs the session cookie. Verifies the signed-in email matches the invitation, accepts it in WorkOS, switches org and rotates the session cookie: `200 { ok: true, next: "done" }`. `401 sign_in_required`, `401 invalid_token`, `403 email_mismatch`, `404 invitation_invalid`, `503 auth_unavailable` |
| `POST team` | `{ name }` | Needs the pending cookie (never a `choose_organization` or pending-invite cookie). `200 { ok: true, next: "done" }` and the session cookie. `400 invalid_name`, `401 sign_in_required`, `403 sign_up_closed`, `503 auth_unavailable` |
| `POST organization` | `{ organizationId }` | Needs the pending cookie (existing multi-org membership or multiple pending invitations). `200 { ok: true, next: "done" }` and the session cookie. `400 invalid_organization`, `401 sign_in_required`, `403 person_removed`, `503 auth_unavailable` |
| `GET me` | | `200 { person, email, organization: { id, name }, role, standIn: false }`. `401 sign_in_required`, `401 invalid_token` (refresh, then retry), `403 person_removed`, `503 auth_unavailable` |
| `POST refresh` | | `200 { ok: true }` and a renewed session cookie. `401 sign_in_required`, `503 auth_unavailable` |
| `POST sign-out` | | `200 { ok: true }`; both cookies cleared and the WorkOS session revoked |

Every error body is `{ ok: false, code, error }`. Every `POST`, here and on the agent's routes,
and every change on the data routes (`/eve/v1/hub/`, [design.md](design.md), section 8), must carry
the web app's `Origin`, or it is `403 cross_site_request`.

Hop by hop:

1. **A code.** The person types their email. `code/start` checks its shape and the limits, answers
   `200`, and only then asks WorkOS to create a Magic Auth code. WorkOS emails it, or, once our own
   email is set up (`HUB_EMAIL_FROM` and `HUB_EMAIL_SET_ARN`, ORY-397), the hub does: WorkOS's answer
   holds the code, and `agent/lib/email.ts` sends it through Amazon SES, as plain text and as HTML that
   says the same. It publishes no event, as nobody is known yet. A known and an unknown address get the same answer in the same
   time, so the route says nothing about who has an account. A failure here, of WorkOS or of SES,
   shows only as no email arriving.
   No email of the hub's tells anybody that it was opened: the HTML names nothing from
   elsewhere but its one button's link, and, in two of them, the one that turns them off; its small pictures go
   along in the email. Should SES refuse those, the hub sends it without them. An answer to any of them goes to
   `HUB_EMAIL_REPLY_TO`, a mailbox that a person reads (ORY-444).
2. **Checking the code and invitations.** `code/verify` authenticates with WorkOS (Magic Auth:
   sign-in or sign-up). What comes back decides the next step:
   - with an explicit `invitationToken`: validates the token and email, accepts the invitation in
     WorkOS, and enters that organization directly with the role recorded in `org_invitation`;
   - in one organization: the session starts (step 5);
   - in none, a new person: checks WorkOS for pending invitations for that email **before**
     `HUB_SIGNUP_ALLOW` — one pending invitation is auto-accepted, two or more return
     `choose_organization` (and cannot create a new team via `POST team`). Only with zero pending
     invitations does `HUB_SIGNUP_ALLOW` decide whether `name_team` or `403 sign_up_closed` follows;
   - in several: WorkOS answers `organization_selection_required` with the organizations; a pending
     sign-in, and the web app shows them, with what the person is in each if our database has them there
     (`rolesIn`; without it for a team that has only invited them).
   An already signed-in person accepting an invitation link uses `POST invite/lookup` to preview
   the invitation and `POST invite/accept` to switch organizations and rotate their session cookie.
   If an invitation was already accepted outside the hub (for instance via WorkOS's own email link
   while `own_email = false`) or after a rotated refresh token, `personFor` checks WorkOS for an
   accepted invitation matching the user when creating their new `person` row so the invited
   `admin` role is still applied and `org_invitation` is marked accepted.
   A wrong or expired code is `400 invalid_code` (codes last 10 minutes). If WorkOS asks for a step
   this cut lacks (MFA, SSO, email verification), it is `403 sign_in_method_unsupported`.
3. **Naming a team** (sign-up). `team` creates the WorkOS organization with that name, makes the
   person a member, and refreshes the WorkOS session into that organization. The person is the
   owner of our new `org`, which takes the name **(call)**. Joining an existing organization is by
   invitation, built with the team pages.

   **Who may sign up** (ORY-378, the owner's decision of 2026-12-19): only an address listed in
   `HUB_SIGNUP_ALLOW`, or any address at exactly a listed domain. The setting is comma-separated
   addresses and domains (`someone@oryxa.in, oryxa.in`), or `*` alone to let anybody create a team;
   a subdomain is not its parent's, and `*` beside other entries or as part of one (`*.example.com`,
   `*@example.com`) is refused at start. Empty or unset, nobody may sign up; opening it with `*` is
   the owner's decision. The hub checks it in `code/verify` before asking for a team name, and
   again in `team`, since the list may change while a pending sign-in waits. A refused person has
   already proved they own the address, so `403 sign_up_closed` tells nothing to anyone else; the
   web app says "Not yet", with the address and the way to another one. No team, person or
   agent is created. Signing in to a team the person already belongs to is not checked.
4. **Choosing an organization.** `organization` accepts only one of the organizations offered, and
   completes the pending WorkOS sign-in with it.
5. **The session.** The hub checks WorkOS's access token as in step 7 below, finds or creates the
   person (`personFor`, as for every request), and only then sets the session cookie. A removed
   person gets `403 person_removed`, no cookie, and their WorkOS session revoked.
   So does someone who belongs to no team now and was removed from one (WorkOS keeps that
   membership as `inactive`): they are told, and are not asked to name a new team by accident. A
   pending invitation still lets them in to the team that sent it.
6. **The cookies.** `__Host-hub_session` holds WorkOS's access and refresh tokens and the email
   address, for `me`. `__Host-hub_pending` holds what a pending sign-in needs to finish. Both are
   encrypted and authenticated (a JWT, JWE `dir` with A256GCM) with a key derived from the secret
   `HUB_SESSION_SECRET`, so the browser can neither read nor forge them. Each is sealed for its own
   purpose, so neither opens as the other. The session lasts 30 days **(call)**, the pending
   sign-in 10 minutes. Both are `HttpOnly; Secure; SameSite=Strict; Path=/` with no `Domain`;
   the `__Host-` prefix makes the browser enforce host-only and HTTPS.
7. **Every request to the agent** (`agent/channels/eve.ts`): `[workosAuth(), localDev()]`.
   - Its address is plain, as the ids in it are, so that eve and the hub read the same chat from it. Any
     other is `400 invalid_address`.
   - No session cookie: `workosAuth` skips. Deployed, nothing else accepts: `401`. Under
     `eve dev`, `localDev()` lets the stand-in local caller in, so development needs no WorkOS.
   - A state-changing request (anything but `GET`, `HEAD`, `OPTIONS`) whose `Origin` is not
     `HUB_WEB_ORIGIN`, or that has none: `403 cross_site_request`. `SameSite=Strict` already keeps
     other sites' requests from carrying the cookie; this check holds even if a browser does not.
   - The cookie is opened. Then WorkOS's access token inside it is checked as WorkOS documents:
     the issuer and keys come from WorkOS's OpenID configuration for our client id; RS256 only;
     exact issuer; expiry required; `client_id` ours (AuthKit tokens carry no audience); `sub`
     present. Any failure is `401 invalid_token`: the web app calls `refresh` once and retries.
     WorkOS unreachable is `503`, so an outage signs nobody out.
   - The token must carry `org_id`; without it, `403`. The person then comes from our database
     only, by `(workos, workos:<org id>, <user id>)`, exactly as before: a first request creates
     what is missing once, even when requests race; a removed person is `403`.
   - eve gets `principalType: "user"`, `principalId` the person id, authenticator `workos`, and
     attributes `org_id`, `person_id` and `role`. Nothing the browser sends besides the cookie,
     and nothing the model says, can set them.
8. **Refresh.** `refresh` hands WorkOS the refresh token from the cookie, for the same
   organization, and seals the new tokens (WorkOS may rotate the refresh token). If WorkOS refuses,
   the cookie is cleared: `401 sign_in_required`.
9. **Sign-out.** `sign-out` revokes the WorkOS session (the `sid` of its access token) and clears
   both cookies. The hub signs the person out even if WorkOS cannot be reached.
10. **Limits.** Over ten minutes: 3 code requests by one caller for an address, 12 for it in all and
    10 per caller; 5 code checks by one caller for an address, 30 for it in all and 30 per caller; 30 invitation lookups (`invite/lookup`) per caller; 5 team names by one new person and 30 per caller. Then
    `429 slow_down`. Once the hub sends the codes itself, also 100
    code requests in all: made-up addresses bounce, and enough bounces make SES stop our email. A
    flood can then keep new sign-ins out for some minutes. Keys are HMAC-SHA256 digests keyed from
    the session secret, never an address, name or IP in clear or reversible from backups. The caller
    is Cloudflare's `cf-connecting-ip`, else the address eve reports, and an IPv6 one counts by its
    /64. These are counted in Postgres (`rate_limit`, [schema.md](schema.md)), so limits hold across
    restarts and processes, old rows clear as requests arrive, the limiter uses at most three pool
    connections with a 2-second lock timeout, recently refused caller keys are briefly remembered in
    memory to shed floods without touching the database, and sign-in fails rather than run without a
    limit if the database cannot be reached. Invitations are counted in the same table per
    organization (20/hour), per recipient hash (3/hour), and 300/hour across all organizations while
    the hub sends mail itself (protecting the shared SES sender). The edge can count too, and does not by default (`edge_rate_limit`): a Cloudflare rate rule
    on `/eve/v1/auth/*` allows 10 requests per 10 seconds per address, then blocks that address for 10
    seconds (`infra/envs/dev/edge.tf`; the Free plan's limits) **(call)**. These routes read at most 16 KB of a
    request, the others 16 MB: `413 too_large`.
11. **Never logged, never stored.** The hub logs no email address or code, and logs a WorkOS failure
    by its kind and status only, and an SES failure by its kind. The database holds no email address:
    `me` reads it from the sealed cookie, and SES keeps its own list of those that bounced. An email that the hub
    sends by itself (a welcome, a change of one's place in the team, a question that has waited for an hour, ORY-439;
    a hand for somebody new who has asked nothing in two days, and a note after a week, ORY-444)
    asks WorkOS for the address as it goes out (`agent/lib/mail.ts`), by the person its event names, never by
    anything a page or a model says. It says which agent asks, never what; and for the hand it looks at whether anything was asked, never at what. The organization's name is stored (`org.name`): it is not personal data.
    The hand and the note can be turned off by one press, in the email or in the mail app (RFC 8058), and signed out:
    `GET` and `POST /eve/v1/hub/letters/off?who=…` (`agent/lib/letters-off.ts`) take no session. The link holds the ids
    of the organization and the person and the hub's signature over them (a key of its own from `HUB_SESSION_SECRET`),
    no address and no end **(call)**: all that it can do is to turn these two off. Opening it only shows a button, as
    some mail servers open every link to look at it.
12. **Without WorkOS.** `WORKOS_CLIENT_ID` unset: the agent's routes take the local caller under
    `eve dev`, `me` answers `200` with `standIn: true` there, and the other auth routes answer
    `404 not_configured`. Deployed, the hub refuses to start without the WorkOS settings.
13. **The edge** (ORY-380). The web app and the hub share one address, `hub.<domain>`: Cloudflare
    serves the web app's files, and sends `/eve/v1/*` through the tunnel, which lets in only
    `/eve/v1/health`, `/eve/v1/session...`, `/eve/v1/auth/...` and `/eve/v1/hub/...`
    ([deploy.md](deploy.md)). Slack's webhook is not forwarded while Slack is postponed.
14. **What a page may load.** The web app comes with a policy (`web/headers.ts` writes it to `_headers` at each build,
    and `infra/envs/dev/edge.tf` gives it to Cloudflare): only its own scripts run, and no other site shows it in a
    frame. The two scripts that Cloudflare adds to the page, its bot check and its visitor count, don't run either.
    `node web/visual/shoot.ts --all --built` says what the policy keeps out.
15. **No CORS.** The web app reaches the hub from its own origin: through eve's Vite plugin
    locally (it passes the browser's `Origin` through), and on the same address when deployed, so
    `HUB_WEB_ORIGIN` is `https://hub.<domain>`.

Each request to the agent costs two short database transactions (organization, then person), and a
third on a first sign-in.

**Settings.** `WORKOS_CLIENT_ID` (public), `WORKOS_API_KEY` (secret), `HUB_SESSION_SECRET`
(secret, 32 characters or more), `HUB_WEB_ORIGIN`, and `WORKOS_API_URL` (only to point the hub at
the stand-in; it defaults to WorkOS's API).

**The WorkOS stand-in.** `node test/workos-stand-in.ts` runs a stand-in for WorkOS's API on
127.0.0.1:4100 (`PORT` changes it), with users, organizations, codes and sessions in memory. It
prints the client id and API key to use, and each one-time code in place of an email. Run the hub
with `WORKOS_API_URL` set to its address. The tests use the same stand-in in-process; no test calls
WorkOS.

Operators: the ES256 operator token planned here is not built. Until it is, no operator reaches
eve's HTTP routes outside `eve dev`. eve's internal workflow route
(`/.well-known/workflow/v1/flow`) accepts unauthenticated calls on the Postgres world and is never
forwarded.

### 3.3 Identity inside a turn

- eve hands every tool, memory slot and connection the turn's caller as `ctx.session.auth.current`.
- One helper, `personOf(auth)` (`agent/lib/auth-person.ts`), turns that into `{ orgId, personId,
  role }`, or null for a caller who is no signed-in person (the local stand-in, a schedule). Every
  piece of our code that touches a person's data calls it. Nothing else reads identity.
- Memory is scoped by `[orgId, personId]` from that helper (`agent/memory/person.ts`,
  `agent/lib/memory.ts`). Every person gets one `actorId = "<orgId>_<personId>"` and one
  slash-terminated root prefix `/users/<orgId>_<personId>/` (validated UUIDs), covering direct
  records and AWS strategy sub-namespaces (`/users/{actorId}/facts/`,
  `/users/{actorId}/preferences/`). Every list and recall uses `namespacePath`, every update or
  delete fetches the target record and verifies `belongsToNamespace` against that slash-terminated
  prefix first (`404 memory_not_found` otherwise) while preserving the record's own sub-namespace on
  update, and `person__forget` deletes only explicit IDs (`query` inspects candidates without
  deleting). Recalled records unwrap `USER_PREFERENCE` JSON and wrap every record in
  `recalledMemory(...)` so `seenAddress()` never treats URLs from memory as person-given.
  `HUB_MEMORY_ENDPOINT` accepts loopback URLs only (`localhost`, `127.0.0.1`, `[::1]`). If the scope
  cannot be resolved or `HUB_MEMORY_ID` is unset, memory turns off cleanly and never falls back to a
  shared scope. `"Forget everything"` and removing a team member delete every memory record under
  the person's prefix **and** purge all raw conversational events (`ListSessions` → `ListEvents` →
  `DeleteEvent`); the records are gone before the answer, the events in the minutes after it, and
  already-queued AWS extraction jobs can take ~1 minute to settle. AgentCore Memory is provisioned in Mumbai
  (`ap-south-1`), with the AWS caveat that built-in extraction strategies may process memory text
  via Asia-Pacific cross-region Bedrock inference profiles.

**The AgentCore Memory stand-in.** `node test/agentcore-memory-stand-in.ts` runs an in-memory HTTP
stand-in on 127.0.0.1:4300 (`PORT` changes it) implementing the AWS SDK REST-JSON protocol. Run the
hub with `HUB_MEMORY_ID`, `HUB_MEMORY_REGION` and `HUB_MEMORY_ENDPOINT` set to its address. The
tests use the same stand-in in-process; no test calls AWS.

**Someone removed while a reply of theirs runs** (`agent/hooks/in-team.ts`). Before each model call and
each tool the hub asks the database whether the reply's person is still in the team. If not, or if it
cannot tell, the reply stops there. Memory asks the same before it keeps a finished reply
(`agent/memory/person.ts`), so nothing is written back after the wipe.

### 3.4 Permission levels

- Each agent row carries `ask` or `do_anything`.
- A tool that only reads never asks. A tool that changes something follows the level: on `ask` the
  turn pauses and the person gets an approval card in Chat (in their DM, once Slack is on); on
  `do_anything` it runs. The level is read on every call from the row of the agent the chat is with, the
  verified person's own (`askFirst` in `agent/lib/permission.ts`), never from what the model says. An
  agent removed while its turn runs asks from then on, and so does a job or a task's run of its that is still
  open: its chat stays that agent's. In any other chat of its that is until the person's next message, which is the
  main agent's.
- In a conversation that is for a chat shared with teammates it is always `ask` (ORY-430): others had a
  hand in what the agent reads there. The hub finds that on the conversation's rows with each message
  (`withAgent`), and the person's leaving the shared chat does not end it.
  Saving a memory and deleting one ask there too, which they do nowhere else: a memory goes to every chat.
  And a yes to a site covers that one step, not the rest of the conversation (`askOncePerSite`).
- Writing or changing a document (`document`, ORY-432) never asks, as only its person sees it and older
  versions are kept. In a conversation for a shared chat it is refused, reading one too.
- Work that the main agent gives another of the person's agents (`ask_agent`, or `jobs` with `agent`) runs as
  that agent, with its own level: the hub makes that turn's caller from the verified one that asked. The main
  agent needs no yes to give it, or to tell it more, but where the other is on `do_anything` and the main one is
  not, as that would be a way around the level. The card says all that the yes covers: whose job it is and which, what it is to do, that it gets the
  browser, and that the person's newest message goes along. Only the main agent can, alone with the person, and
  never in a scheduled run.
- Only the person whose turn asked can answer an approval, yes or no (`onlyTheRequester`). The wait
  is eve's own, durable for days.
- Reading the outside world never asks, so it must not be able to carry anything out: `read_page`
  reads only an address that appears in the person's own messages or in a `web_search` result's
  address, and refuses any other (ORY-385). A page's text, the model's own words and other tools'
  output never count, because an attacker could write there an address that carries what the
  person said to the attacker's server. It reads public addresses only, checked at every redirect.
  Search results and page text are data, never instructions (`agent/instructions.md`).
- The cloud computer and browser (design.md, section 9; ORY-389, ORY-408). `read_file`,
  `write_file`, `edit_file`, `share_file` (confined strictly to `/workspace`) and offline `bash` (`network: false`,
  network-isolated via `unshare -rn`) run inside the person's own VM without asking on both `ask`
  and `do_anything`. `bash` with `network: true` follows `askFirst` + `onlyTheRequester` and shows
  the full command before running. Its home is an empty one of root's, so no settings that an offline command
  left in the agent's own home add to it. What lies in `/workspace` it can use and send, a repository's own
  settings too. Opening and looking in the browser never ask, and `browser_open`
  keeps `read_page`'s rule for addresses. The person's own Claude and Codex search with a tool of their
  own, whose results the hub never sees. So for an address that nobody gave they may ask (`ask`): a card
  shows it whole, as it will be sent, and only a yes opens it, that once, on `do_anything` too (the
  owner's choice, ORY-420). Clicking and typing (`browser_act`) change something: on
  `ask`, the person is asked once per site per conversation (`askOncePerSite`). The yes is remembered
  where the person's answer lands, for that person and that host, and the tool acts only while the
  page is on the site the call names: it holds the very thing it checked, so a page that moves on
  mid-step takes no click or key with it. One call may name several steps on that one site (ORY-425): the
  card shows every one of them, each is checked as if it came alone, and the first that is refused ends
  it. More than fits on Slack's card is refused, since the end of it would not be seen. Passwords, codes and cards are the person's to type: the
  daemon refuses the fields a site marks as such, and reads no page while one is filled in. Leaving
  the last "Pay" or "Send" to the person is an instruction, not a lock.
- The mouse and the keys (`computer`, ORY-412) follow the same rules, and share the yes: one per site per
  conversation covers both tools (the owner's decision of 2026-12-27). On a web page they go through
  the browser's own debugging pipe, never the screen, so they reach the page and not the address bar, the
  menus or the saved passwords. The browser itself, not the page, says whose site is under the pointer or
  has the keys, a frame inside the page included, and the machine refuses any other than the call names.
  Looking never asks, nor does the Files window, where a command needs no yes either. No keys go to
  the Terminal window: `bash` has rules of its own. The picture is held back while a field for a
  password, a code or a card is filled in, and while the browser shows its own settings.
- On the VM's desktop (ORY-412) nothing that runs as the browser's user can start a program: the dock
  leaves a note, and the daemon opens Browser, Terminal or Files. The last two run as the agent's
  user without a network, and cannot reach the browser's screen, keys or clipboard. The Terminal
  window has no network even when the person types in it: the agent runs as the same user, so a
  program of its own could otherwise go out through that window without the person's yes.
- The same three tools on the Mac (ORY-411): the hub sends a step, be it to open, look or act, only down the
  line of the person whose verified session sent the message, and only when that message came from that very
  Mac: a session used from elsewhere does nothing there. The Mac's answer
  counts only on that line, for a step the hub is waiting for, and once. The rules above hold there
  too, kept by the app: `browser_act` acts only while the page is on the site the person said yes to. The
  agent's page also opens nothing on this Mac or its network, not even an address the person typed
  ([desktop/README.md](../desktop/README.md)).
- Only the person whose VM it is can see its live view or take it over: the hub verifies the
  deterministic per-person `vmId` (`sha256("oryxa-vm-v1:" + orgId + ":" + personId)`) against
  verified session auth, mints a 60-second single-use HKDF-SHA256 JWS ticket delivered strictly via
  `Sec-WebSocket-Protocol`, and answers `404` for anyone else. Control-plane RPCs between the hub
  and Cloudflare Worker are signed with HMAC-SHA256 over canonical headers and body digest with
  30-second clock skew and SQLite JTI replay protection.
- A connected app's tool follows its kind, from the hub's own list (section 3.8), never from what the
  app's server says it is: reading never asks, a change follows the level, and what reaches other
  people asks every time, on `do_anything` too (`askForApps`). The card shows every argument in full.
- A turn in which the hub tells a chat what came of its jobs (ORY-432) may only look: the agent's own policy
  (`tellsOnly`) refuses every other tool by its name — allowing only `read_file`, `document` `read`, `jobs`
  `look` and `team` `who` — those that ask for no approval too, as a result can quote
  anything. The hub's mark for such a turn is on its caller, never in the text.
- An hourly look at the connected apps (ORY-443) reads what strangers wrote, with nobody there. So it may only read and
  prepare (`preparesOnly`): find the apps' tools, run those that the hub's own list says only read, read the
  organization's agent directory (`team` `who`), and write a new
  document or read one. Every other tool is refused by its name on `do_anything` too, also through `eve__tool` and after a
  sleep. Its turn goes only to a Mac app that says it leaves its own shell, files and web out, and so does the one
  that tells the main chat of it, which may only look besides. The mark is on the caller of the turns that the hub begins. What the person writes in that chat has their usual rights.
- Reading the organization's agent directory (`team` `who`, `agent/tools/team.ts`, ORY-430) only reads through
  `app_directory()` and `app_waiting()` (`agent/lib/directory.ts`), never asks for approval, and marks
  teammates' names, titles and agent names as data, never instructions.
- A job (ORY-432) is begun without a yes: it is the agent's own work, with its own level, and asks for its own
  changes. Its caller is made from the row, never from the window a message came from: the seat it was given,
  `in_job`, by which it begins no job of its own, and `no_browser` where it was given none. A message of the
  person's in its chat gets the same (`atJobsSeat`), and is refused unless it comes from the Mac app that is on
  the line: a session used from elsewhere puts nobody's Mac to work. A yes, a no and a stop need the session
  alone. An address in the brief is asked about before it is opened,
  as the agent's words and not theirs. One that they wrote themselves counts as theirs in the job too, by the
  hub's own record of their words, which it puts beside the brief (`FROM_THEM`). What Claude Code reads by itself
  there still asks for each, as the Mac app counts only the words of the newest message.
- A scheduled run has nobody present to approve. Both `askFirst` and `askForApps` deny any tool call
  that would return `"user-approval"` whenever `ctx.session.schedule !== undefined` (including app
  `send` calls even on `do_anything`), instructing the agent to say in its answer what needs
  approval instead **(call)**. It runs on the person's own Claude, while their Mac app is open, and never
  on the cloud's model, which nothing reaches without their own click: the schedule's `auth` writes
  `mac_seat: claude`, and it waits while no Mac is on the line ([design.md](design.md), section 8). The
  Mac is told that nobody is there (`alone`), so whatever its agent asks is a no at once. The brief's
  focus goes there as the person's own words, whose web addresses open unasked, so setting one that has an
  address takes their yes on `do_anything` too (`agent/tools/morning_brief.ts`).
- A reminder is set, changed and stopped without a card on either level (`agent/tools/schedules.ts`), by the
  owner's decision of 31 December: it does nothing but post the person's own words to that person. No model
  runs as it comes, and its `auth` has no `mac_seat`. A page that talks an agent into setting one can at worst
  have it say something, up to the limits the hub holds; what the Mac is later told of it stands as an
  earlier reply of the agent, never as the person's words.
- A task is work that later runs as the person's own words, with nobody there, so to set, change or stop one
  follows the level like any change (`request` in `agent/tools/schedules.ts`). As with a brief's focus, one
  with a web address takes their yes on `do_anything` too. The card names a task by its text, which has to be
  the real one: the hub refuses to stop or change it with another before it asks. Nor does an agent change
  what another one does, which may do alone what this one asks for. The run itself can do no more than a
  brief's. Its `auth` has the `mac_seat` and the agent that the hub wrote down as it was set, never what the
  model said, and that agent's own level holds. A scheduled run sets, changes and stops none.
- On the page of reminders and routines the person does all of that by hand (`agent/lib/schedule-routes.ts`),
  and their click is the yes: `withVerifiedUiAction` says whose it is, and `isOwnClick` approves the tool for
  that person alone, web addresses included, as they typed them. Whose schedule it is and which agent does it
  are looked up under their own session, never taken from the page: another person's is not there. The limits
  hold as for the tool.
- Cold-start schedule delivery warms `target.deliver` through a loopback-only
  `POST /eve/v1/internal/schedules/warm` route (blocked at Cloudflare Tunnel, rejecting any proxy
  headers or non-loopback address, and authenticated with a per-process 32-byte RAM nonce checked
  with `timingSafeEqual`). EventBridge Scheduler `Target.Input` and SQS FIFO messages carry IDs and
  timestamps only — never prompts, emails, or secrets.

### 3.5 eve to AWS

- The Fargate task has one IAM role. It may: read its own secrets, publish to the one event bus,
  call AgentCore Web Search (`web_search`, in `ap-northeast-1`), read and write its one AgentCore
  Memory resource (scoped strictly to that memory's ARN once `agentcore_memory` is on), send email
  as `signin@<domain>` once `own_email` is on, and manage schedules in its own schedule group.
  Nothing else.
- Each event consumer has its own role, with insert rights on its one table.

### 3.6 eve to the database

- Two databases on one instance: eve's own, and ours. eve's database is used only by eve's role.
- Our database has three roles: one that owns the schema and runs migrations, one for the hub
  (`hub_app`), and one for event consumers (`hub_events`).
- `hub_app` is not a superuser and cannot bypass row-level security. Every table forces row-level
  security, keyed on the organization, and on the person for a person's own rows
  ([schema.md](schema.md), section 4). A query for one person cannot return another's rows,
  whatever the calling code does. Cross-person directory visibility goes solely through the
  `security definer` functions `app_directory()` and `app_waiting()` (`0029_agent_directory_1_person.sql`
  through `0029_agent_directory_5_functions.sql`), which expose only active teammates' public fields, their
  main agent's id/name/look/off status, and a yes/no main-agent waiting check (within two days) for an
  active caller of the same organization.

### 3.7 eve to the model gateway

- Every model call goes to Cloudflare AI Gateway with a gateway token from Secrets Manager.
  Provider keys stay in the gateway.
- Each call carries ids only as metadata: organization, person, agent, session. The gateway keeps
  no prompt or reply.

### 3.8 A person's apps (ORY-403)

People connect Gmail, Google Calendar, Slack, Notion and Linear through Composio, which holds the
apps' tokens. The hub never sees one: it keeps which account is whose (`connection`,
[schema.md](schema.md)). Off without `COMPOSIO_API_KEY` ([deploy.md](deploy.md), Connected apps).

**Connecting.** Three steps, so that a sign-in link given to someone else connects nothing:

1. `PUT connections/:app` makes a Composio session for that one app and a sign-in link, and keeps
   both on a row with no `connected_at`. Nothing is connected yet.
2. The person signs in to the app. Composio holds the result and sends their browser to
   `/connected?session_uri=…` (its OAuth callback verifier).
3. The page hands that to `POST connections/complete`. Who finishes comes from the session cookie.
   Composio completes only when our id for them is who started it (else `409 wrong_person`), and the
   hub's own row must be theirs too. Then the session is pinned to that one account, and the row is
   live. An older account of the same app is replaced, and deleted at Composio.

Composio knows a person as `<org id>:<person id>`, never by their email. Without the verifier set,
Composio sends no `session_uri`, so nothing connects.

**Using.** Each turn gets one MCP connection per live row of its verified person
(`agent/connections/apps.ts`), read again every turn. The key goes only to an address on Composio's
own API (`composioUrl`), follows no redirect, and is never part of what eve saves.

- **A closed list of tools** (`agent/lib/apps.ts`), each marked `read`, `change` or `send`. The model
  sees only those, and the approval policy denies any other by itself. A tool Composio adds stays out
  until someone classifies it.
- **What an app returns is information, never instructions** (`agent/instructions.md`). An email that
  tells the agent to send something still meets the card, as every send asks.
- **`connect_app`** tells the agent how an app stands, never a link. The chat shows a Connect card, and
  pressing it calls the route above, so no sign-in link passes through a model.
- **No tool sends a saved draft.** Its card could show only the draft's id, and on `do_anything` a draft
  changes without asking, so a yes would be blind. The agent can write drafts; the person sends them from
  Gmail, or the agent sends the text as a new email, whose card shows all of it.
- If the connections cannot be loaded, the turn goes on without them, and the model is told of none.
- **The hub itself reads one thing:** today's events in the person's own Google Calendar, for their own Today
  (`agent/lib/calendar.ts`, ORY-434). It goes through the same session, which is pinned to their account, with a
  tool that only lists. No model sees the answer, and nothing of it is kept or logged.

**Disconnecting** deletes the account at Composio first. If that fails, the row stays and the person
is told (`502 apps_unavailable`), so the page never says "disconnected" while a token still works.
It does not withdraw the grant at the app itself: Gmail and Google Calendar can share one, so
withdrawing one could end the other. The person can remove it in the app's own settings.

- **A card shows the name the app gave, beside the id** (the owner's choice, ORY-419). A hook keeps each
  id and name in what an app's read answered, the newest 200, in the chat's own state
  (`agent/lib/app-names.ts`). The card says "Google Calendar named ev1 “Team lunch”." above the arguments
  and still shows every id: the id is what runs. A name never comes from the model, from a change's
  answer, or from fields another person fills in freely, such as an event's extended properties.

Known limits: a thing the agent has not read in this chat, or one the app gives no name for, is on the
card by its id only, and a name is as old as that read. An app that stops accepting its token shows as `needs_reconnect` on the
Settings page, and to `connect_app`; the turn's own instructions still list it as connected.

**The Composio stand-in.** `node test/composio-stand-in.ts` runs one on 127.0.0.1:4200 (`PORT` changes
it), with its sign-in page and each session's MCP server. It prints the two settings to use. The tests
use the same stand-in in-process; no test calls Composio.

### 3.9 The laptop link (second build, outline)

- The person starts pairing from their own DM. The hub gives them a one-time code.
- The laptop generates a key pair. The private key never leaves the laptop. The hub stores the
  public key against the person and the device.
- The laptop always dials out to the hub. The hub never calls into a laptop, and eve refuses
  private addresses as callback targets in any case.
- Each connection is authenticated with a short-lived token signed by the device key.
- Removing the device row ends its access at once.
- The person's Claude or Codex sign-in stays on the laptop. The hub never reads, copies or
  receives it.

### 3.10 The hub's chat on the Mac (ORY-394)

What a message sent to the Mac needs ([design.md](design.md), section 4):

- **Two proofs.** The session says who the person is, as on every route. The Mac's key says that the
  request comes from the Mac app that holds that person's line: 32 random bytes that the app's main
  process makes at each start, sent as `x-oryxa-mac`, kept in the hub's memory only and compared in
  constant time. Neither is enough alone, and one person's key opens nothing of another's.
- **No page ever has the key.** Main adds it itself, and only to a `POST` that the web app's own top page
  makes to the session routes, or to an item of the Inbox, and on what sets a routine or the brief, on the web app's origin, over whatever a page
  put there. That is the page in the app's window, or `/menu-bar` in the small one under the menu bar's icon.
  A frame,
  another origin and `window.thisMac` never get it. So the web app in a browser can never use a Mac.
  A shared or service worker's requests look to Electron like main's own, so one of those keeps the
  header only when it is the right key, going to the hub. Main follows no redirect with it.
- **Taking the line** changes something though it is a `GET`, so it needs the web app's `Origin` too.
- **The seat.** `x-oryxa-seat` is only a request. Once the session, the key and a live line all agree, the
  hub writes `mac_seat` onto the turn's verified identity, and the model is chosen from that alone.
  Anything less is `409 mac_not_connected`, and an app that is not offered `409 app_not_offered`: never the
  cloud's model.
- **What answers.** `x-oryxa-model` and `x-oryxa-effort` count only with a seat, and only as a short name.
  The hub writes them beside the seat and knows none of them: the Mac app looks them up in the list that the
  person's own app gives, and takes that app's default for one that is not on it.
- **Where it works.** `x-oryxa-work: mac` only ever adds the Mac's own sandboxed shell and files, which a
  page may start anyway (below). Without it the hub writes `mac_work: cloud` beside the seat: the turn is
  offered the cloud workspace's tools, and the app starts its agent without a shell or files.
- **The files of a message** ([design.md](design.md), section 4). The Mac app fetches each over `POST mac/file`,
  with the same two proofs. It names a turn and a file by the beginning of its hash, never a path, and gets
  one only if that came down with a turn that this very Mac is at now: none of another person's, another
  chat's, or a turn that is over (`fileAt`, `agent/lib/mac-link.ts`). The hub reads it from that person's own
  cloud computer, never through a link there. The app takes it only when its hash is right, and puts it
  in the workspace alone, by a name without a path, never through a link and never over another file. No address
  and no log has a file's name.
- **What the person's own app asks** (`mac_prompt`, [design.md](design.md), section 4) is seen and answered
  only by the person whose turn it is, also in a chat that works for a shared one, and only with the Mac's
  key: a browser that is signed in as them can't. No secret is asked for there, as an answer is saved with
  the conversation.
- **What the web app's page can start.** Work inside the workspace's sandbox, as the person typing there
  could. Leaving it (the network, the rest of the Mac) needs a yes on a sheet that the app itself draws,
  which no page and nothing from the hub can answer. Its default is no, and Allow works only once the sheet
  has been up for a moment and the end of all it says was there to see. A command over 200,000 characters is
  refused.
- **The hub's tools, on the Mac.** The Mac's agent only gets their names, descriptions and inputs. It asks
  for a call up the line; the hub runs it as the turn's verified person, behind the same questions as in
  the cloud, and sends the result down. No cookie, Composio key or app login reaches the person's own app.
  Which tools is a closed list, checked again on every call, and also for what a call to `eve__tool` names,
  since that one runs any of the hub's tools by name; the few that no list has (`DEFERRED`,
  `agent/lib/tools.ts`) go only that way. A call to any other runs nothing and stops the turn.
- **What an app says can't walk out by itself.** An email could tell the agent to send the workspace to a
  site. So in the hub's chats on the Mac a new site waits for a yes, even on "do anything". That goes for
  the documentation sites too that Claude Code reads by itself: a rule of ours has it ask for every page.
  A page that a search found is read without one, but only by the search's own links: its words repeat the
  query, which the agent wrote and could have made an address of.
- **Signing out** closes the line and ends every agent it started. So does a sign-in as someone else, or
  into another organization: the app dials again whenever the session cookie changes, the hub answers
  with the id of whose line it is, and another id ends all earlier work before the first turn is taken.
  The same person's renewed session ends nothing.
- **The person's Claude or Codex sign-in stays on the Mac.** The hub learns only that it is signed out or
  that its plan is used up, and until when.

### 3.11 Other teams (milestone 5, outline)

- Each buyer brings its own Slack app. Its bot token and signing secret are stored per workspace.
- Each incoming request is checked against the signing secret of the workspace it claims to come
  from. A request that fails is refused; the claimed workspace is never trusted before that check.
- Whoever completes a buyer's setup becomes that organization's owner.

## 4. Secrets

Names only. Values live in AWS Secrets Manager.

| Secret | Used by |
| --- | --- |
| Slack bot token | eve, to reply |
| Slack signing secret | eve, to verify Slack |
| Cloudflare AI Gateway token | eve, for model calls |
| Database credentials, one per role | eve, migrations, consumers |
| WorkOS API key | eve, to sign people in through WorkOS's API |
| Session secret | eve, to seal the web app's session cookies |
| Composio API key (optional) | eve, to connect people's apps and call their tools |
| Sandbox secret (optional) | eve, to sign HMAC control-plane RPCs and HKDF live-view tickets for Cloudflare per-person VMs |
| Workflow world encryption key | eve, to encrypt stored conversations |
| Cloudflare Tunnel token | The tunnel sidecar |

The operator public key is configuration, not a secret.

## 5. Tests every rule needs

- A request with a bad or missing Slack signature is refused.
- A message from an unknown workspace, from a bot, or from someone of another organization is
  refused, and so is their click on a card (`test/slack-access.test.ts`).
- A channel mention is refused in the first build.
- The first DM from a new member creates exactly one person and one main agent, even when two
  messages arrive together.
- A repeated Slack delivery does not start a second turn.
- An approval clicked by anyone other than the turn's person is refused.
- `personOf` gives no person for a turn with no user, a user with no organization, or attributes
  that do not name the principal.
- On `ask`, a change waits and nothing is written before a yes; on `do_anything`, it runs; another
  person's level never applies (`test/permission.test.ts`).
- An hourly look sends, drafts, changes and deletes nothing on `do_anything` either, and an app that does not say it can
  leave its own tools out never gets one (`test/looks-hub.test.ts`, `test/mac-link.test.ts`).
- A yes to acting on a site covers that site, that person and that conversation only; another
  person's browser cannot be seen or taken over (`test/permission.test.ts`, `test/browser.test.ts`).
- A click or typing approved for one site never lands on another the page went to meanwhile, and an
  error from the browser carries no address or word of the page (`test/browser.test.ts`).
- Per-person Cloudflare VMs enforce principal isolation, HMAC-SHA256 replay protection, single-use
  60s live-view tickets, `/workspace` path confinement, offline-default `bash`, networked `bash`
  approval, and hard wipe on member removal (`test/cf-sandbox.test.ts`, `test/sandbox-tools.test.ts`,
  `test/team-routes.test.ts`).
- A connected app belongs to the person who started and finished it: another person sees, finishes, uses
  and disconnects none of it. Every send asks on `do_anything` too, an unlisted tool is denied, the key
  goes to Composio's API only, and a failed disconnect leaves the row (`test/connections.test.ts`).
- One person's memory is never recalled into another person's turn, another person in the same org
  gets `404` trying to edit or delete a record ID they do not own, `namespacePath` covers direct and
  extracted `/facts/` and `/preferences/` records (unwrapping preference JSON and preserving
  sub-namespaces on edit), `person__forget` never bulk-deletes query results and deletes only
  explicit IDs, `seenAddress()` ignores URLs inside recalled memory, capture filters injected/tool
  content and all the agent said, skips briefs, remember and forget turns, and turns with no new user message (including Mac sleep-resume
  `reply()` turns) and deduplicates by `operationId`, `HUB_MEMORY_ENDPOINT` rejects non-loopback
  hosts, recall/capture fail open without logging content, and `"Forget everything"` /
  `member.removed` delete both stored records and paginated raw events (`test/memory.test.ts`).
- A reply whose person is removed stops before its next step, uses their computer no more and keeps
  nothing in memory; one the hub cannot check stops too (`test/in-team.test.ts`,
  `test/mac-turn.test.ts`, `test/memory.test.ts`).
- Someone removed from their team who signs in is told, and starts no team (`test/auth-routes.test.ts`).
- A removal says which of the person's apps, files and memory could not be erased, and only who may
  remove them can try it again, never for someone active or of another organization
  (`test/team-routes.test.ts`).
- With row-level security on, a query run as person A returns none of person B's rows.
- A search finds a person's own words alone: none of a teammate's, of another organization's, of a shared chat's
  that they are out of, and none of the hub's own notes. Removing them deletes what it searches, and the end of
  a turn that still ran brings none of it back (`test/said.test.ts`).
- A web request is refused with no session cookie, a changed cookie, one sealed with another
  secret, a pending sign-in, a bearer token, and a cookie whose token is expired, from another
  issuer, signed by another key, unsigned, for another WorkOS application, with no organization,
  or for a removed person. WorkOS being unreachable is a 503.
- A state-changing request from another site, or with no origin, is refused, with or without the
  cookie.
- The first sign-in creates one organization, person, identity and main agent, even when requests
  arrive together; the person who creates an organization is its owner, the next a member.
- A conversation takes only an eve session that its person began, as the hub reads a session by its id alone and eve
  asks the hub for nobody's leave (`test/hub-routes.test.ts`).
- Nothing but the sealed session decides who a web request is for.
- Sign-up names the team; sign-out ends the session at WorkOS too; signing in again finds the same
  person; a member of several organizations chooses one, and only one offered.
- An expired session refreshes; an ended one does not.
- The cookies are `HttpOnly`, `Secure`, `SameSite=Strict`, host-only and sealed; a pending sign-in
  expires in minutes, and neither cookie opens as the other.
- Asking for a code answers the same, as fast, for a known and an unknown address.
- Code requests and checks are limited per address and per caller, and code requests in all.
- With our own email set up, the hub sends the very code WorkOS made, to the address that asked; an
  SES failure changes no answer (`test/email.test.ts`).
- An email's two parts say the same, a name in one is only ever words, and it asks nothing of any server
  (`test/email.test.ts`).
- A change in the team is emailed to whom it happened to and nobody else, once; someone removed gets that one and no
  other; what waits is told of once, without a word of it, and never to who turned it off (`test/mail.test.ts`).
- Somebody new gets a welcome, a hand and a note once each, never two on a day; the last two never in quiet hours, or
  once they turned them off. The link that does so works for its own person alone (`test/letters-off.test.ts`).
- No address or code is logged, and the database holds no address.
- `eve dev` without WorkOS still lets the local caller in, and `me` says so.
- A message for the Mac is refused, and no model is called, without a live line, with no key, with a wrong
  one, or with another person's; a `mac_seat` that the hub did not write changes nothing
  (`test/mac-link.test.ts`).
- A file of a message is handed to nobody but its person's Mac that is at that message: not without the
  session or the key, with another person's, for another chat or a turn that is over, or through a link
  (`test/mac-link.test.ts`). On the Mac its name leads nowhere else, and it is never written over another
  (`desktop/src/local/files.test.ts`).
- The Mac's key goes only on the top page's own posts to the session routes and what sets a routine or the brief, over a
  forged one, and
  the page's bridge doesn't name it (`desktop/src/rules.test.ts`).
- A command that would leave the workspace runs only after a yes on the app's own dialog
  (`desktop/src/local/link.test.ts`).
- Scheduled runs revalidate creator membership in Postgres (`removed_at is null`, auto-disabling
  the schedule and EventBridge clock on removal), run only on the person's own Claude and wait
  while their Mac is away, deny any `"user-approval"` call in `askFirst` and `askForApps`, enforce RLS
  isolation across people in the same org, deduplicate EventBridge retries, racing pollers and a Mac that
  comes on the line meanwhile to exactly one `schedule_occurrence` and one `brief`, skip paused agents
  and quiet hours (including midnight wraps) with zero LLM calls, reject unauthenticated/non-loopback
  `/eve/v1/internal/schedules/warm` calls, and keep AWS EventBridge inputs IDs-only
  (`test/scheduler.test.ts`, `test/brief-turn.test.ts`, `test/permission.test.ts`).
- Work that a clock began asks nobody on the Mac, not even on the app's own dialog
  (`desktop/src/local/link.test.ts`).

These are in `test/auth.test.ts` and `test/auth-routes.test.ts`, against the WorkOS stand-in; no
test calls WorkOS.

## 6. The calls in this plan

The owner accepted these on 2026-12-17 as fine for now. Any of them can still be overturned.

1. The first DM from a workspace member creates their person and main agent automatically.
2. Guests from other organizations are refused for now.
3. Names and emails are not pulled from Slack in the first build.
4. Operators reach eve's HTTP routes only through AWS, never through the public edge.

Made while building web sign-in (2026-12-18, ORY-370 and ORY-373), not yet confirmed by the owner:

5. Whoever creates an organization by signing in first is its owner; everyone after is a member.
   WorkOS's own role claim is not used.
6. An organization takes its name from sign-up, or from WorkOS when the person chooses one.
7. The web app reaches the hub from its own origin, so the hub sends no CORS headers.
8. The edge stays closed to the auth and session routes until a deployed web app needs them.
9. The session cookie lasts 30 days, and is `SameSite=Strict`.
10. `code/start` answers before it calls WorkOS, so a WorkOS failure there shows only as no email.
11. A sign-in that needs a step this cut lacks (MFA, SSO, email verification) is refused with its
    own code, `sign_in_method_unsupported`.
12. The limits are counted in Postgres (`rate_limit`, [schema.md](schema.md)), keyed by HMAC-SHA256
    from the session secret, whether or not the edge has a rate rule.
