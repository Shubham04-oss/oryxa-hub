# Deploy: AWS dev (ap-south-1)

The owner's runbook for the dev environment. Every step here is run by the owner, by hand, with
their own credentials. `infra/` is only ever checked offline in CI, and the deploy workflow does
nothing until step 7 turns it on.

What it builds (`infra/envs/dev`, OpenTofu):

| Piece | What |
| --- | --- |
| Network | A VPC over two zones. The hub's task sits in a public subnet with a public IP and no inbound from the internet (no NAT gateway). The database sits in private subnets with no route out |
| Database | RDS PostgreSQL 18, one `db.t4g.micro` (single zone, 20 GB growing to 100 GB), private, TLS forced, encrypted, RDS-managed master password, 7-day backups. Two databases: `hub` (ours) and `eve_world` (eve's) |
| Secrets | Nine empty containers in Secrets Manager; you set the values (step 5), so none is in tofu state. The one exception is the tunnel token (see Tunnel token) |
| Service | ECS on Fargate Spot: one `hub` task (eve, plus a `cloudflared` sidecar), one `events` task (the event subscribers, from the same image), and a one-off `migrate` task that creates the database roles and applies the hub's migrations |
| Edge | A Cloudflare Tunnel. `hub.<domain>` reaches only `/eve/v1/slack` and `/eve/v1/health`; everything else is a 404 at Cloudflare |
| Events | The new EventBridge Custom Event Bus (7 days' retention), and for each subscriber (`usage`, `audit`) a FIFO queue, a dead-letter queue and an alarm on it. The hub's task role may publish to that bus and do nothing else; the `events` task takes events off the two queues and writes the usage ledger and the audit log |
| Deploys | An IAM role for the deploy workflow through GitHub OIDC (no long-lived keys). It can push the image, run `migrate` and roll `hub`; it cannot change infrastructure |

## Cost

About **$37 a month** while it runs, before model usage and the event bus (not estimated yet).
An estimate from list prices for Mumbai, not checked against a bill:

| Item | Per month |
| --- | --- |
| RDS `db.t4g.micro` and 20 GB of storage | about $16 |
| Fargate Spot, 0.25 vCPU and 1 GB, always on (about $11 without Spot) | about $3.50 |
| The task's public IPv4 address | about $3.70 |
| The `events` task: Fargate Spot, 0.25 vCPU and 0.5 GB, always on, and its public IPv4 address | about $6.50 |
| Two alarms and their topic | about $0.20 |
| Eleven secrets and one KMS key | about $5.40 |
| Logs and image storage | about $1 |
| The event bus and four queues | not estimated yet: billed per event published, delivered and retained |

Cloudflare Tunnel is free. Model calls are billed by the provider behind the AI Gateway.
To stop the spend, see Tear down.

## 0. You need

- AWS CLI with an admin profile on the dev account, OpenTofu 1.10 or later, `jq`, `openssl`, `gh`.
- A Cloudflare zone for the domain, and an API token with Zone DNS edit and Account Cloudflare
  Tunnel edit.
- A Cloudflare AI Gateway with a provider key stored in it, and a token with AI Gateway Run.
- Admin rights in the Slack workspace the app will live in.
- The WorkOS application the web app signs in with, with Magic Auth turned on (dashboard,
  Authentication). Its client id (`client_...`) goes in `dev.tfvars` and is not a secret; its API
  key is (step 5). Also in `dev.tfvars`: `web_origin`, where the web app is served.

```sh
export AWS_PROFILE=<your profile> AWS_REGION=ap-south-1
export CLOUDFLARE_API_TOKEN=...   # from your password manager; never commit it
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

## 2. Slack app

1. At api.slack.com/apps choose **Create New App**, **From a manifest**, pick the workspace, and
   paste `slack/manifest.json` with `HUB_HOST` replaced by `hub.<your domain>`.
2. **Install to Workspace.** Keep three values for step 5 and step 3: the **Bot User OAuth Token**
   (`xoxb-...`), the **Signing Secret** (Basic Information), and the workspace's **team id**
   (`T...`; it is in the workspace URL `app.slack.com/client/T...`).

Slack cannot verify the request URL yet, because nothing answers there until step 8.

## 3. Values

```sh
cd infra/envs/dev
cp dev.tfvars.example dev.tfvars   # ignored by git; nothing in it is secret
```

Fill it in. Check which PostgreSQL 18 version Mumbai offers and use the newest:

```sh
aws rds describe-db-engine-versions --engine postgres \
  --query 'DBEngineVersions[?starts_with(EngineVersion, `18`)].EngineVersion'
```

If the account already has GitHub's OIDC provider (another stack made it), set
`github_oidc_provider_arn` as the example shows. This stack then uses it without owning it.

The deploy role trusts one exact token subject. Check that the default in `variables.tf` is what
GitHub issues for this repository, and set `github_oidc_sub_prefix` if it differs (otherwise the
first deploy fails at the AWS sign-in step):

```sh
gh api repos/Shubham04-oss/oryxa-hub/actions/oidc/customization/sub --jq .sub_claim_prefix
```

## 4. Apply

```sh
tofu init -backend-config="bucket=$BUCKET"
tofu plan -var-file=dev.tfvars -out=dev.tfplan   # read it
tofu apply dev.tfplan
```

The service starts on the image tag `bootstrap`, which does not exist, so ECS fails that first
deployment and stops. The first deploy (step 8) brings it up.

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
# Not under hub/: the hub's task cannot read it. Event consumers will (docs/schema.md, section 4).
aws secretsmanager put-secret-value --secret-id oryxa-hub-dev/events/database-url \
  --secret-string "postgres://hub_events:$(openssl rand -hex 24)@$HOST:5432/hub?$TLS" >/dev/null

# The root key that encrypts stored conversations. Keep a copy in your password manager: without
# it the stored conversations cannot be read.
put world-encryption-keys "[{\"id\":\"k1\",\"from\":\"2026-01-01T00:00:00Z\",\"key\":\"$(openssl rand -base64 32)\"}]"

read -rs AI_GATEWAY_KEY && put ai-gateway-key "$AI_GATEWAY_KEY"                    # AI Gateway Run token
read -rs SLACK_BOT_TOKEN && put slack-bot-token "$SLACK_BOT_TOKEN"                  # xoxb-...
read -rs SLACK_SIGNING_SECRET && put slack-signing-secret "$SLACK_SIGNING_SECRET"
read -rs WORKOS_API_KEY && put workos-api-key "$WORKOS_API_KEY"                    # sk_live_... or sk_test_...
unset AI_GATEWAY_KEY SLACK_BOT_TOKEN SLACK_SIGNING_SECRET WORKOS_API_KEY

# Seals the web app's session cookies. A new value signs everyone out.
put session-secret "$(openssl rand -base64 48)"
```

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

From then on every push to `main` deploys once `ci` passes on it. A red `main` deploys nothing.
Set it to `false`, or delete it, to stop.

## 8. First deploy

The workflow must be on `main` first. Then:

```sh
gh workflow run deploy.yml --repo "$REPO" --ref main
gh run watch --repo "$REPO"
```

It builds the image and pushes it (tagged with the commit), runs the `migrate` task (creates the
roles `hub_eve`, `hub_app` and `hub_events` and the database `eve_world`, then applies the hub's
migrations from `db/migrations/`; safe to rerun), then rolls `events` (the event subscribers) and then `hub`. The new hub task checks
its settings, runs eve's own database migrations, and starts eve; `cloudflared` joins the tunnel
only once eve is healthy. The job fails if `migrate` exits non-zero, or if the rollout fails or
takes more than 20 minutes.

Check the edge:

```sh
HUB=$(tofu output -raw hub_url)
curl -s -o /dev/null -w '%{http_code}\n' "$HUB/eve/v1/health"                    # 200
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$HUB/eve/v1/session"           # 404
curl -s -o /dev/null -w '%{http_code}\n' "$HUB/.well-known/workflow/v1/flow"     # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$HUB/eve/v1/slack"             # 401: no signature
```

Then in the Slack app's settings open **Event Subscriptions** and press **Retry** next to the
request URL (and save **Interactivity** again if it asks), so Slack verifies it.

## 9. The spike's check (ORY-361)

1. Send the app a direct message in Slack. It replies.
2. Restart the service: `aws ecs update-service --cluster oryxa-hub-dev --service hub --force-new-deployment`.
   Wait until `aws ecs wait services-stable --cluster oryxa-hub-dev --services hub` returns.
3. Reply in the same thread. It answers with the earlier messages still in mind.

If something fails, the logs say why:

```sh
aws logs tail /oryxa-hub-dev/hub --since 30m       # eve and cloudflared
aws logs tail /oryxa-hub-dev/migrate --since 30m
aws logs tail /oryxa-hub-dev/events --since 30m    # the event subscribers
```

A hub that stops at once with `... is not set` is missing a value from step 5.

## Events

The `events` task writes the usage ledger and the audit log (docs/schema.md, section 5). An event
a subscriber cannot write is retried, and after five tries it moves to that subscriber's
dead-letter queue, which alarms. Subscribe to the alarms once, and confirm the email AWS sends:

```sh
aws sns subscribe --topic-arn "$(tofu output -raw alarm_topic_arn)" --protocol email \
  --notification-endpoint <your email address>
```

When one alarms, look before moving anything (`usage` or `audit`):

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

## Upgrading eve

A deploy stops the old task before it starts the new one, so the hub is away for about a minute.
eve's Postgres world serves one eve version at a time: after an eve upgrade, only new
conversations work, and conversations opened on the old version cannot continue (ORY-366 measures
this). Upgrade eve on purpose, in its own PR.

## Tunnel token

tofu creates the tunnel, so the tunnel's secret and token are in the state file. The state bucket
is private, versioned and encrypted; treat read access to it as access to the tunnel. Nothing
else that is secret is in state: `infra/check.sh` fails if a secret value is added to tofu.

## Tear down

Not exercised yet. Before `tofu destroy -var-file=dev.tfvars`: apply `db_deletion_protection =
false` (the database refuses deletion otherwise; the destroy keeps a final snapshot), and delete
the images, because ECR refuses to delete a repository that holds any. Secrets Manager keeps a
deleted secret's name for 30 days, so applying again inside that window needs the secrets restored
or force-deleted first.

To pause the spend without destroying: set the service's desired count to 0
(`aws ecs update-service --cluster oryxa-hub-dev --service hub --desired-count 0`; the next
`tofu apply` sets it back to 1) and stop the database
(`aws rds stop-db-instance --db-instance-identifier oryxa-hub-dev`; AWS starts it again after
seven days).
