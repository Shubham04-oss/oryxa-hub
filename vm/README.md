# Oryxa Hub Per-Person VM Worker (`vm/`)

Standalone Cloudflare Worker + SQLite Durable Object (`UserVm`) + Cloudflare Container (`standard-1`)
providing each verified person with an isolated persistent workspace (`/workspace`), command runner,
and headful Chromium browser with live RFB display streaming over `/live/:vmId`.

## Architecture

- **Worker (`src/index.ts`)**: Authenticates Hub control-plane RPCs (including `/v1/exec/ws` live
  streaming upgrades) with HMAC-SHA256 + 30s clock skew + replay protection, authenticates
  `/live/:vmId` WebSocket upgrades with single-use 60s HKDF-SHA256 (`"live-view"`) JWS tickets
  passed via `Sec-WebSocket-Protocol: oryxa-live.<jwt>`, and routes strictly to
  `USER_VM.idFromName("${orgId}:${personId}")`.
- **Durable Object (`src/user-vm.ts`)**: SQLite-backed `UserVm` extending `@cloudflare/containers`
  `Container` (`instance_type: "standard-1"`, `sleepAfter: "10m"`, `locationHint: "apac"`).
  Passes a fresh per-boot 32-byte hex `DAEMON_TOKEN` to the container, tracks `control`
  (`"agent" | "person"`), burned `jti`s, dirty workspace state, active live-view WebSockets,
  its last use (`sleepIfUnused` stops it 10 minutes after, whatever the library's own `sleepAfter`
  timer says), periodic 5-minute backups, immediate encrypted browser-profile backups on Give Back
  (`control: "agent"`), graceful backup on `onActivityExpired`, and epoch-fenced hard wipe on
  `DELETE /v1/vm` (preserving `used_jti` and `container_schedules`).
- **Container Daemon (`daemon/server.ts`, `daemon/rfb.ts`)**: Runs as non-root user `vm` on `:8080`
  (owning `/home/vm/.oryxa/browser-profile` with mode `700`), requires constant-time
  `x-daemon-token` on every route except `/health`, spawns `/exec` and `/exec/ws` commands as
  unprivileged user `agent` (failing closed when `network: "offline"` isolation is unavailable),
  aborts in-flight browser steps on Take Over, and enforces strict RFB 3.8 + noVNC framing on
  `/display`.
