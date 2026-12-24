// Fallback sandbox connection used when HUB_SANDBOX_URL is unset (as under `eve dev` without Cloudflare VMs).
import type { SandboxConnection } from "eve/sandbox/provider";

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
