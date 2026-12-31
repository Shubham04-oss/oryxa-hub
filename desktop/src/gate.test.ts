import assert from "node:assert/strict";
import { connect, createServer, isIP, type Server, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { after, before, test } from "node:test";
import { openGate } from "./gate.ts";

// ::1 stands in for the internet here, and 127.0.0.1 for this Mac: a Mac has no other address of its own
// that every one of them has. A Linux without IPv6, as some containers are, answers to 127.0.0.2.
const hasSix = Object.values(networkInterfaces()).some((all) =>
  all?.some(({ address }) => address === "::1"),
);
const away = hasSix ? "::1" : "127.0.0.2";
const isAway = (ip: string) => ip === away;
/** Answers "in" to whatever comes, and counts it. */
let inside: Server;
let port: number;
let reached = 0;
/** Where each name leads, one answer after the other: the last one stays. */
const answers: Record<string, string[]> = {
  "public.test": [away],
  "private.test": ["127.0.0.1"],
  "rebinds.test": [away, "127.0.0.1"],
};
let asked: string[] = [];
const resolve = async (host: string) => {
  asked.push(host);
  const found = answers[host];
  const address = found && found.length > 1 ? found.shift() : found?.[0];
  if (!address) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  return [{ address, family: isIP(address) }];
};
let gate: { port: number; close: () => void };

before(async () => {
  inside = createServer((socket) => {
    reached++;
    socket.on("error", () => {});
    socket.once("data", (bytes) => socket.end(`in on ${socket.localAddress}: ${bytes}`));
  });
  // Every address of this machine, as many a server does.
  await new Promise<void>((done) => inside.listen(0, hasSix ? "::" : "0.0.0.0", done));
  port = (inside.address() as { port: number }).port;
  gate = await openGate({
    isTyped: (host, at) => host === "typed.test" && at === port,
    net: {
      resolve: (host) => (host === "typed.test" ? resolve("private.test") : resolve(host)),
      isAway,
    },
  });
});
after(() => {
  gate.close();
  inside.close();
});

/** What came back through the gate from a host, as Chromium asks for one. */
async function through(host: string, at = port, words = "hello", first = Buffer.from([5, 1, 0])) {
  const socket: Socket = connect(gate.port, "127.0.0.1");
  const chunks: Buffer[] = [];
  const closed = new Promise<void>((done) => socket.once("close", () => done()));
  socket.on("error", () => {});
  socket.on("data", (bytes: Buffer) => chunks.push(bytes));
  const name = Buffer.from(host);
  socket.write(first);
  // In pieces, and all that follows at once: neither may be lost.
  socket.write(Buffer.from([5, 1]));
  await new Promise((done) => setTimeout(done, 20));
  socket.write(
    Buffer.concat([
      Buffer.from([0, 3, name.length]),
      name,
      Buffer.from([at >> 8, at & 255]),
      Buffer.from(words),
    ]),
  );
  await closed;
  const all = Buffer.concat(chunks);
  assert.deepEqual([...all.subarray(0, 2)], [5, 0]);
  return { answer: all[3], text: all.subarray(12).toString() };
}

test("a name out on the internet is reached, at the address that was checked", async () => {
  assert.deepEqual(await through("public.test"), { answer: 0, text: `in on ${away}: hello` });
});

test("nothing on this Mac is, by name or by number", async () => {
  const before = reached;
  for (const host of ["private.test", "localhost", "127.0.0.1", "::", "::ffff:127.0.0.1"])
    assert.notEqual((await through(host)).answer, 0, host);
  assert.equal(reached, before);
});

test("a name that leads elsewhere the second time is asked for only once", async () => {
  asked = [];
  assert.equal((await through("rebinds.test")).text, `in on ${away}: hello`);
  assert.deepEqual(asked, ["rebinds.test"]);
  // The next connection hears the other answer, and goes nowhere.
  const before = reached;
  assert.notEqual((await through("rebinds.test")).answer, 0);
  assert.equal(reached, before);
});

test("what the person typed is reached on this Mac, on its own port only", async () => {
  assert.deepEqual(await through("typed.test"), {
    answer: 0,
    text: `in on ${hasSix ? "::ffff:" : ""}127.0.0.1: hello`,
  });
  assert.notEqual((await through("typed.test", port + 1)).answer, 0);
});

test("a name that leads nowhere, and a server that is not there, are told apart from nothing", async () => {
  assert.notEqual((await through("gone.test")).answer, 0);
  assert.notEqual((await through("public.test", 1)).answer, 0);
});

test("anything that does not speak its language is hung up on", async () => {
  const before = reached;
  for (const words of ["GET / HTTP/1.1\r\nHost: x\r\n\r\n", "\x04\x01"]) {
    const socket = connect(gate.port, "127.0.0.1");
    let got = 0;
    socket.on("error", () => {});
    socket.on("data", (bytes) => (got += bytes.length));
    const closed = new Promise((done) => socket.once("close", done));
    socket.write(words);
    await closed;
    assert.equal(got, 0);
  }
  assert.equal(reached, before);
});
