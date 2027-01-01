// The line between the hub and a person's Mac app: turns go down it as server-sent events, and what
// their Claude or Codex does comes back as numbered events (docs/design.md, section 4). The app
// (desktop/src/local/link.ts) takes its types from here, so this file imports nothing of the hub's.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import * as z from "zod";
import {
  MAC_PROMPT_TOOL,
  MAC_STATUS_DATA,
  type MacPrompt,
  type MacPromptOutcome,
  type MacStatus,
  macPromptSchema,
  macPromptToken,
  macStatusSchema,
} from "./mac-prompt-schema.ts";

export {
  MAC_PROMPT_TOOL,
  MAC_STATUS_DATA,
  type MacPrompt,
  type MacPromptOutcome,
  type MacStatus,
  macPromptToken,
  macStatusSchema,
};

/** The person's own AI apps that can answer in the model's place. */
export const SEATS = ["claude", "codex"] as const;
export type Seat = (typeof SEATS)[number];

/** Under the 120 seconds of silence after which Cloudflare cuts a connection. */
export const HEARTBEAT_MS = 25_000;
/** How long a turn waits for a Mac that dropped off, before its reply pauses and says so. */
export const GRACE_MS = 60_000;
/** How long the rest of a paused reply is waited for, and of how many: the ones paused last. */
export const ASLEEP_MS = 24 * 60 * 60_000;
export const MOST_ASLEEP = 5;
/** How long one step in the app's Browser may take: more than the app itself gives a slow page. */
export const BROWSE_MS = 45_000;

/** How long a small model may think: a little more than the app itself gives it. */
export const SMALL_MS = 30_000;

/**
 * A file that they sent with a message. `id` is the beginning of its SHA-256, in hex, and the app fetches it
 * by that (`fileBody`). `name` is only to show and to save it under: no path.
 */
export type SentFile = { id: string; name: string; type: string };
/** The pictures that Claude and Codex both take as they are. */
export const PICTURES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type PictureType = (typeof PICTURES)[number];
export const pictureType = (type: string) => PICTURES.find((one) => one === type);

/** One earlier message, and which user or tool message of the conversation it came at or after. */
export type Said = { at: number; who: "person" | "agent"; text: string; files?: SentFile[] };
export type HubTool = { name: string; description: string; inputSchema: unknown };

export type BrowserRole =
  | "button"
  | "checkbox"
  | "combobox"
  | "link"
  | "menuitem"
  | "option"
  | "radio"
  | "searchbox"
  | "slider"
  | "spinbutton"
  | "switch"
  | "tab"
  | "textbox";

/** What the agent does to one thing on a page: by the role and the name the page's text gives it. */
export type Act = {
  site: string;
  action: "click" | "type" | "select";
  role: BrowserRole;
  name: string;
  nth?: number;
  text?: string;
  enter?: boolean;
};
/**
 * One step of the agent's in the app's own Browser. Only an app that says `steps` knows `back`, `scroll`,
 * `more` and `changes`: that the agent has the page it last got still before it, so what is new will do.
 */
export type PageStep =
  | { do: "open"; url: string }
  | { do: "look" }
  | { do: "back" }
  | { do: "scroll"; changes?: true }
  | { do: "act"; act: Act; more?: Act[]; changes?: true };
/**
 * Which page an address is of, for steps asked for the one that was there: not where or how it is looked at.
 * ponytail: a site that names its next page only after a "?" is not noticed, as a filter does the same.
 */
