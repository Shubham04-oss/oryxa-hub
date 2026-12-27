import {
  activeTurn,
  deliveries,
  emptySessionView,
  foldEvents,
  openInteractions,
  parts,
  type ReceivedEvent,
  runs,
  type SessionView,
  turns,
} from "eve/events";
import type { Session } from "eve/sessions";

const READ_TIMEOUT_MS = 10_000;

/** A session as eve has it now. Throws when it could not be read to the end. */
export async function viewOf(
  session: Pick<Session, "stream">,
  signal?: AbortSignal,
): Promise<SessionView> {
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const events: ReceivedEvent[] = [];
  for await (const event of session.stream({ follow: false, signal: stop })) events.push(event);
  // A read cut short may end quietly, and half a session would say that nothing is asked.
  stop.throwIfAborted();
  return foldEvents(emptySessionView(), events);
}

/**
 * What its running turn waits on the person for, sign-ins apart. An answer to anything else is not
 * refused by eve: it becomes a new message. Nor is one to what they have answered while the step waits
 * for something else as well: it takes that answer's place.
 */
export const awaited = (view: SessionView): ReadonlySet<string> =>
  new Set(
    activeTurn(view)
      ? openInteractions(view)
          .filter(({ request, answer }) => request.kind !== "sign-in" && answer === undefined)
          .map(({ interactionId }) => interactionId)
      : [],
  );

/**
 * Whether a turn began with nothing but answers that came too late. eve makes a message of such an
 * answer, and only its delivery tells: it has no parts, which whatever somebody said has.
 */
export function isLateAnswer(view: SessionView, turnId: string): boolean {
  const began = deliveries(view, { turnId });
  return began.length > 0 && began.every(({ parts, reply }) => !reply && parts?.length === 0);
}

/** How the note on a stopped reply begins. Models get it as that reply (`withStopped`, mac-model.ts). */
export const STOPPED =
  "The person stopped the reply before this message. What it had said by then, if anything:";

/**
 * A note for the message that comes after a stopped reply, with the words that eve does not keep:
 * those of the model call that was cut short. Undefined when the last reply was not stopped.
 */
export async function stoppedNote(
  session: Pick<Session, "stream">,
  signal?: AbortSignal,
): Promise<string | undefined> {
  // Most messages come after a whole reply: its end, in the last lines, spares reading all of it.
  const tail = session.stream({ follow: false, startIndex: -20, ...(signal && { signal }) });
  let stopped = false;
  for await (const event of tail)
    if (event.type === "turn.settled") stopped = event.data.outcome === "cancelled";
  if (!stopped) return undefined;
  const view = await viewOf(session, signal);
  // A late answer's turn is dropped as it begins, so it is no reply, and it was not the person's stop.
  const last = turns(view)
    .filter(({ turnId }) => !isLateAnswer(view, turnId))
    .at(-1);
  // ponytail: a message sent before the stop began a turn of its own, without a note on the one before.
  if (last?.outcome !== "cancelled") return undefined;
  const cut = runs(view, last).filter(({ outcome }) => outcome === "interrupted");
  const words = cut.flatMap(({ runId }) =>
    parts(view, { runId, kind: "text" }).map(({ value }) => String(value ?? "")),
  );
  return [STOPPED, ...words].join("\n\n");
}
