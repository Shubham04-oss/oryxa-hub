# Authentication

Date: 2026-12-17. Status: accepted by the owner as fine for now. Web sign-in (section 3.2) built on
2026-12-18 (ORY-370), after the owner chose WorkOS.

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
| A person in the web app | `principalType: "user"`, `principalId`: their person id, authenticator `workos` | Attributes `org_id`, `person_id` and `role`, from the verified token and our database (section 3.2) |
| A person in Slack | `principalType: "user"`, `principalId: "slack:<team>:<user>"`, authenticator `slack-webhook` | We add `org_id`, `person_id` and `role` as attributes. Slack is postponed |
| A scheduled run (the brief) | The person who created the schedule | Their access is checked again each time it fires |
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
  3. The sender belongs to that workspace. A guest from another organization in a shared channel
     is refused **(call)**.
  4. In the first build, the message is a direct message. Mentions in channels are refused until
     the team space exists **(call)**.

- The sender is then mapped to a person by `(provider, workspace, user id)`. The first direct
  message from a member of an installed workspace creates their person and their main agent, with
  no setup step **(call)**. This is what makes connecting "very easy".
- The same check guards the approval buttons and Slack's Stop button. Only the person a turn
  belongs to can approve for it or stop it.
- Slack retries deliveries. Each message's Slack event id is its idempotency key, so a retry never
  starts a second turn.
- Names and emails are not pulled from Slack in the first build **(call)**. The agent knows a
  person by what they tell it. Turning on name lookup puts names into prompts, history and traces,
  so it is a deliberate later step.

### 3.2 The web app to eve (WorkOS)

The browser holds the WorkOS session and sends it with every request; the hub checks it every time
and keeps no session of its own.

1. **Sign-in, in the browser.** The web app (`web/`) sends the person to WorkOS AuthKit. WorkOS
   signs them in and gives the web app an access token (a short-lived signed JWT) and a refresh
   token. Keeping and refreshing them is the web app's job; the hub never sees the refresh token.
