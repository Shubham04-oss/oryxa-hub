# Containers only: the owner sets each value with the AWS CLI (docs/deploy.md), so none of these
# is in tofu state.
locals {
  # name => [what it holds, the environment variable the hub reads it as]. Slack is postponed: its
  # two secrets come back here, with SLACK_TEAM_ID in ecs.tf, when it is turned on.
  secrets = {
    "database-url"          = ["Postgres URL as hub_eve, to the eve_world database", "WORKFLOW_POSTGRES_URL"]
    "hub-database-url"      = ["Postgres URL as hub_app, to the hub database", "HUB_DATABASE_URL"]
    "world-encryption-keys" = ["JSON list of root keys that encrypt stored conversations", "WORKFLOW_POSTGRES_ENCRYPTION_KEYS"]
    "ai-gateway-key"        = ["Cloudflare AI Gateway token (AI Gateway Run)", "HUB_AI_GATEWAY_KEY"]
    "workos-api-key"        = ["WorkOS API key: the hub signs people in through WorkOS's API", "WORKOS_API_KEY"]
    "session-secret"        = ["Seals the web app's session cookies (32 characters or more)", "HUB_SESSION_SECRET"]
  }
}

resource "aws_secretsmanager_secret" "hub" {
  for_each    = local.secrets
  name        = "${local.name}/hub/${each.key}"
  description = each.value[0]
  kms_key_id  = aws_kms_key.main.arn
}

# Composio's project key, for the apps people connect. Out of the map above because it is optional: a
# task that names a secret with no value never starts, so the hub reads it only once composio_apps says
# the owner has set it.
resource "aws_secretsmanager_secret" "composio_api_key" {
  name        = "${local.name}/hub/composio-api-key"
  description = "Composio project API key: the hub connects people's apps through Composio"
  kms_key_id  = aws_kms_key.main.arn
}

# Shared HMAC/HKDF secret between the hub and the Cloudflare VM Worker. Out of the map above
# because it is optional: a task that names a secret with no value never starts, so the hub reads
# it only once cloudflare_sandbox says the owner has set it.
resource "aws_secretsmanager_secret" "sandbox_secret" {
  name        = "${local.name}/hub/sandbox-secret"
  description = "Shared HMAC/HKDF secret authenticating Hub control-plane RPCs and live-view tickets to Cloudflare VMs"
  kms_key_id  = aws_kms_key.main.arn
}

# The event consumers' role (hub_events). Kept out of the map above, so the hub never holds it: only
# the migrate task reads it, to set the role's password, and later the consumers.
resource "aws_secretsmanager_secret" "events_database_url" {
  name        = "${local.name}/events/database-url"
  description = "Postgres URL as hub_events, to the hub database"
  kms_key_id  = aws_kms_key.main.arn
}

# The exception: tofu creates the tunnel, so its token is in state anyway (like the tunnel secret).
# Only cloudflared reads it; the hub container never sees it.
resource "aws_secretsmanager_secret" "tunnel_token" {
  name        = "${local.name}/cloudflared/tunnel-token"
  description = "Cloudflare Tunnel token for the cloudflared sidecar"
  kms_key_id  = aws_kms_key.main.arn
}

resource "aws_secretsmanager_secret_version" "tunnel_token" {
  secret_id     = aws_secretsmanager_secret.tunnel_token.id
  secret_string = data.cloudflare_zero_trust_tunnel_cloudflared_token.hub.token
}
