import type { HttpRouteDefinition, RouteDefinition, RouteHandlerArgs } from "eve/channels";
import { HttpError, localDev, routeAuth } from "eve/channels/auth";
import {
  defaultEveAuth,
  type EveAuthFn,
  type EveAuthResult,
  type EveChannel,
  eveChannel,
} from "eve/channels/eve";
import {
  activeTurn,
  emptySessionView,
  foldEvents,
  openInteractions,
  type ReceivedEvent,
} from "eve/events";
import type { Session } from "eve/sessions";
import { workosAuth } from "#lib/auth.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { refuseWhenOff } from "#lib/hub-routes.ts";

const SESSION_PATH = "/eve/v1/session/:sessionId";
const COMPACT_PATH = "/eve/v1/session/:sessionId/compact";
const STREAM_READ_TIMEOUT_MS = 10_000;

/** Caches one authenticator per Request so route wrappers and eveChannel never verify twice. */
function oncePerRequest(auth: EveAuthFn): EveAuthFn {
  const seen = new WeakMap<Request, Promise<EveAuthResult | null | undefined>>();
  return (request) => {
    let pending = seen.get(request);
    if (!pending) {
      pending = Promise.resolve().then(() => auth(request));
      seen.set(request, pending);
    }
    return pending;
  };
}

/** Returns the 409 response when the verified person's main agent is off, or undefined otherwise. */
async function pausedResponse(person: Person | null): Promise<Response | undefined> {
  try {
    await refuseWhenOff(person);
    return undefined;
  } catch (error) {
    if (HttpError.is(error)) return error.response;
    throw error;
  }
}

/** Peeks a JSON object body without consuming the original Request stream. */
async function peekJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const raw = await request.clone().text();
    if (!raw.trim()) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether every answer targets an open non-sign-in interaction on an already-open turn. Stale
 * answers would otherwise be converted into a new user turn by eve. Fails closed on read errors.
 */
async function awaitingAnswers(
  session: Pick<Session, "stream">,
  answers: readonly { readonly interactionId: string }[],
  signal?: AbortSignal,
): Promise<boolean> {
  if (answers.length === 0) return false;
  const timeout = AbortSignal.timeout(STREAM_READ_TIMEOUT_MS);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const events: ReceivedEvent[] = [];
    for await (const event of session.stream({ follow: false, signal: stop })) {
      events.push(event);
    }
    const view = foldEvents(emptySessionView(), events);
    if (!activeTurn(view)) return false;
    const open = new Set(
      openInteractions(view)
        .filter((item) => item.request.kind !== "sign-in")
        .map((item) => item.interactionId),
    );
    return answers.every((answer) => open.has(answer.interactionId));
  } catch {
    return false;
  }
}

function isHttpRoute(route: RouteDefinition): route is HttpRouteDefinition {
  return route.transport !== "websocket";
}

/**
 * Closes the two session-route bypasses of `onMessage` while the person's main agent is off:
 * `/compact` (which runs model summarization) and stale `answers` (which eve turns into a new
 * user message when no interaction awaits them). Auth and Origin checks still run first, and
 * `answers` are checked only after eve verifies session membership.
 */
export function guardEveRoutes(
  routes: readonly RouteDefinition[],
  auth: readonly EveAuthFn[],
): RouteDefinition[] {
  return routes.map((route) => {
    if (!isHttpRoute(route) || route.method.toUpperCase() !== "POST") return route;
    if (route.path === COMPACT_PATH) {
      return {
        ...route,
        async handler(request, args) {
          const caller = await routeAuth(request, auth);
          if (caller instanceof Response) return caller;
          const paused = await pausedResponse(personOf(caller));
          if (paused) return paused;
          return route.handler(request, args);
        },
      };
    }
    if (route.path === SESSION_PATH) {
      return {
        ...route,
        async handler(request, args) {
          const caller = await routeAuth(request, auth);
          if (caller instanceof Response) return caller;
          const paused = await pausedResponse(personOf(caller));
          if (!paused) return route.handler(request, args);
          const body = await peekJsonObject(request);
          const hasMessage =
            body !== null &&
            !("answers" in body) &&
            ((typeof body.message === "string" && body.message.length > 0) ||
              (Array.isArray(body.message) && body.message.length > 0));
          if (hasMessage) return paused;
          let refused: Response | undefined;
          const attachSession: RouteHandlerArgs["attachSession"] = (sessionId) => {
            const session = args.attachSession(sessionId);
            return new Proxy(session, {
              get(target, prop) {
                if (prop === "respond") {
                  const respond: Session["respond"] = async (answers, options) => {
                    if (!(await awaitingAnswers(target, answers, request.signal))) {
                      refused = paused;
                      return { sessionId, deliveryId: "" } as never;
                    }
                    return target.respond(answers, options);
                  };
                  return respond;
                }
                const value = Reflect.get(target, prop, target);
                return typeof value === "function" ? value.bind(target) : value;
              },
            });
          };
          const response = await route.handler(request, { ...args, attachSession });
          return refused ?? response;
        },
      };
    }
    return route;
  });
}

// The web app's signed-in people first. localDev() stays last (unwrapped so eve recognizes it),
// so `eve dev` works without WorkOS; everywhere else it skips, and unauthenticated requests fail.
const auth: readonly EveAuthFn[] = [oncePerRequest(workosAuth()), localDev()];
const base = eveChannel({
  auth,
  // Every new message comes through here. Reading a conversation, stopping a turn and answering
  // a genuinely open interaction on a running turn still work while the agent is off.
  async onMessage(ctx) {
    const caller = defaultEveAuth(ctx);
    await refuseWhenOff(personOf(caller));
    return { auth: caller };
  },
});

const channel: EveChannel = Object.create(Object.getPrototypeOf(base), {
  ...Object.getOwnPropertyDescriptors(base),
  routes: {
    value: guardEveRoutes(base.routes, auth),
    enumerable: true,
    configurable: true,
    writable: true,
  },
});

export default channel;
