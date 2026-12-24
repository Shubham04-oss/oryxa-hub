# Oryxa Hub Per-Person VM Worker (`vm/`)

Standalone Cloudflare Worker + SQLite Durable Object (`UserVm`) + Cloudflare Container (`standard-1`)
providing each verified person with an isolated persistent workspace (`/workspace`), command runner,
and headful Chromium browser with live RFB display streaming over `/live/:vmId`.

## Architecture

- **Worker (`src/index.ts`)**: Authenticates Hub control-plane RPCs with HMAC-SHA256 + 30s clock
  skew + replay protection, authenticates `/live/:vmId` WebSocket upgrades with single-use 60s
  HKDF-SHA256 (`"live-view"`) JWS tickets passed via `Sec-WebSocket-Protocol: oryxa-live.<jwt>`,
  and routes strictly to `USER_VM.idFromName("${orgId}:${personId}")`.
- **Durable Object (`src/user-vm.ts`)**: SQLite-backed `UserVm` extending `@cloudflare/containers`
  `Container` (`instance_type: "standard-1"`, `sleepAfter: "10m"`, `locationHint: "apac"`).
  Tracks `control` (`"agent" | "person"`), burned `jti`s, dirty workspace state, active live-view
  WebSockets, periodic 5-minute backups, immediate encrypted browser-profile backups on Give Back
  (`control: "agent"`), graceful backup on `onActivityExpired`, and hard wipe on `DELETE /v1/vm`.
- **Container Daemon (`daemon/server.ts`)**: Non-root Node 24 HTTP+WS server on `:8080` inside the
  container providing `/health`, `/exec`, `/fs/*`, `/browser/*`, `/backup/*`, and `/display`
  (RFB bridge that drops `KeyEvent`/`PointerEvent` frames whenever `control === "agent"`).
- **R2 Persistence**:
  - `vms/${orgId}/${personId}/workspace.tar.zst`
  - `vms/${orgId}/${personId}/browser-profile.tar.zst.enc` (per-user HKDF + AES-256-GCM encrypted)

## Owner Deployment Runbook

Only the owner deploys Cloudflare Workers and applies OpenTofu infrastructure (`docs/deploy.md`).

1. **Generate the shared secret** (32+ bytes, never commit or paste in Linear):

   ```sh
   SECRET=$(openssl rand -base64 48)
   ```

2. **Store the secret in AWS Secrets Manager** (after enabling `cloudflare_sandbox = true` or
   creating `${local.name}/hub/sandbox-secret`):

   ```sh
   aws secretsmanager put-secret-value \
     --secret-id oryxa-hub-dev/hub/sandbox-secret \
     --secret-string "$SECRET"
   ```

3. **Install Worker dependencies and set the matching Cloudflare secret**:

   ```sh
   cd vm
   npm install
   printf '%s' "$SECRET" | npx wrangler secret put HUB_SANDBOX_SECRET
   unset SECRET
   ```

4. **Deploy the Worker and Container image** (Docker must be running locally for container builds):

   ```sh
   npx wrangler deploy
   ```

5. **Enable in OpenTofu (`infra/envs/dev/dev.tfvars`)**:

   ```hcl
   cloudflare_sandbox  = true
   sandbox_url         = "https://oryxa-hub-dev-vm.<your-subdomain>.workers.dev"
   sandbox_worker_name = "oryxa-hub-dev-vm"
   ```

   Then run `tofu plan` / `tofu apply` to provision the `oryxa-hub-dev-vms` R2 bucket, the
   `hub.<domain>/live/*` Worker route, and inject `HUB_SANDBOX_URL` + `HUB_SANDBOX_SECRET` into the
   `hub` ECS container only.
