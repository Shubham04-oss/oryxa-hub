// The line between the hub and a person's Mac app: turns go down it as server-sent events, and what
// their Claude or Codex does comes back as numbered events (docs/design.md, section 4). The app
// (desktop/src/local/link.ts) takes its types from here, so this file imports nothing of the hub's.
import { timingSafeEqual } from "node:crypto";
import * as z from "zod";

/** The person's own AI apps that can answer in the model's place. */
export const SEATS = ["claude", "codex"] as const;
export type Seat = (typeof SEATS)[number];

/** Under the 120 seconds of silence after which Cloudflare cuts a connection. */
export const HEARTBEAT_MS = 25_000;
/** How long a turn waits for a Mac that dropped off, before it ends saying so. */
export const GRACE_MS = 60_000;

/** One earlier message, and which user or tool message of the conversation it came at or after. */
export type Said = { at: number; who: "person" | "agent"; text: string };
export type HubTool = { name: string; description: string; inputSchema: unknown };

/** What the hub asks of the Mac. `(turn, at)` names one step of a turn: sent again, it is a replay. */
export type Down =
  | {
      type: "turn";
      session: string;
      turn: string;
      at: number;
      app: Seat;
      text: string;
      history: Said[];
      about: string;
      permission: "ask" | "do_anything";
      tools: HubTool[];
    }
  /** What the hub's tool answered. The step it goes on with is `at`. */
  | { type: "result"; turn: string; at: number; call: string; output: unknown; isError: boolean }
  | { type: "stop"; turn: string }
  /** Another Mac of the same person's took the line: stop, and don't take it back unasked. */
  | { type: "replaced" };
export type Step = Extract<Down, { at: number }>;

const numbered = {
  turn: z.string().regex(/^[\w.-]{1,300}$/),
  at: z.int().min(0),
  n: z.int().min(1),
};
const id = z.string().min(1).max(200);

/** What the Mac says back. `step` is one line on what the agent does there, never what it read. */
const up = z.discriminatedUnion("type", [
  z.strictObject({ ...numbered, type: z.literal("text"), text: z.string().min(1).max(40_000) }),
  z.strictObject({
    ...numbered,
    type: z.literal("step"),
    step: id,
    kind: z.enum(["command", "read", "write", "search", "web", "page", "tool"]),
    text: z.string().max(2_000),
  }),
  z.strictObject({
    ...numbered,
    type: z.literal("stepped"),
    step: id,
    outcome: z.enum(["done", "failed", "refused"]),
  }),
  z.strictObject({
    ...numbered,
    type: z.literal("call"),
    call: id,
    tool: z.string().regex(/^[\w.-]{1,128}$/),
    input: z.record(z.string(), z.json()),
  }),
  z.strictObject({
    ...numbered,
    type: z.literal("end"),
    end: z.enum(["done", "stopped", "limit", "signed_out", "failed", "off"]),
    /** When a used-up plan comes back. */
    until: z.iso.datetime().optional(),
  }),
]);
export type Up = z.infer<typeof up>;
export const upBody = z.strictObject({ events: z.array(up).min(1).max(200) });

/** `x-oryxa-mac`: the app's secret for this run of it, 32 random bytes in hex. */
export const MAC_KEY = /^[0-9A-Za-z]{32,128}$/;

type Owner = { readonly orgId: string; readonly personId: string };
export type Heard = Up | { type: "lost" };
/** Neither ever throws. `send` is false on a line that is gone, whose turns wait for the next one. */
type Line = { macKey: string; send: (down: Down) => boolean; close: () => void };
type Waiting = {
  step: Step;
  hear: (event: Heard) => void;
  /** The number of the next event it has not had. */
  next: number;
  /** The Mac it was sent to: no other one can carry it on. */
  macKey?: string;
  timer?: NodeJS.Timeout;
};
type LiveLink = {
  line?: Line;
  /** The step each turn waits on. */
  waiting: Map<string, Waiting>;
  /** Turns whose agent waits there for what one of the hub's tools answers. */
  called: Set<string>;
  /** Turns to stop once the Mac is back. */
  owed: Set<string>;
};

// ponytail: in this process's memory, so the hub runs as one instance: with more, a turn and its
// Mac could be on different ones, and Postgres would have to carry the messages between them.
const links = new Map<string, LiveLink>();

const keyOf = ({ orgId, personId }: Owner) => `${orgId}:${personId}`;

function linkOf(person: Owner): LiveLink {
  const known = links.get(keyOf(person));
  if (known) return known;
  const link: LiveLink = { waiting: new Map(), called: new Set(), owed: new Set() };
  links.set(keyOf(person), link);
  return link;
}