export const placeOf = (url: string) => url.replace(/\?[^#]*|#(?![/!]).*$/gs, "");
/** What the agent is told when one of several steps did not work. */
export const partly = (done: number, words: string) =>
  `The first ${done === 1 ? "step is" : `${done} steps are`} done. Then: ${words}`;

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
      /** What they picked for this message, in the app's own words; without it, the app's default. */
      model?: string;
      effort?: string;
      /** The agent's name, for a notification; null is the main one's id. An app from before 0.7.0 passes it over. */
      who?: { id: string | null; name: string };
      /** Commands and files are the cloud computer's, by those tools; without it, the Mac's own. */
      work?: "cloud";
      /** A clock began it, not the person: nobody is asked for a yes, or anything else. */
      alone?: true;
      /**
       * The files that came with it, as those of `history`: only to an app that says it fetches them. With
       * `work: "cloud"` the pictures alone, as `text` says where on the cloud computer all of them are.
       */
      files?: SentFile[];
    }
  /**
   * What the hub's tool answered. The step it goes on with is `at`. `late` when the turn was over by
   * then: that `at` is only for telling steps apart, and no place in the conversation.
   */
  | {
      type: "result";
      turn: string;
      at: number;
      call: string;
      output: unknown;
      isError: boolean;
      /** What the cloud computer's screen shows after it, as base64 JPEG. */
      picture?: string;
      late?: true;
    }
  /** Only to an app that says it can. Never sent again: a click could happen twice. */
  | { type: "browse"; id: string; session: string; step: PageStep }
  /**
   * A short question for the small model of one of their apps. Only to an app that says it can, and never
   * sent again: it would go on their plan twice.
   */
  | {
      type: "small";
      id: string;
      app: Seat;
      system: string;
      text: string;
      schema: Record<string, unknown>;
    }
  /** `turn` may also be the `id` of a page step. */
  | { type: "stop"; turn: string }
  /**
   * The reminders that came and that they have not looked at, the newest first. Only to an app that says it
   * takes them, and again as it comes back on the line, by the same `ids`.
   */
  | { type: "reminder"; ids: string[] }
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
  /** Questions for the person, answered by their next message. `text` is all of them in words. */
  z.strictObject({
    ...numbered,
    type: z.literal("ask"),
    ask: id,
    text: z.string().min(1).max(40_000),
    // Only an app from before `prompt` sends it, and nothing held that one to a length.
    questions: z
      .array(
        z.strictObject({
          question: z.string().max(40_000),
          options: z.array(z.strictObject({ label: z.string(), description: z.string() })),
          many: z.boolean(),
        }),
      )
      .min(1),
  }),
  /** Live-parked interactive prompt (AskUserQuestion, ExitPlanMode, MCP Elicitation, CLI User Dialog). */
  z.strictObject({
    ...numbered,
    type: z.literal("prompt"),
    call: id,
    text: z.string().min(1).max(40_000),
    prompt: macPromptSchema,
  }),
  /** Transient non-blocking status (compacting, retrying, waiting on Mac, tool progress, notices). */
  z.strictObject({
    ...numbered,
    type: z.literal("status"),
    status: macStatusSchema,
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
    /** Machine-readable SDK reason (startup_failure_reason or terminal_reason). */
    reason: z
      .string()
      .regex(/^[\w.-]{1,100}$/)
      .optional(),
    /** Optional short sanitized detail (for example a consumer-terms URL on claude.ai). */
    detail: z.string().max(500).optional(),
  }),
]);
export type Up = z.infer<typeof up>;
export const upBody = z.strictObject({ events: z.array(up).min(1).max(200) });

/** Out-of-band notice from the Mac that a live-parked prompt was cancelled or completed locally. */
export const promptClosedBody = z.strictObject({
  call: id,
  reason: z.enum(["cancelled", "completed"]),
});
export type PromptClosed = z.infer<typeof promptClosedBody>;

const page = z.strictObject({
  url: z.string().max(20_000),
  title: z.string().max(1_000),
  // As much as agent/lib/read-page.ts gives the agent.
  text: z.string().max(50_000),
  truncated: z.boolean(),
  /** `text` is only what is new and what is gone since the page before. */
  changes: z.literal(true).optional(),
  /** So many of the steps asked for were left out, as another page came. */
  undone: z.int().min(1).optional(),
});
const wrong = z.discriminatedUnion("why", [
  /** The app's own words, for the agent. */
  z.strictObject({ why: z.literal("refused"), words: z.string().min(1).max(300) }),
  /** Chromium's, of which only its code is kept. */
  z.strictObject({ why: z.literal("failed"), words: z.string().max(300) }),
  z.strictObject({ why: z.literal("slow") }),
]);
/** What the Mac says a page step came to: `id` is the step's. */
export const pageBody = z.union([
  z.strictObject({ id: z.uuid(), page }),
  z.strictObject({ id: z.uuid(), error: wrong }),
]);
export type BrowseAnswer = { page: z.infer<typeof page> } | { error: z.infer<typeof wrong> };

