// What the browser is told of every page of the app (`_headers`, which infra/envs/dev/edge.tf gives to Cloudflare).
import { createHash } from "node:crypto";
import type { Plugin } from "vite";

/** The policy of this page: its own scripts run by what they say, and no other does that is not a file of ours. */
export function headersFor(html: string): string {
  const scripts = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    ([, script = ""]) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`,
  );
  const policy = [
    "default-src 'none'",
    `script-src 'self' ${scripts.join(" ")}`,
    // The parts that we use set some on elements as they measure them.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // The live view may be at the address of the computers' own Worker (`HUB_SANDBOX_URL`).
    "connect-src 'self' wss:",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ];
  return [
    "/*",
    `  Content-Security-Policy: ${policy.join("; ")}`,
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: same-origin",
    "",
  ].join("\n");
}

/** Writes them for the page as it was built. */
export const headers = (): Plugin => ({
  name: "oryxa-headers",
  apply: "build",
  enforce: "post",
  generateBundle(_, bundle) {
    const page = bundle["index.html"];
    if (page?.type !== "asset") return this.error("There is no index.html to write headers for.");
    this.emitFile({ type: "asset", fileName: "_headers", source: headersFor(String(page.source)) });
  },
});
