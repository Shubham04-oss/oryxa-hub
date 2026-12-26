import assert from "node:assert/strict";
import { test } from "node:test";
import { viewOf } from "#lib/session-view.ts";

test("a session read only in part is an error, not a session where nothing waits", async () => {
  const cut = new AbortController();
  const session = {
    // As a stream that ends quietly when it is cut off.
    async *stream() {
      cut.abort();
      yield* [];
    },
  } as unknown as Parameters<typeof viewOf>[0];
  await assert.rejects(viewOf(session, cut.signal), { name: "AbortError" });
  assert.ok(await viewOf(session));
});
