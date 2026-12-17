locals {
  hub_host = "hub.${var.domain}"
}

# A remotely managed tunnel: cloudflared in the hub's task dials out to Cloudflare, so nothing
# listens on the internet. The secret (and so the token) lives in tofu state (docs/deploy.md).
resource "random_bytes" "tunnel_secret" {
  length = 32
}

resource "cloudflare_zero_trust_tunnel_cloudflared" "hub" {
  account_id    = var.cloudflare_account_id
  name          = local.name
  config_src    = "cloudflare"
  tunnel_secret = random_bytes.tunnel_secret.base64
}

data "cloudflare_zero_trust_tunnel_cloudflared_token" "hub" {
  account_id = var.cloudflare_account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.hub.id
}

# Only Slack's webhook and the health check are public. Everything else is a 404 at Cloudflare:
# eve's session routes (docs/auth.md 3.2) and its workflow route, which accepts unauthenticated
# calls on the Postgres world. Anchored: cloudflared's Go regexp matches anywhere otherwise.
resource "cloudflare_zero_trust_tunnel_cloudflared_config" "hub" {
  account_id = var.cloudflare_account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.hub.id
  config = {
    ingress = [
      { hostname = local.hub_host, path = "^/eve/v1/(slack|health)$", service = "http://localhost:3000" },
      { service = "http_status:404" },
    ]
  }
}

resource "cloudflare_dns_record" "hub" {
  zone_id = var.cloudflare_zone_id
  name    = local.hub_host
  type    = "CNAME"
  content = "${cloudflare_zero_trust_tunnel_cloudflared.hub.id}.cfargotunnel.com"
  ttl     = 1
  proxied = true
}
