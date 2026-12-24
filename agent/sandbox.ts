// Per-person Cloudflare Container VM sandbox, with automatic fallback to NoSandbox only when
// HUB_SANDBOX_URL is unset so `eve build` and `eve dev` without Cloudflare credentials still work
// under one consistent provider name (`cloudflare-vm`).
import { defineSandbox } from "eve/sandbox";
import { defineSandboxProvider, SandboxSessionGoneError } from "eve/sandbox/provider";
import {
  type CloudflareSandboxArtifact,
  type CloudflareSandboxEnvironmentOptions,
  type CloudflareSandboxOpenOptions,
  type CloudflareSandboxState,
  cloudflareSandboxImplementation,
} from "#lib/cf-sandbox.ts";
import { noSandboxConnection } from "#lib/no-sandbox.ts";
import { vmFromEnv } from "#lib/vm.ts";

type HubSandboxState = CloudflareSandboxState | { readonly fallback: true };

const isFallbackState = (state: unknown): state is { readonly fallback: true } =>
  typeof state === "object" &&
  state !== null &&
  (state as { fallback?: unknown }).fallback === true;

const cf = cloudflareSandboxImplementation({});

const HubSandbox = defineSandboxProvider<
  CloudflareSandboxEnvironmentOptions,
  CloudflareSandboxOpenOptions | undefined,
  CloudflareSandboxArtifact,
  HubSandboxState
>({
  name: "cloudflare-vm",
  stateProtocolVersion: 1,
  environment() {
    return {
      prepare: (ctx) => cf.prepare(ctx),
      async start(ctx, open) {
        if (!vmFromEnv()) return { connection: noSandboxConnection, state: { fallback: true } };
        return cf.start(ctx, open);
      },
      async resume(ctx, artifact, state) {
        if (!vmFromEnv()) return noSandboxConnection;
        if (isFallbackState(state)) {
          throw new SandboxSessionGoneError(
            "Cloudflare Sandbox VM is now configured; starting a fresh sandbox session.",
          );
        }
        return cf.resume(ctx, artifact, state);
      },
      async onSessionEnd(ctx, state, endOptions) {
        if (!state || isFallbackState(state) || !vmFromEnv()) return;
        await cf.onSessionEnd(ctx, state, endOptions);
      },
    };
  },
});

export const environment = HubSandbox.environment({ idleTimeoutMs: false });
export default defineSandbox(() => environment.open());
