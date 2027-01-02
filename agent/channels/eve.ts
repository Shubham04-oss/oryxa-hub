import type { HttpRouteDefinition, RouteDefinition, RouteHandlerArgs } from "eve/channels";
import { HttpError, localDev, routeAuth } from "eve/channels/auth";
import {
  defaultEveAuth,
  type EveAuthFn,
  type EveAuthResult,
  type EveChannel,
  eveChannel,
} from "eve/channels/eve";
import { interaction } from "eve/events";
import type { Session } from "eve/sessions";
import { sharedIn, withAgent } from "#lib/agents.ts";
import { workosAuth } from "#lib/auth.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { eventId } from "#lib/events.ts";
import {
  chatOf,
  drawing,
  isFromMac,
  noMac,
  refuseUnknownChat,
  refuseWhenOff,
  refuseWithoutMac,
  saveSession,
  seated,
  sessionOf,
} from "#lib/hub-routes.ts";
import { answerAsk, putBack, unreadable } from "#lib/inbox.ts";
import { atJobsSeat, stopByWord } from "#lib/job.ts";
import { textIn } from "#lib/mac-model.ts";
import { isUnreadable, MAC_PROMPT_TOOL } from "#lib/mac-prompt-schema.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import { closePrompts } from "#lib/open-prompt.ts";
import { awaited, FROM_JOB, stoppedNotes, viewOf } from "#lib/session-view.ts";
import { newsFor } from "#lib/shared-chat.ts";
import { VM_MAX_WRITE_BYTES } from "#lib/vm.ts";

const BEGIN_PATH = "/eve/v1/session";
const SESSION_PATH = "/eve/v1/session/:sessionId";
const COMPACT_PATH = "/eve/v1/session/:sessionId/compact";

/** An address of ours, which eve and the hub read alike: every id in one is plain. */
const PLAIN_PATH = /^\/eve\/v1(\/[\w-]+)+\/?$/;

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

/**
 * `auth`, for an address that is plain, whose caller also has the seat at their Mac that the request asks
 * for, what its page draws and, for anything that can begin a turn, the agent its chat is with, and in a job's
 * chat that one's seat.
 */
const withTurn =
  (auth: EveAuthFn): EveAuthFn =>
  async (request) => {
    // Every route of eve's sessions comes through here, before anything goes by the chat it names.
    if (!PLAIN_PATH.test(new URL(request.url).pathname))
      throw refuse(400, "invalid_address", "There is no such address.");
    const caller = await auth(request);
    if (!caller) return caller;
    const sitting = drawing(request, seated(request, caller));
    if (request.method !== "POST") return sitting;
    const [person, chat] = [personOf(caller), chatOf(request)];
    const fromMac = person !== null && isFromMac(request, person);
    return atJobsSeat(await withAgent(sitting, chat), chat, fromMac);
  };

/** Refuses a new message to an agent that is off, in no chat of theirs, or for a Mac not there. */
async function refuseMessage(request: Request, caller: EveAuthResult | null): Promise<void> {
  refuseUnknownChat(request, caller);
  await refuseWhenOff(caller);
  refuseWithoutMac(request, caller);
}

/**
 * A message of this caller's, and with it what was said since in the shared chat that its conversation
 * is for. From where to where that goes is on the turn's caller, for agent/hooks/shared-chat.ts.
 */
async function withNews(caller: EveAuthResult | null) {
  const [person, chat] = [personOf(caller), sharedIn(caller)];
  const news = person && chat && (await newsFor(person, chat));
  if (!caller || !news) return { auth: caller };
  const attributes = {
    ...caller.attributes,
    shared_chat_from: String(news.from),
    shared_chat_to: String(news.to),
  };
  return { auth: { ...caller, attributes }, context: [news.text] };
}

/** The 409 response to a new message that `refuseMessage` refuses, or undefined otherwise. */
async function refusal(request: Request, caller: EveAuthResult): Promise<Response | undefined> {
  try {
    await refuseMessage(request, caller);
    return undefined;
  } catch (error) {
    if (HttpError.is(error)) return error.response;
    throw error;
  }
}

/**
 * On a message from the Inbox: the item it answers, which the Mac's agent asked. It comes this way since
 * the Mac app puts its key on a message alone, and that one item is answered once.
 */
const ANSWERS_HEADER = "x-oryxa-answers";

/** To a message that begins as only the hub's do. */
const NOT_THEIRS = "A message can't begin like that.";

