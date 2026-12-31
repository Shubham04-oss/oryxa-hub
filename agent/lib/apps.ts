// The apps a person can connect, and the only tools of theirs the hub offers. Closed on purpose: a
// tool Composio adds later stays out until it is classified here (docs/auth.md, section 3.8).

/** `read` never asks, `change` asks like the hub's own tools, `send` reaches other people: always asks. */
export type Kind = "read" | "change" | "send";
type App = {
  name: string;
  /** One line for the Settings page and for the model. */
  description: string;
  /** Composio's name for each tool, with its kind and what the approval card says it does. */
  tools: Readonly<Record<string, readonly [kind: Kind, label: string]>>;
};

export const APP_NAMES = ["gmail", "googlecalendar", "slack", "notion", "linear"] as const;
export type AppName = (typeof APP_NAMES)[number];

export const APPS: Readonly<Record<AppName, App>> = {
  gmail: {
    name: "Gmail",
    description: "Read, draft and send email",
    tools: {
      GMAIL_FETCH_EMAILS: ["read", "Read emails"],
      GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: ["read", "Read an email"],
      GMAIL_FETCH_MESSAGE_BY_THREAD_ID: ["read", "Read an email thread"],
      GMAIL_LIST_THREADS: ["read", "List email threads"],
      GMAIL_LIST_LABELS: ["read", "List labels"],
      GMAIL_SEARCH_PEOPLE: ["read", "Search contacts"],
      GMAIL_CREATE_EMAIL_DRAFT: ["change", "Create an email draft"],
      GMAIL_UPDATE_DRAFT: ["change", "Change an email draft"],
      GMAIL_ADD_LABEL_TO_EMAIL: ["change", "Change an email's labels"],
      // Never GMAIL_SEND_DRAFT: its card could show only the draft's id, and a draft changes unasked.
      GMAIL_SEND_EMAIL: ["send", "Send an email"],
      GMAIL_REPLY_TO_THREAD: ["send", "Reply to an email thread"],
      GMAIL_FORWARD_MESSAGE: ["send", "Forward an email"],
    },
  },
  googlecalendar: {
    name: "Google Calendar",
    description: "See your calendar and manage events",
    tools: {
      GOOGLECALENDAR_EVENTS_LIST: ["read", "List events"],
      GOOGLECALENDAR_FIND_EVENT: ["read", "Find an event"],
      GOOGLECALENDAR_EVENTS_GET: ["read", "Read an event"],
      GOOGLECALENDAR_FIND_FREE_SLOTS: ["read", "Find free time"],
      GOOGLECALENDAR_LIST_CALENDARS: ["read", "List calendars"],
      // An event's guests hear of every change to it, so all three send.
      GOOGLECALENDAR_CREATE_EVENT: ["send", "Create an event"],
      GOOGLECALENDAR_PATCH_EVENT: ["send", "Change an event"],
      GOOGLECALENDAR_DELETE_EVENT: ["send", "Delete an event"],
    },
  },
  slack: {
    name: "Slack",
    description: "Search and send messages, and set reminders",
    tools: {
      SLACK_SEARCH_MESSAGES: ["read", "Search messages"],
      SLACK_FETCH_CONVERSATION_HISTORY: ["read", "Read a conversation"],
      SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION: ["read", "Read a thread"],
      SLACK_FIND_CHANNELS: ["read", "Find channels"],
      SLACK_FIND_USERS: ["read", "Find people"],
      SLACK_CREATE_A_REMINDER: ["change", "Create a reminder"],
      SLACK_SEND_MESSAGE: ["send", "Send a message"],
      SLACK_SCHEDULE_MESSAGE: ["send", "Schedule a message"],
    },
  },
  notion: {
    name: "Notion",
    description: "Read and write pages and databases",
    tools: {
      NOTION_SEARCH_NOTION_PAGE: ["read", "Search pages"],
      NOTION_GET_PAGE_MARKDOWN: ["read", "Read a page"],
      NOTION_FETCH_DATABASE: ["read", "Read a database"],
      NOTION_QUERY_DATABASE: ["read", "Search a database"],
      NOTION_FETCH_COMMENTS: ["read", "Read comments"],
      NOTION_CREATE_NOTION_PAGE: ["change", "Create a page"],
      NOTION_ADD_PAGE_CONTENT: ["change", "Add to a page"],
      NOTION_UPDATE_PAGE: ["change", "Change a page"],
      NOTION_INSERT_ROW_DATABASE: ["change", "Add a database row"],
      NOTION_UPDATE_ROW_DATABASE: ["change", "Change a database row"],
      NOTION_CREATE_COMMENT: ["send", "Post a comment"],
    },
  },
  linear: {
    name: "Linear",
    description: "Read, create and update issues",
    tools: {
      LINEAR_LIST_LINEAR_ISSUES: ["read", "List issues"],
      LINEAR_SEARCH_ISSUES: ["read", "Search issues"],
      LINEAR_GET_LINEAR_ISSUE: ["read", "Read an issue"],
      LINEAR_LIST_COMMENTS: ["read", "Read comments"],
      LINEAR_LIST_LINEAR_PROJECTS: ["read", "List projects"],
      LINEAR_LIST_LINEAR_TEAMS: ["read", "List teams"],
      LINEAR_LIST_LINEAR_STATES: ["read", "List issue states"],
      LINEAR_CREATE_LINEAR_ISSUE: ["change", "Create an issue"],
      LINEAR_UPDATE_ISSUE: ["change", "Change an issue"],
      LINEAR_CREATE_LINEAR_COMMENT: ["send", "Post a comment"],
    },
  },
};

