import {
  activeTurn,
  emptySessionView,
  foldEvents,
  openInteractions,
  type ReceivedEvent,
  type SessionView,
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