/** What the small model answered: null when nothing came, or the person turned it off. */
export const smallBody = z.strictObject({ id: z.uuid(), answer: z.json() });

/** Which file the Mac asks for: one that came down with the turn it is at. */
export const fileBody = z.strictObject({
  turn: numbered.turn,
  file: z.string().regex(/^[\da-f]{16}$/),
});

/** `x-oryxa-mac`: the app's secret for this run of it, 32 random bytes in hex. */
export const MAC_KEY = /^[0-9A-Za-z]{32,128}$/;

type Owner = { readonly orgId: string; readonly personId: string };
/** `asleep`: the Mac stays away, but may be back. `lost`: it is not the one that began this. */
export type Heard = Up | { type: "asleep" } | { type: "lost" };
/**
 * Posts the rest of a paused reply as a turn of its own, which calls no model. `turn` is the one that
 * paused, under eve's own id, not the name the Mac knows it by. `broke`: it broke off, or had no words after
 * its last step, and its text says so in the hub's. Never throws.
 */
export type PostRest = (rest: {
  session: string;
  turn: string;
  app: Seat;
  text: string;
  broke: boolean;
}) => void;
/** Neither ever throws. `send` is false on a line that is gone, whose turns wait for the next one. */
type Line = {
  macKey: string;
  /**
   * This app has a Browser, and lets the agent use it. It also shows its agent a picture that comes
   * with a tool's answer: both came in one release.
   */
  browses: boolean;
  /** Its Browser takes several steps at once, goes back and scrolls (`PageStep`). */
  steps: boolean;
  /** It tells the person of a reminder while its window is closed. */
  reminds: boolean;
  /** It fetches the files that came with a message. */
  files: boolean;
  /** It asks the small model of their Claude or Codex a short question (`askSmall`). */
  small: boolean;
  /** When it came on the line, by the clock that nobody sets back. */
  since: number;
  send: (down: Down) => boolean;
  close: () => void;
};
type Waiting = {
  step: Step;
  /** Its reply has paused, and its turn is over: what comes now is the rest. */
  asleep?: true;
  hear: (event: Heard) => void;
  /** The number of the next event it has not had, or 0 after the end. */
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
  /** Turns this hub has asked about, or looked up: of any other, one before a restart did. */
  known: Set<string>;
  /** As the newest line brought it: a rest only ever comes, or is given up, on a line. */
  postRest?: PostRest;
};

// ponytail: in this process's memory, so the hub runs as one instance: with more, a turn and its
// Mac could be on different ones, and Postgres would have to carry the messages between them.
const links = new Map<string, LiveLink>();

const keyOf = ({ orgId, personId }: Owner) => `${orgId}:${personId}`;

