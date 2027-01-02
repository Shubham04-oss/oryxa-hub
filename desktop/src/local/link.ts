// The hub's own chats, answered on this Mac: a line held open to the hub, down which turns come, and
// the numbered events that go back (agent/lib/mac-link.ts has the hub's end, docs/design.md the why).
// Runs in main only. The web app's page gets none of this, nor the key that proves this Mac.
import { randomUUID } from "node:crypto";
import { MAY_HAVE_RUN } from "../../../agent/lib/about.ts";
import {
  type BrowseAnswer,
  type Down,
  type MacPrompt,
  type MacPromptOutcome,
  type MacStatus,
  macStatusSchema,
  type PageStep,
  pictureType,
  type SentFile,
  type Up,
} from "../../../agent/lib/mac-link.ts";
import {
  type AgentEvent,
  inWords,
  type LocalAgent,
  localAgent,
  NOT_RUN,
  type Offered,
} from "./agent.ts";
import { namesSecret } from "./common.ts";
import type { Agent, Answer, App, Driver, End, HubTool, Picture, Question } from "./driver.ts";
import { isIt, keep } from "./files.ts";
import type { OwnTools } from "./own-tools.ts";
import type { skillTools } from "./their-skills.ts";

/** Longer than two of the hub's heartbeats: the line is dead, though nothing said so. */
export const SILENCE_MS = 70_000;
/** Between one post and the next, so a fast reply goes up in pieces, not word by word. */
const RHYTHM_MS = 100;
/** Before a new line after a post that failed. */
const REST_MS = 1000;
/** For one post to be answered: they go one at a time, so one that hangs would hold up every chat. */
const POST_MS = 15_000;
/** For one file to come: it may be 8 MB, and the cloud computer that has it may have to wake first. */
const FILE_MS = 120_000;
const FILE_TRIES = 6;
/** Of the files from before the newest message: a chat that an agent takes up can hold any number. */
const MOST_FILES = 20;
/** Chats that keep their Claude or Codex open, and for how long after its last word. */
const MOST_CHATS = 5;
export const IDLE_MS = 30 * 60_000;
/** Under the hub's limits for one event and one post. */
const MOST_TEXT = 32_000;
const MOST_EVENTS = 100;

/** Before the next try, after `tries` that failed: 1 second, doubling to a minute, never in step. */
export const backoff = (tries: number, random = Math.random()) =>
  Math.min(60_000, 1000 * 2 ** tries) * (0.5 + random / 2);

/** Each message of an event stream. `heard` is told of every sign of life, comments included. */
export async function* messages(
  body: ReadableStream<Uint8Array>,
  heard: () => void = () => {},
): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    // Half a message at the end is none.
    if (done) return;
    heard();
    rest += decoder.decode(value, { stream: true });
    const blocks = rest.split(/\r?\n\r?\n/);
    rest = blocks.pop() ?? "";
    for (const block of blocks) {
      const data = block
        .split(/\r?\n/)
        .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).replace(/^ /, "")] : []));
      if (data.length > 0) yield JSON.parse(data.join("\n"));
    }
  }
}

/** To a message for an app that is not in `drivers`. The hub refuses it first (`refuseWithoutMac`). */
const NOT_OFFERED =
  "The Oryxa Hub app on this Mac can't use that AI app. Pick Claude or Codex, and send it again.";

type Turn = Extract<Down, { type: "turn" }>;
type Message = Turn["history"][number];
/** An event before it is numbered. */
type News = Up extends infer Event
  ? Event extends Up
    ? Omit<Event, "turn" | "at" | "n">
    : never
  : never;

/** One step of a turn, and all it said: asked for again, it is told again and not done again. */
type Run = {
  turn: string;
  at: number;
  log: Up[];
  /** How much of `log` the hub has, and how much was ever put in a post: that much is fixed. */
  sent: number;
  posted: number;
  /** Counts the times the hub asked for it again. */
  asked: number;
  /** The hub wants no more of it. */
  dropped: boolean;
  /** Aborted once it is stopped, for what its agent does not have yet. */
  cut: AbortController;
  /** The agent is done with it, so the chat's next step can start. */
  over: boolean;
  /** It ended on a question to the person, who answers in the chat. */
  question?: boolean;
  /** Callbacks to fire once `sent` reaches or passes `n` (used for prompt cancellation ordering). */
  onSent?: { n: number; fire: () => void }[];
};

/** A form with a field for a secret: what is typed in one stays in the chat's record, so it is not shown. */
function wantsSecret(prompt: MacPrompt) {
  if (prompt.kind !== "elicitation" || !prompt.requestedSchema) return false;
  const marked = /"(format":"password|writeOnly":true)/;
  if (marked.test(JSON.stringify(prompt.requestedSchema))) return true;
  const fields = (prompt.requestedSchema.properties ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  return Object.entries(fields).some(([name, field]) => {
    const isPicked =
      ["boolean", "array"].includes(String(field?.type)) || field?.enum || field?.oneOf;
    return !isPicked && namesSecret(name, field?.title, field?.format);
  });
}

/** What a plan asks leave for, as much as the hub takes. Their yes is to all of it, so a cut says so. */
function shownOf(all: readonly { tool: string; prompt: string }[]) {
  const CUT = "… (cut: it is too long to show)";
  const fits = (text: string, most: number) =>
    text.length > most ? text.slice(0, most - CUT.length) + CUT : text;
  const shown = all.slice(0, all.length > 50 ? 49 : 50).map(({ tool, prompt }) => ({
    tool: fits(tool, 100),
    prompt: fits(prompt, 2_000),
  }));
  const left = all.length - shown.length;
  const more = { tool: "Not shown", prompt: `${left} more, as there are too many to show.` };
  return left ? [...shown, more] : shown;
}