export const isApp = (value: unknown): value is AppName => APP_NAMES.includes(value as AppName);

/** The tools of one app the agent may see, as Composio names them. */
export const toolsOf = (app: AppName): string[] => Object.keys(APPS[app].tools);

// By eve's name for a connection's tool: the connection, two underscores, the tool. A Map, so a
// name like `constructor` finds nothing.
const TOOLS = new Map<string, { app: string; kind: Kind; words: string }>(
  APP_NAMES.flatMap((app) =>
    Object.entries(APPS[app].tools).map(
      ([tool, [kind, label]]) =>
        [
          `${app}__${tool}`,
          { app: APPS[app].name, kind, words: `${label} with ${APPS[app].name}` },
        ] as const,
    ),
  ),
);

/** Every tool of every app, as eve names it: the closed list `tool.used` may say. */
export const APP_TOOLS: readonly string[] = [...TOOLS.keys()];

/** What a tool does, or undefined for one the hub does not offer. */
export const kindOf = (qualifiedName: string): Kind | undefined => TOOLS.get(qualifiedName)?.kind;

// A line break inside a value starts an indented line, so a value never passes for another argument.
export const inside = (text: string) => text.replace(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/g, "\n  ");

const valueWords = (value: unknown): string => {
  if (value === "") return "(empty)";
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")) {
    return value.join(", ");
  }
  return JSON.stringify(value) ?? "(empty)";
};

/**
 * What the approval card asks: the action, then every argument in full, one to a line. The names the
 * app gave for what the arguments point at come between the two, and only they end in an empty line.
 */
export function askWords(
  { toolName, input }: { readonly toolName: string; readonly input?: unknown },
  nameOf: (id: string) => string | undefined = () => undefined,
): string {
  const tool = TOOLS.get(toolName);
  const args = typeof input === "object" && input !== null ? Object.entries(input) : [];
  const lines = args.map(([key, value]) => {
    // A key is the model's too: one that is no plain word is quoted, so it cannot pass for the hub's.
    const name = /^[\w.-]+$/.test(key) ? key.replaceAll("_", " ").trim() : JSON.stringify(key);
    return inside(`${name.charAt(0).toUpperCase()}${name.slice(1)}: ${valueWords(value)}`);
  });
  const named = [...new Set(args.flatMap(([, value]) => value))].flatMap((id) => {
    const name = typeof id === "string" ? nameOf(id) : undefined;
    return name && name !== id ? [`${tool?.app} named ${id} “${name}”.`] : [];
  });
  if (named.length > 0) named.push("");
  return [`${tool?.words ?? `Use ${toolName}`}?`, ...named, ...lines].join("\n");
}
