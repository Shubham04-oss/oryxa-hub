import * as z from "zod";
import type { AppName } from "#lib/apps.ts";
import { urlSetting } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { readBoundedText } from "#lib/vm.ts";

/** Composio, which holds the tokens of the apps people connect (docs/auth.md, section 3.8). */
export type ComposioSettings = {
  apiKey: string;
  /** Composio's API, or the stand-in in test/composio-stand-in.ts. */
  apiUrl: string;
};

/** Composio settings from the environment, or null when unset: then the hub offers no apps. */
export function composioFromEnv(env: NodeJS.ProcessEnv = process.env): ComposioSettings | null {
  if (!env.COMPOSIO_API_KEY) return null;
  const url = env.COMPOSIO_API_URL || "https://backend.composio.dev";
  return { apiKey: env.COMPOSIO_API_KEY, apiUrl: urlSetting("COMPOSIO_API_URL", url).origin };
}

/** An MCP address the hub may send its key to: only one on Composio's own API, never elsewhere. */
export function composioUrl(raw: string, settings: ComposioSettings): string {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (url?.origin !== new URL(settings.apiUrl).origin) {
    throw new Error("the MCP address is not on Composio's API");
  }
  return url.href;
}

/** Composio could not be reached, refused the hub, or answered something else than it documents. */
export class ComposioUnavailable extends Error {
  override name = "ComposioUnavailable";
}

/** The app said no to what it was asked, by its own tool. To ask the same again changes nothing. */
export class ToolRefused extends ComposioUnavailable {
  override name = "ToolRefused";
}

/** Whose accounts these are, as Composio knows them: our own ids, never an email. */
export const composioUser = (person: Person) => `${person.orgId}:${person.personId}`;

// They go into URL paths and our rows, whose checks say the same.
const composioId = z.string().regex(/^[\w-]{1,128}$/);

const eventTime = z.object({
  dateTime: z.iso.datetime({ offset: true }).optional(),
  date: z.string().optional(),
});
/** As much of an event as the hub reads itself (calendar.ts): with a `dateTime`, or a `date` for whole days. */
const calendarEvent = z.object({
  summary: z.string().optional(),
  status: z.string().optional(),
  eventType: z.string().optional(),
  transparency: z.string().optional(),
  start: eventTime,
  end: eventTime,
  attendees: z
    .array(z.object({ self: z.boolean().optional(), responseStatus: z.string().optional() }))
    .optional(),
});
export type CalendarEvent = z.infer<typeof calendarEvent>;
const eventList = z.union([
  z.object({ items: z.array(calendarEvent) }),
  // None at all, and not a list of another shape, which would read as a free day.
  z.object({ kind: z.literal("calendar#events"), items: z.undefined().optional() }),
]);

/** One of an app's tools, as Composio describes it. */
export type AppTool = {
  slug: string;
  name: string;
  description: string;
  /** Best effort, as Composio says: `readOnlyHint` alone is no proof that a tool changes nothing. */
  tags: string[];
  needsInput: boolean;
  inputs: Record<string, AppInput>;
};
const inputFacts = z.object({
  type: z.string().optional().catch(undefined),
  format: z.string().optional().catch(undefined),
  description: z.string().optional().catch(undefined),
  maximum: z.number().optional().catch(undefined),
});
/** What a tool says of one of its inputs. Each app's maker writes it their own way, so none of it is sure. */
export type AppInput = z.infer<typeof inputFacts>;
const appInput = z
  .looseObject({ anyOf: z.array(z.unknown()).optional().catch(undefined) })
  .transform(({ anyOf = [], ...input }): AppInput => {
    // One that may be left out is often "null, or else this".
    const kinds = anyOf.map((kind) => inputFacts.safeParse(kind).data);
    const kind = kinds.find((kind) => kind?.type && kind.type !== "null");
    return JSON.parse(JSON.stringify({ ...kind, ...inputFacts.parse(input) }));
  })
  .catch({});