2. **Every request.** The web app sends the access token as `Authorization: Bearer <token>` on
   every call under `/eve/v1/`, the event streams included (eve's client takes dynamic `headers`).
3. **The walk** (`agent/channels/eve.ts`): `[workosAuth(), localDev()]`.
   - No bearer token: `workosAuth` skips. Deployed, nothing else accepts it: 401. Under `eve dev`,
     `localDev()` lets the stand-in local caller in, so development needs no WorkOS at all.
   - `WORKOS_CLIENT_ID` unset: `workosAuth` skips every request. A deployed hub refuses to start
     without it (`scripts/check-env.ts`).
4. **The token** (`agent/lib/auth.ts`), checked as WorkOS documents:
   - The hub reads WorkOS's OpenID configuration for our client id,
     `https://api.workos.com/user_management/<client id>/.well-known/openid-configuration`, and takes
     the issuer and the signing keys' address from it. Keys are cached; a token naming a key the hub
     has not seen makes it fetch them again, which covers key rotation.
   - Signature: RS256 only, by one of those keys. Issuer: exactly the configuration's. Expiry:
     required, and checked. `client_id`: ours (AuthKit access tokens carry no audience). `sub`: a
     user id.
   - Any failure is a 401 with `WWW-Authenticate: Bearer error="invalid_token"`. A presented but bad
     token never falls through to the next entry.
   - WorkOS cannot be reached: 503, not 401, so an outage does not sign anyone out.
5. **The organization.** The token must carry `org_id`, the WorkOS organization chosen at sign-in.
   Without one: 403. A person must belong to a WorkOS organization to get in **(call)**.
6. **The person** (`agent/lib/auth-person.ts`), from our database only:
   - The WorkOS organization maps to our `org` through `workos_org`; the identity
     `(workos, workos:<org id>, <user id>)` maps to the `person` ([schema.md](schema.md)).
   - A first sign-in creates what is missing, in one transaction: the organization if it is new,
     the person, their identity, an empty profile and their main agent (at `ask`). Whoever creates
     the organization is its owner; everyone after is a member **(call)**.
   - Two first requests at once: the unique keys on `workos_org.workos_org_id` and on `identity`
     let one transaction win. The other rolls back, retries, and finds the winner's rows.
   - A person marked removed: 403. They are not created again.
   - WorkOS's own `role` claim is not used. The role is ours, `person.role` **(call)**.
7. **What eve gets.** `principalType: "user"`, `principalId` the person id, authenticator
   `workos`, attributes `org_id`, `person_id` and `role`. The request body, any other header and
   anything the model says cannot set them. eve serves a session only to its members, so one person
   cannot read or continue another's.
8. **The edge.** Cloudflare still forwards only `/eve/v1/slack` and `/eve/v1/health`. Opening the
   session routes for a deployed web app is a later change to the tunnel rule and its test, for the
   owner to decide.
9. **No CORS.** The web app reaches the hub from its own origin: through eve's Vite plugin locally,
   and through a proxy when deployed **(call)**.

Each request costs two short database transactions (organization, then person), and a third on a
first sign-in.

Operators: the ES256 operator token planned here is not built. Until it is, no operator reaches
eve's HTTP routes outside `eve dev`. eve's internal workflow route
(`/.well-known/workflow/v1/flow`) accepts unauthenticated calls on the Postgres world and is never
forwarded.

### 3.3 Identity inside a turn

- eve hands every tool, memory slot and connection the turn's caller as `ctx.session.auth.current`.
- One helper, `requirePerson(ctx)`, turns that into `{ orgId, personId, role }` or throws. Every
  piece of our code that touches a person's data calls it. Nothing else reads identity.
- Memory is scoped by `[orgId, personId]` from that helper. If the scope cannot be resolved, eve
  turns memory off for the turn; it never falls back to a shared scope.

### 3.4 Permission levels

- Each agent row carries `ask` or `do_anything`.
- A tool that only reads never asks. A tool that changes something follows the level: on `ask` the
  turn pauses and the person gets an approval in their DM; on `do_anything` it runs.
- A scheduled run has nobody present to approve. A tool that would need approval fails in a
  scheduled run instead of waiting **(call)**, and the agent reports it in the brief.

### 3.5 eve to AWS

- The Fargate task has one IAM role. It may: read its own secrets, read and write its AgentCore
  Memory resource, publish to the one event bus, and manage schedules in its own schedule group.
  Nothing else.
- Each event consumer has its own role, with insert rights on its one table.

### 3.6 eve to the database

- Two databases on one instance: eve's own, and ours. eve's database is used only by eve's role.
- Our database has three roles: one that owns the schema and runs migrations, one for the hub
  (`hub_app`), and one for event consumers (`hub_events`).
- `hub_app` is not a superuser and cannot bypass row-level security. Every table forces row-level
  security, keyed on the organization, and on the person for a person's own rows
  ([schema.md](schema.md), section 4). A query for one person cannot return another's rows,
  whatever the calling code does.

### 3.7 eve to the model gateway

- Every model call goes to Cloudflare AI Gateway with a gateway token from Secrets Manager.
  Provider keys stay in the gateway.
- Each call carries ids only as metadata: organization, person, agent, session. The gateway keeps
  no prompt or reply.

### 3.8 A person's apps (milestone 3, outline)

- Each app is an eve connection that requires a signed-in user. When a person has not connected an
  app, eve posts a sign-in link to that person only, and the turn waits.
- A token fetched for one person is never used for another.
- Where tokens are stored depends on the provider chosen for each app, and is planned with that
  milestone.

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

### 3.10 Other teams (milestone 5, outline)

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
| WorkOS | Nothing: the hub checks tokens against WorkOS's public keys. Its client id is configuration, not a secret, and the hub holds no WorkOS API key |
| Workflow world encryption key | eve, to encrypt stored conversations |
| Cloudflare Tunnel token | The tunnel sidecar |

The operator public key is configuration, not a secret.

## 5. Tests every rule needs

- A request with a bad or missing Slack signature is refused.
- A message from an unknown workspace, from a bot, or from a guest of another organization is
  refused.
- A channel mention is refused in the first build.
- The first DM from a new member creates exactly one person and one main agent, even when two
  messages arrive together.
- A repeated Slack delivery does not start a second turn.
- An approval clicked by anyone other than the turn's person is refused.
- `requirePerson` throws for a turn with no user, and for a user with no organization.
- One person's memory is never recalled into another person's turn.
- With row-level security on, a query run as person A returns none of person B's rows.
- A web request is refused with no token, an expired token, a token from another issuer, one
  signed by another key, an unsigned one, one for another WorkOS application, one with no
  organization, and one for a removed person. WorkOS being unreachable is a 503.
- The first sign-in creates one organization, person, identity and main agent, even when requests
  arrive together; the person who creates an organization is its owner, the next a member.
- Nothing but the token decides who a web request is for.
- `eve dev` without WorkOS still lets the local caller in.

All of these are in `test/auth.test.ts`. The tokens are signed by a key made in the test and served
locally; no test calls WorkOS.

## 6. The calls in this plan

The owner accepted these on 2026-12-17 as fine for now. Any of them can still be overturned.

1. The first DM from a workspace member creates their person and main agent automatically.
2. Guests from other organizations are refused for now.
3. Names and emails are not pulled from Slack in the first build.
4. Operators reach eve's HTTP routes only through AWS, never through the public edge.

Made while building web sign-in (2026-12-18, ORY-370), not yet confirmed by the owner:

5. A person must belong to a WorkOS organization to get in.
6. Whoever creates an organization by signing in first is its owner; everyone after is a member.
   WorkOS's own role claim is not used.
7. A new organization is unnamed: the token does not carry its name, and the hub does not call
   WorkOS.
8. The web app reaches the hub from its own origin, so the hub sends no CORS headers.
9. The edge stays closed to the session routes until a deployed web app needs them.
