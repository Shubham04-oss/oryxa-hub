import type { RouteHandlerArgs } from "eve/channels";
import { HttpError } from "eve/channels/auth";
import {
  crossSite,
  fromWebApp,
  readCookie,
  type SessionData,
  sessions,
  type WorkosSettings,
} from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { answer, body, EVENT_STREAM, refuse } from "#lib/auth-routes.ts";
import { type HubEvent, publish } from "#lib/events.ts";
import { openWindow } from "#lib/live.ts";
import {
  begin,
  letIn,
  list,
  notFound,
  read,
  say,
  sendAnswer,
  standOf,
  takeOut,
  turned,
  workIn,
} from "#lib/shared-chat.ts";

type Context = Pick<RouteHandlerArgs, "params" | "attachSession" | "waitUntil">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Line breaks and tabs may be in it; never NUL, which Postgres refuses, or other controls.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LONGEST = 40_000;

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const hasOnly = (input: object, keys: readonly string[]) =>
  Object.keys(input).every((key) => keys.includes(key));

const chatId = ({ params }: Context) => {
  if (!isUuid(params.id)) throw notFound();
  return params.id;
};
const personId = ({ params }: Context) => (isUuid(params.person) ? params.person : null);

function beginningIn(input: Record<string, unknown>) {
  const { id, conversation, title } = input;
  if (
    !hasOnly(input, ["id", "conversation", "title"]) ||
    !isUuid(id) ||
    !isUuid(conversation) ||
    !(title === undefined || (typeof title === "string" && title.length <= LONGEST))
  ) {
    throw refuse(400, "invalid_shared_chat", "A shared chat begins from one of your chats.");
  }
  return { id, conversation, ...(title && { title }) };
}

function conversationIn(input: Record<string, unknown>) {
  const { conversation } = input;
  if (!hasOnly(input, ["conversation"]) || !isUuid(conversation)) {
    throw refuse(400, "invalid_conversation", "That is none of your chats.");
  }
  return conversation;
}

/** The words of a message, without what is around them. */
function wordsIn(text: unknown): string {
  const words = typeof text === "string" ? text.trim() : "";
  if (!words || words.length > LONGEST || CONTROL_IN_TEXT.test(words)) throw invalidMessage();
  return words;
}
const invalidMessage = () =>
  refuse(400, "invalid_message", "A message is 1 to 40,000 characters, and may ask a teammate.");

function answerIn(input: Record<string, unknown>) {
  const { conversation, turn, words, text } = input;
  if (
    !hasOnly(input, ["conversation", "turn", "words", "text"]) ||
    !isUuid(conversation) ||
    typeof turn !== "string" ||
    !turn ||
    turn.length > 200 ||
    !(words === undefined || typeof words === "string")
  ) {
    throw refuse(400, "invalid_answer", "That is no answer of your agent's.");
  }
  // The words are only held against the answer, and that can be longer than a message of a person's.
  return { conversation, turn, words, ...(text !== undefined && { changed: wordsIn(text) }) };
}

function messageIn(input: Record<string, unknown>) {
  const { key, text, asks } = input;
  if (
    !hasOnly(input, ["key", "text", "asks"]) ||
    !isUuid(key) ||
    !(asks === undefined || isUuid(asks))
  )
    throw invalidMessage();
  return { key, text: wordsIn(text), ...(asks && { asks }) };
}

function afterIn(request: Request): number {
  const after = new URL(request.url).searchParams.get("after") ?? "0";
  if (!/^\d{1,9}$/.test(after)) throw refuse(400, "invalid_page", "That is no message's number.");
  return Number(after);
}

/** What a change that changed something is told as, without waiting for it. */
const tellOf = (event: HubEvent | undefined, { waitUntil }: Context) => {
  if (event) waitUntil(publish(event));
  return answer(200, { ok: true });
};

/**
 * `HUB_SHARED_CHAT_ORGS`: the ids of the organizations that have shared chats, separated by commas.
 * Unset, nobody has them.
 */
export function openToFrom(value: string | undefined): ReadonlySet<string> {
  const ids = (value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (!ids.every(isUuid)) throw new Error("HUB_SHARED_CHAT_ORGS has an entry that is not an id");
  return new Set(ids);
}

/** The routes of chats that people share, /eve/v1/hub/shared and /eve/v1/hub/live (docs/design.md, section 8). */
export function sharedChatHandlers(settings: WorkosSettings | null, openTo: ReadonlySet<string>) {
  const hub = settings && sessions(settings);
  const notConfigured = () => refuse(404, "not_configured", "Shared chats are not configured.");

  const route =
    (handle: (request: Request, person: Person, context: Context) => Promise<Response>) =>
    async (request: Request, context: Context): Promise<Response> => {
      try {
        if (!settings || !hub) throw notConfigured();
        if (!fromWebApp(request, settings)) throw crossSite();
        const session = await hub.cookies.open<SessionData>(
          "session",
          readCookie(request, "session"),
        );
        if (!session) throw refuse(401, "sign_in_required", "Sign in to continue.");
        const person = await hub.personOf(session);
        if (!openTo.has(person.orgId)) throw notConfigured();
        return await handle(request, person, context);
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        // The database's own refusal, to somebody who was taken out at that very moment.
        if ((error as { code?: string } | null)?.code === "42501") return notFound().response;
        throw error;
      }
    };

  return {
    /** Held open by each window of the web app: the id of a chat of theirs, whenever it changes. */
    live: route(async (request, person) => {
      // Gone while the hub looked up who it is.
      if (request.signal.aborted) throw refuse(400, "request_aborted", "The page hung up.");
      const lines = await openWindow(person, () => void turned(person));
      if (lines === "too_many")
        throw refuse(429, "too_many_windows", "Too many windows are open. Close some first.");
      if (lines === "not_there")
        throw new HttpError(503, {
          ...{ code: "hub_restarting", message: "The hub is starting again. Try again." },
          headers: { "retry-after": "1" },
        });
      return new Response(lines, { headers: EVENT_STREAM });
    }),

    list: route(async (_request, person) => answer(200, { chats: await list(person) })),

    begin: route(async (request, person, context) => {
      const from = beginningIn(await body(request));
      return tellOf(await begin(person, from, context.attachSession, request.signal), context);
    }),

    read: route(async (request, person, context) =>
      answer(200, await read(person, chatId(context), afterIn(request))),
    ),

    say: route(async (request, person, context) => {
      const words = messageIn(await body(request));
      const n = await say(person, chatId(context), { ...words, byAgent: false });
      return answer(200, { ok: true, n });
    }),

    /** How the person's own agent stands in private, with the draft that they can send. */
    agent: route(async (request, person, context) => {
      const { attachSession } = context;
      const agent = await standOf(person, chatId(context), attachSession, request.signal);
      return answer(200, { agent });
    }),

    /** The person's own press on what their agent answered them in private, as it is or as they edited it. */
    send: route(async (request, person, context) => {
      const which = answerIn(await body(request));
      const { attachSession } = context;
      const n = await sendAnswer(person, chatId(context), which, attachSession, request.signal);
      return answer(200, { ok: true, n });
    }),

    /** Before the first message to one's own agent for this chat: where it works for it. */
    work: route(async (request, person, context) => {
      const asked = conversationIn(await body(request));
      const conversation = await workIn(person, chatId(context), asked);
      return answer(200, { ok: true, conversation });
    }),

    letIn: route(async (_request, person, context) =>
      tellOf(await letIn(person, chatId(context), personId(context)), context),
    ),

    takeOut: route(async (_request, person, context) =>
      tellOf(await takeOut(person, chatId(context), personId(context)), context),
    ),
  };
}
