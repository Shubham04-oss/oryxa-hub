// Builds dist/: main and the page's bridge, each whole, so the app ships no node_modules. The Agent
// SDK is in main's bundle; Claude Code itself is the person's own.
import { cpSync, rmSync } from "node:fs";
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
// The menu bar's pictures, each for a plain screen and a Retina one (build/icon.mjs).
cpSync(at("build/tray"), at("dist/tray"), { recursive: true });
// The logo on the app's own page (src/no-answer.ts).
cpSync(at("../web/public/logo-tiny.svg"), at("dist/logo-tiny.svg"));
