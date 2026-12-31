// eve, as the hub's own channel finds it: what `from` and `attachSession` do for the main chat, reminders
// and tasks.
import { SessionStrandedError } from "eve/channels";
import type { keepChannel } from "#lib/scheduler.ts";

type Said = { to: string; text: string; options: { idempotencyKey?: string } };

const isSame = (one: Said["options"], other: Said["options"]) =>
  one.idempotencyKey !== undefined && one.idempotencyKey === other.idempotencyKey;

/** At most one session at an address, and each found by its id. */
export class ChannelStandIn {
  /** Whose session each address is. */
  at = new Map<string, string>();
  stranded = new Set<string>();
  states = new Map<string, "idle" | "running" | "paused">();
  /** A session's stream, or why it cannot be read. */
  lines = new Map<string, unknown[] | Error>();
  sent: Said[] = [];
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
      end: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        this.at.delete(address);
      },
      send: async (text: string, options: Said["options"]) => {
        this.sent.push({ to: address, text, options });
        return { sessionId: this.at.get(address) };
      },
    }),
    attachSession: (id: string) => this.session(id),
  } as unknown as Parameters<typeof keepChannel>[0];

  session(id: string) {
    return {
      id,
      getTurnState: async () => ({ status: this.states.get(id) ?? "idle" }),
      send: async (text: string, options: Said["options"]) => {
        this.sent.push({ to: id, text, options });
        return { sessionId: id };
      },
      reply: async (text: string, options: Said["options"]) => {
        // eve takes the same one once.
        if (!this.sent.some((one) => one.to === id && isSame(one.options, options)))
          this.sent.push({ to: id, text, options });
        return { sessionId: id };
      },
      stream: async function* (this: ChannelStandIn) {
        const lines = this.lines.get(id) ?? [];
        if (lines instanceof Error) throw lines;
        yield* lines;
      }.bind(this),
    };
  }
}
