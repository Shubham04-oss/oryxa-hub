import react from "@vitejs/plugin-react";
import { eveVite } from "eve/vite";
import { defineConfig } from "vite";
import { headers } from "./headers.ts";

// eveVite starts the agent from the repository root and proxies /eve/v1/* to it.
export default defineConfig({
  plugins: [react(), eveVite({ eveRoot: ".." }), headers()],
});