function linkOf(person: Owner): LiveLink {
  const known = links.get(keyOf(person));
  if (known) return known;
  const link: LiveLink = {
    waiting: new Map(),
    called: new Set(),
    owed: new Set(),
    known: new Set(),
  };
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
/** Whether any Mac of theirs is on the line, or has been for so many milliseconds. */
export function isOnLine(person: Owner, forMs = 0): boolean {
  const since = links.get(keyOf(person))?.line?.since;
  return since !== undefined && performance.now() - since >= forMs;
}

/** The Mac that began this turn's step will not finish it. */
function giveUp(link: LiveLink, turn: string, waiting: Waiting) {
  waiting.hear({ type: "lost" });
  link.waiting.delete(turn);
  link.owed.add(turn);
}

/** Nobody wants the rest of this paused reply any more. */
function drop(link: LiveLink, turn: string, waiting: Waiting) {
  clearTimeout(waiting.timer);
  link.waiting.delete(turn);
  tellToStop(link, turn);
}

const waitForMac = (link: LiveLink, turn: string, waiting: Waiting) => {
  const [late, ms] = waiting.asleep ? [drop, ASLEEP_MS] : [fallAsleep, GRACE_MS];
  waiting.timer = setTimeout(() => late(link, turn, waiting), ms).unref();
};

function fallAsleep(link: LiveLink, turn: string, waiting: Waiting) {
  waiting.asleep = true;
  // Last in the map is the one that paused last.
  link.waiting.delete(turn);
  link.waiting.set(turn, waiting);
  waitForMac(link, turn, waiting);
  waiting.hear({ type: "asleep" });
  const asleep = [...link.waiting].filter(([, { asleep }]) => asleep);
  for (const [old, one] of asleep.slice(0, -MOST_ASLEEP)) drop(link, old, one);
}

/** The Mac's end of the line, as the stream its request is answered with. The newest one wins. */
export function openLink(
  person: Owner,
  macKey: string,
  postRest?: PostRest,
  browses = false,
  steps = false,
  reminds = false,
  files = false,
  small = false,
): ReadableStream<Uint8Array> {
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
        browses,
        steps,
        reminds,
        files,
        small,
        since: performance.now(),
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
      link.postRest = postRest;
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
    if (turn?.step.at !== event.at) continue;
    // An app that lost what it told, as when its person signed out, says only that the step is over.
    const lostLog = event.type === "end" && event.n < turn.next;
    if (turn.next !== event.n && !lostLog) continue;
    // Nothing comes after an end.
    turn.next = event.type === "end" ? 0 : turn.next + 1;
    turn.hear(event);
  }
  return true;
}

/** The steps these events are of whose turns this hub knows nothing about. Told of each only once. */
export const strangers = (person: Owner, events: readonly Up[]) => {
  const { known } = linkOf(person);
  const steps = new Map(events.map(({ turn, at }) => [turn, { turn, at }]));
  return [...steps.values()].filter(({ turn }) => !known.has(turn));
};
/** This turn was looked up: nothing in it waits for its Mac. */
export const passOver = (person: Owner, turn: string) => void linkOf(person).known.add(turn);

export type Asking = ReturnType<typeof askMac>;

/**
 * Asks the person's Mac for one step of a turn. `hear` gets each of its events once and in order,
 * `asleep` when the Mac stays away, or `lost` when another one is there instead. `done` ends the
 * wait; `stop` also cuts the Mac's work short. `called` ends it on a call to one of the hub's tools,
 * whose answer is the turn's next step.
 *
 * Once asleep, the wait goes on, for `hearRest`: `refuse` answers a call that has no turn left to run
 * it, and `rest` posts what was still to say. `asleep` is for one that had paused before a restart.
 */
export function askMac(person: Owner, step: Step, hear: (event: Heard) => void, asleep?: true) {
  const link = linkOf(person);
  const { turn } = step;
  const waiting: Waiting = { step, hear, next: 1, ...(asleep && { asleep }) };
  link.known.add(turn);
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
    hearRest(hear: (event: Heard) => void) {
      waiting.hear = hear;
    },
    refuse(call: string, output: string) {
      const at = waiting.step.at + 1;
      waiting.step = { type: "result", turn, at, call, output, isError: true, late: true };
      waiting.next = 1;
      link.line?.send(waiting.step);
    },
    rest(rest: Parameters<PostRest>[0]) {
      // The conversation went on meanwhile.
      if (link.waiting.get(turn) !== waiting) return;
      done();
      link.postRest?.(rest);
    },
  };
}

function tellToStop(link: LiveLink, turn: string) {
  if (!link.line?.send({ type: "stop", turn })) link.owed.add(turn);
}

/**
 * A turn is over. If its agent on the Mac still waits for an answer, none is coming: the turn was
 * stopped while the person was asked, or they went on in the cloud. Of a turn from before a restart this
 * hub knows no such thing, so the Mac is told of every one that `wasCut`.
 */