const appTool = z.object({
  slug: z.string().regex(/^[A-Z0-9_]{1,128}$/),
  name: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  input_parameters: z.object({
    // One that cannot be read counts as one that needs something, and is never run by the hub itself.
    required: z.array(z.string()).nullish().catch(["?"]),
    properties: z.record(z.string(), appInput).catch({}),
  }),
  is_deprecated: z.boolean(),
});
const toolPage = z.object({ items: z.array(appTool), next_cursor: z.string().nullish() });
/** Each tool comes with all that it says of its inputs, so more at once would be too long an answer. */
const TOOLS_A_PAGE = 200;

/** Every failure ends here. The kind and status only: the message can quote what was sent. */
function unavailable(error: unknown): never {
  console.error("composio: unavailable:", error instanceof Error ? error.name : "error");
  throw error instanceof ToolRefused ? error : new ComposioUnavailable();
}

const REFUSED = Symbol("refused");
/** An MCP server says no in an answer like any other. */
const saysNo = z.object({ isError: z.literal(true) });

/** More than any list needs, and to read more at once would hold up everybody else. */
const MOST_ANSWER = 10_000_000;

/** An id as one part of a path. Checked, not encoded: encoding leaves `..` as it is. */
function inPath(id: string): string {
  const { success, error } = composioId.safeParse(id);
  return success ? id : unavailable(error);
}

