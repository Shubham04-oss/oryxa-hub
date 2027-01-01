// What the Worker does before it knows who asks: its address is public, so nobody's body is held for nothing.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { signControlRequest } from "../src/auth.ts";

// The machine itself is tested in user-vm.test.ts; here it only says what reached it.
registerHooks({
  load: (url, context, next) =>
    url.endsWith("/src/user-vm.ts")
      ? { format: "module", source: "export class UserVm {}", shortCircuit: true }
      : next(url, context),
});
const { default: worker, MOST_BYTES } = await import("../src/index.ts");

const SECRET = "oryxa_index_test_secret_at_least_32_characters_long";
const env = {
  HUB_SANDBOX_SECRET: SECRET,
  USER_VM: {
    idFromName: (name: string) => name,
    get: () => ({ fetch: async (request: Request) => new Response(await request.text()) }),
  },
} as never;
const signed = (body: string) =>
  signControlRequest({
    ...{ method: "POST", path: "/v1/exec", secret: SECRET, body },
    orgId: "0193c5a2-0000-7000-8000-000000000001",
    personId: "0193c5a2-0000-7000-8000-000000000002",
  });
/** A body that comes in parts of 1 MB for as long as it is read, and how many were. */
function endless() {
  let read = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        read += 1;
        if (read > 64) controller.close();
        else controller.enqueue(new Uint8Array(1024 * 1024));
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, read: () => read };
}
const post = (headers: HeadersInit, body: BodyInit) =>
  worker.fetch(
    new Request("https://vm.test/v1/exec", { method: "POST", headers, body, duplex: "half" } as RequestInit),
    env,
  );

test("a signed body reaches the machine as it was sent", async () => {
  const body = JSON.stringify({ command: "é".repeat(100_000) });
  const response = await post(await signed(body), body);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), body);
});

test("a request with no signature, or an old one, is refused with nothing of its body read", async () => {
  const old = { ...(await signed("x")), "x-oryxa-timestamp": "1000000000" };
  for (const headers of [{}, old]) {
    const body = endless();
    assert.equal((await post(headers, body.stream)).status, 401);
    assert.equal(body.read(), 0);
  }
});

test("a body past the most is read no further, whatever length it says", async () => {
  const body = endless();
  const response = await post(await signed("x"), body.stream);
  assert.equal(response.status, 413);
  assert.ok(body.read() <= MOST_BYTES / (1024 * 1024) + 1, `${body.read()} parts`);
});