export function turnOver(person: Owner, turn: string, wasCut = false) {
  const link = wasCut ? linkOf(person) : links.get(keyOf(person));
  if (!link || !(link.called.delete(turn) || (wasCut && !link.known.has(turn)))) return;
  const owner = keyOf(person);
  for (const [key, entry] of openPrompts) {
    if (entry.owner === owner && entry.turn === turn) openPrompts.delete(key);
  }
  tellToStop(link, turn);
  tidy(person, link);
}

/** Active live-parked prompts waiting on `mac_prompt` in eve, keyed by owner + Mac prompt call id. */
const openPrompts = new Map<
  string,
  { owner: string; macKey: string; session: string; turn: string }
>();
const promptKey = (person: Owner, call: string) => `${keyOf(person)}:${call}`;

/** Records that this person's Mac opened a live-parked prompt whose cancellation hook may be resumed. */
export function registerPrompt(person: Owner, session: string, turn: string, call: string) {
  const macKey = links.get(keyOf(person))?.line?.macKey;
  if (!macKey) return;
  openPrompts.set(promptKey(person, call), { owner: keyOf(person), macKey, session, turn });
}

/** Forgets a live-parked prompt once its result is delivered back to the Mac. */
export function unregisterPrompt(person: Owner, call: string) {
  openPrompts.delete(promptKey(person, call));
}

/**
 * Verifies an out-of-band prompt-closed notification from the Mac that opened `call`, returning
 * `{ token, clear }` so the caller deletes the entry only after `resumeHook` succeeds. Returns
 * `null` if unknown/already settled, or `false` if this Mac is not the person's active line.
 */
export function lookupPromptClosed(
  person: Owner,
  macKey: string | null,
  { call }: PromptClosed,
): { token: string; clear: () => void } | null | false {
  if (!isLive(person, macKey)) return false;
  const key = promptKey(person, call);
  const entry = openPrompts.get(key);
  if (!entry || entry.owner !== keyOf(person) || !macKey || !same(entry.macKey, macKey))
    return null;
  return {
    token: macPromptToken(entry.session, call),
    clear: () => void openPrompts.delete(key),
  };
}

/** Convenience helper that verifies and immediately consumes a prompt-closed notification. */
export function deliverPromptClosed(
  person: Owner,
  macKey: string | null,
  closed: PromptClosed,
): { token: string } | null | false {
  const found = lookupPromptClosed(person, macKey, closed);
  if (!found) return found;
  found.clear();
  return { token: found.token };
}

/** Whether the rest of a reply that paused there may still come. */
// ponytail: of one that paused before the hub was restarted, only once its Mac has told of it (`pickUp`).
export const hasPaused = (person: Owner, session: string) =>
  [...(links.get(keyOf(person))?.waiting ?? [])].some(
    ([turn, { asleep }]) => asleep && turn.startsWith(`${session}.`),
  );

/** The conversation has gone on, in the cloud or here: the rest of a paused reply is not wanted. */
export function wentOn(person: Owner, session: string) {
  const link = links.get(keyOf(person));
  if (!link) return;
  for (const [turn, waiting] of link.waiting)
    if (waiting.asleep && turn.startsWith(`${session}.`)) drop(link, turn, waiting);
  tidy(person, link);
}

/** Has their Mac app tell them that they have a reminder, if it takes one. */
export function remindOnMac(person: Owner, ids: string[]) {
  const line = links.get(keyOf(person))?.line;
  if (line?.reminds) line.send({ type: "reminder", ids });
}

/** The page steps a Mac is at. */
const browsing = new Map<
  string,
  { owner: string; macKey: string; done: (answer: BrowseAnswer) => void }
>();

/** Names a Mac without its key, which only the app and its line may know. */
export const macMark = (macKey: string) =>
  createHash("sha256").update(macKey).digest("hex").slice(0, 16);

/** The mark of the person's Mac on the line, when its app has a Browser. */
export function browsesAt(person: Owner): string | undefined {
  const line = links.get(keyOf(person))?.line;
  return line?.browses ? macMark(line.macKey) : undefined;
}