/** The few calls the hub makes to Composio's REST API. Each throws only `ComposioUnavailable`. */
export function composio(settings: ComposioSettings) {
  /** One call. A status in `expected` is an answer, not a failure. */
  async function call<T, E = never>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    read: (answer: unknown) => T,
    body?: object,
    expected: Readonly<Record<number, E>> = {},
  ): Promise<T | E> {
    try {
      const response = await fetch(`${settings.apiUrl}${path}`, {
        method,
        headers: {
          "x-api-key": settings.apiKey,
          ...(body && { "content-type": "application/json" }),
        },
        body: body && JSON.stringify(body),
        // The key goes to Composio's API and nowhere it may point to.
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status in expected) return expected[response.status] as E;
      if (!response.ok) {
        throw Object.assign(new Error(), { name: `HttpError ${response.status}` });
      }
      // A change may answer with no body (204); a call that needs one refuses it in `read`.
      const text = await readBoundedText(response, MOST_ANSWER);
      return read(text ? JSON.parse(text) : undefined);
    } catch (error) {
      return unavailable(error);
    }
  }

  /** One of the app's tools, run by the hub itself for the account that the session is bound to. */
  const execute = async <T>(
    sessionId: string,
    tool: string,
    input: object,
    read: (data: unknown) => T,
  ): Promise<T> => {
    const said = await call<T | typeof REFUSED, typeof REFUSED>(
      "POST",
      `/api/v3.1/tool_router/session/${inPath(sessionId)}/execute`,
      (answer) => {
        // A tool that failed answers with 200 too, and says so in `error`.
        const { error, data } = z.object({ error: z.unknown(), data: z.unknown() }).parse(answer);
        return error || saysNo.safeParse(data).success ? REFUSED : read(data);
      },
      { tool_slug: tool, arguments: input },
      { 400: REFUSED },
    );
    return said === REFUSED ? unavailable(new ToolRefused()) : said;
  };

  return {
    /** A session whose MCP server has one app's own tools, and none of Composio's helpers. */
    createSession: (userId: string, app: AppName) =>
      call(
        "POST",
        "/api/v3.1/tool_router/session",
        (answer) => {
          const { session_id, mcp } = z
            .object({ session_id: composioId, mcp: z.object({ url: z.string().max(500) }) })
            .parse(answer);
          return { sessionId: session_id, mcpUrl: composioUrl(mcp.url, settings) };
        },
        {
          user_id: userId,
          toolkits: { enable: [app] },
          preload: { tools: "all" },
          manage_connections: { enable: false },
          workbench: { enable: false },
          proxy_execute: { enable: false },
          search: { enable: false },
          execute: { enable_multi_execute: false },
        },
      ),

    /** Pins the session to this one account, so it never picks another of the person's. */
    bindAccount: async (sessionId: string, app: AppName, accountId: string) =>
      call("PATCH", `/api/v3.1/tool_router/session/${inPath(sessionId)}`, () => {}, {
        connected_accounts: { [app]: [accountId] },
      }),

    /** The page where the person signs in to the app, and the account that sign-in will make. */
    createLink: async (sessionId: string, app: AppName, callbackUrl: string) =>
      call(
        "POST",
        `/api/v3.1/tool_router/session/${inPath(sessionId)}/link`,
        (answer) => {
          const link = z
            .object({ redirect_url: z.string(), connected_account_id: composioId })
            .parse(answer);
          return {
            // The browser goes there, so never a `javascript:` address.
            url: urlSetting("redirect_url", link.redirect_url).href,
            connectedAccountId: link.connected_account_id,
          };
        },
        { toolkit: app, callback_url: callbackUrl },
      ),

    /**
     * Finishes a sign-in Composio is holding, if `userId` is who started it. Composio's verifier
     * is what makes it wait for this (docs/deploy.md, "Connected apps").
     */
    completeAuth: (userId: string, sessionUri: string) =>
      call(
        "POST",
        // Published under v3.1 only, unlike the other connected_accounts calls.
        "/api/v3.1/connected_accounts/complete_auth",
        (answer) => {
          const done = z
            .object({ connected_account_id: composioId, toolkit_slug: z.string() })
            .parse(answer);
          return { accountId: done.connected_account_id, app: done.toolkit_slug };
        },
        { user_id: userId, session_uri: sessionUri },
        { 400: "wrong_person", 404: "link_expired" } as const,
      ),

    /** The person's accounts that still work. Links nobody finished would fill the page. */
    listAccounts: (userId: string) =>
      call(
        "GET",
        // ponytail: the newest 100; page through them once someone has more that work.
        `/api/v3/connected_accounts?user_ids=${encodeURIComponent(userId)}&statuses=ACTIVE&limit=100`,
        (answer) =>
          z
            .object({ items: z.array(z.object({ id: z.string(), status: z.string() })) })
            .parse(answer).items,
      ),

    /**
     * The events of the main calendar between two moments, for the account that the session is bound to. No
     * more of each is asked for than is read.
     */
    listEvents: (sessionId: string, from: string, to: string) =>
      execute(
        sessionId,
        "GOOGLECALENDAR_EVENTS_LIST",
        {
          calendarId: "primary",
          timeMin: from,
          timeMax: to,
          singleEvents: true,
          // Themself alone, whose answer to the invitation is what counts.
          maxAttendees: 1,
          fields:
            "kind,items(summary,status,eventType,transparency,start,end,attendees(self,responseStatus))",
        },
        (data) => eventList.parse(data).items ?? [],
      ),

    /** What any other of the app's tools answers, in whatever form that has. */
    runTool: async (sessionId: string, tool: string, input: object) =>
      execute(sessionId, tool, input, (data) => data),

    /** An app's tools, without those it is about to take away. */
    listTools: async (app: string): Promise<AppTool[]> => {
      const tools: AppTool[] = [];
      const which = `toolkit_slug=${encodeURIComponent(app)}&limit=${TOOLS_A_PAGE}`;
      let cursor = "";
      // ponytail: the first 2,000 tools. GitHub has the most that was seen, 1,333.
      for (let page = 0; page < 10; page++) {
        const path = `/api/v3.1/tools?${which}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`;
        const { items, next_cursor } = await call("GET", path, (answer) => toolPage.parse(answer));
        for (const { is_deprecated, input_parameters, ...tool } of items) {
          const { required, properties } = input_parameters;
          if (is_deprecated) continue;
          tools.push({ ...tool, needsInput: Boolean(required?.length), inputs: properties });
        }
        if (!next_cursor) break;
        cursor = next_cursor;
      }
      return tools;
    },

    /** Deletes the account and its tokens. One already gone is what we wanted. */
    deleteAccount: async (accountId: string) =>
      call("DELETE", `/api/v3/connected_accounts/${inPath(accountId)}`, () => {}, undefined, {
        404: undefined,
      }),
  };
}
