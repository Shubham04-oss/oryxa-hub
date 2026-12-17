# Authentication

Date: 2026-12-17. Status: accepted by the owner as fine for now.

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
| A person | `principalType: "user"`, `principalId: "slack:<team>:<user>"`, authenticator `slack-webhook` | We add `org_id`, `person_id` and `role` as attributes |
| A scheduled run (the brief) | The person who created the schedule | Their access is checked again each time it fires |
| An operator | `principalType: "service"`, from a short-lived signed token | For debugging only |
| An event consumer | An AWS IAM role | Never talks to eve |
| A laptop (second build) | `principalType: "service"`, tied to one person and one device | Outline in section 3.9 |

A person has one identity inside the hub, whatever channel they arrive through. Their Slack
identity is one row that points at it ([schema.md](schema.md), `identity`); Telegram or a sign-in
later adds another row for the same person.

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

### 3.2 eve's own HTTP routes

eve also exposes routes to create and continue sessions over HTTP. People do not use them in the
first build.

- The route policy is an ordered list. Outside development it holds one entry: an operator token.
  With no valid token the request is refused. There is no anonymous access.
- An operator token is an ES256-signed token valid for 15 minutes **(call)**. The private key
  stays with the operator; the service holds only the public key.
- These routes are not forwarded by Cloudflare at all. An operator reaches them through AWS, on
  the private network.
- eve's internal workflow route (`/.well-known/workflow/v1/flow`) accepts unauthenticated calls on
  the Postgres world. It is never forwarded.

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
- An HTTP session request without an operator token is refused outside development.

## 6. The calls in this plan

The owner accepted these on 2026-12-17 as fine for now. Any of them can still be overturned.

1. The first DM from a workspace member creates their person and main agent automatically.
2. Guests from other organizations are refused for now.
3. Names and emails are not pulled from Slack in the first build.
4. Operators reach eve's HTTP routes only through AWS, never through the public edge.
