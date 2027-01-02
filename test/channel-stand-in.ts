// eve, as the hub's own channel finds it: what `from` and `attachSession` do for the main chat, reminders
// and tasks.
import { SessionStrandedError } from "eve/channels";
import { SessionNotActiveError } from "eve/sessions";
import type { keepChannel } from "#lib/scheduler.ts";

type Said = {
  to: string;
  text: string;
  options: {
    idempotencyKey?: string;
    auth?: { attributes: Record<string, unknown> };
    context?: string[];
    metadata?: Record<string, string>;
  };
};

const isSame = (one: Said["options"], other: Said["options"]) =>
  one.idempotencyKey !== undefined && one.idempotencyKey === other.idempotencyKey;

/** At most one session at an address, and each found by its id. */
export class ChannelStandIn {
  /** Whose session each address is. */
  at = new Map<string, string>();
  stranded = new Set<string>();
  states = new Map<string, "idle" | "running" | "paused">();
  /** The turn that runs in a session, until it is cancelled. */
  turns = new Map<string, string>();
  cancelled: { to: string; turnId?: string }[] = [];
  /** What the next look at a turn waits for. */
  hold: Promise<unknown> | undefined;
  /** A session's stream, or why it cannot be read. */
  lines = new Map<string, unknown[] | Error>();
  /** How many lines were read of all streams. */
  read = 0;
  sent: Said[] = [];
  /** Why a session takes no message, by its id. */
  refuses = new Map<string, Error>();
  /** It takes no message, as while it cannot be reached. */
  isDown = false;
  /** What happens while it takes the next message to a session. */
  meanwhile: (() => Promise<unknown>) | undefined;
  begun = 0;

  channel = {
    from: (address: string) => ({
      create: async () => {
        // As long as eve takes: another call may come in between.
        await new Promise((resolve) => setTimeout(resolve, 5));
        const there = this.at.get(address);
        if (there && this.stranded.has(there))
          throw new SessionStrandedError({ eveVersion: "1.0" });
        const id = there ?? `session_${++this.begun}`;
        this.at.set(address, id);
        return { created: !there, session: this.session(id) };
      },
      send: async (text: string, options: Said["options"]) => {
        this.sent.push({ to: address, text, options });
        return { sessionId: this.at.get(address) };
      },
    }),
    attachSession: (id: string) => this.session(id),
    resolveSession: async (address: string) => {
      const id = this.at.get(address);
      return id === undefined ? undefined : this.session(id);
    },
  } as unknown as Parameters<typeof keepChannel>[0];

  session(id: string) {
    return {
      id,
      end: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        const address = [...this.at.keys()].find((one) => this.at.get(one) === id);
        if (!address) throw new SessionNotActiveError();
        this.at.delete(address);
      },
      getTurnState: async () => {
        const { hold } = this;
        this.hold = undefined;
        await hold;
        const turnId = this.turns.get(id);
        return { status: this.states.get(id) ?? (turnId ? "running" : "idle"), turnId };
      },
      cancel: async ({ turnId }: { turnId?: string } = {}) => {
        this.cancelled.push({ to: id, turnId });
        // eve leaves any other turn alone.
        if (!turnId || turnId === this.turns.get(id)) this.turns.delete(id);
      },
      send: async (text: string, options: Said["options"]) => {
        const refused = this.refuses.get(id);
        if (refused) throw refused;
        this.sent.push({ to: id, text, options });
        const { meanwhile } = this;
        this.meanwhile = undefined;
        await meanwhile?.();
        return { sessionId: id };
      },
      reply: async (text: string, options: Said["options"]) => {
        if (this.isDown) throw new Error("eve cannot be reached");
        // eve takes the same one once.
        if (!this.sent.some((one) => one.to === id && isSame(one.options, options)))
          this.sent.push({ to: id, text, options });
        return { sessionId: id };
      },
      stream: async function* (
        this: ChannelStandIn,
        { startIndex = 0, signal }: { startIndex?: number; signal?: AbortSignal } = {},
      ) {
        const lines = this.lines.get(id) ?? [];
        if (lines instanceof Error) throw lines;
        // As eve's: a start below 0 counts from the end, and one that is cut short ends without a word.
        for (const line of lines.slice(startIndex)) {
          if (signal?.aborted) return;
          this.read++;
          yield line;
        }
      }.bind(this),
    };
  }
}
