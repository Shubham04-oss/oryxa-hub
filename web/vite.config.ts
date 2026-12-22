import { cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { eveVite } from "eve/vite";
import { defineConfig } from "vite";

// Amazon DCV's web player, which AWS ships only inside this package (web/src/live-view.tsx). It
// loads its workers and decoders by address, so its files are also served, licence included.
const player = join(
  dirname(fileURLToPath(import.meta.resolve("bedrock-agentcore/browser/live-view"))),
  "nice-dcv-web-client-sdk/dcvjs-esm",
);
cpSync(player, "public/dcvjs", { recursive: true, filter: (file) => !file.endsWith("dcv.js") });

// eveVite starts the agent from the repository root and proxies /eve/v1/* to it.
export default defineConfig({
  plugins: [react(), eveVite({ eveRoot: ".." })],
  resolve: { alias: { dcv: join(player, "dcv.js") } },
});
