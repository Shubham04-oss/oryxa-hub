// The way out for the Browser's pages: every connection of theirs goes through this small SOCKS5 proxy in
// the app itself. It looks a name up once and connects to the very address it checked. A check anywhere
// else is followed by the pages' own lookup, which a hostile name can answer with this Mac's address.
import { connect, createServer, type Socket } from "node:net";
import { checkedLookup } from "../../agent/lib/read-page.ts";
import { isNear, type Net } from "./browsing.ts";

/** One request is under 300 bytes, and comes at once from Chromium. */
const REQUEST_MS = 10_000;
const CONNECT_MS = 30_000;
/** For one of a host's addresses before the next is tried: long enough for a lost first packet. */
const EACH_MS = 2_000;
/** Between signs of life on a quiet line, which a router at home forgets after some minutes. */
const ALIVE_MS = 45_000;
const [VERSION, NO_SIGN_IN, CONNECT, BY_NAME] = [5, 0, 1, 3];
const reply = (code: number) => Buffer.from([VERSION, code, 0, 1, 0, 0, 0, 0, 0, 0]);
const [OPEN, NOT_ALLOWED, UNREACHABLE] = [0, 2, 4];

/** Where a new connection asks to go, or nothing if it speaks anything but this. */
async function askedOf(socket: Socket): Promise<{ host: string; port: number } | undefined> {
  const chunks = socket.iterator({ destroyOnReturn: false });
  let held = Buffer.alloc(0);
  const take = async (count: number) => {
    while (held.length < count) {
      const { done, value } = await chunks.next();
      if (done) throw new Error("it ended first");
      held = Buffer.concat([held, value]);
    }
    const bytes = held.subarray(0, count);
    held = held.subarray(count);
    return bytes;
  };
  const [version, ways = 0] = await take(2);
  if (version !== VERSION || !(await take(ways)).includes(NO_SIGN_IN)) return undefined;
  socket.write(Buffer.from([VERSION, NO_SIGN_IN]));
  const [again, what, , kind, length = 0] = await take(5);
  // Chromium gives every host by name, an IP address too.
  if (again !== VERSION || what !== CONNECT || kind !== BY_NAME) return undefined;
  const rest = await take(length + 2);
  await chunks.return?.();
  // What came after it is for the other end.
  if (held.length > 0) socket.unshift(held);
  return { host: rest.toString("latin1", 0, length), port: rest.readUInt16BE(length) };
}

export async function openGate({
  isTyped,
  net: { resolve, isAway },
}: {
  /** Whether the person typed this host on their own Mac or network, so it may be connected to. */
  isTyped: (host: string, port: number) => boolean;
  net: Net;
}): Promise<{ port: number; close: () => void }> {
  const onlyAway = checkedLookup(resolve, (ip) => !isAway(ip));
  const asTyped = checkedLookup(resolve, () => false);

  async function serve(socket: Socket) {
    socket.setTimeout(REQUEST_MS, () => socket.destroy());
    const to = await askedOf(socket);
    if (!to) return socket.destroy();
    const { host, port } = to;
    const typed = isTyped(host, port);
    if (!typed && isNear(host, isAway)) return socket.end(reply(NOT_ALLOWED));
    socket.setTimeout(CONNECT_MS);
    const out = connect({
      ...{ host, port, lookup: typed ? asTyped : onlyAway },
      ...{ autoSelectFamily: true, autoSelectFamilyAttemptTimeout: EACH_MS },
      ...{ keepAlive: true, keepAliveInitialDelay: ALIVE_MS, noDelay: true },
    });
    socket.on("close", () => out.destroy());
    let there = false;
    out.on("error", () => (there ? socket.destroy() : socket.end(reply(UNREACHABLE))));
    out.on("connect", () => {
      there = true;
      // A page may keep a quiet line open for hours.
      socket.setTimeout(0);
      socket.setNoDelay(true);
      socket.write(reply(OPEN));
      socket.pipe(out).pipe(socket);
    });
  }

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => socket.destroy());
    void serve(socket).catch(() => socket.destroy());
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const at = server.address();
  if (!at || typeof at === "string") throw new Error("the gate has no port");
  return { port: at.port, close: () => void server.close() };
}
