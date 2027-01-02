// Whether eve takes nothing more in a session, where nothing is to be sent there that would tell. The
// stand-in closes what is followed as eve 1.29.0 and 1.34.1 do on the Postgres store: once the session is over.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { overBy } from "#lib/inbox.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";

const ID = "session_1";
let eve: ChannelStandIn;
beforeEach(() => {
  eve = new ChannelStandIn();
});
const line = (type: string) => ({ type, data: {}, meta: { endOfLine: true } });
const over = () => overBy(eve.session(ID) as never);

test("one that goes on is not over, also when nothing was said there yet, and says so soon", async () => {
  const began = Date.now();
  assert.equal(await over(), undefined);
  eve.lines.set(ID, [line("turn.settled")]);
  assert.equal(await over(), undefined);
  assert.ok(Date.now() - began < 2_000, `${Date.now() - began} ms`);
});

test("one from before an upgrade is over, and so is one that ended", async () => {
  eve.lines.set(ID, [line("turn.settled"), line("session.ended")]);
  assert.equal(await over(), "error");
  eve.lines.set(ID, [line("turn.settled")]);
  eve.stranded.add(ID);
  assert.equal(await over(), "updated");
});

test("one that ended without eve being able to write that down is over", async () => {
  eve.ended.add(ID);
  assert.equal(await over(), "error");
  eve.lines.set(ID, [line("turn.settled")]);
  assert.equal(await over(), "error");
});

test("a look that was cut short says nothing", async (t) => {
  eve.lines.set(ID, [line("turn.settled"), line("session.ended")]);
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  await assert.rejects(over(), { name: "AbortError" });
});
