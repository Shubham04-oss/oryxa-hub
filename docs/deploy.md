# Deploy: AWS dev (ap-south-1)

The owner's runbook for the dev environment. Every step here is run by the owner, by hand, from
their own machine, with their own credentials. `infra/` is only ever checked offline in CI, and the
deploy workflow does nothing until step 7 turns it on.

People reach the hub through the web app, at `https://hub.<domain>`. Slack is postponed (see
Slack, at the end).

What it builds (`infra/envs/dev`, OpenTofu):

| Piece | What |
| --- | --- |
| Network | A VPC over two zones. The hub's task sits in a public subnet with a public IP and no inbound from the internet (no NAT gateway). Out, it may reach the web on ports 80 and 443 (`read_page` refuses any address that is not public itself) and Cloudflare's tunnel on 7844. The database sits in private subnets with no route out |
| Database | RDS PostgreSQL 18, one `db.t4g.micro` (single zone, 20 GB growing to 100 GB), private, TLS forced, encrypted, RDS-managed master password, 7-day backups. Two databases: `hub` (ours) and `eve_world` (eve's) |
| Secrets | Eight empty containers in Secrets Manager; you set the values (step 5), so none is in tofu state. Composio's is optional (see Connected apps). The one exception is the tunnel token (see Tunnel token) |
| Service | ECS on Fargate Spot: one `hub` task (eve, plus a `cloudflared` sidecar), one `events` task (the event subscribers, from the same image), and a one-off `migrate` task that creates the database roles and applies the hub's migrations |
| Web app | A Cloudflare Worker that serves the files of `web/` (built to `web/dist`). It ships with `tofu apply`, not with the deploy workflow |
| Edge | One address, `hub.<domain>`. Every path is the web app's, except `/eve/v1/*`, which goes through a Cloudflare Tunnel to the hub. The tunnel lets in only the web app's routes (below); anything else is a 404 at Cloudflare. A rate rule can count sign-in requests per address (`edge_rate_limit`, off by default: see step 4) |
| Email | Nothing until `own_email` is on; then an SES configuration set, and the hub may send as `signin@<domain>`: sign-in codes, team invitations, and what three more queues bring it, `mail`, `waits` and `newcomers` (see Email) |
| Events | The new EventBridge Custom Event Bus (7 days' retention), and for each subscriber (`usage`, `audit`) a FIFO queue, a dead-letter queue and an alarm on it. The hub's task role may publish to that bus and call AWS's web search (AgentCore Web Search, in `ap-northeast-1`: it is not offered in Mumbai), and do nothing else; the `events` task takes events off the two queues and writes the usage ledger and the audit log |
| Alarms | One topic that tells you when the hub or the event subscribers stop, the database runs low on storage, or an event is stuck (see Alarms) |
| Deploys | An IAM role for the deploy workflow through GitHub OIDC (no long-lived keys). It can push the image, run `migrate` and roll `events` and `hub`; it cannot change infrastructure. What runs as `migrate` can read the database's master password, so whoever can change the deploy workflow on `main` can too |

The routes the tunnel lets in, and nothing else:

| Path | What |
| --- | --- |
| `/eve/v1/health` | Is the hub up (public) |
| `/eve/v1/session` and `/eve/v1/session/...` | eve's conversation routes: start, send, stream, cancel (session cookie) |
| `/eve/v1/auth/...` | Sign-in and sign-up (docs/auth.md, section 3.2) |
| `/eve/v1/hub/...` | The pages' data (docs/design.md, section 8; session cookie) |

Each segment after those may hold only letters, digits, `_` and `-`, so no `..`, plain or encoded,
reaches another route. Never forwarded: eve's agent info, its callbacks, Slack's webhook, and eve's
workflow route (`/.well-known/workflow/v1/flow`), which accepts unauthenticated calls.

The web app and the hub share one address on purpose: the session cookie is host-only and
`SameSite=Strict`, and the hub refuses a change from any origin but `https://hub.<domain>`
(`HUB_WEB_ORIGIN`, set by tofu).

## Cost

About **$37 a month** while it runs, before model usage. An estimate from list prices for Mumbai,
not checked against a bill:

| Item | Per month |
| --- | --- |
| RDS `db.t4g.micro` and 20 GB of storage | about $16 |
| The `hub` task: Fargate Spot, 0.25 vCPU and 1 GB, always on (about $11 without Spot) | about $3.50 |
| The `hub` task's public IPv4 address | about $3.70 |
| The `events` task: Fargate Spot, 0.25 vCPU and 0.5 GB, always on, and its public IPv4 address | about $6.50 |
| Seven alarms and their topic | about $0.70 |
| Ten secrets (eight of ours, the tunnel token, RDS's master password) and one KMS key | about $5.00 |
| Logs and image storage | about $1 |
| The event bus and four queues | under $0.25 (below) |
| Cloudflare: the tunnel, the web app's Worker, and the rate rule if it is on | $0 on the Free plan (below) |

- **The event bus** charges for data, not events: $0.18 a GB in, $0.05 a GB out to each of the two
  subscribers, and $0.08 a GB for retention past the first day. An event is about 1 KB, so 1,000
  turns a day is about 0.03 GB a month: under a cent.
- **The queues:** the `events` task long-polls both queues (one request per queue every 20
  seconds, about 260,000 a month). That is inside SQS's million free requests a month; past it,
  FIFO requests are about $0.50 a million, so about $0.13.
- **Cloudflare:** the tunnel is free. Static files from a Worker are free and unlimited; the
  Worker's own code runs only when a page is opened at a path that is not a file (`/agents`, say),
  which counts toward the Free plan's 100,000 a day. The Free plan includes one rate-limiting rule.
  If the zone already uses it, the apply fails (step 4).

Model calls are billed by the provider behind the AI Gateway. To stop the spend, see Tear down.

## 0. You need

- AWS CLI with an admin profile on the dev account, OpenTofu 1.10 or later (CI uses 1.13.11),
  Node 26 and pnpm 12 (to build the web app), `jq`, `openssl`, `gh`.
- A Cloudflare zone for the domain, and an API token with these permissions: Account, Cloudflare
  Tunnel, Edit; Account, Workers Scripts, Edit; Account, Workers R2 Storage, Edit (only if
  `cloudflare_sandbox` is on, for the per-person VM snapshots bucket); Zone, DNS, Edit; Zone,
  Workers Routes, Edit; Zone, and Zone WAF, Edit only if `edge_rate_limit` is on (the rate rule).
  Limit it to that account and zone.
- A Cloudflare AI Gateway with a provider key stored in it, and a token with AI Gateway Run.
- The WorkOS application the web app signs in with, with Magic Auth turned on (dashboard,
  Authentication). Its client id (`client_...`) goes in `dev.tfvars` and is not a secret; its API
  key is (step 5).

```sh
export AWS_PROFILE=<your profile> AWS_REGION=ap-south-1
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN   # from your password manager
```

## 1. State bucket (once)

```sh
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
BUCKET=oryxa-hub-tofu-state-$ACCOUNT
aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration LocationConstraint=ap-south-1
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
```

Locking uses S3's own lock file; no DynamoDB table.

## 2. Values

From the repository root, on `main`:

```sh
cd infra/envs/dev
cp dev.tfvars.example dev.tfvars   # ignored by git; nothing in it is secret
```

Fill it in:

- `domain`, `cloudflare_zone_id`, `cloudflare_account_id`: the zone. The web app and the hub are
  served at `hub.<domain>`; nothing else in the zone changes.
- `ai_gateway_url`, `model_default`, `model_context_tokens`: the gateway and the model.
- `workos_client_id`: the WorkOS client id.
- `signup_allow`: who may create a team (ORY-378). Comma-separated addresses and domains, such as
  `you@oryxa.in, oryxa.in`. Empty means nobody may sign up; put your own address in, or you cannot
  make the first team.
- `posthog_key`: the PostHog EU project's token (`phc_...`), for traces and errors
  ([design.md](design.md), section 10). Left out, the hub sends none.
- `db_engine_version`: check which PostgreSQL 18 version Mumbai offers and use the newest:

```sh
aws rds describe-db-engine-versions --engine postgres \
  --query "DBEngineVersions[?starts_with(EngineVersion, '18.')].EngineVersion"
```

If the account already has GitHub's OIDC provider (another stack made it), set
`github_oidc_provider_arn` as the example shows. This stack then uses it without owning it.

The deploy role trusts one exact token subject. Check that the default in `variables.tf` is what
GitHub issues for this repository, and set `github_oidc_sub_prefix` if it differs (otherwise the
first deploy fails at the AWS sign-in step):

```sh
gh api repos/Shubham04-oss/oryxa-hub/actions/oidc/customization/sub --jq .sub_claim_prefix
```

## 3. Build the web app

tofu uploads `web/dist`, so build it first, from the repository root:

```sh
(cd ../../.. && pnpm install --frozen-lockfile && pnpm --filter @oryxa-hub/web build)
```

## 4. Apply

```sh
tofu init -backend-config="bucket=$BUCKET"
tofu plan -var-file=dev.tfvars -out=dev.tfplan   # read it
tofu apply dev.tfplan
```

The service starts on the image tag `bootstrap`, which does not exist, so ECS fails that first
deployment and stops. The first deploy (step 8) brings it up. Until then the web app loads and
says it cannot reach the hub.

The edge rate rule is off by default (`edge_rate_limit = false`): a zone holds one rate-limit
ruleset, and oryxa.in's is mandate's (owner, 20 Dec). Sign-in is then limited only by the hub's own
count, in one process's memory. To turn it on, set `edge_rate_limit = true` once the zone can hold
it; if the apply then fails on `cloudflare_ruleset.rate_limit`, another stack holds the ruleset.

## 5. Secrets

Set each value with the CLI, never through tofu. `read -rs` keeps a pasted value off the screen
and out of your shell history.

```sh
put() { aws secretsmanager put-secret-value --secret-id "oryxa-hub-dev/hub/$1" --secret-string "$2" >/dev/null; }

# The database roles. The migrate task (step 8) creates each role with the password in its URL.
# Required: lowercase hex, 32 characters or more.
HOST=$(tofu output -raw database_endpoint)
TLS="sslmode=verify-full&sslrootcert=/app/certs/rds-ap-south-1-bundle.pem"
put database-url "postgres://hub_eve:$(openssl rand -hex 24)@$HOST:5432/eve_world?$TLS"
put hub-database-url "postgres://hub_app:$(openssl rand -hex 24)@$HOST:5432/hub?$TLS"
# Not under hub/: the hub's task cannot read it. Only migrate and the events task do.
aws secretsmanager put-secret-value --secret-id oryxa-hub-dev/events/database-url \
  --secret-string "postgres://hub_events:$(openssl rand -hex 24)@$HOST:5432/hub?$TLS" >/dev/null

# The root key that encrypts stored conversations. Keep a copy in your password manager: without
# it the stored conversations cannot be read.
put world-encryption-keys "[{\"id\":\"k1\",\"from\":\"2026-01-01T00:00:00Z\",\"key\":\"$(openssl rand -base64 32)\"}]"

read -rs AI_GATEWAY_KEY && put ai-gateway-key "$AI_GATEWAY_KEY"        # AI Gateway Run token
read -rs WORKOS_API_KEY && put workos-api-key "$WORKOS_API_KEY"        # sk_live_... or sk_test_...
unset AI_GATEWAY_KEY WORKOS_API_KEY

# Seals the web app's session cookies. A new value signs everyone out.
put session-secret "$(openssl rand -base64 48)"
```

Where each setting lives, by name (values never leave Secrets Manager or `dev.tfvars`):

| The hub reads | From |
| --- | --- |
| `WORKFLOW_POSTGRES_URL` | Secret `oryxa-hub-dev/hub/database-url` |
| `HUB_DATABASE_URL` | Secret `oryxa-hub-dev/hub/hub-database-url` |
| `WORKFLOW_POSTGRES_ENCRYPTION_KEYS` | Secret `oryxa-hub-dev/hub/world-encryption-keys` |
| `HUB_AI_GATEWAY_KEY` | Secret `oryxa-hub-dev/hub/ai-gateway-key` |
| `WORKOS_API_KEY` | Secret `oryxa-hub-dev/hub/workos-api-key` |
| `HUB_SESSION_SECRET` | Secret `oryxa-hub-dev/hub/session-secret` |
| `COMPOSIO_API_KEY` | Secret `oryxa-hub-dev/hub/composio-api-key`, only while `composio_apps` is true. Unset, people cannot connect apps |
| `HUB_SANDBOX_SECRET` | Secret `oryxa-hub-dev/hub/sandbox-secret`, only while `cloudflare_sandbox` is true. Unset, per-person Cloudflare VMs stay disabled |
| `HUB_SANDBOX_URL` | `sandbox_url` in `dev.tfvars`, only while `cloudflare_sandbox` is true (`vm/README.md`) |
| `HUB_MEMORY_ID`, `HUB_MEMORY_REGION` | `agentcore_memory` and `memory_region` (default `ap-south-1`), through the task definition only while `agentcore_memory` is true. Unset, AgentCore Memory stays off and Settings hides the Memory tab |
| `HUB_SCHEDULER_GROUP`, `HUB_SCHEDULER_QUEUE_ARN`, `HUB_SCHEDULER_QUEUE_URL`, `HUB_SCHEDULER_ROLE_ARN` | `scheduler` (default `false`), through the task definition only while `scheduler` is true. Unset, schedules stay Postgres-only with no AWS EventBridge clocks or SQS polling |
| `WORKOS_CLIENT_ID`, `HUB_SIGNUP_ALLOW`, `HUB_AI_GATEWAY_URL`, `HUB_MODEL`, `HUB_MODEL_CONTEXT_TOKENS` | `dev.tfvars`, through the task definition |
| `HUB_EMAIL_FROM`, `HUB_EMAIL_SET_ARN`, `HUB_EMAIL_REPLY_TO` | `own_email`, through the task definition. Empty, WorkOS sends the sign-in codes and invitations |
| `HUB_MAIL_QUEUE_URL`, `HUB_WAITS_QUEUE_URL`, `HUB_NEWCOMERS_QUEUE_URL` | Set by tofu, only while `own_email` is true. Unset, the hub sends nothing but codes and invitations |
| `HUB_WEB_ORIGIN` (`https://hub.<domain>`), `HUB_EVENT_BUS_ARN` | Set by tofu from what it builds |
| `HUB_WEB_SEARCH_REGION` | `web_search_region` (default `ap-northeast-1`), through the task definition. Unset, as under `eve dev`, `web_search` says it is not set up |
| `HUB_SHARED_CHAT_ORGS` | `shared_chat_orgs`, through the task definition only while it names an organization. Unset, nobody has shared chats |
| `HUB_POSTHOG_KEY` | `posthog_key`, through the task definition. Empty, as under `eve dev`, sends nothing |
| `TUNNEL_TOKEN` (`cloudflared` only) | Secret `oryxa-hub-dev/cloudflared/tunnel-token`, set by tofu |

The `events` task reads only `EVENTS_DATABASE_URL`, from secret `oryxa-hub-dev/events/database-url`.
The `migrate` task reads the RDS master password from RDS's own secret, and the three database URLs.

To rotate a database password: `put` a new URL, then deploy again. The migrate task resets the
role's password to what the URL holds before the hub restarts.

To rotate the encryption key, add an entry to the list with a later `from`; remove an old entry
only when the conversations from its window are no longer needed.

## 6. GitHub

The workflow runs in the repository's `dev` environment. On a private repository, environments
need GitHub Pro or above.

```sh
REPO=Shubham04-oss/oryxa-hub
# Creates the environment, and lets only `main` run a job in it.
gh api -X PUT "repos/$REPO/environments/dev" \
  -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api -X POST "repos/$REPO/environments/dev/deployment-branch-policies" -f name=main

gh variable set AWS_DEPLOY_ROLE_ARN --repo "$REPO" --env dev --body "$(tofu output -raw deploy_role_arn)"
gh variable set HUB_TASK_NETWORK    --repo "$REPO" --env dev --body "$(tofu output -raw task_network_configuration)"
```

The deploy role itself trusts only `.github/workflows/deploy.yml` as it is on `main`, in this
environment, so a branch cannot ship its own steps even if it could start a job. Add required
reviewers to the environment if you want a manual gate.

## 7. Turn deploys on

```sh
gh variable set HUB_DEPLOY_ENABLED --repo "$REPO" --body true   # a repository variable
```

From then on every push to `main` deploys the hub once `ci` passes on it. A red `main` deploys
nothing. Set it to `false`, or delete it, to stop; to deploy only when you choose, set it back to
`false` after each run of step 8.

A push that changes nothing in the hub's image, such as one for the Mac app, the web app, tests or docs,
leaves the hub running: the run is green, and its notice says "The hub stays up". It is compared with what
ECS runs, without what `.dockerignore` keeps out. What you applied since the last deploy still goes out
with the next push. A deploy started by hand (step 8) always deploys.

A merge whose files are exactly those its pull request passed with is not checked again. Update the
branch before merging to save those minutes.

## 8. First deploy

The workflow must be on `main` first. Then:

```sh
gh workflow run deploy.yml --repo "$REPO" --ref main
gh run watch --repo "$REPO"
```

It builds the image and pushes it (tagged with the commit), runs the `migrate` task (creates the
roles `hub_eve`, `hub_app` and `hub_events` and the database `eve_world`, then applies the hub's
migrations from `db/migrations/`; safe to rerun), then rolls `events` (the event subscribers) and,
once its new task has taken over, `hub`. The new hub task checks its settings, runs eve's own database
migrations, and starts eve; `cloudflared` joins the tunnel only once eve is healthy. The job fails if
`migrate` exits non-zero, or if a rollout fails or takes more than 20 minutes.

Check the edge (every line should print what its comment says):

```sh
HUB=$(tofu output -raw hub_url)
code() { curl -s -o /dev/null -w '%{http_code}\n' "$@"; }
code "$HUB/eve/v1/health"                   # 200: the hub
code "$HUB/"                                # 200: the web app
code "$HUB/agents"                          # 200: the web app's page, from its index.html
code "$HUB/assets/none.js"                  # 404: a missing file is not a page
curl -sI "$HUB/" | grep -i content-security   # the policy of web/headers.ts
code "$HUB/eve/v1/auth/me"                  # 401: not signed in
code -X POST "$HUB/eve/v1/session"          # 401: no session
code "$HUB/eve/v1/info"                     # 404: never forwarded
code -X POST "$HUB/eve/v1/slack"            # 404: never forwarded
curl -s -X POST "$HUB/.well-known/workflow/v1/flow" | head -c 15; echo   # <!doctype html>: the web app, never eve
code --path-as-is "$HUB/eve/v1/hub/../../../.well-known/workflow/v1/flow"   # 404, or 200 with the web app's page
```

With `edge_rate_limit` on, also check the rate rule:

```sh
for i in $(seq 20); do code "$HUB/eve/v1/auth/me"; done | sort | uniq -c   # about ten 401, then 429s
```

Cloudflare counts roughly, so the first 429 may come a request or two late. It blocks that address
for 10 seconds; wait before step 9.

## 9. The check

1. **Sign up.** Open the Oryxa Hub Mac app pointed at `https://hub.<domain>` and choose Sign up
   (opening `https://hub.<domain>/sign-up` in a regular browser shows the macOS download gate).
   Enter an address `signup_allow` allows, then the code WorkOS emails you, then a team name. You
   land in the app, signed in.
2. **Chat.** Start a conversation and tell the agent something to remember for the next message,
   such as a word. It replies.
3. **Restart the service.** The hub is away for about a minute:

   ```sh
   aws ecs update-service --cluster oryxa-hub-dev --service hub --force-new-deployment >/dev/null
   aws ecs wait services-stable --cluster oryxa-hub-dev --services hub
   ```

4. **The conversation continues.** Reload the page: you are still signed in. In the same
   conversation, ask for the word. It answers from the earlier messages.

Then check the events reached the database: the events log shows no `event not handled`.

```sh
aws logs tail /oryxa-hub-dev/events --since 30m
```

If something fails, the logs say why:

```sh
aws logs tail /oryxa-hub-dev/hub --since 30m       # eve and cloudflared
aws logs tail /oryxa-hub-dev/migrate --since 30m
```

In the hub's log, `(words left out)` stands for text that could have held what someone wrote.

A hub that stops at once with `Missing settings: ...` is missing a value from step 5, or has some
of Slack's settings and not all.

## Updating the web app

The deploy workflow ships the hub, not the web app. After a change to `web/` is on `main`:

```sh
git pull
(cd ../../.. && pnpm install --frozen-lockfile && pnpm --filter @oryxa-hub/web build)
tofu plan -var-file=dev.tfvars -out=dev.tfplan   # only the web app's Worker should change
tofu apply dev.tfplan
```

When a change needs both, deploy the hub first: the web app then never calls a route the hub
does not serve yet. When a `web/` change depends on new Mac app behavior (such as the macOS-only
web gate's `oryxa://` handoff, which requires `desktop-v0.2.0` or later because `desktop-v0.1.0`
has no `oryxa://` handler), release the Mac app ([mac-release.md](mac-release.md)) before
deploying the new `web/` build to Cloudflare with `tofu apply`.

The redesign (ORY-434) works in either order, and with windows that nobody has reloaded since. Deploy the hub
first all the same: until it is there, the new pages have no search, usage, or reminders and routines, and
leave those out. An older page shows a `mail` or `ticket` block as the JSON that it is. So the hub tells an
agent of those only for a message from a page that says it draws them (`x-oryxa-draws`, [design.md](design.md),
section 8), which the new web app does and no older one. What a clock begins is written in words alone. One case
is left: a chat that was answered with such a block in a new window shows its JSON in an old one that opens it,
until that is reloaded, and in all of them if you roll the web app back.
Mac app 0.7.0 goes out last. The strip along the window's top got higher with it, so over an older page the window's
buttons sit a little too low. Mac apps 0.5.1 and 0.6.0 work with the new web app, and lack what they don't know.

The hub from before it works on the new database as well, for the minutes between `migrate` and the new hub, and if
that is rolled back. Only what is said while it is rolled back is not in the search afterwards.

## Alarms

Every alarm goes to one topic. Subscribe to it once, and confirm the email AWS sends; until then
nobody is told:

```sh
aws sns subscribe --topic-arn "$(tofu output -raw alarm_topic_arn)" --protocol email \
  --notification-endpoint <your email address>
```

| Alarm | What it means | Look at |
| --- | --- | --- |
| `oryxa-hub-dev-hub-down` | No hub task has run for five minutes: nobody can reach their agent | The hub's log (step 9), then the service's events: `aws ecs describe-services --cluster oryxa-hub-dev --services hub --query 'services[0].events[:5]'` |
| `oryxa-hub-dev-events-down` | No `events` task has run for five minutes. The hub still works; events wait in their queues | The same, with `/oryxa-hub-dev/events` and `--services events` |
| `oryxa-hub-dev-usage-waiting`, `-audit-waiting` | An event has waited 15 minutes: the `events` task runs but its queue is not moving | `/oryxa-hub-dev/events`, and whether the database answers |
| `oryxa-hub-dev-mail-waiting`, `-waits-waiting`, `-newcomers-waiting` | Only while `own_email` is on. The hub is not taking the events that become emails: for 15 minutes, and for 26 hours in `waits` and 9 days in `newcomers`, which hold them on purpose | `/oryxa-hub-dev/hub`, for `mail:` |
| `oryxa-hub-dev-usage-dead`, `-audit-dead`, `-mail-dead`, `-waits-dead`, `-newcomers-dead` | An event was given up on | Events, below |
| `oryxa-hub-dev-database-storage` | Under 5% free. RDS grows the volume by itself at 10%, up to 100 GB, so it did not | The instance's storage and events in the RDS console; raise `max_allocated_storage` if it is at 100 GB |

All but the dead-letter alarms also write when it is over. The hub runs as one task, never two side by side: a
person's Mac is on the line to one process, and that line is not carried across yet ([design.md](design.md), section
2). So a deploy leaves the hub without a task for about a minute, which raises nothing. The hub and events alarms do go off when you pause the services
(Tear down), and on a new stack between the first apply and the first deploy.

## Events

The `events` task writes the usage ledger and the audit log (docs/schema.md, section 5). An event
a subscriber cannot write is retried, and after five tries (forty in `newcomers`) it moves to that subscriber's
dead-letter queue, which alarms.

When one alarms, look before moving anything (`usage`, `audit`, `mail`, `waits` or `newcomers`; for the last three the
log is the hub's, `/oryxa-hub-dev/hub`, and the words are `"mail: not sent"`):

```sh
DEAD=$(aws sqs get-queue-url --queue-name oryxa-hub-dev-usage-dead.fifo --query QueueUrl --output text)
aws sqs receive-message --queue-url "$DEAD" --attribute-names All --message-attribute-names All
aws logs tail /oryxa-hub-dev/events --since 2h --filter-pattern '"event not handled"'
```

- A message with an `ERROR_CODE` attribute is the bus's record of an event it could not deliver.
  Replay that event from the bus.
- Any other message is an event its subscriber failed five times; the log names why, by field.
  Once the cause is fixed, move them back (a repeat is harmless):
  `aws sqs start-message-move-task --source-arn <dead-letter queue ARN> --destination-arn <its queue's ARN>`.

## Telemetry

To turn it on, set `posthog_key` in `dev.tfvars` to the project's token (PostHog, Settings, Project),
apply, and deploy: the hub's task takes the setting with its next deploy. It is not a secret. It can
only send, and tofu refuses a personal key (`phx_...`), which can read the account.

Then send the agent a message and look in PostHog, on the EU cloud:

- **Tracing:** one `invoke_agent oryxa-hub` per turn, with its model and tool calls under it. Open one
  and check that it shows ids, names and numbers, and none of what you wrote.
- **Error tracking:** the hub's errors, grouped by where they were logged. For its code and its place in
  the code, search its `eve_error_id` in the hub's log. No message is kept in either
  ([design.md](design.md), section 10); `eve dev` shows them whole:

```sh
aws logs tail /oryxa-hub-dev/hub --since 24h --filter-pattern '"<eve_error_id>"'
```

To turn it off, empty `posthog_key`, apply and deploy.

## Connected apps

People can connect Gmail, Google Calendar, Slack, Notion and Linear through Composio
([auth.md](auth.md), section 3.8). Off until `composio_apps` is on. In this order: a hub told to read
a secret that has no value does not start.

1. **Make a Composio project** for this hub alone. Its key can reach every account connected in it.
2. **Set the project's OAuth callback verifier** to `https://hub.<domain>/connected`. Without it a sign-in
   never comes back to the hub, and nothing connects. While it is set, accounts cannot be connected from
   Composio's dashboard.
3. **Apply** once with `composio_apps` still off, if the secret `oryxa-hub-dev/hub/composio-api-key` does
   not exist yet.
4. **Set the key** (`put` is in step 5 above):

```sh
read -rs COMPOSIO_API_KEY && put composio-api-key "$COMPOSIO_API_KEY"; unset COMPOSIO_API_KEY
```

5. **Turn it on:** set `composio_apps = true` in `dev.tfvars`, apply, and deploy.
6. **Check it:** on the Settings page, connect an app and ask your agent about something in it. If it
   connects but the agent has no tools, look in the hub's log for `composio: unavailable` and
   `connections not loaded`. The hub sends its key only to MCP addresses on `backend.composio.dev`, and
   no real project has been tried against it yet.

To turn it off, set `composio_apps = false`, apply and deploy. The connections stay, at Composio and in
the database, and work again when it is back on.

## Shared chats

Chats that several people share are a beta (ORY-430). Off for everyone until `shared_chat_orgs` names
an organization, and then on for all of its members and nobody else.

1. **Look up the organization's id** in the hub's database. Copy the team's id (`org_...`) from WorkOS
   (Organizations). This runs one read as a task of its own, with the hub's own database role, and
   changes nothing:

```sh
TEAM=org_...
READ='const db = new (require("pg").Client)(process.env.HUB_DATABASE_URL);
db.connect().then(() => db.query("select org_id from workos_org where workos_org_id = $1", [process.argv[1]]))
  .then(({ rows }) => { console.log("organization", rows[0]?.org_id ?? "not found"); return db.end(); });'
aws ecs run-task --cluster oryxa-hub-dev --launch-type FARGATE --task-definition oryxa-hub-dev-migrate \
  --network-configuration "$(tofu output -raw task_network_configuration)" --query 'tasks[0].taskArn' \
  --overrides "$(jq -n --arg read "$READ" --arg team "$TEAM" \
    '{containerOverrides: [{name: "migrate", command: ["node", "-e", $read, $team]}]}')"
aws logs tail /oryxa-hub-dev/migrate --since 5m   # after about a minute: organization <id>
```

   No line after a few minutes: an apply has changed that task since the last deploy, and its image is not
   there yet. Deploy, and run it again.

2. **Turn it on:** set `shared_chat_orgs = ["<that id>"]` in `dev.tfvars`, apply, and deploy. The plan
   changes one thing, the hub's task definition.
3. **Check it:** the screens are in the web app, which the deploy workflow does not ship: update it as in
   "Updating the web app" first. Then reload the app and open a chat with your agent that has a message in
   it. "Invite a teammate" stands over it, in a team of two or more.

To turn it off, set `shared_chat_orgs = []`, apply and deploy. Nobody can open a shared chat then. They
stay in the database, and are there again when it is back on.

## Memory

Scoped per-person long-term memory runs on AWS Bedrock AgentCore Memory (`infra/envs/dev/memory.tf`,
ORY-363, ORY-399). Off by default (`agentcore_memory = false`): no memory resource, strategy, IAM
policy or `HUB_MEMORY_ID` is created until you turn it on, and Settings hides the Memory tab.

1. **Turn it on:** set `agentcore_memory = true` (and `memory_region`, default `"ap-south-1"`) in
   `dev.tfvars`.
2. **Apply:** run `tofu plan -var-file=dev.tfvars -out=dev.tfplan` and `tofu apply dev.tfplan`.
   This provisions the `aws_bedrockagentcore_memory` resource, its `SEMANTIC` (`/users/{actorId}/facts/`)
   and `USER_PREFERENCE` (`/users/{actorId}/preferences/`) extraction strategies, a least-privilege
   IAM policy on `hub_task` scoped strictly to that memory's ARN (including `ListSessions`,
   `ListEvents` and `DeleteEvent` for complete deletion), and injects `HUB_MEMORY_ID` and
   `HUB_MEMORY_REGION` into the `hub` container. Note that while the memory store lives in Mumbai
   (`ap-south-1`), AWS's built-in extraction strategies may process memory text across Asia-Pacific
   cross-region Bedrock inference profiles.
3. **Deploy** the hub so the running ECS service picks up the new task definition.
4. **Check it:** tell your agent to remember a preference in one chat, open a new chat and ask about
   it, then open **Settings → Memory** to inspect, edit or forget it. If memory calls fail, the hub
   fails open and logs `memory: unavailable:` with the AWS error name only.

To turn it off, set `agentcore_memory = false`, apply and deploy.

## Schedules (Morning Brief, reminders and tasks)

Runtime dynamic schedules (ORY-364) use AWS EventBridge Scheduler delivering IDs-only ticks to an
encrypted SQS FIFO queue (`infra/envs/dev/scheduler.tf`). Off by default (`scheduler = false`): no
schedule group, FIFO queues, delivery role, hub IAM policy, alarms, or `HUB_SCHEDULER_*` environment
variables are created until you turn it on.

1. **Turn it on:** set `scheduler = true` in `dev.tfvars`.
2. **Apply:** run `tofu plan -var-file=dev.tfvars -out=dev.tfplan` and `tofu apply dev.tfplan`.
   This provisions the `oryxa-hub-dev` EventBridge Scheduler group, encrypted FIFO queues
   (`oryxa-hub-dev-schedules.fifo` with 120 s visibility timeout, 4 days of retention and `maxReceiveCount = 5` redrive
   to `oryxa-hub-dev-schedules-dead.fifo`), the `scheduler-delivery` IAM role scoped by
   `aws:SourceAccount` and `aws:SourceArn`, least-privilege `hub_task` IAM grants (manage clocks in
   this group, pass only `scheduler-delivery` to `scheduler.amazonaws.com`, and receive/delete only
   on the primary schedules queue — never the DLQ), CloudWatch alarms (`schedules-dead` and
   `schedules-waiting`) wired to the alarms SNS topic, and injects `HUB_SCHEDULER_*` into the `hub`
   container only.
3. **Deploy** the hub so the running ECS service starts the SQS FIFO long-poller.
4. **Check it once:** set your time zone in Settings, ask the agent for a brief a few minutes from
   now, keep the Mac app open with Claude signed in, and see it arrive: your own Claude writes it. Then
   once more with the app closed: it comes when you open the app, and says that it is late. No test calls AWS, so this is the first real clock; it also shows that
   Scheduler takes the zone as Node names it (`Asia/Calcutta` for `Asia/Kolkata`).

To turn it off, set `scheduler = false`, apply and deploy. This deletes everyone's clocks, and
turning it on again does not bring them back, though the agent still calls those briefs on: each
person has to set theirs again. The same goes for reminders and tasks.

## Upgrading eve

A deploy stops the old task before it starts the new one, so the hub is away for about a minute.
eve's Postgres world serves one eve version at a time: after an eve upgrade, conversations begun on
the old version can be read but not continued, a reply under way is cut off, and new conversations
work, also from a page that was open before (tried from 1.18.0 to 1.29.0; ORY-366 is to carry the
old ones on). Two kinds go on by themselves, in a new session that is told the newest of what was said: the
main chat (ORY-432), and the private one in which a person's agent works for a shared chat (ORY-430). Upgrade
eve on purpose, in its own PR.

## Email

WorkOS emails sign-in codes and team invitations until `own_email` is on. Then the hub sends both
from `signin@<domain>` through SES in Mumbai, at about $0.10 per 1,000, and five more that WorkOS has none of
(ORY-439, ORY-444): a welcome ten minutes after somebody is new; two days later a hand, if they have asked nothing; a
note after a week; a change of somebody's place in the team; and that something has waited an hour for a yes, which
each person can turn off in Settings. The hand and the note have a link of their own for that. In this order, so that
nobody is ever left without an email:

0. **Have a mailbox `hello@<domain>` that a person reads.** Every email's answers go there, and three of them ask for
   one: without it they come back to whoever wrote.

1. **Check SES**, in the hub's account. The first should print `true` and `SUCCESS`, the second `true`
   (out of the sandbox, where SES sends to verified addresses only):

```sh
aws sesv2 get-email-identity --email-identity <domain> \
  --query '[VerifiedForSendingStatus, DkimAttributes.Status]'
aws sesv2 get-account --query ProductionAccessEnabled
```

2. **Turn ours on:** set `own_email = true` in `dev.tfvars`, apply, and deploy. Should it be on already from before
   `newcomers` was there, apply before the hub with that queue is deployed: until then it would hold somebody new in
   `waits`, in front of their own questions.
3. **Sign in once and test an invitation.** Two emails arrive, WorkOS's and ours, with the same code
   (and link for invitations). Check that ours is not in spam, and that the invitation has its stamp: without
   it, SES refused the pictures and the hub sent the email without them. If it does not arrive, the hub's log
   says `a one-time code was not sent` or `an invitation email was not sent`, and why.
4. **See the others once:** change somebody's role in Team and back, let a question of an agent wait for an hour, and
   answer one, to see that it reaches the mailbox. The hand and the note come two and seven days after somebody new. The hub's log says `mail: not sent`, and why, for one that did not go. Look at each in the mail apps
   that your team uses: how Outlook draws them has not been seen yet.
5. **Turn WorkOS's off:** in its dashboard, in the environment the hub uses, Emails, Configuration,
   turn off **both** sign-in (Magic Auth) emails and **invitation emails** so teammates do not
   receive duplicate emails.

To go back, turn WorkOS's emails (both sign-in and invitations) on again first, then set
`own_email = false`, apply and deploy.

If someone says no code arrives, SES may hold their address since an earlier email bounced:

```sh
aws sesv2 get-suppressed-destination --email-address <their address>
aws sesv2 delete-suppressed-destination --email-address <their address>   # once it works again
```

## Tunnel token

tofu creates the tunnel, so the tunnel's secret and token are in the state file. The state bucket
is private, versioned and encrypted; treat read access to it as access to the tunnel. Nothing
else that is secret is in state: `infra/check.sh` fails if a secret value is added to tofu.

## Slack

Postponed. The channel's code stays (`agent/channels/slack.ts`) and is off: with no Slack settings
it refuses every request, and the edge does not forward `/eve/v1/slack`. The hub refuses to start
with some of Slack's settings and not all. Turning it on is its own change: the two secrets back in
`secrets.tf`, `SLACK_TEAM_ID` in `ecs.tf`, the path in the tunnel rule and its test in `edge.tf`,
and the Slack app from `slack/manifest.json`.

## Tear down

Not exercised yet. Before `tofu destroy -var-file=dev.tfvars`: apply `db_deletion_protection =
false` (the database refuses deletion otherwise; the destroy keeps a final snapshot), and delete
the images, because ECR refuses to delete a repository that holds any. Secrets Manager keeps a
deleted secret's name for 30 days, so applying again inside that window needs the secrets restored
or force-deleted first. The destroy also removes the web app's Worker, its routes and the rate rule.

To pause the spend without destroying: set the services' desired count to 0
(`aws ecs update-service --cluster oryxa-hub-dev --service hub --desired-count 0`, and the same for
`--service events`; the next `tofu apply` sets them back to 1) and stop the database
(`aws rds stop-db-instance --db-instance-identifier oryxa-hub-dev`; AWS starts it again after
seven days).
