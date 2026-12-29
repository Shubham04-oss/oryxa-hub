// The web app's Worker (infra/envs/dev/edge.tf): what it answers at a path that is not a file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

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
