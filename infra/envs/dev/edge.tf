locals {
  # One address for the web app and the hub's routes: the session cookie is host-only and
  # SameSite=Strict, and the hub refuses changes from any other origin (docs/auth.md, 3.2).
  hub_host   = "hub.${var.domain}"
  web_origin = "https://${local.hub_host}"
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

# Only the web app's routes reach the hub: the health check, eve's conversation routes, sign-in and
# the data routes. Everything else is a 404 at Cloudflare: Slack's webhook (postponed), eve's agent
# info, callbacks and its workflow route, which accepts unauthenticated calls on the Postgres world.
# Anchored, since cloudflared's Go regexp matches anywhere otherwise. Segments allow no dot or
# percent sign, so no `..` (plain or encoded) can climb out to another route.
resource "cloudflare_zero_trust_tunnel_cloudflared_config" "hub" {
  account_id = var.cloudflare_account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.hub.id
  config = {
    ingress = [
      {
        hostname = local.hub_host
        path     = "^/eve/v1/(health|session(/[A-Za-z0-9_-]+)*|(auth|hub)(/[A-Za-z0-9_-]+)+)$"
        service  = "http://localhost:3000"
      },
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

# The web app (web/, built to web/dist before plan): Cloudflare serves its files. A path that is not
# a file is one of the app's own pages, so it gets index.html and the app's router takes over. Not under
# /assets/: a file missing there, as in the seconds after a publish, must not come back as a page.
resource "cloudflare_workers_script" "web" {
  account_id         = var.cloudflare_account_id
  script_name        = "${local.name}-web"
  main_module        = "web.js"
  content            = "export default { fetch: (request, env) => new URL(request.url).pathname.startsWith(\"/assets/\") ? new Response(null, { status: 404 }) : env.ASSETS.fetch(new URL(\"/\", request.url)) };"
  compatibility_date = "2026-12-01"
  bindings           = [{ type = "assets", name = "ASSETS" }]
  assets = {
    directory = "${path.module}/../../../web/dist"
    # The file in the directory has no effect: tofu uploads it, and only what stands here is sent (web/headers.ts).
    # The offline tests have no build, and a real plan stops without one.
    config = {
      headers = fileexists("${path.module}/../../../web/dist/index.html") ? file("${path.module}/../../../web/dist/_headers") : null
    }
  }
}

# Every path on the hub's address is the web app's, except /eve/v1/*: a route with no Worker, which
# Cloudflare sends on through the tunnel. The more specific pattern wins.
resource "cloudflare_workers_route" "web" {
  zone_id = var.cloudflare_zone_id
  pattern = "${local.hub_host}/*"
  script  = cloudflare_workers_script.web.script_name
}

resource "cloudflare_workers_route" "hub" {
  zone_id = var.cloudflare_zone_id
  pattern = "${local.hub_host}/eve/v1/*"
}

# Per-person Cloudflare Sandbox VM storage and live-view WebSocket route. Both stay off until the
# owner deploys vm/ and enables cloudflare_sandbox.
resource "cloudflare_r2_bucket" "vms" {
  count      = var.cloudflare_sandbox ? 1 : 0
  account_id = var.cloudflare_account_id
  name       = "${local.name}-vms"
  location   = "apac"
}

resource "cloudflare_workers_route" "vm_live" {
  count   = var.cloudflare_sandbox ? 1 : 0
  zone_id = var.cloudflare_zone_id
  pattern = "${local.hub_host}/live/*"
  script  = var.sandbox_worker_name
}

# The hub counts sign-in attempts in one process's memory (agent/lib/auth-routes.ts), so a restart
# forgets them. This counts at the edge too, per address: within the Free plan's one rule (10-second
# window and block). A person signing in, or a page loading, sends a handful at most.
# ponytail: off by default (edge_rate_limit). oryxa.in's one rate-limit ruleset is mandate's, and a
# zone holds only one per phase; turn this on once the zone can hold it (a paid plan, or one shared
# ruleset).
resource "cloudflare_ruleset" "rate_limit" {
  count   = var.edge_rate_limit ? 1 : 0
  zone_id = var.cloudflare_zone_id
  name    = "${local.name} rate limits"
  kind    = "zone"
  phase   = "http_ratelimit"
  rules = [{
    ref         = "hub_auth"
    description = "Sign-in on the hub: 10 requests per 10 seconds per address"
    expression  = "starts_with(http.request.uri.path, \"/eve/v1/auth/\")"
    action      = "block"
    ratelimit = {
      characteristics     = ["cf.colo.id", "ip.src"]
      period              = 10
      requests_per_period = 10
      mitigation_timeout  = 10
    }
  }]
}
