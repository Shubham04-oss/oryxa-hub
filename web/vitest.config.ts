import { defineConfig } from "vitest/config";

// Its own config, so the tests never load vite.config.ts and start the agent.
export default defineConfig({
  test: { environment: "node", include: ["src/**/*.test.tsx", "visual/**/*.test.ts"] },
});
