// Builds dist/: main and the local agent's preload and page, each whole, so the app ships no
// node_modules. The Agent SDK is in main's bundle; Claude Code itself is the person's own.
import { copyFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const dist = at("dist");
rmSync(dist, { recursive: true, force: true });

const forElectron = (entry, file, format) =>
  build({
    configFile: false,
    logLevel: "warn",
    root: at("."),
    ssr: { noExternal: true },
    build: {
      ssr: at(entry),
      outDir: dist,
      emptyOutDir: false,
      target: "esnext",
      rolldownOptions: {
        external: ["electron"],
        output: { format, entryFileNames: file, codeSplitting: false },
      },
    },
  });
await forElectron("src/main.ts", "main.js", "es");
// A sandboxed preload can only be CommonJS.
await forElectron("src/local/preload.ts", "preload.cjs", "cjs");
await forElectron("src/mac-preload.ts", "mac-preload.cjs", "cjs");
await build({
  configFile: false,
  logLevel: "warn",
  root: at("src/local/page"),
  // Loaded as files, so every address is relative.
  base: "./",
  plugins: [react()],
  build: { outDir: at("dist/page"), emptyOutDir: true, target: "esnext" },
});
// The one picture the web app's shared pieces show there.
copyFileSync(at("../web/public/agent-main.svg"), at("dist/page/agent-main.svg"));
