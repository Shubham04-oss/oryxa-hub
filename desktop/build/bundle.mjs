// Builds dist/: main and the page's bridge, each whole, so the app ships no node_modules. The Agent
// SDK is in main's bundle; Claude Code itself is the person's own.
import { copyFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
await forElectron("src/mac-preload.ts", "mac-preload.cjs", "cjs");
await forElectron("src/approval-preload.ts", "approval-preload.cjs", "cjs");
// The menu bar's picture, for a plain screen and a Retina one (build/icon.mjs).
for (const file of ["trayTemplate.png", "trayTemplate@2x.png"])
  copyFileSync(at(`build/${file}`), at(`dist/${file}`));