/** Clamps a prompt and its fallback text to hub schema limits so `upBody` never rejects them. */
export function boundPrompt(prompt: MacPrompt, text: string): { prompt: MacPrompt; text: string } {
  const safeText = (text.trim() || "Needs your input").slice(0, MOST_TEXT);
  if (prompt.kind === "question") {
    return {
      text: safeText,
      prompt: {
        kind: "question",
        questions: prompt.questions.slice(0, 10).map((q) => ({
          question: q.question.slice(0, 40_000),
          ...(q.header && { header: q.header.slice(0, 100) }),
          options: q.options.slice(0, 20).map((o) => ({
            label: o.label.slice(0, 1_000),
            description: o.description.slice(0, 4_000),
            ...(o.preview && { preview: o.preview.slice(0, 20_000) }),
          })),
          many: q.many,
        })),
        ...(prompt.previewFormat && { previewFormat: prompt.previewFormat }),
        ...(prompt.tracksUnanswered && { tracksUnanswered: true }),
      },
    };
  }
  if (prompt.kind === "plan") {
    const { plan = "" } = prompt;
    const left = plan.length - 39_000;
    const cut = `**This plan is too long to show whole. Its last ${left.toLocaleString("en-US")} characters are not here.**\n\n`;
    return {
      text: safeText,
      prompt: {
        kind: "plan",
        ...(plan && { plan: left > 0 ? cut + plan.slice(0, 39_000) : plan }),
        ...(prompt.allowedPrompts && {
          allowedPrompts: shownOf(prompt.allowedPrompts),
        }),
      },
    };
  }
  if (prompt.kind === "elicitation") {
    return {
      text: safeText,
      prompt: {
        kind: "elicitation",
        serverName: prompt.serverName.slice(0, 200),
        message: prompt.message.slice(0, 9_900),
        mode: prompt.mode,
        ...(prompt.url && { url: prompt.url.slice(0, 4_000) }),
        ...(prompt.elicitationId && { elicitationId: prompt.elicitationId.slice(0, 200) }),
        ...(prompt.title && { title: prompt.title.slice(0, 500) }),
        ...(prompt.displayName && { displayName: prompt.displayName.slice(0, 200) }),
        ...(prompt.description && { description: prompt.description.slice(0, 4_000) }),
        ...(prompt.requestedSchema && { requestedSchema: prompt.requestedSchema }),
        ...(prompt.propertyOrder && {
          propertyOrder: prompt.propertyOrder.slice(0, 100).map((k) => k.slice(0, 200)),
        }),
      },
    };
  }
  return {
    text: safeText,
    prompt: {
      kind: "dialog",
      dialogKind: prompt.dialogKind.slice(0, 128),
      title: prompt.title.slice(0, 500),
      message: prompt.message.slice(0, 9_900),
      payload: prompt.payload,
      options: prompt.options.slice(0, 20).map((o) => ({
        id: o.id.slice(0, 128),
        label: o.label.slice(0, 300),
        ...(o.description && { description: o.description.slice(0, 1_000) }),
      })),
    },
  };
}

/** Transient statuses of the same kind whose unposted older snapshot can be overwritten in place. */
const replaceableStatus = (prev: MacStatus, next: MacStatus) =>
  prev.kind === next.kind &&
  (prev.kind === "tool_progress" || prev.kind === "tasks" || prev.kind === "retrying");

/** Whether a step still goes on: not over, stopped or overtaken, nor ended on a question or an error. */
const goesOn = (run?: Run): run is Run =>
  !!run && !run.over && !run.dropped && !run.question && run.log.at(-1)?.type !== "end";

/** One of the hub's chats, and the agent that keeps it on this Mac. */
type Chat = {
  agent: LocalAgent;
  /** Whose it is, by the hub's newest word. */
  who?: Turn["who"];
  /** The workspace it began in. */
  folder: string;
  /** Whether its commands and files are the cloud computer's. */
  cloud: boolean;
  now: Agent;
  run?: Run;
  /** The step that starts once `run` has stopped. */
  next?: Turn;
  /** The newest message of the chat that this agent was given. */
  seen: number;
  idle?: NodeJS.Timeout;
  /** Its reply asked the person something, which they answer with their next message. */
  asks?: boolean;
  /** A clock began what it does now: nobody is there, so whatever it asks is a no. */
  alone?: boolean;
  /** Nobody is told when what it does now is over. */
  quiet?: boolean;
  /** The hub's tools, as its newest message brought them, and the person's own where that one may use them. */
  tools: readonly Offered[];
  /** The one of them the hub is at. Its step is over, so what the agent says waits for the next. */
  call?: { id: string; done: (answer: Answer) => void; held: News[] };
  /** Settles once the hub is done with every call so far. */
  calls: Promise<unknown>;
};

/** Never a plain failure: the agent would try again, and could send an email twice. */
const UNKNOWN: Answer = { output: MAY_HAVE_RUN, isError: true };

/** What the person's own tools come to where nobody could say yes. */
const NOBODY: Answer = {
  output: "Nobody is there to say yes to this now, so it was not run.",
  isError: true,
};

/** A step is one line in the chat: what a command writes into a file stays on this Mac. */
const oneLine = (text: string) => {
  const [first = "", ...more] = text.trim().split("\n");
  return first.length > 300 || more.length > 0 ? `${first.slice(0, 300)} …` : first;
};

const pause = (ms: number, cut?: AbortSignal) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
    cut?.addEventListener("abort", resolve, { once: true });
  });

/**
 * How this Mac stands with the hub: nobody signed in, trying to get on its line, or on it. Then also whether
 * an agent of the person's works, here or in our cloud, or something waits for them: a yes on the app's own
 * card, or whatever the hub has for them.
 */
export type LinkState = "signed_out" | "connecting" | "ready" | "working" | "waiting";

type Line = {
  up: boolean;
  abort: AbortController;
  /** The one it takes over from, which counts until this one is up. */
  before?: Line;
};
const isUp = (line?: Line): boolean => !!line && (line.up || isUp(line.before));

/** So often is the hub asked how things stand: more often while an agent works, and soon after a reply here. */
const LOOK_MS = 60_000;
const WORKS_MS = 30_000;
const OVER_MS = 2_000;

/** What of `hub/frame` counts here. An older hub does not say who works. */
const standingIn = (frame: unknown) => {
  const { inboxCount, working } = Object(frame) as { inboxCount?: unknown; working?: unknown };
  return { waits: Number(inboxCount) > 0, works: Array.isArray(working) && working.length > 0 };
};