/** Whether the app on the line fetches the files that came with a message. */
export const takesFiles = (person: Owner) => links.get(keyOf(person))?.line?.files === true;

/**
 * The file that a Mac asks for, if it came down with a turn that this very Mac is at now: none of another
 * person's, another chat's, or one that is over.
 */
export function fileAt(
  person: Owner,
  macKey: string | null,
  { turn, file }: z.infer<typeof fileBody>,
): SentFile | undefined {
  if (!lineOf(person, macKey)) return undefined;
  const step = links.get(keyOf(person))?.waiting.get(turn)?.step;
  if (step?.type !== "turn") return undefined;
  return [step, ...step.history].flatMap(({ files = [] }) => files).find(({ id }) => id === file);
}

/** Whether that Browser is one that takes all of `PageStep`. */
export const takesSteps = (person: Owner) => links.get(keyOf(person))?.line?.steps === true;

/**
 * Has the app's own Browser do one step: `away` when that Mac is not on the line, or its app can't.
 * ponytail: an app that quits in the middle of one is waited for until the time is up.
 */
export async function browseOnMac(
  person: Owner,
  mark: string,
  session: string,
  step: PageStep,
  signal: AbortSignal,
): Promise<BrowseAnswer | "away"> {
  signal.throwIfAborted();
  if (browsesAt(person) !== mark) return "away";
  const { line } = links.get(keyOf(person)) ?? {};
  const id = randomUUID();
  if (!line?.send({ type: "browse", id, session, step })) return "away";
  const stop = () => links.get(keyOf(person))?.line?.send({ type: "stop", turn: id });
  let over = () => {};
  try {
    return await new Promise<BrowseAnswer>((resolve, reject) => {
      const cut = () => {
        stop();
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        stop();
        resolve({ error: { why: "slow" } });
      }, BROWSE_MS);
      signal.addEventListener("abort", cut, { once: true });
      browsing.set(id, { owner: keyOf(person), macKey: line.macKey, done: resolve });
      over = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cut);
        browsing.delete(id);
      };
    });
  } finally {
    over();
  }
}

/** Hands a page step's answer on. False when this Mac is neither on the line nor the one asked. */
export function deliverPage(
  person: Owner,
  macKey: string | null,
  { id, ...answer }: z.infer<typeof pageBody>,
): boolean {
  const step = browsing.get(id);
  const theirs = step?.owner === keyOf(person) && !!macKey && same(step.macKey, macKey);
  if (theirs) step.done(answer as BrowseAnswer);
  return theirs || isLive(person, macKey);
}

/** The questions that a small model is at. */
const thinking = new Map<
  string,
  { owner: string; macKey: string; done: (answer: unknown) => void }
>();

/** Whether the app on the line has small models to ask. */
export const hasSmall = (person: Owner) => links.get(keyOf(person))?.line?.small === true;

/**
 * Asks the small model of one of their apps a short question, on their own plan. Undefined when the Mac is
 * away or its app can't, or when nothing came in time. The answer may be anything: the caller checks it.
 */
export function askSmall(
  person: Owner,
  app: Seat,
  ask: Omit<Extract<Down, { type: "small" }>, "type" | "id" | "app">,
): Promise<unknown> {
  const { line } = links.get(keyOf(person)) ?? {};
  const id = randomUUID();
  if (!line?.small || !line.send({ type: "small", id, app, ...ask })) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (answer?: unknown) => {
      clearTimeout(timer);
      thinking.delete(id);
      resolve(answer);
    };
    const timer = setTimeout(done, SMALL_MS).unref();
    thinking.set(id, { owner: keyOf(person), macKey: line.macKey, done });
  });
}

/** Hands such an answer on. False when this Mac is neither on the line nor the one asked. */
export function deliverSmall(
  person: Owner,
  macKey: string | null,
  { id, answer }: z.infer<typeof smallBody>,
): boolean {
  const question = thinking.get(id);
  const theirs = question?.owner === keyOf(person) && !!macKey && same(question.macKey, macKey);
  if (theirs) question.done(answer);
  return theirs || isLive(person, macKey);
}