/** To an answer that nothing waits for, say to a card that a stop has just closed. */
const NOT_ASKED = {
  ok: false,
  code: "not_asked",
  error: "Nothing waits for this answer any more.",
};

/** To a message while a card waits that does not close: sent all the same, it would be lost as its answer. */
const NOT_SENT = {
  ok: false,
  code: "message_not_sent",
  error: "Your message did not go through. Try again.",
};

/** To summing up a job's own chat, which our cloud's model would do for money. */
const NOT_SUMMED = {
  ok: false,
  code: "job_not_compacted",
  error: "A job's own chat is not summed up.",
};

/** To a first message for a chat that has begun: sent again, it would begin a second one. */
const BEGUN = {
  ok: false,
  code: "session_recorded",
  error: "This conversation already has its session.",
};

type Message = Parameters<NonNullable<Parameters<typeof eveChannel>[0]["onMessage"]>>[1];
/** What a message says, without its files. */
const wordsIn = (message: Message) => (typeof message === "string" ? message : textIn(message));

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
 * What keeps these answers from the turn, if anything does: each has to target an open non-sign-in
 * interaction on an already-open turn, as eve would convert a stale one into a new user turn, and what the
 * person's own app asks takes an answer only `fromMac`, and one that can be read. Fails closed on read errors.
 */
async function refusedAnswers(
  session: Pick<Session, "stream">,
  answers: readonly { readonly interactionId: string; readonly text?: string }[],
  fromMac: boolean,
  signal?: AbortSignal,
): Promise<Response | undefined> {
  const stale = () => Response.json(NOT_ASKED, { status: 409 });
  if (answers.length === 0) return stale();
  try {
    const view = await viewOf(session, signal);
    const open = awaited(view);
    if (!answers.every(({ interactionId }) => open.has(interactionId))) return stale();
    const isTheirApps = ({ interactionId }: { interactionId: string }) =>
      interaction(view, interactionId)?.call?.name === MAC_PROMPT_TOOL;
    const theirApps = answers.filter(isTheirApps);
    if (theirApps.length && !fromMac) return noMac().response;
    return theirApps.some(({ text }) => isUnreadable(text)) ? unreadable().response : undefined;
  } catch {
    return stale();
  }
}

function isHttpRoute(route: RouteDefinition): route is HttpRouteDefinition {
  return route.transport !== "websocket";
}

/**
 * Puts eve's new session on the row of the chat it began in, before the page hears of it: from then
 * on the row says which agent any message is for, even from a page that never told us the session.
 */
async function keepSession(
  response: Response,
  person: Person,
  chat: string,
  waitUntil: RouteHandlerArgs["waitUntil"],
) {
  const session = response.headers.get("x-eve-session-id");
  if (!session) return;
  try {
    await saveSession(person, chat, session, waitUntil);
  } catch (error) {
    // The message is on its way, and the page records it too. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("session not kept", { session, error: name });
  }
}

/**
 * Keeps the session of each new chat and begins no second one in it, puts `/compact` (which runs model summarization) under
 * `onMessage`'s refusals (`refuseMessage`), and always refuses stale `answers`: with no interaction
 * awaiting them eve turns them into a new user message, which our cloud answers for money. A message
 * after a stopped reply takes a note on that reply along. Auth and Origin checks still run first, and
 * the session is read only after eve verifies its membership.
 */