/** Forgets a person's link once it holds nothing. Only for the one in `links`, never an old one. */
function tidy(person: Owner, { line, waiting, called, owed }: LiveLink) {
  if (!line && waiting.size + called.size + owed.size === 0) links.delete(keyOf(person));
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The person's line, if this request came from the Mac at the other end of it. */
function lineOf(person: Owner, macKey: string | null): Line | undefined {
  const line = links.get(keyOf(person))?.line;
  return line && macKey && same(line.macKey, macKey) ? line : undefined;
}
export const isLive = (person: Owner, macKey: string | null) =>
  lineOf(person, macKey) !== undefined;

function giveUp(link: LiveLink, turn: string, waiting: Waiting) {
  link.waiting.delete(turn);
  link.owed.add(turn);
  waiting.hear({ type: "lost" });
}

const waitForMac = (link: LiveLink, turn: string, waiting: Waiting) => {
  waiting.timer = setTimeout(() => giveUp(link, turn, waiting), GRACE_MS).unref();
};

/** The Mac's end of the line, as the stream its request is answered with. The newest one wins. */
export function openLink(person: Owner, macKey: string): ReadableStream<Uint8Array> {
  const link = linkOf(person);
  const encoder = new TextEncoder();
  let hangUp = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (closed) return false;
        try {
          controller.enqueue(encoder.encode(text));
          return true;
        } catch {
          // The response went without a word (ERR_INVALID_STATE): the Mac is off the line.
          hangUp();
          return false;
        }
      };
      const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS).unref();
      hangUp = () => {
        closed = true;
        clearInterval(heartbeat);
        // Replaced: the turns are the new line's now.
        if (link.line !== line) return;
        link.line = undefined;
        for (const [turn, waiting] of link.waiting) waitForMac(link, turn, waiting);
        tidy(person, link);
      };
      const line: Line = {
        macKey,
        send: (down) => write(`data: ${JSON.stringify(down)}\n\n`),
        close() {
          if (closed) return;
          hangUp();
          try {
            controller.close();
          } catch {
            // Gone already.
          }
        },
      };

      const before = link.line;
      link.line = line;
      if (before && !same(before.macKey, macKey)) before.send({ type: "replaced" });
      before?.close();

      write(": ping\n\n");
      for (const turn of link.owed) line.send({ type: "stop", turn });
      link.owed.clear();
      for (const [turn, waiting] of link.waiting) {
        clearTimeout(waiting.timer);
        // A restarted app, or another Mac, would do the work a second time.
        if (waiting.macKey && !same(waiting.macKey, macKey)) giveUp(link, turn, waiting);
        else {
          waiting.macKey = macKey;
          line.send(waiting.step);
        }
      }
    },
    cancel: () => hangUp(),
  });
}

/**
 * Hands what a Mac sent to the turns waiting for it. An event a turn has had, or one that skips
 * some, is dropped: after any break the hub asks for the step again, and the Mac sends it whole.
 * False when this Mac is not on the person's line.
 */
export function deliver(person: Owner, macKey: string | null, events: readonly Up[]): boolean {
  if (!lineOf(person, macKey)) return false;
  const { waiting } = linkOf(person);
  for (const event of events) {
    const turn = waiting.get(event.turn);
    if (turn?.step.at !== event.at || turn.next !== event.n) continue;
    turn.next++;
    turn.hear(event);
  }
  return true;
}

/**
 * Asks the person's Mac for one step of a turn. `hear` gets each of its events once and in order,
 * or `lost` when the Mac stays away. `done` ends the wait; `stop` also cuts the Mac's work short.
 * `called` ends it on a call to one of the hub's tools, whose answer is the turn's next step.
 */
export function askMac(person: Owner, step: Step, hear: (event: Heard) => void) {
  const link = linkOf(person);
  const { turn } = step;
  const waiting: Waiting = { step, hear, next: 1 };
  link.called.delete(turn);
  clearTimeout(link.waiting.get(turn)?.timer);
  link.waiting.set(turn, waiting);
  if (link.line) {
    waiting.macKey = link.line.macKey;
    link.line.send(step);
  } else waitForMac(link, turn, waiting);

  const done = () => {
    clearTimeout(waiting.timer);
    // A later step of the same turn may have taken its place: that one goes on.
    if (link.waiting.get(turn) !== waiting) return;
    link.waiting.delete(turn);
    tidy(person, link);
  };
  return {
    done,
    called() {
      if (link.waiting.get(turn) === waiting) link.called.add(turn);
      done();
    },
    stop() {
      if (link.waiting.get(turn) !== waiting) return;
      tellToStop(link, turn);
      done();
    },
  };
}

function tellToStop(link: LiveLink, turn: string) {
  if (!link.line?.send({ type: "stop", turn })) link.owed.add(turn);
}

/**
 * A turn is over. If its agent on the Mac still waits for an answer, none is coming: the turn was
 * stopped while the person was asked, or they went on in the cloud.
 */
export function turnOver(person: Owner, turn: string) {
  const link = links.get(keyOf(person));
  if (!link?.called.delete(turn)) return;
  tellToStop(link, turn);
  tidy(person, link);
}