export type MacLink = ReturnType<typeof macLink>;

export function macLink({
  request,
  frame,
  renew,
  drivers,
  folder,
  ask,
  onState,
  onNotify,
  onPerson,
  browse,
  ownTools,
  skillTools: skillsFor,
}: {
  /** One of the hub's `mac/` routes, as the person signed in to the web app and as this Mac. */
  request: (
    path: "link" | "events" | "page" | "prompt" | "file",
    init: RequestInit,
  ) => Promise<Response>;
  /** The hub's `hub/frame` as that person, the one the web app reads; nothing when it does not say. */
  frame: () => Promise<unknown>;
  /** Has the web app renew its sign-in; false when it could not. */
  renew: () => Promise<boolean>;
  drivers: Record<App, Driver>;
  folder: string;
  /** Asks the person on this Mac, in the app's own window, until `closed`. Only true is a yes. */
  ask: (question: Question, closed: AbortSignal) => Promise<boolean>;
  /** Told of every change. It begins as "signed_out". */
  onState?: (state: LinkState) => void;
  /**
   * A reply is over, ended on a question in the chat, or waits for a yes on the app's own card
   * ("attention"), or a reminder came. Says whose agent it is, where the hub does, and never what about.
   */
  onNotify?: (kind: "done" | "question" | "attention" | "reminder", who?: Turn["who"]) => void;
  /** Who is signed in, by the hub's own word, each time it says so; undefined once nobody is. */
  onPerson?: (person: string | undefined) => void;
  /** Does a step of the agent's in the app's own Browser, for one of the hub's chats. Never throws. */
  browse: (step: PageStep, session: string, stopped: AbortSignal) => Promise<BrowseAnswer>;
  /** The tools that the person set up on this Mac for themselves. */
  ownTools: OwnTools;
  /** The person's own skills: which there are, and a tool that reads one. */
  skillTools: ReturnType<typeof skillTools>;
}) {
  const chats = new Map<string, Chat>();
  /** The app's own cards that wait for a yes, in every chat. */
  const cards = new Map<string, AbortController>();
  /** The steps under way or not all told yet, by turn. A chat keeps its last one, to tell again. */
  const runs = new Map<string, Run>();
  /** Every step begun here, and for whom. The hub may ask for one a day later, its log long gone. */
  const begun = new Set<string>();
  const nameOf = ({ turn, at }: Turn) => `${person} ${turn} ${at}`;

  // ---- What happens here, told to the hub

  function add(run: Run, news: News) {
    const last = run.log.at(-1);
    if (run.dropped || last?.type === "end") return;
    if (news.type === "text") {
      const { text } = news;
      if (!text) return;
      // Not sent yet, so it can still grow.
      const room = last?.type === "text" && run.log.length > run.posted;
      if (room && last.text.length + text.length <= MOST_TEXT) last.text += text;
      else
        for (let at = 0; at < text.length; at += MOST_TEXT)
          number(run, { type: "text", text: text.slice(at, at + MOST_TEXT) });
    } else if (
      news.type === "status" &&
      last?.type === "status" &&
      run.log.length > run.posted &&
      replaceableStatus(last.status, news.status)
    ) {
      run.log[run.log.length - 1] = { turn: run.turn, at: run.at, n: last.n, ...news };
    } else number(run, news);
    void post();
  }
  /** What happens while the hub is at a call is told once it answers. */
  const tell = (chat: Chat, run: Run, news: News) =>
    chat.call ? void chat.call.held.push(news) : add(run, news);
  const number = (run: Run, news: News) =>
    run.log.push({ turn: run.turn, at: run.at, n: run.log.length + 1, ...news } as Up);

  /** Lets go of a step that is over, once the hub has all of it or wants no more. */
  function settle(run: Run) {
    const told = run.dropped || run.sent >= run.log.length;
    if (run.over && told && runs.get(run.turn) === run) runs.delete(run.turn);
  }

  let posting = false;
  /** Sends what the hub has not had, one post at a time and in order. */
  async function post() {
    if (posting) return;
    posting = true;
    for (;;) {
      const run = [...runs.values()].find((run) => !run.dropped && run.sent < run.log.length);
      const on = line;
      if (!run || !on?.up) break;
      const { asked, sent } = run;
      const events = run.log.slice(sent, sent + MOST_EVENTS);
      run.posted = Math.max(run.posted, sent + events.length);
      const init = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events }),
      };
      const send = () => {
        const signal = AbortSignal.any([on.abort.signal, AbortSignal.timeout(POST_MS)]);
        return request("events", { ...init, signal });
      };
      const status = await renewing(send).then(
        (answer) => answer.status,
        () => 0,
      );
      if (status === 400) {
        // A hub that no longer takes what this version of the app says: the turn has to end.
        const [event] = events;
        if (event?.type === "end" && event.end === "failed") run.dropped = true;
        else {
          run.log.length = sent;
          number(run, { type: "end", end: "failed" });
        }
        stop(run);
        settle(run);
      } else if (status !== 200) {
        // Whatever was lost on the way, the hub asks for again on a new line. That may be up before
        // this has rested, and asks only once: so this goes on, and stops above if none is up.
        if (line === on) await pause(REST_MS);
        if (line === on) void dial();
        continue;
      }
      // Asked for again meanwhile, it starts from the top.
      else if (run.asked === asked) {
        run.sent = sent + events.length;
        if (run.onSent?.length) {
          const ready = run.onSent.filter(({ n }) => run.sent >= n);
          run.onSent = run.onSent.filter(({ n }) => run.sent < n);
          for (const { fire } of ready) fire();
        }
        settle(run);
      }
      await pause(RHYTHM_MS);
    }
    posting = false;
  }

  /** `send`, and once more after the web app has renewed a sign-in that ran out. */
  async function renewing(send: () => Promise<Response>) {
    const answer = await send();
    return answer.status === 401 && (await renew()) ? send() : answer;
  }

  // ---- What the hub asks for, done here

  function open({ session, work, alone, only }: Turn): Chat {
    const known = chats.get(session);
    const cloud = work === "cloud";
    // The person has picked another place to work since, and nothing is under way in the old one: the
    // chat goes on in the new one, with a new agent. One with the hub's tools only works in neither.
    const moved = known && (known.folder !== folder || (!only && known.cloud !== cloud));
    if (known?.run?.over && moved) close(session);
    else if (known) {
      // Last in the map is the one used last.
      chats.delete(session);
      chats.set(session, known);
      return known;
    }
    const show = (event: AgentEvent) => {
      const { run } = chat;
      if (chat.alone && (event.type === "ask" || event.type === "choose"))
        return void chat.agent.answer(event.id, false);
      // The app's own cards, never the web app's page: a yes here reaches outside the workspace.
      if (event.type === "ask") {
        // It has yet to hear that it is stopped, or left something running: nobody is asked for that.
        if (!goesOn(run)) return void chat.agent.answer(event.id, false);
        const card = new AbortController();
        cards.set(event.id, card);
        tellState();
        onNotify?.("attention", chat.who);
        const answer = (yes: boolean) => chat.agent.answer(event.id, yes);
        return void ask(event.question, card.signal).then(answer, () => answer(false));
      }
      if (event.type === "answered") {
        cards.get(event.id)?.abort();
        cards.delete(event.id);
        return tellState();
      }
      // ponytail: what it says unasked, once its reply is over, reaches no chat.
      if (!run || run.over) return;
      /** The steps with no end yet, in the part of the reply that this one is told in. */
      const running = () => {
        const steps = new Set<string>();
        for (const news of chat.call?.held ?? run.log) {
          if (news.type === "step") steps.add(news.step);
          if (news.type === "stepped") steps.delete(news.step);
        }
        return steps;
      };
      // It asked the person something, and has yet to hear that it is stopped: all that still counts
      // is how a step of before the question ended.
      const counts = event.type === "end" || (event.type === "called" && running().has(event.id));
      if (run.question && !counts) return;
      const say = (news: News) => tell(chat, run, news);
      if (event.type === "status") {
        // Older hubs reject unknown Up event types with 400; never buffer stale statuses into held
        // during a parked call, and drop out-of-range statuses so one bad event never fails the turn.
        if (takesPrompts && !chat.call) {
          const checked = macStatusSchema.safeParse(event.status);
          if (checked.success) add(run, { type: "status", status: checked.data });
        }
        return;
      }
      if (event.type === "text") return say({ type: "text", text: event.text });
      if (event.type === "call") {
        const { id, kind, text } = event.call;
        // One of the hub's tools, which the hub shows itself, or of the person's own, which `began` tells.
        // The hub passes over the end of it below.
        if (kind === "tool") return;
        return say({ type: "step", step: id, kind, text: oneLine(text) });
      }
      if (event.type === "called")
        return say({ type: "stepped", step: event.id, outcome: event.outcome });
      if (event.type === "choose") {
        // The chat is where they answer: their next message is what they said.
        const text = inWords(event.choices);
        const asCard = takesAsk && !!text && text.length <= MOST_TEXT;
        chat.asks = true;
        // Claude waits for its answer, so its question ends the reply. Codex waits for none, and goes
        // on with what it can; without a card nobody would see that it asked.
        run.question = !asCard || event.by === "claude";
        say(
          asCard
            ? { type: "ask", ask: event.id, text, questions: event.choices }
            : { type: "text", text: `\n\n${text}` },
        );
        if (run.question) chat.agent.stop();
        return;
      }
      // Its own question cut these off, and after a whole reply the hub takes them as left running.
      if (run.question)
        for (const step of running()) say({ type: "stepped", step, outcome: "failed" });
      const end = run.question ? "done" : event.end;
      if (end === "failed" || end === "signed_out") found.delete(event.by);
      say({
        type: "end",
        end,
        ...(event.until && { until: event.until }),
        ...(takesPrompts && event.reason && { reason: event.reason }),
        ...(takesPrompts && event.detail && { detail: event.detail }),
      });
      finished(session, chat, run, end);
    };
    const now: Agent = { about: "", permission: "ask", paused: false };
    const chat: Chat = {
      agent: localAgent(
        drivers,
        folder,
        () => chat.now,
        show,
        () => chat.tools,
        cloud,
        (prompt, text, signal) => askPrompt(chat, prompt, text, signal),
        () => takesPrompts && !chat.alone,
        () => Boolean(chat.alone),
      ),
      folder,
      cloud,
      alone: Boolean(alone),
      now,
      seen: -1,
      tools: [],
      calls: Promise.resolve(),
    };
    chats.set(session, chat);
    const idle = [...chats].filter(([, { run }]) => run?.over);
    for (const [old] of idle.slice(0, Math.max(0, chats.size - MOST_CHATS))) close(old);
    return chat;
  }

  /**
   * Has the hub run one of its tools. One at a time: a call ends the hub's step, and what the tool
   * answers starts the next. The agent may give up on one, but the next still waits for the hub.
   */
  function use(chat: Chat, tool: string, input: unknown, signal: AbortSignal): Promise<Answer> {
    if (signal.aborted) return Promise.resolve(NOT_RUN);
    const turn = chat.run?.turn;
    let started = false;
    const answer = chat.calls.then(
      () =>
        new Promise<Answer>((done) => {
          const { run } = chat;
          // A later message's turn may have other rights than the one this was called in.
          if (signal.aborted || !goesOn(run) || run.turn !== turn) return done(NOT_RUN);
          const id = randomUUID();
          // The hub takes only named values, and says itself what is missing.
          const named = typeof input === "object" && input && !Array.isArray(input) ? input : {};
          chat.call = { id, done, held: [] };
          started = true;
          add(run, { type: "call", call: id, tool, input: named as Record<string, never> });
          lookWhile(chat, id);
        }),
    );
    chat.calls = answer;
    return new Promise((done) => {
      const late = () => done(started ? UNKNOWN : NOT_RUN);
      signal.addEventListener("abort", late, { once: true });
      void answer.then(done).finally(() => signal.removeEventListener("abort", late));
    });
  }

  /** Tells the chat of each use of the person's own tools, for as long as `turn` goes on. */
  const began = (chat: Chat, turn: string) => (text: string) => {
    const step = randomUUID();
    const say = (news: News) => {
      if (!goesOn(chat.run) || chat.run.turn !== turn) return false;
      tell(chat, chat.run, news);
      return true;
    };
    if (!say({ type: "step", step, kind: "tool", text: oneLine(text) })) return undefined;
    return (outcome: "done" | "failed" | "refused") => void say({ type: "stepped", step, outcome });
  };

  /** Stops waiting for what the hub's tool answers, though it may have run. */
  function giveUp(chat: Chat) {
    chat.call?.done(UNKNOWN);
    chat.call = undefined;
  }

  /** Pending out-of-band prompt-close notices being retried until the hub confirms or the call settles. */
  const closingPrompts = new Map<
    string,
    {
      call: string;
      reason: "cancelled" | "completed";
      chat: Chat;
      run: Run;
      tries: number;
      timer?: NodeJS.Timeout;
    }
  >();

  function cancelPromptRetry(call: string) {
    const entry = closingPrompts.get(call);
    if (!entry) return;
    clearTimeout(entry.timer);
    closingPrompts.delete(call);
  }

  function flushPromptClose(call: string) {
    const entry = closingPrompts.get(call);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    if (entry.run.dropped || entry.chat.call?.id !== call) {
      closingPrompts.delete(call);
      return;
    }
    const body = JSON.stringify({ call, reason: entry.reason });
    const headers = { "content-type": "application/json" };
    const send = () =>
      request("prompt", {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(POST_MS),
      });
    void renewing(send)
      .then(
        (res) => res.status,
        () => 0,
      )
      .then((status) => {
        if (closingPrompts.get(call) !== entry) return;
        if (status === 200 || status === 400 || entry.run.dropped || entry.chat.call?.id !== call) {
          closingPrompts.delete(call);
          return;
        }
        entry.timer = setTimeout(() => flushPromptClose(call), backoff(entry.tries++));
        entry.timer.unref?.();
      });
  }

  /**
   * Parks a live interactive SDK prompt (AskUserQuestion, ExitPlanMode, MCP Elicitation, CLI Dialog)
   * on the hub without stopping the agent. Falls back to the legacy stop-on-question flow when
   * connected to an older hub that does not advertise `x-oryxa-sdk: prompts`.
   */
  function askPrompt(
    chat: Chat,
    rawPrompt: MacPrompt,
    rawText: string,
    signal?: AbortSignal,
  ): Promise<MacPromptOutcome | undefined> {
    if (chat.alone || signal?.aborted) return Promise.resolve(undefined);
    if (!takesPrompts) {
      if (rawPrompt.kind === "question") {
        const { run } = chat;
        if (!goesOn(run)) return Promise.resolve(undefined);
        // Strip header/preview on older hubs whose strict Zod schema only accepts base question fields.
        const legacyQuestions = rawPrompt.questions.map(({ question, options, many }) => ({
          question,
          options: options.map(({ label, description }) => ({ label, description })),
          many,
        }));
        const fallbackText = inWords(legacyQuestions);
        const asCard = takesAsk && !!fallbackText && fallbackText.length <= MOST_TEXT;
        chat.asks = true;
        run.question = true;
        tell(
          chat,
          run,
          asCard
            ? {
                type: "ask",
                ask: randomUUID(),
                text: fallbackText,
                questions: legacyQuestions,
              }
            : { type: "text", text: `\n\n${fallbackText}` },
        );
        chat.agent.stop();
      }
      return Promise.resolve(undefined);
    }

    if (wantsSecret(rawPrompt)) return Promise.resolve(undefined);
    const { prompt, text } = boundPrompt(rawPrompt, rawText);
    let startedId: string | undefined;
    let startedRun: Run | undefined;
    let startedIndex = 0;
    let settled = false;
    let closedSent = false;

    const notifyClosed = (reason: "cancelled" | "completed") => {
      if (!startedId || closedSent) return;
      closedSent = true;
      const id = startedId;
      const run = startedRun;
      if (!run || run.dropped) return;
      // If the prompt event has not even left this Mac yet, remove it locally and flush held events.
      if (
        run.posted < startedIndex &&
        chat.call?.id === id &&
        run.log[startedIndex - 1]?.type === "prompt"
      ) {
        const { done, held } = chat.call;
        chat.call = undefined;
        run.log.splice(startedIndex - 1, 1);
        for (let i = startedIndex - 1; i < run.log.length; i++) {
          const item = run.log[i];
          if (item) run.log[i] = { ...item, n: i + 1 };
        }
        for (const news of held) add(run, news);
        done(NOT_RUN);
        return;
      }
      const enqueueClosed = () => {
        if (run.dropped || chat.call?.id !== id) return;
        closingPrompts.set(id, { call: id, reason, chat, run, tries: 0 });
        flushPromptClose(id);
      };
      // Ensure POST mac/prompt never overtakes the POST mac/events that opens the prompt on the hub.
      if (run.sent < startedIndex) {
        run.onSent ??= [];
        run.onSent.push({ n: startedIndex, fire: enqueueClosed });
      } else {
        enqueueClosed();
      }
    };

    const answer = chat.calls.then(
      () =>
        new Promise<Answer>((done) => {
          const { run } = chat;
          if (signal?.aborted || !goesOn(run)) return done(NOT_RUN);
          const id = randomUUID();
          startedId = id;
          startedRun = run;
          chat.call = { id, done, held: [] };
          startedIndex = run.log.length + 1;
          add(run, { type: "prompt", call: id, text, prompt });
          lookWhile(chat, id);
          onNotify?.("question", chat.who);
        }),
    );
    chat.calls = answer;

    const parseOutcome = (res: Answer): MacPromptOutcome | undefined => {
      if (res.isError || !res.output) return undefined;
      try {
        const parsed = JSON.parse(res.output) as MacPromptOutcome;
        if (parsed && typeof parsed === "object" && parsed.kind === prompt.kind) return parsed;
      } catch {
        // Malformed outcome: fail closed as cancelled/declined.
      }
      return undefined;
    };

    return new Promise<MacPromptOutcome | undefined>((resolve) => {
      const finish = (outcome: MacPromptOutcome | undefined) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve(outcome);
      };
      const onAbort = () => {
        const reason = signal?.reason === "completed" ? "completed" : "cancelled";
        notifyClosed(reason);
        finish(undefined);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      void answer.then((res) => finish(parseOutcome(res)));
    });
  }

  /** The agent is done with a step: the one that waited for it starts. */
  function finished(session: string, chat: Chat, run: Run, end: End) {
    run.over = true;
    settle(run);
    // One that was stopped, or overtaken by the next message, is no news to the person.
    if (!run.dropped && !chat.quiet && (end === "done" || end === "limit" || end === "failed"))
      onNotify?.(chat.asks ? "question" : "done", chat.who);
    const { next } = chat;
    chat.next = undefined;
    if (next) return void start(open(next), next);
    // The person has picked another folder since: the chat goes on there, with a new agent.
    if (chat.folder !== folder && !chat.call) return close(session);
    chat.idle = setTimeout(() => close(session), IDLE_MS);
    chat.idle.unref?.();
    tellState();
  }

  /** Ends a chat's agent, and what it left running. The chat itself is the hub's, and goes on. */
  function close(session: string) {
    const chat = chats.get(session);
    if (!chat) return;
    clearTimeout(chat.idle);
    chats.delete(session);
    chat.run?.cut.abort();
    // What the hub has not heard yet, off the line for long, is still to be told.
    if (chat.run) settle(chat.run);
    chat.run = undefined;
    chat.next = undefined;
    chat.agent.reset();
    giveUp(chat);
    tellState();
  }

  /** The page steps under way, by their id. */
  const browsing = new Map<string, AbortController>();

  /** Tells what a page step came to, or nothing once it was stopped. */
  async function look({ id, session, step }: Extract<Down, { type: "browse" }>) {
    const stopped = new AbortController();
    browsing.set(id, stopped);
    const answer = await browse(step, session, stopped.signal);
    browsing.delete(id);
    if (stopped.signal.aborted) return;
    const body = JSON.stringify({ id, ...answer });
    const headers = { "content-type": "application/json" };
    const send = () =>
      request("page", { method: "POST", headers, body, signal: AbortSignal.timeout(POST_MS) });
    // ponytail: one that is lost on the way is no answer, and the agent looks at the page again.
    await renewing(send).catch(() => undefined);
  }

  function closeAll() {
    for (const stopped of browsing.values()) stopped.abort();
    for (const call of [...closingPrompts.keys()]) cancelPromptRetry(call);
    for (const session of [...chats.keys()]) close(session);
    runs.clear();
  }

  function begin(turn: string, at: number): Run {
    const run: Run = {
      turn,
      at,
      log: [],
      sent: 0,
      posted: 0,
      asked: 0,
      over: false,
      dropped: false,
      cut: new AbortController(),
    };
    runs.set(turn, run);
    return run;
  }

  // ---- The files that the person sent

  /** One of the message that `run` is for, from the hub; nothing where it can't be had. */
  async function fetched({ turn, cut: { signal: cut } }: Run, file: SentFile) {
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ turn, file: file.id }),
    };
    for (let tries = 0; tries < FILE_TRIES && !cut.aborted; tries++) {
      if (tries) await pause(backoff(tries), cut);
      const signal = AbortSignal.any([cut, AbortSignal.timeout(FILE_MS)]);
      const answer = await renewing(() => request("file", { ...init, signal })).catch(() => null);
      const { ok, status = 0 } = answer ?? {};
      // Gone, or refused. A 409 is a line that dropped, and may be back for the next try.
      if (status >= 400 && status < 500 && status !== 409) return undefined;
      const data = ok && (await answer?.arrayBuffer().catch(() => undefined));
      if (cut.aborted) return undefined;
      if (!data) continue;
      // Changed since, it is another file than the one they sent.
      const whole = new Uint8Array(data);
      return isIt(whole, file) ? whole : undefined;
    }
    return undefined;
  }

  /**
   * What was said, with the files that came with it in the chat's folder, and where each one is in the
   * words. The pictures come as they are too. Work in the cloud has the files there, and the words say so.
   */
  async function withFiles(chat: Chat, run: Run, session: string, said: readonly Message[]) {
    const now = said.at(-1);
    const old = said.slice(0, -1).flatMap(({ files = [] }) => files);
    const wanted = new Set([...old.slice(-MOST_FILES), ...(now?.files ?? [])]);
    const told: (Message & { pictures: Picture[] })[] = [];
    for (const one of said) {
      const pictures: Picture[] = [];
      const lines: string[] = [];
      for (const file of one.files ?? []) {
        let kept: { place: string; data: Uint8Array } | undefined;
        try {
          const find = (data?: Uint8Array) =>
            chat.cloud ? data && { place: "", data } : keep(chat.folder, session, file, data);
          if (wanted.has(file)) kept = find() ?? find(await fetched(run, file));
        } catch {
          // No room for it, or a link where its folder would be.
        }
        const type = pictureType(file.type);
        if (kept && type) pictures.push({ type, data: kept.data });
        if (chat.cloud) continue;
        const name = JSON.stringify(file.name);
        lines.push(
          kept
            ? `(They attached ${name}. It is in your workspace: ${kept.place})`
            : one === now
              ? `(They attached ${name}, but it did not reach this Mac. Tell them so first, and that they can send it again.)`
              : `(They attached ${name}, which is not on this Mac.)`,
        );
      }
      const text = [one.text, lines.join("\n")].filter(Boolean).join("\n\n");
      told.push({ ...one, text, pictures });
    }
    return told;
  }

  /** The AI apps found on this Mac: one is looked for before its first message. */
  const found = new Set<App>();

  async function start(chat: Chat, turn: Turn) {
    clearTimeout(chat.idle);
    giveUp(chat);
    if (chat.run) runs.delete(chat.run.turn);
    const run = begin(turn.turn, turn.at);
    begun.add(nameOf(turn));
    chat.run = run;
    chat.asks = false;
    chat.who = turn.who;
    chat.alone = turn.alone;
    chat.quiet = turn.quiet;
    tellState();
    if (!Object.hasOwn(drivers, turn.app)) {
      add(run, { type: "text", text: NOT_OFFERED });
      add(run, { type: "end", end: "failed" });
      return finished(turn.session, chat, run, "failed");
    }
    if (!found.has(turn.app)) {
      const { status } = await drivers[turn.app].check().catch(() => ({ status: "too_old" }));
      // Closed meanwhile.
      if (chat.run !== run) return;
      // One whose plan is used up says until when, once asked.
      if (status === "ready" || status === "limit") found.add(turn.app);
      const end = status === "signed_out" ? "signed_out" : "failed";
      if (!found.has(turn.app)) add(run, { type: "end", end });
      if (run.dropped || !found.has(turn.app)) return finished(turn.session, chat, run, end);
    }
    const { at, text, files } = turn;
    let said: (Message & { pictures?: Picture[] })[] = [
      ...turn.history.filter(({ at }) => at > chat.seen),
      { at, who: "person", text, files },
    ];
    if (said.some(({ files }) => files?.length)) {
      said = await withFiles(chat, run, turn.session, said);
      // Closed meanwhile, or stopped.
      if (chat.run !== run) return;
      if (run.dropped) return finished(turn.session, chat, run, "stopped");
    }
    const now = said.pop();
    const hubs = turn.tools.map(
      ({ name, description, inputSchema }): Offered => ({
        name,
        description,
        inputSchema: inputSchema as HubTool["inputSchema"],
        run: (input, signal) => use(chat, name, input, signal),
      }),
    );
    // Not for work in the cloud, nor where strangers wrote what it is about.
    const isTheirs = !chat.cloud && !turn.only;
    const tells = began(chat, turn.turn);
    const own = (isTheirs ? ownTools.tools(tells) : []).map(
      // In the list all the same, since with another one Codex begins anew.
      (tool): Offered => (turn.alone ? { ...tool, run: async () => NOBODY } : tool),
    );
    // Reading one needs nobody's yes.
    const skills = isTheirs ? skillsFor(tells) : { told: "", tools: [] };
    const named = new Set(hubs.map(({ name }) => name));
    chat.tools = [...hubs, ...[...own, ...skills.tools].filter(({ name }) => !named.has(name))];
    chat.now = { about: turn.about + skills.told, permission: turn.permission, paused: false };
    chat.agent.catchUp(
      said.map(({ who, text, pictures }) => ({
        ...{ who: who === "agent" ? "hub" : who, text, pictures },
      })),
    );
    chat.seen = at;
    const pick = { model: turn.model, effort: turn.effort };
    chat.agent.send(turn.app, now?.text ?? "", now?.pictures, pick, Boolean(turn.only));
  }

  /** Cuts a step short. Its agent says when it has stopped. */
  function stop(run: Run) {
    for (const chat of chats.values()) {
      if (chat.run !== run || run.over) continue;
      run.cut.abort();
      chat.agent.stop();
      giveUp(chat);
    }
  }
  function drop(turn: string) {
    for (const chat of chats.values()) if (chat.next?.turn === turn) chat.next = undefined;
    const run = runs.get(turn);
    if (!run) return;
    run.dropped = true;
    run.onSent = undefined;
    stop(run);
    settle(run);
  }

  const reminded = new Set<string>();
  function handle(down: Down) {
    if (down.type === "browse") return void look(down);
    if (down.type === "reminder") {
      // The hub says them again on every new line, until they have looked at them.
      const more = down.ids.filter((id) => !reminded.has(id));
      for (const id of more) reminded.add(id);
      if (more.length) onNotify?.("reminder");
      return;
    }
    if (down.type === "stop") {
      browsing.get(down.turn)?.abort();
      return drop(down.turn);
    }
    if (down.type === "replaced") {
      for (const stopped of browsing.values()) stopped.abort();
      for (const turn of runs.keys()) drop(turn);
      active = false;
      return hangUp();
    }
    const known =
      runs.get(down.turn) ?? [...chats.values()].find(({ run }) => run?.turn === down.turn)?.run;
    if (known?.at === down.at && !known.dropped) {
      runs.set(known.turn, known);
      known.sent = 0;
      known.asked++;
      return void post();
    }
    if (down.type === "result") {
      cancelPromptRetry(down.call);
      const chat = [...chats.values()].find(({ call }) => call?.id === down.call);
      const run = begin(down.turn, down.at);
      // The agent may have ended meanwhile, without the answer.
      run.over = chat?.run?.over ?? true;
      // An answer to a call this run of the app never made: nothing here can go on with it.
      if (!chat?.call) return add(run, { type: "end", end: "failed" });
      const { done, held } = chat.call;
      chat.call = undefined;
      chat.run = run;
      if (!down.late) chat.seen = down.at;
      // One that broke off before the answer never got it. Only its end is told: the hub takes
      // anything else said in this step as word that it did.
      const last = held.at(-1);
      const died = run.over && last?.type === "end" && last.end !== "done";
      for (const news of died ? [last] : held) add(run, news);
      const { output, isError, picture } = down;
      const words = typeof output === "string" ? output : JSON.stringify(output);
      return done({ output: words ?? "", isError, ...(picture && { picture }) });
    }
    // Done once already, whatever became of its log: never a second time.
    if (begun.has(nameOf(down))) {
      const run = begin(down.turn, down.at);
      run.over = true;
      return add(run, { type: "end", end: "failed" });
    }
    const chat = open(down);
    if (!chat.run || chat.run.over) return void start(chat, down);
    // One step at a time: what is under way stops first, and its end starts this one.
    chat.next = down;
    chat.run.dropped = true;
    stop(chat.run);
  }

  // ---- The line

  let line: Line | undefined;
  /** The line is this Mac's to take again after a sleep: nobody else took it, or signed out. */
  let active = false;
  /** Whose work is under way here, as the hub said when it took the line: `x-oryxa-person`. */
  let person: string | null | undefined;
  /** The hub takes questions as a card, as it said when this Mac last took the line. */
  let takesAsk = false;
  /** The hub takes live-parked interactive prompts and live status (`x-oryxa-sdk: prompts`). */
  let takesPrompts = false;
  /** Nobody is signed in, as far as the hub has said. */
  let signedOut = true;
  let tries = 0;
  let again: NodeJS.Timeout | undefined;

  /** What waits for the person, and who works, as the hub last said. */
  let standing = standingIn(undefined);
  let looked = 0;
  let nextLook: NodeJS.Timeout | undefined;
  /**
   * Reads that now, and again by and by for as long as the line is up, whether a window is open or not.
   * ponytail: with none open it is up to a minute behind. The hub could say it down the line instead.
   */
  async function readStanding() {
    const mine = ++looked;
    clearTimeout(nextLook);
    if (!isUp(line)) return;
    const now = await frame().catch(() => undefined);
    // Read again meanwhile, or for somebody else.
    if (mine !== looked) return;
    if (now) standing = standingIn(now);
    tellState();
    lookIn(standing.works ? WORKS_MS : LOOK_MS);
  }
  const lookIn = (ms: number) => {
    clearTimeout(nextLook);
    nextLook = setTimeout(readStanding, ms);
  };
  /** What the hub holds for so long most often waits for the person. With no window open nobody else looks. */
  const lookWhile = (chat: Chat, call: string) =>
    setTimeout(() => chat.call?.id === call && void readStanding(), OVER_MS).unref?.();
  /** It was another person's. */
  function dropStanding() {
    looked++;
    clearTimeout(nextLook);
    standing = standingIn(undefined);
  }

  let told: LinkState = "signed_out";
  let wasAtWork = false;
  function tellState() {
    // ponytail: with another Mac on the line this says "connecting", though it waits for the person.
    const offLine = signedOut ? "signed_out" : "connecting";
    const atWork = [...chats.values()].some(({ run }) => run && !run.over);
    // The hub may still count that reply, and have something new for the person from it.
    if (wasAtWork && !atWork) lookIn(OVER_MS);
    wasAtWork = atWork;
    const waits = cards.size > 0 || standing.waits;
    const onLine = waits ? "waiting" : atWork || standing.works ? "working" : "ready";
    const state = isUp(line) ? onLine : offLine;
    if (state === told) return;
    told = state;
    onState?.(state);
  }

  /** Opens the line, and again whenever it drops. An older one goes once this one is up. */
  async function dial() {
    clearTimeout(again);
    const before = line;
    const abort = new AbortController();
    const mine: Line = { up: false, abort, before };
    line = mine;
    tellState();
    let silence: NodeJS.Timeout | undefined;
    const listen = () => {
      clearTimeout(silence);
      silence = setTimeout(() => abort.abort(), SILENCE_MS);
    };
    listen();
    try {
      const init = { headers: { accept: "text/event-stream" }, signal: abort.signal };
      const { ok, status, body, headers } = await renewing(() => request("link", init));
      if (line === mine && (ok || status === 401)) signedOut = !ok;
      if (line === mine && status === 401) onPerson?.(undefined);
      // Dialled again meanwhile, perhaps as someone else: the newer line says who.
      if (ok && body && line === mine) {
        const who = headers.get("x-oryxa-person");
        takesAsk = headers.get("x-oryxa-can") === "ask";
        takesPrompts = headers.get("x-oryxa-sdk") === "prompts";
        // Nothing of the last person's goes on, or comes in on their line. A hub that doesn't say who
        // it is may mean someone else.
        if (!who || who !== person) {
          before?.abort.abort();
          closeAll();
          person = who;
          dropStanding();
        }
        onPerson?.(who ?? undefined);
        // An older line still counts until the new one is up: the hub may be on it.
        for await (const down of messages(body, () => {
          listen();
          if (mine.up) return;
          mine.up = true;
          mine.before = undefined;
          tries = 0;
          before?.abort.abort();
          for (const call of [...closingPrompts.keys()]) flushPromptClose(call);
          tellState();
          void readStanding();
        }))
          if (!abort.signal.aborted) handle(down as Down);
      }
    } catch {
      // Refused, cut off or silent: all the same, tried again below.
    }
    clearTimeout(silence);
    // One that was never read is still open.
    abort.abort();
    before?.abort.abort();
    mine.up = false;
    // Hung up, or dialled again meanwhile.
    if (line === mine) {
      line = undefined;
      again = setTimeout(dial, backoff(tries++));
    }
    tellState();
  }

  /** Off the line until `resume`. Work goes on; after a minute the hub calls this Mac asleep. */
  function hangUp() {
    clearTimeout(again);
    const old = line;
    line = undefined;
    old?.abort.abort();
    tellState();
  }

  /**
   * A new line now, whatever seemed up: over a sleep, a line can die without a word. A Mac wakes with
   * nobody there too, so this never takes back a line that is no longer its own.
   */
  function resume() {
    if (!active) return;
    tries = 0;
    void dial();
  }

  return {
    /** Gets on the line now, if it is not: the person is here, though perhaps only to sign in. */
    wake() {
      active = true;
      if (!line) resume();
    },
    resume,
    /** Something may have changed of what waits for the person, or of who works. */
    look: () => void readStanding(),
    /**
     * The sign-in was written anew, perhaps for someone else, which only the hub can say: the line
     * is theirs from now on. The same person's work goes on, told again from its log.
     */
    signedIn() {
      active = true;
      signedOut = false;
      void dial();
    },
    hangUp,
    /** Off the line, and every agent closed: signed out, or quitting. */
    close() {
      active = false;
      signedOut = true;
      hangUp();
      closeAll();
      ownTools.close();
      dropStanding();
      onPerson?.(undefined);
    },
    /**
     * Another workspace, from the next message on. What is under way goes on in the old one until it
     * ends, and so does a chat that still waits on one of the hub's tools.
     */
    setFolder(next: string) {
      if (next === folder) return;
      folder = next;
      // The apps found so far may be in this one, where the agent can write: each is looked for again.
      found.clear();
      for (const [session, { run, call }] of [...chats]) if (run?.over && !call) close(session);
    },
  };
}