export function guardEveRoutes(
  routes: readonly RouteDefinition[],
  auth: readonly EveAuthFn[],
): RouteDefinition[] {
  return routes.map((route) => {
    if (!isHttpRoute(route) || route.method.toUpperCase() !== "POST") return route;
    if (route.path === BEGIN_PATH) {
      return {
        ...route,
        async handler(request, args) {
          const caller = await routeAuth(request, auth);
          if (caller instanceof Response) return caller;
          const person = personOf(caller);
          const { chat } = chatOf(request);
          if (!person || !chat) return route.handler(request, args);
          // ponytail: a process that hangs in here for longer than the lease (one-at-a-time.ts) may find that the
          // other began one too. Both answer, and the chat keeps one: to end the other, the row would have to say
          // that one is being begun.
          return oneAtATime(`begin ${person.personId} ${chat}`, async () => {
            // A job's the hub begins itself, also one that is still in line.
            if (caller.attributes.in_job || (await sessionOf(person, chat)))
              return Response.json(BEGUN, { status: 409 });
            const response = await route.handler(request, args);
            await keepSession(response, person, chat, args.waitUntil);
            return response;
          });
        },
      };
    }
    if (route.path === COMPACT_PATH) {
      return {
        ...route,
        async handler(request, args) {
          const caller = await routeAuth(request, auth);
          if (caller instanceof Response) return caller;
          if (caller.attributes.in_job) return Response.json(NOT_SUMMED, { status: 409 });
          const no = await refusal(request, caller);
          if (no) return no;
          return route.handler(request, args);
        },
      };
    }
    if (route.path === SESSION_PATH) {
      return {
        ...route,
        async handler(request, args) {
          const sent = new Date().toISOString();
          const caller = await routeAuth(request, auth);
          if (caller instanceof Response) return caller;
          const no = await refusal(request, caller);
          const body = no && (await peekJsonObject(request));
          const hasMessage =
            body &&
            !("answers" in body) &&
            ((typeof body.message === "string" && body.message.length > 0) ||
              (Array.isArray(body.message) && body.message.length > 0));
          if (hasMessage) {
            // No agent reads it, and it holds all the same.
            const person = personOf(caller);
            const { session } = chatOf(request);
            if (person) await stopByWord(person, session, wordsIn(body.message as Message));
            return no;
          }
          let refused: Response | undefined;
          const attachSession: RouteHandlerArgs["attachSession"] = (sessionId) => {
            const session = args.attachSession(sessionId);
            return new Proxy(session, {
              get(target, prop) {
                if (prop === "send") {
                  const send: Session["send"] = async (message, options) => {
                    // Without its notes the message goes all the same.
                    const notes = await stoppedNotes(target, request.signal).catch(() => []);
                    const whole = {
                      ...options,
                      // First, as they are about what came before anything new that it brings.
                      ...(notes.length && { context: [...notes, ...(options.context ?? [])] }),
                      // For `isBehindStop`: a stop pressed later takes it back while it waits.
                      metadata: { ...options.metadata, sent },
                    };
                    const item = request.headers.get(ANSWERS_HEADER);
                    const person = personOf(caller);
                    if (item === null) {
                      try {
                        const isTheirs = person !== null && isFromMac(request, person);
                        await closePrompts(target, isTheirs);
                      } catch (error) {
                        const name = error instanceof Error ? error.name : typeof error;
                        console.error("message not sent", { session: sessionId, error: name });
                        refused = Response.json(NOT_SENT, { status: 503 });
                        return { sessionId, deliveryId: "" } as never;
                      }
                      return target.send(message, whole);
                    }
                    const words = typeof message === "string" ? message : "";
                    if (!person || !(await answerAsk(person, sessionId, words, item))) {
                      refused = Response.json(NOT_ASKED, { status: 409 });
                      return { sessionId, deliveryId: "" } as never;
                    }
                    try {
                      await closePrompts(target);
                      // The same for the same answer on another try, so one that did arrive goes once.
                      const idempotencyKey = eventId("inbox.answer", item, words);
                      return await target.send(message, { ...whole, idempotencyKey });
                    } catch (error) {
                      await putBack(person, item, error);
                      throw error;
                    }
                  };
                  return send;
                }
                if (prop === "respond") {
                  const respond: Session["respond"] = async (answers, options) => {
                    const person = personOf(caller);
                    const fromMac = person !== null && isFromMac(request, person);
                    const why = await refusedAnswers(target, answers, fromMac, request.signal);
                    if (why) {
                      refused = no ?? why;
                      return { sessionId, deliveryId: "" } as never;
                    }
                    // What closes the card between that look and this is agent/hooks/late-answer.ts's.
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
const auth: readonly EveAuthFn[] = [oncePerRequest(withTurn(workosAuth())), localDev()];
const base = eveChannel({
  auth,
  // A larger file is refused before it is a message: the cloud computer could not store it.
  uploadPolicy: { maxBytes: VM_MAX_WRITE_BYTES },
  // Every new message comes through here. Reading a conversation, stopping a turn and answering
  // a genuinely open interaction on a running turn still work while the agent is off or the Mac away.
  async onMessage(ctx, message) {
    const caller = defaultEveAuth(ctx);
    const { request } = ctx.eve;
    await refuseMessage(request, caller);
    // The page would not draw it, and their agent would take it for the hub's.
    const text = wordsIn(message);
    if (text.startsWith(FROM_JOB)) throw refuse(400, "invalid_message", NOT_THEIRS);
    const person = personOf(caller);
    const stopped = person && (await stopByWord(person, chatOf(request).session, text));
    const { auth, context = [] } = await withNews(caller);
    return { auth, context: [...context, ...(stopped ? [stopped] : [])] };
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
