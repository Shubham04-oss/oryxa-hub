// Fallback sandbox used when HUB_SANDBOX_URL is unset (as under `eve dev` without Cloudflare VMs).
import { defineSandboxProvider, type SandboxConnection } from "eve/sandbox/provider";

const refuse = async (): Promise<never> => {
  throw new Error("this agent has no sandbox");
};

export const noSandboxConnection: SandboxConnection = {
  spawn: refuse,
  readFile: refuse,
  writeFiles: refuse,
  removePath: refuse,
  stop: async () => {},
};

/** Opens without error, so eve's per-session prewarm stays quiet, and refuses every operation. */
export const NoSandbox = defineSandboxProvider({
  name: "none",
  environment() {
    return {
      async prepare(ctx) {
        // Workspace or skill files would need a real sandbox; fail the build rather than drop them.
        if (!ctx.isEmpty) throw new Error("NoSandbox cannot hold workspace or skill files");
        return {};
      },
      async start() {
        return { connection: noSandboxConnection, state: {} };
      },
      async resume() {
        return noSandboxConnection;
      },
      async onSessionEnd() {},
    };
  },
});
