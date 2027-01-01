// The web app's Worker (infra/envs/dev/edge.tf): what it answers at a path that is not a file, and what goes
// with every page (web/headers.ts).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { headersFor } from "../web/headers.ts";

const tf = readFileSync(new URL("../infra/envs/dev/edge.tf", import.meta.url), "utf8");
const code: string = JSON.parse(/^\s*content\s*= ("export default.*")$/m.exec(tf)?.[1] ?? "");
const { default: worker } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
const ASSETS = { fetch: async (url: URL) => new Response(`the file at ${url.pathname}`) };
const ask = (path: string): Promise<Response> =>
  worker.fetch(new Request(`https://hub.example.com${path}`), { ASSETS });

test("a page of the app gets the start page, and a missing file never does", async () => {
  for (const page of ["/agents", "/chat/1?from=/assets/", "/assets"]) {
    assert.equal(await (await ask(page)).text(), "the file at /");
  }
  // Just after a publish it can be missing for a few seconds: web/index.html then looks again.
  for (const file of ["/assets/index-new.js", "/assets/index-new.css"]) {
    const answer = await ask(file);
    assert.deepEqual([answer.status, await answer.text()], [404, ""]);
  }
});

test("only the page's own scripts run, and no other site shows it in a frame", () => {
  const page =
    '<script>\n  a()\n</script><script id="b">b()</script><script type="module" src="/c.js"></script>';
  const policy = /Content-Security-Policy: (.+)/.exec(headersFor(page))?.[1]?.split("; ") ?? [];
  const hash = (script: string) =>
    `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  assert.ok(
    policy.includes(`script-src 'self' ${hash("\n  a()\n")} ${hash("b()")}`),
    policy.join(),
  );
  assert.ok(policy.includes("default-src 'none'") && policy.includes("frame-ancestors 'none'"));
});

test("Cloudflare is given the headers that the build wrote, and no build goes up without them", () => {
  const dist = "${path.module}/../../../web/dist";
  const config = `headers = fileexists("${dist}/index.html") ? file("${dist}/_headers") : null`;
  assert.ok(tf.includes(config));
});
