# Containers only: the owner sets each value with the AWS CLI (docs/deploy.md), so none of these
# is in tofu state.
locals {
  # name => [what it holds, the environment variable the hub reads it as]
  secrets = {
    "database-url"          = ["Postgres URL as hub_eve, to the eve_world database", "WORKFLOW_POSTGRES_URL"]
    "hub-database-url"      = ["Postgres URL as hub_app, to the hub database", "HUB_DATABASE_URL"]
    "world-encryption-keys" = ["JSON list of root keys that encrypt stored conversations", "WORKFLOW_POSTGRES_ENCRYPTION_KEYS"]
    "ai-gateway-key"        = ["Cloudflare AI Gateway token (AI Gateway Run)", "HUB_AI_GATEWAY_KEY"]
    "slack-bot-token"       = ["Slack bot token (xoxb-...)", "SLACK_BOT_TOKEN"]
    "slack-signing-secret"  = ["Slack signing secret: verifies Slack's webhooks", "SLACK_SIGNING_SECRET"]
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