- **Desktop (`daemon/desktop.ts`, `desktop/`)**: a top bar and a dock (tint2) under openbox, drawn
  on the screen the live view shows. Those run as `vm`, so none of them can start a program: a click
  in the dock touches a file, and the daemon opens what it names. The clock goes by where
  Cloudflare says the viewer is. Terminal (`xfce4-terminal`) and Files (`thunar`) run as `agent`,
  offline, each in a small screen of its own (Xephyr) that shows as a window. Their home is
  `/workspace`, the one folder that is kept while the machine sleeps; their own settings are in
  `/home/agent`, and are not. Three OS users keep them from the browser's logins:

  | User | Runs | Can reach |
  | --- | --- | --- |
  | `vm` | daemon, Xvnc, openbox, tint2, Chromium | the main screen, the browser's profile |
  | `agent` | commands, Terminal, Files | `/workspace`, the two small screens |
  | `screen` | the small screens | the main screen with a limited key: no typed keys, no pictures |

  The small screens have clipboards of their own. What the person pastes (⌘V, up to 256 KB) is lent to
  the one of the two that has the keys, just before the key gets there, and to neither when the browser
  has them. Once the agent has the computer again, nothing that was pasted, or copied in the browser or
  Files, is left for it.

  ⌘A and ⌘C reach the daemon as the release of keys that no keyboard has (`asksFor` in `daemon/rfb.ts`),
  of which an older image takes no notice. In the browser and Files they become Ctrl+A and Ctrl+C, in
  Terminal nothing. The daemon answers each ⌘C with one text message on the live view's socket, empty
  where there is nothing for the Mac, and the app takes one answer to each press, within 5 seconds.
  The answer is never what the clipboard holds, since any page can fill that: it is what was marked, noted
  apart from the page's own scripts before the key goes out, on the page that a real Ctrl+C then came to
  (`copied` in `daemon/hands.ts`). Never a password field, never more than 256 KB, and only plain
  text. A password that the page itself shows as plain text, and a one-time code, are copied at the person's
  own ⌘C. Where every page says that no key came to it, the address bar had it, and only the whole address of
  a tab in front is taken.
  Nothing from Files goes to the Mac. What was copied there is pasted there, before the text the Mac had.

  Known limits: only a US keyboard's characters can be typed in Terminal and Files (any can be pasted),
  nothing copied there can be pasted elsewhere yet, and Files has no viewer for what it lists. A page can
  mark text itself, before ⌘C: that is copied, as in any browser. What a page copies in a way of its own
  (Google Docs, a drawing, a paper in the browser's viewer) and a part of an address stay in the computer:
  there Ctrl+C and Ctrl+V do it. Text copied on the Mac after files were copied in Files cannot be told
  from older text: the first ⌘V there still pastes the files. Ctrl+V
  pastes in Terminal too, so a program there never gets it. A program left running in Terminal does not
  keep the machine awake: it ends with it, 10 minutes after the last use of the mouse or the keys.
- **Mouse and keys (`daemon/hands.ts`)**: `/browser/computer` takes one step of the agent's and answers
  with a picture of the screen (`maim`), and the address and title of the page in it. On a web page it goes through Playwright, never the screen, only
  on the site the call names, and never while a field for a password, a code or a card is filled in; in
  Files and on the dock it goes through `xdotool`. It refuses the browser's own bar and menus, and the
  Terminal window, which is the person's: the agent has its own commands. Typing asks before each letter
  which field has the keys, and on whose site, since a page can hand them on. While the mouse is used,
  every other site's frame on the page is kept from taking it, since a page can bring one under the
  pointer. Each frame is asked for itself, apart from the page's own scripts; where none says that the
  pointer came to it, the step is refused. Of several tabs it is the one in front. A step carries the hub's
  `id`: `{"action":"stop","id":…}` ends it, also one still waiting for the machine to wake, and never
  wakes a machine itself.

  Known limits: a page that moves the keys to another field as one is pressed gets that one letter there,
  and the next is refused. A page can hide a field for a password from us in a closed shadow root: that
  it has the keys, where that is of its whole body or of something that takes the keys itself; that it is
  filled in, in any. Another site's page that comes under the pointer within the last few milliseconds
  sees the button go down, but gets no click.
- **R2 Persistence** (both snapshots encrypted with per-user, per-purpose HKDF-SHA256 + AES-256-GCM
  with AAD `${orgId}:${personId}:${purpose}`):
  - `vms/${orgId}/${personId}/workspace.tar.zst.enc`
  - `vms/${orgId}/${personId}/browser-profile.tar.zst.enc`

## Check the desktop

`test/desktop.image.ts` uses the desktop in its own image as a person would, through the live view.
`test/hands.image.ts` uses it as the agent does, with the mouse and the keys on pages of its own. CI
runs both when `vm/` changes; their first lines say how to run them by hand.

## Owner Deployment Runbook

Only the owner deploys Cloudflare Workers and applies OpenTofu infrastructure (`docs/deploy.md`).
Ensure your `CLOUDFLARE_API_TOKEN` includes **Account, Workers R2 Storage, Edit** in addition to the
permissions listed in `docs/deploy.md`.

**Order matters:** the R2 bucket must exist before `wrangler deploy`, and the Worker must exist
before OpenTofu attaches the `hub.<domain>/live/*` route.

1. **Ensure the empty AWS secret container exists** (already created by `tofu apply` even while
   `cloudflare_sandbox = false`):

   ```sh
   cd infra/envs/dev
   tofu plan -var-file=dev.tfvars -out=dev.tfplan
   tofu apply dev.tfplan
   ```

2. **Generate the shared secret** (32+ bytes, never commit or paste in Linear) **and store it in
   AWS Secrets Manager BEFORE flipping `cloudflare_sandbox = true`**:

   ```sh
   SECRET=$(openssl rand -base64 48)
   aws secretsmanager put-secret-value \
     --secret-id oryxa-hub-dev/hub/sandbox-secret \
     --secret-string "$SECRET"
   ```

3. **Create the R2 bucket FIRST** (set `cloudflare_sandbox = true`, `sandbox_url`, and
   `sandbox_worker_name` in `infra/envs/dev/dev.tfvars`, then target only the R2 bucket so OpenTofu
   owns it before `wrangler deploy`):

   ```hcl
   # infra/envs/dev/dev.tfvars
   cloudflare_sandbox  = true
   sandbox_url         = "https://oryxa-hub-dev-vm.<your-subdomain>.workers.dev"
   sandbox_worker_name = "oryxa-hub-dev-vm"
   ```

   ```sh
   cd infra/envs/dev
   tofu apply -var-file=dev.tfvars -target='cloudflare_r2_bucket.vms[0]'
   ```

4. **Install Worker dependencies, upload `HUB_SANDBOX_SECRET`, and deploy the Worker + Container**
   (Docker must be running locally for container builds):

   ```sh
   cd vm
   pnpm install --frozen-lockfile
   printf '%s' "$SECRET" | pnpm exec wrangler secret put HUB_SANDBOX_SECRET
   unset SECRET
   pnpm exec wrangler deploy
   ```

5. **Attach the Cloudflare `/live/*` route and inject ECS env/secret** with a full OpenTofu apply:

   ```sh
   cd infra/envs/dev
   tofu plan -var-file=dev.tfvars -out=dev.tfplan
   tofu apply dev.tfplan
   ```

   This attaches `hub.<domain>/live/*` to the deployed `oryxa-hub-dev-vm` Worker and injects
   `HUB_SANDBOX_URL` + `HUB_SANDBOX_SECRET` into the `hub` ECS container only.
