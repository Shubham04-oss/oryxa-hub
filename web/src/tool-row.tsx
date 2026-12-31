// A reply's tool calls as one quiet row that says what it did and opens to one line per step, as
// the design canvas draws it (ToolRow).
import { Collapsible } from "@base-ui/react/collapsible";
import type { EveMessage, EveToolPart } from "eve/react";
import type { ReactNode } from "react";
import { type AppId, appName, isAppId } from "./data/connections.ts";
import { MAC_PROMPT_TOOL, macPromptIn } from "./data/mac-prompt.ts";
import { safeUrl } from "./markdown.tsx";
import { appIcon } from "./pages/apps.tsx";
import { Button, Icon, type IconName, type Option } from "./ui.tsx";

type Part = EveMessage["parts"][number];
export type Result = { title: string; site: string; href?: string };
export type Step = {
  id: string;
  icon: IconName;
  text: string;
  meta?: string;
  href?: string;
  results?: Result[];
  tone?: "live" | "bad";
};
/** One thing about the person that a yes changes; `was` only when it is known. */
export type Change = { label: string; was?: string; now: string };
export type Row = {
  /** What it did, or is doing, in one sentence. */
  says: string;
  live: boolean;
  /** Said quietly after it. */
  tail?: string;
  /** One icon for each kind of thing it used, the latest last. */
  stack: IconName[];
  steps: Step[];
  changes?: Change[];
  openable: boolean;
};

const shown = (part: Part): part is EveToolPart =>
  part.type === "tool" && !part.hidden && part.kind !== "control";

// A tool's output is the web's, so every field is read as maybe missing.
export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

const words = (value: unknown, key: string) => {
  const found = field(value, key);
  return typeof found === "string" ? found : "";
};

/** An address's site without "www.", or nothing when it isn't an address with a host. */
export function site(url: unknown): string {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The rest of an address after its site, or nothing for a site's first page. */
export function pathOf(url: string): string {
  try {
    const { pathname } = new URL(url);
    return pathname === "/" ? "" : pathname;
  } catch {
    return "";
  }
}

/** Sent as the person's own words when they leave a question to their agent. */
export const YOU_DECIDE = "You decide.";

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** Mid-sentence, but not for a name in capitals. */
const lower = (text: string) => text.replace(/^[A-Z](?=[a-z ])/, (first) => first.toLowerCase());

const ICONS: Record<string, IconName> = {
  web_search: "search",
  read_page: "page",
  browser_open: "globe",
  browser_act: "globe",
  computer: "screen",
  change_profile: "person",
  ask_question: "chat",
  mac_prompt: "chat",
};
/**
 * What the person's own Claude or Codex does on their Mac (agent/lib/mac-model.ts). Its input is
 * one line that says it, such as "Edit src/app.ts" or the command itself; `many` is for several.
 */
const ON_MAC: Record<string, { icon: IconName; many: (n: number) => string }> = {
  mac_command: { icon: "terminal", many: (n) => `ran ${n} commands` },
  mac_read: { icon: "page", many: (n) => `read ${n} files` },
  mac_write: { icon: "pencil", many: (n) => `made ${n} changes` },
  mac_search: { icon: "search", many: (n) => `searched files ${times(n)}` },
  mac_web: { icon: "globe", many: (n) => `searched the web ${times(n)}` },
  mac_page: { icon: "globe", many: (n) => `read ${n} web pages` },
  mac_tool: { icon: "mac", many: (n) => `used ${n} tools on the Mac` },
};
const onMac = (name: string) => (Object.hasOwn(ON_MAC, name) ? ON_MAC[name] : undefined);
/** A command and a tool's name are said to the letter; the rest is a sentence. */
const SAID = new Map([
  ["mac_command", "ran"],
  ["mac_tool", "used"],
  ["bash", "ran"],
]);
const PAST: Record<string, string> = {
  Edit: "Edited",
  Write: "Wrote",
  Delete: "Deleted",
  Search: "Searched",
};
const ON_CLOUD: Record<string, { icon: IconName; many: (n: number) => string }> = {
  bash: { icon: "terminal", many: (n) => `ran ${n} commands` },
  read_file: { icon: "page", many: (n) => `read ${n} files` },
  write_file: { icon: "pencil", many: (n) => `wrote ${n} files` },
  edit_file: { icon: "pencil", many: (n) => `edited ${n} files` },
  share_file: { icon: "page", many: (n) => `gave you ${n} files` },
};
const onCloud = (name: string) => (Object.hasOwn(ON_CLOUD, name) ? ON_CLOUD[name] : undefined);
const PAGES = new Set(["read_page", "browser_open"]);
/** What only looks: a yes is never needed for it, and a no undoes none of it. */
const LOOKS = new Set([
  ...["web_search", "connect_app", "read_file", "share_file", ...PAGES],
  ...["mac_read", "mac_search", "mac_web", "mac_page"],
]);

export type AppToolInfo = {
  app: AppId;
  icon: IconName;
  past: string;
  present: string;
  ask: string;
  failed: string;
  readOnly: boolean;
};

const APP_PREFIX: Record<AppId, RegExp> = {
  gmail: /^gmail_/i,
  googlecalendar: /^google_?calendar_/i,
  slack: /^slack_/i,
  notion: /^notion_/i,
  linear: /^linear_/i,
};

/** Splits a qualified app tool name such as `gmail__GMAIL_FETCH_EMAILS` into its app and action. */
export function parseAppTool(name: string): { app: AppId; action: string } | undefined {
  const sep = name.indexOf("__");
  if (sep <= 0) return undefined;
  const app = name.slice(0, sep);
  const action = name.slice(sep + 2);
  if (!isAppId(app) || !action) return undefined;
  return { app, action };
}

type Rule = [
  match: RegExp,
  past: string,
  present: string,
  ask: string,
  failed: string,
  readOnly: boolean,
];

const APP_RULES: Record<AppId, readonly Rule[]> = {
  gmail: [
    [
      /(^|_)send_draft(_|$)/,
      "Sent an email draft",
      "Sending an email draft",
      "Send an email draft?",
      "Couldn’t send an email draft",
      false,
    ],
    [
      /(^|_)reply(_|$)/,
      "Replied to an email",
      "Replying to an email",
      "Reply to an email?",
      "Couldn’t reply to an email",
      false,
    ],
    [
      /(^|_)forward(_|$)/,
      "Forwarded an email",
      "Forwarding an email",
      "Forward an email?",
      "Couldn’t forward an email",
      false,
    ],
    [
      /(^|_)send(_|$)/,
      "Sent an email",
      "Sending an email",
      "Send an email?",
      "Couldn’t send an email",
      false,
    ],
    [
      /(^|_)(create.*draft|draft.*create|new_draft)(_|$)/,
      "Created an email draft",
      "Creating an email draft",
      "Create an email draft?",
      "Couldn’t create an email draft",
      false,
    ],
    [
      /(^|_)(delete|trash)(_|$)/,
      "Deleted an email",
      "Deleting an email",
      "Delete an email?",
      "Couldn’t delete an email",
      false,
    ],
    [
      /^(list|get|fetch).*label/,
      "Checked Gmail labels",
      "Checking Gmail labels",
      "Check Gmail labels?",
      "Couldn’t check Gmail labels",
      true,
    ],
    [
      /(^|_)(label|modify|archive)(_|$)/,
      "Updated email labels",
      "Updating email labels",
      "Update email labels?",
      "Couldn’t update email labels",
      false,
    ],
    [
      /(^|_)(fetch_message_by|get_message|get_thread|read)(_|$)/,
      "Read an email",
      "Reading an email",
      "Read an email?",
      "Couldn’t read an email",
      true,
    ],
    [
      /(^|_)(fetch_emails|list_messages|list_threads|list_drafts|search|find)(_|$)/,
      "Searched your Gmail",
      "Searching your Gmail",
      "Search your Gmail?",
      "Couldn’t search your Gmail",
      true,
    ],
    [
      /(^|_)(get_profile|get_attachment)(_|$)/,
      "Checked your Gmail",
      "Checking your Gmail",
      "Check your Gmail?",
      "Couldn’t check your Gmail",
      true,
    ],
  ],
  googlecalendar: [
    [
      /(^|_)(create|quick_add|insert)(_|$)/,
      "Created a calendar event",
      "Creating a calendar event",
      "Create a calendar event?",
      "Couldn’t create a calendar event",
      false,
    ],
    [
      /(^|_)(update|patch|move)(_|$)/,
      "Updated a calendar event",
      "Updating a calendar event",
      "Update a calendar event?",
      "Couldn’t update a calendar event",
      false,
    ],
    [
      /(^|_)(delete|remove|cancel)(_|$)/,
      "Deleted a calendar event",
      "Deleting a calendar event",
      "Delete a calendar event?",
      "Couldn’t delete a calendar event",
      false,
    ],
    [
      /(^|_)get_event(_|$)/,
      "Read a calendar event",
      "Reading a calendar event",
      "Read a calendar event?",
      "Couldn’t read a calendar event",
      true,
    ],
    [
      /(^|_)(find|list|events|free|busy|get_calendar)(_|$)/,
      "Checked Google Calendar",
      "Checking Google Calendar",
      "Check Google Calendar?",
      "Couldn’t check Google Calendar",
      true,
    ],
  ],
  slack: [
    [
      /(^|_)schedule.*message/,
      "Scheduled a Slack message",
      "Scheduling a Slack message",
      "Schedule a Slack message?",
      "Couldn’t schedule a Slack message",
      false,
    ],
    [
      /(^|_)(send|sends|post).*message/,
      "Sent a Slack message",
      "Sending a Slack message",
      "Send a Slack message?",
      "Couldn’t send a Slack message",
      false,
    ],
    [
      /(^|_)update.*message/,
      "Updated a Slack message",
      "Updating a Slack message",
      "Update a Slack message?",
      "Couldn’t update a Slack message",
      false,
    ],
    [
      /(^|_)delete.*message/,
      "Deleted a Slack message",
      "Deleting a Slack message",
      "Delete a Slack message?",
      "Couldn’t delete a Slack message",
      false,
    ],
    [
      /(remove|delete).*reaction/,
      "Removed a Slack reaction",
      "Removing a Slack reaction",
      "Remove a Slack reaction?",
      "Couldn’t remove a Slack reaction",
      false,
    ],
    [
      /(^|_)reaction(_|$)/,
      "Added a Slack reaction",
      "Adding a Slack reaction",
      "Add a Slack reaction?",
      "Couldn’t add a Slack reaction",
      false,
    ],
    [
      /(^|_)create_channel(_|$)/,
      "Created a Slack channel",
      "Creating a Slack channel",
      "Create a Slack channel?",
      "Couldn’t create a Slack channel",
      false,
    ],
    [
      /(^|_)invite(_|$)/,
      "Invited someone in Slack",
      "Inviting someone in Slack",
      "Invite someone in Slack?",
      "Couldn’t invite someone in Slack",
      false,
    ],
    [
      /(^|_)search(_|$)/,
      "Searched Slack",
      "Searching Slack",
      "Search Slack?",
      "Couldn’t search Slack",
      true,
    ],
    [
      /(^|_)(history|replies|messages)(_|$)/,
      "Read Slack messages",
      "Reading Slack messages",
      "Read Slack messages?",
      "Couldn’t read Slack messages",
      true,
    ],
    [
      /(^|_)(channel|channels|user|users)(_|$)/,
      "Checked Slack",
      "Checking Slack",
      "Check Slack?",
      "Couldn’t check Slack",
      true,
    ],
  ],
  notion: [
    [
      /(fetch|get|list|read).*comment/,
      "Read Notion comments",
      "Reading Notion comments",
      "Read Notion comments?",
      "Couldn’t read Notion comments",
      true,
    ],
    [
      /(^|_)comment(_|$)/,
      "Commented in Notion",
      "Commenting in Notion",
      "Comment in Notion?",
      "Couldn’t comment in Notion",
      false,
    ],
    [
      /(^|_)(insert_row|create_row)(_|$)/,
      "Added a row in Notion",
      "Adding a row in Notion",
      "Add a row in Notion?",
      "Couldn’t add a row in Notion",
      false,
    ],
    [
      /(^|_)create(_|$)/,
      "Created a Notion page",
      "Creating a Notion page",
      "Create a Notion page?",
      "Couldn’t create a Notion page",
      false,
    ],
    [
      /(^|_)(update|append|add_page_content|add_content)(_|$)/,
      "Updated a Notion page",
      "Updating a Notion page",
      "Update a Notion page?",
      "Couldn’t update a Notion page",
      false,
    ],
    [
      /(^|_)(archive|delete|remove)(_|$)/,
      "Archived a Notion page",
      "Archiving a Notion page",
      "Archive a Notion page?",
      "Couldn’t archive a Notion page",
      false,
    ],
    [
      /(^|_)(search|query)(_|$)/,
      "Searched Notion",
      "Searching Notion",
      "Search Notion?",
      "Couldn’t search Notion",
      true,
    ],
    [
      /(^|_)(fetch|get|read|list)(_|$)/,
      "Read a Notion page",
      "Reading a Notion page",
      "Read a Notion page?",
      "Couldn’t read a Notion page",
      true,
    ],
  ],
  linear: [
    [
      /(list|get|fetch|read).*comment/,
      "Read Linear comments",
      "Reading Linear comments",
      "Read Linear comments?",
      "Couldn’t read Linear comments",
      true,
    ],
    [
      /(^|_)comment(_|$)/,
      "Commented in Linear",
      "Commenting in Linear",
      "Comment in Linear?",
      "Couldn’t comment in Linear",
      false,
    ],
    [
      /(^|_)create.*issue/,
      "Created an issue in Linear",
      "Creating an issue in Linear",
      "Create an issue in Linear?",
      "Couldn’t create an issue in Linear",
      false,
    ],
    [
      /(^|_)update.*issue/,
      "Updated an issue in Linear",
      "Updating an issue in Linear",
      "Update an issue in Linear?",
      "Couldn’t update an issue in Linear",
      false,
    ],
    [
      /(^|_)(delete|archive|remove).*issue/,
      "Deleted an issue in Linear",
      "Deleting an issue in Linear",
      "Delete an issue in Linear?",
      "Couldn’t delete an issue in Linear",
      false,
    ],
    [
      /(^|_)(list|search|find|get_all).*issue/,
      "Searched Linear issues",
      "Searching Linear issues",
      "Search Linear issues?",
      "Couldn’t search Linear issues",
      true,
    ],
    [
      /(^|_)(get|fetch|read).*issue/,
      "Read a Linear issue",
      "Reading a Linear issue",
      "Read a Linear issue?",
      "Couldn’t read a Linear issue",
      true,
    ],
    [
      /(^|_)create(_|$)/,
      "Created an item in Linear",
      "Creating an item in Linear",
      "Create an item in Linear?",
      "Couldn’t create an item in Linear",
      false,
    ],
    [
      /(^|_)(update|edit)(_|$)/,
      "Updated Linear",
      "Updating Linear",
      "Update Linear?",
      "Couldn’t update Linear",
      false,
    ],
    [
      /(^|_)(delete|archive|remove)(_|$)/,
      "Deleted an item in Linear",
      "Deleting an item in Linear",
      "Delete an item in Linear?",
      "Couldn’t delete an item in Linear",
      false,
    ],
    [
      /(^|_)(list|get|fetch|search|find)(_|$)/,
      "Checked Linear",
      "Checking Linear",
      "Check Linear?",
      "Couldn’t check Linear",
      true,
    ],
  ],
};

const FALLBACK_VERBS: Record<
  string,
  readonly [past: string, present: string, base: string, readOnly: boolean]
> = {
  create: ["Created", "Creating", "create", false],
  add: ["Added", "Adding", "add", false],
  insert: ["Added", "Adding", "add", false],
  update: ["Updated", "Updating", "update", false],
  edit: ["Updated", "Updating", "update", false],
  modify: ["Updated", "Updating", "update", false],
  patch: ["Updated", "Updating", "update", false],
  set: ["Updated", "Updating", "set", false],
  delete: ["Deleted", "Deleting", "delete", false],
  remove: ["Removed", "Removing", "remove", false],
  archive: ["Archived", "Archiving", "archive", false],
  trash: ["Deleted", "Deleting", "delete", false],
  send: ["Sent", "Sending", "send", false],
  post: ["Posted", "Posting", "post", false],
  search: ["Searched", "Searching", "search", true],
  find: ["Searched", "Searching", "search", true],
  query: ["Searched", "Searching", "search", true],
  get: ["Checked", "Checking", "check", true],
  fetch: ["Checked", "Checking", "check", true],
  list: ["Checked", "Checking", "check", true],
  read: ["Read", "Reading", "read", true],
};

/** Plain-English wording and icon for a qualified app tool call, never exposing raw tool ids. */
export function describeAppTool(name: string): AppToolInfo | undefined {
  const parsed = parseAppTool(name);
  if (!parsed) return undefined;
  const { app, action } = parsed;
  const icon = appIcon(app);
  const slug = action.replace(APP_PREFIX[app], "").toLowerCase();
  for (const [match, past, present, ask, failed, readOnly] of APP_RULES[app]) {
    if (match.test(slug)) return { app, icon, past, present, ask, failed, readOnly };
  }
  const tokens = slug
    .split(/[^a-z0-9]+/i)
    .filter((token) => token && token !== app && token !== "googlecalendar");
  const title = appName(app);
  if (!tokens.length) {
    return {
      app,
      icon,
      past: `Used ${title}`,
      present: `Using ${title}`,
      ask: `Use ${title}?`,
      failed: `Couldn’t use ${title}`,
      readOnly: false,
    };
  }
  const [first, ...rest] = tokens;
  const verb = Object.hasOwn(FALLBACK_VERBS, first) ? FALLBACK_VERBS[first] : undefined;
  const tail = rest.join(" ");
  if (verb) {
    const [past, present, base, readOnly] = verb;
    const what = tail ? `${tail} in ${title}` : title;
    return {
      app,
      icon,
      past: `${past} ${what}`,
      present: `${present} ${what}`,
      ask: `${upper(base)} ${what}?`,
      failed: `Couldn’t ${base} ${what}`,
      readOnly,
    };
  }
  const phrase = `${tokens.join(" ")} in ${title}`;
  return {
    app,
    icon,
    past: `Used ${title}`,
    present: `Using ${title}`,
    ask: `${upper(phrase)}?`,
    failed: `Couldn’t ${phrase}`,
    readOnly: false,
  };
}

/**
 * What a yes to a tool does, in one word: the verb that its question begins with. The others keep "Yes"
 * and "No": a yes to `browser_act` or `computer` covers more than the step it shows, and
 * `morning_brief` both sets and stops.
 */
const ACTS: Record<string, string> = {
  bash: "Run",
  browser_open: "Open",
  change_profile: "Change",
  gmail__GMAIL_CREATE_EMAIL_DRAFT: "Create",
  gmail__GMAIL_UPDATE_DRAFT: "Change",
  gmail__GMAIL_ADD_LABEL_TO_EMAIL: "Change",
  gmail__GMAIL_SEND_EMAIL: "Send",
  gmail__GMAIL_REPLY_TO_THREAD: "Reply",
  gmail__GMAIL_FORWARD_MESSAGE: "Forward",
  googlecalendar__GOOGLECALENDAR_CREATE_EVENT: "Create",
  googlecalendar__GOOGLECALENDAR_PATCH_EVENT: "Change",
  googlecalendar__GOOGLECALENDAR_DELETE_EVENT: "Delete",
  slack__SLACK_CREATE_A_REMINDER: "Create",
  slack__SLACK_SEND_MESSAGE: "Send",
  slack__SLACK_SCHEDULE_MESSAGE: "Schedule",
  notion__NOTION_CREATE_NOTION_PAGE: "Create",
  notion__NOTION_ADD_PAGE_CONTENT: "Add",
  notion__NOTION_UPDATE_PAGE: "Change",
  notion__NOTION_INSERT_ROW_DATABASE: "Add",
  notion__NOTION_UPDATE_ROW_DATABASE: "Change",
  notion__NOTION_CREATE_COMMENT: "Post",
  linear__LINEAR_CREATE_LINEAR_ISSUE: "Create",
  linear__LINEAR_UPDATE_ISSUE: "Change",
  linear__LINEAR_CREATE_LINEAR_COMMENT: "Post",
};

/** An approval's choice as its button says it: "Send" and "Don’t send", or "Yes" and "No", for eve's own. */
export function actLabel({ id, label }: Option, tool?: string | null): string {
  const act = tool && Object.hasOwn(ACTS, tool) ? ACTS[tool] : undefined;
  if (id === "approve") return act ?? "Yes";
  if (id === "deny") return act ? `Don’t ${lower(act)}` : "No";
  return label;
}

const isLook = (name: string) => LOOKS.has(name) || (describeAppTool(name)?.readOnly ?? false);

const connectTarget = (call: EveToolPart): { app?: AppId; name?: string } => {
  const rawApp = field(call.output, "app") ?? field(call.input, "app");
  const app = isAppId(rawApp) ? rawApp : undefined;
  const outName = words(call.output, "name");
  return { app, name: outName || (app ? appName(app) : undefined) };
};

const labelOf = (call: EveToolPart): string => {
  if (call.name === MAC_PROMPT_TOOL) return macPromptSummary(call).says;
  const appTool = describeAppTool(call.name);
  if (appTool) return appTool.past;
  if (call.name === "connect_app") {
    const { name } = connectTarget(call);
    return name ? `Checked ${name}` : "Checked your apps";
  }
  const saved = savedMemory(call);
  if (saved) return `Saved to memory: “${saved}”`;
  const says = ownWords(call);
  if (SAID.has(call.name) || call.state !== "completed") return says || call.label;
  // Codex says a renamed file as "Edit a, and move it to b".
  const base = says || (onCloud(call.name) ? call.label : "");
  if (!base) return call.label;
  const past = base.replace(", and move it to ", ", and moved it to ");
  return past.replace(/^\w+/, (verb) => PAST[verb] ?? verb) || call.label;
};
/** A command's first line, marked when there is more of it. */
function firstLine(command: string): string {
  const all = command.trim();
  const line = (all.split("\n", 1)[0] ?? "").trimEnd().slice(0, 300);
  return line === all ? line : `${line} …`;
}
/** What a step on the Mac or a command in the cloud says it is, or nothing for any other call. */
const ownWords = (call: EveToolPart) =>
  onMac(call.name)
    ? words(call.input, "text")
    : call.name === "bash"
      ? firstLine(words(call.input, "command"))
      : "";
const CUT = "stopped after 2 minutes";
/** A cloud command that ran and did not end well (agent/tools/bash.ts), and how it ended. */
function endedBadly({ name, state, output }: EveToolPart): string | undefined {
  if (name !== "bash" || state !== "completed") return undefined;
  if (field(output, "timedOut") === true) return CUT;
  const code = field(output, "exitCode");
  return typeof code === "number" && code !== 0 ? `ended with error ${code}` : undefined;
}
/** The words that a call saved to the person's memory, so that they see what was saved. */
const savedMemory = (call: EveToolPart) =>
  call.name === "person__remember" && call.state === "completed" ? words(call.input, "text") : "";

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/**
 * Composio can answer a refused app call as a completed MCP call with `{ successful: false }`,
 * either as a plain object, a JSON string, or inside an MCP content array.
 */
function hasUnsuccessfulFlag(value: unknown, depth = 0): boolean {
  if (depth > 5 || value === null || value === undefined) return false;
  if (typeof value === "string") {
    const parsed = parseJson(value);
    return parsed !== undefined && hasUnsuccessfulFlag(parsed, depth + 1);
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsuccessfulFlag(item, depth + 1));
  }
  if (typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.successful === false) return true;
  if (record.successful === true) return false;
  if (record.type === "text" && typeof record.text === "string") {
    return hasUnsuccessfulFlag(record.text, depth + 1);
  }
  if (Array.isArray(record.content)) {
    return hasUnsuccessfulFlag(record.content, depth + 1);
  }
  if (record.structuredContent !== undefined) {
    return hasUnsuccessfulFlag(record.structuredContent, depth + 1);
  }
  return false;
}

const UNFINISHED = new Set(["streaming", "requested", "running", "blocked"]);
export const unfinished = (call: EveToolPart) => UNFINISHED.has(call.state);
/** A step in the browser, or with the mouse and the keys of the computer round it (agent/tools/). */
export const isOnScreen = (part: Part): part is EveToolPart =>
  part.type === "tool" && (part.name === "computer" || part.name.startsWith("browser_"));
/** One refused because the person had the page (agent/lib/browser.ts). */
export const isPageHeld = (part: Part): part is EveToolPart =>
  isOnScreen(part) && part.error?.name === "PageHeld";
/** The ones that change something, and so ask once for each site. */
export const isActing = (name?: string) => name === "browser_act" || name === "computer";
const held = (call: EveToolPart) => call.error?.name === "PageHeld";
const appCallFailed = (call: EveToolPart) =>
  call.state === "completed" &&
  parseAppTool(call.name) !== undefined &&
  hasUnsuccessfulFlag(call.output);
const broke = (call: EveToolPart) =>
  (call.state === "failed" && !held(call)) || appCallFailed(call);
/** Still running on the Mac as its reply ended (agent/lib/mac-model.ts): neither done nor failed. */
const isLeft = (call: EveToolPart) =>
  call.state === "completed" && !!onMac(call.name) && call.output === "unfinished";
const LEFT = "left running";
const declined = (call: EveToolPart) => call.interaction?.outcome === "declined";
/** It waits for the person: its card says what for, so the row does not say it again. */
const waits = (call: EveToolPart) =>
  call.state === "approval" ||
  call.name === "mac_ask" ||
  ((call.name === "ask_question" || call.name === MAC_PROMPT_TOOL) && unfinished(call));

/** Human-readable summary for a completed `mac_prompt` call (never raw JSON). */
function macPromptSummary(call: EveToolPart): { says: string; stepText: string; meta?: string } {
  const prompt = macPromptIn(call.input);
  const out = call.output;
  const kind = words(out, "kind");
  if (kind === "question") {
    const first = prompt?.kind === "question" ? prompt.questions[0]?.question : undefined;
    const status = words(out, "status");
    if (status === "skipped") {
      return {
        says: "You left it to your agent",
        stepText: first || "Answered your agent’s prompt",
        meta: YOU_DECIDE,
      };
    }
    if (status === "cancelled") {
      return {
        says: "Prompt closed",
        stepText: first || "Prompt closed",
        meta: "cancelled",
      };
    }
    const hasSecret =
      prompt?.kind === "question" && prompt.questions.some((q) => q.secret === true);
    const answersObj = field(out, "answers");
    const values =
      !hasSecret && typeof answersObj === "object" && answersObj !== null
        ? Object.values(answersObj as Record<string, unknown>).filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
        : [];
    const meta = hasSecret ? "Answered" : values.join(", ") || words(out, "text") || "Answered";
    return {
      says: "Answered your agent’s prompt",
      stepText: first || "Answered your agent’s prompt",
      meta: meta.slice(0, 200),
    };
  }
  if (kind === "plan") {
    const status = words(out, "status");
    if (status === "approved") {
      const mode = words(out, "mode");
      return {
        says: mode === "default" ? "Approved the plan (ask before edits)" : "Approved the plan",
        stepText: "Approve this plan?",
        meta: mode === "default" ? "Approved (ask before edits)" : "Approved",
      };
    }
    if (status === "rejected") {
      const feedback = words(out, "feedback");
      return {
        says: "Requested changes to the plan",
        stepText: "Approve this plan?",
        meta: feedback ? feedback.slice(0, 200) : "Requested changes",
      };
    }
    return { says: "Closed plan prompt", stepText: "Approve this plan?", meta: "cancelled" };
  }
  if (kind === "elicitation") {
    const title =
      prompt?.kind === "elicitation"
        ? prompt.title || prompt.displayName || prompt.serverName
        : "Form";
    const action = words(out, "action");
    if (action === "accept") {
      const isUrl = prompt?.kind === "elicitation" && prompt.mode === "url";
      return {
        says: isUrl ? "Completed link request" : "Submitted form",
        stepText: title,
        meta: isUrl ? "Done" : "Submitted",
      };
    }
    if (action === "decline") {
      return { says: "Declined request", stepText: title, meta: "Declined" };
    }
    return { says: "Cancelled request", stepText: title, meta: "Cancelled" };
  }
  if (kind === "dialog") {
    const title = prompt?.kind === "dialog" ? prompt.title : "Prompt";
    if (words(out, "behavior") === "completed") {
      const actionId = words(field(out, "result"), "action");
      const matched =
        prompt?.kind === "dialog" ? prompt.options.find((opt) => opt.id === actionId)?.label : "";
      return {
        says: "Answered your agent’s prompt",
        stepText: title,
        meta: matched || actionId || "Completed",
      };
    }
    return { says: "Cancelled prompt", stepText: title, meta: "Cancelled" };
  }
  return {
    says: "Answered your agent’s prompt",
    stepText: "Answered your agent’s prompt",
    meta: "Answered",
  };
}

const siteOf = ({ input, output }: EveToolPart) =>
  site(field(output, "url")) ||
  site(field(input, "url")) ||
  site(`https://${words(input, "site")}`);

const LABELS = { name: "Name", timeZone: "Time zone", workStart: "", workEnd: "" };

/**
 * What a change_profile call changes, one line each, or nothing when it holds something this does
 * not know: then the agent's own words are shown, so nobody approves what they cannot see.
 */
export function profileChanges(
  input: unknown,
  was?: Partial<Record<keyof typeof LABELS, string>>,
): Change[] | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const given = Object.entries(input).filter(([, value]) => value !== undefined);
  if (
    !given.length ||
    given.some(([key, value]) => !Object.hasOwn(LABELS, key) || typeof value !== "string")
  )
    return undefined;
  const next: typeof was = Object.fromEntries(given.map(([key, value]) => [key, value.trim()]));
  const hours = (of: typeof was) =>
    of?.workStart && of.workEnd
      ? `${of.workStart} to ${of.workEnd}`
      : of?.workStart || of?.workEnd
        ? undefined
        : "Not set";
  const one = (label: string, key: keyof typeof LABELS): Change[] =>
    next[key] === undefined
      ? []
      : [{ label, was: was && (was[key] || "Not set"), now: next[key] || "Not set" }];
  const both = next.workStart !== undefined && next.workEnd !== undefined && hours(next);
  // Hours half set on either side are said one by one.
  const together = both && (!was || hours(was));
  return [
    ...one("Name", "name"),
    ...one("Time zone", "timeZone"),
    ...(together
      ? [{ label: "Work", was: was && hours(was), now: both }]
      : [...one("Work starts", "workStart"), ...one("Work ends", "workEnd")]),
  ];
}

/** What a call says while it runs. */
const doing = (call: EveToolPart) => {
  const query = call.name === "web_search" && words(call.input, "query");
  if (query) return `Searching for “${query}”`;
  const appTool = describeAppTool(call.name);
  if (appTool) return appTool.present;
  if (call.name === "connect_app") {
    const { name } = connectTarget(call);
    return name ? `Checking ${name}` : "Checking your apps";
  }
  return ownWords(call) || call.label;
};
/** The same inside a sentence: a command keeps its own capitals. */
const saidMidway = (call: EveToolPart) =>
  SAID.has(call.name) && ownWords(call) ? doing(call) : lower(doing(call));

function why({ name, error }: EveToolPart): string {
  if (/longer than|too long/.test(error?.message ?? "")) return "It took too long to answer";
  if (name === "web_search") return "No answer from the search service";
  if (onMac(name) && error?.message === "refused") return "It wasn’t allowed";
  return PAGES.has(name) ? "It didn’t load" : "It didn’t work";
}

/** One thing it did on a page or on the screen. */
function didOn(one: unknown): string {
  const [action, typed] = [words(one, "action"), words(one, "text")];
  const where = words(one, "name") || words(one, "what");
  if (action === "click") return `Clicked “${where}”`;
  const did = action === "type" ? "Typed" : "Chose";
  return [did, typed && `“${typed}”`, where && `in “${where}”`].filter(Boolean).join(" ");
}

function step(call: EveToolPart, live: boolean): Step {
  const { callId: id, input, output } = call;
  const action = words(input, "action");
  const icon =
    isActing(call.name) && action !== "look"
      ? action === "type" || action === "press"
        ? "keys"
        : "tap"
      : iconOf(call);
  const plain = { id, icon, text: labelOf(call) } as const;
  if (unfinished(call) || call.state === "cancelled")
    return live && call.state !== "cancelled"
      ? { ...plain, text: doing(call), tone: "live" }
      : {
          id,
          icon: "stop",
          text: `Stopped ${ownWords(call) ? "at" : "while"} ${saidMidway(call)}`,
          tone: "bad",
        };
  if (isLeft(call)) return { ...plain, text: doing(call), meta: LEFT };
  if (held(call)) return { ...plain, meta: "waited for you" };
  if (call.state === "rejected")
    return {
      ...plain,
      icon: "cross",
      text: describeAppTool(call.name)?.present ?? (ownWords(call) || call.label),
      meta: declined(call) ? "you said no" : "refused",
      tone: "bad",
    };
  if (broke(call)) {
    const appTool = describeAppTool(call.name);
    if (appTool) return { id, icon: "cross", text: appTool.failed, meta: why(call), tone: "bad" };
    const verb = { web_search: "search", read_page: "read", browser_open: "open" }[call.name];
    const what = call.name === "web_search" ? "the web" : siteOf(call) || "a page";
    const text = verb ? `Couldn’t ${verb} ${what}` : labelOf(call);
    return { id, icon: "cross", text, meta: why(call), tone: "bad" };
  }
  if (call.name === "bash") {
    const ended = endedBadly(call);
    const meta = [field(input, "network") === true && "online", ended].filter(Boolean).join(", ");
    const bad = ended && ({ icon: ended === CUT ? "stop" : "cross", tone: "bad" } as const);
    return { ...plain, meta: meta || undefined, ...bad };
  }
  const found = field(output, "results");
  if (call.name === "web_search" && Array.isArray(found)) {
    const results = found.map((result) => {
      const url = String(field(result, "url") ?? "");
      return { title: String(field(result, "title") ?? ""), site: site(url), href: safeUrl(url) };
    });
    const query = words(input, "query");
    const text = query ? `“${query}”` : call.label;
    return { ...plain, text, meta: plural(results.length, "result"), results };
  }
  const url = field(output, "url");
  if (call.name === "browser_open" && typeof url === "string")
    return { ...plain, href: safeUrl(url) };
  if (call.name === "read_page" && typeof url === "string") {
    const title = words(output, "title");
    const text = title || site(url) || call.label;
    return { ...plain, text, meta: (title && site(url)) || undefined, href: safeUrl(url) };
  }
  // Every word it typed on a site, not only where, in each of the steps it did at once.
  const more = field(input, "more");
  if (isActing(call.name) && (words(input, "text") || Array.isArray(more))) {
    const steps = [input, ...(Array.isArray(more) ? more : [])];
    const did = steps.slice(0, steps.length - Number(field(output, "undone") ?? 0)).map(didOn);
    return { ...plain, text: upper(did.map(lower).join(", ")) };
  }
  if (call.name === "ask_question")
    return {
      ...plain,
      text: words(input, "question") || call.label,
      meta: words(output, "answer") || "not answered",
    };
  if (call.name === MAC_PROMPT_TOOL) {
    const summary = macPromptSummary(call);
    return { ...plain, text: summary.stepText, meta: summary.meta };
  }
  return plain;
}

const iconOf = (call: EveToolPart): IconName => {
  const appTool = describeAppTool(call.name);
  if (appTool) return appTool.icon;
  if (call.name === "connect_app") {
    const { app } = connectTarget(call);
    return app ? appIcon(app) : "apps";
  }
  return (
    onMac(call.name)?.icon ??
    onCloud(call.name)?.icon ??
    (Object.hasOwn(ICONS, call.name) ? ICONS[call.name] : "terminal")
  );
};

/** What finished, as one sentence: counts for what repeats, its own words for the rest. */
function sentence(calls: readonly EveToolPart[]): string {
  const done = calls.filter((c) => c.state === "completed" && !broke(c) && !isLeft(c));
  const named = (name: string) => done.filter((c) => c.name === name);
  const out: string[] = [];
  const searches = named("web_search").length;
  if (searches) out.push(`searched ${times(searches)}`);
  const pages = named("read_page").length;
  if (pages) out.push(`read ${plural(pages, "page")}`);
  const steps = done.filter(isOnScreen);
  const sites = [...new Set(steps.map(siteOf).filter(Boolean))].join(" and ");
  if (steps.length > 1) {
    const all = steps.every((c) => c.name === "computer") ? "the computer" : "the browser";
    out.push(`used ${sites || all}`, `${steps.length} steps`);
  } else for (const { label } of steps) out.push(lower(label));
  const answers = named("ask_question").map((c) => words(c.output, "answer"));
  const answered = answers.filter((answer) => answer && answer !== YOU_DECIDE).length;
  if (answered) out.push(`you answered ${plural(answered, "question")}`);
  if (answers.includes(YOU_DECIDE)) out.push("you left it to your agent");
  if (answers.includes("")) out.push("asked you a question");
  for (const promptCall of named(MAC_PROMPT_TOOL)) {
    out.push(lower(macPromptSummary(promptCall).says));
  }
  for (const [name, { many }] of Object.entries(ON_MAC)) {
    const [one, ...more] = new Set(named(name).map(labelOf));
    if (more.length) out.push(many(1 + more.length));
    else if (one) out.push(SAID.has(name) ? `${SAID.get(name)} ${one}` : lower(one));
  }
  for (const [name, { many }] of Object.entries(ON_CLOUD)) {
    const hits = named(name);
    if (!hits.length) continue;
    if (name === "bash") {
      const [one] = hits;
      const line = one && ownWords(one);
      if (hits.length > 1) out.push(many(hits.length));
      else if (one) out.push(line ? `ran ${line}` : lower(one.label));
      continue;
    }
    const [one, ...more] = new Set(hits.map(labelOf));
    if (more.length) out.push(many(1 + more.length));
    else if (one) out.push(lower(one));
  }
  const others = done.filter(
    (c) =>
      !onMac(c.name) &&
      !onCloud(c.name) &&
      (!Object.hasOwn(ICONS, c.name) || c.name === "change_profile"),
  );
  out.push(...new Set(others.map((c) => lower(labelOf(c)))));
  if (
    done.some(
      (c) =>
        c.name !== "ask_question" &&
        c.name !== MAC_PROMPT_TOOL &&
        c.interaction?.outcome === "accepted",
    )
  )
    out.push("with your yes");
  const left = calls.filter(isLeft);
  if (left.length) {
    const what = left.every((c) => c.name === "mac_command") ? "command" : "step";
    out.push(`left ${plural(left.length, what)} running`);
  }
  const failed = calls.filter(broke);
  if (failed.length)
    out.push(
      `${failed.length} ${failed.every((c) => PAGES.has(c.name)) ? "didn’t load" : "failed"}`,
    );
  const cut = calls.filter((c) => endedBadly(c) === CUT).length;
  const wrong = calls.filter(endedBadly).length - cut;
  // One command alone says it at the row's end.
  if (wrong && calls.length > 1) out.push(`${wrong} ended with an error`);
  if (cut && calls.length > 1) out.push(`${cut} ${CUT}`);
  if (calls.some(held)) out.push("waited for you");
  return upper(out.join(", "));
}

/** Whether one step, opened, says more than its row: the page it read, the person's answer, or what still ran. */
const saysMore = (step: Step, row: string) =>
  step.text !== row &&
  (step.href !== undefined ||
    step.meta === LEFT ||
    (step.icon === "chat" && step.meta !== YOU_DECIDE));

const clock = (at: string) =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * The row for one message's parts, or none when it made no call worth showing. `live` is whether
 * its turn is still streaming: a call left unfinished after that was stopped, by the person when
 * `byYou`, who may have picked another to answer: `switchedTo`. `endedAt` is when a call finished, by
 * its id.
 */
export function toolRow(
  parts: readonly Part[],
  live: boolean,
  more: {
    byYou?: boolean;
    switchedTo?: string;
    endedAt?: (callId: string) => string | undefined;
  } = {},
): Row | undefined {
  const calls = parts.filter(shown).filter((call) => !waits(call));
  const [only] = calls;
  if (!only) return undefined;
  const steps = calls.map((call) => step(call, live));
  const now = calls.findLast(unfinished);
  // By last use, so the ring of what runs now is on the last one.
  const stack = [...new Set([...calls, ...(now ? [now] : [])].map(iconOf).toReversed())].reverse();
  const row = (says: string, rest: Partial<Row> = {}): Row => ({
    says,
    live: false,
    stack,
    steps,
    openable: steps.length > 1 || steps.some((s) => s.results?.length || saysMore(s, says)),
    ...rest,
  });
  if (now && live) {
    const on = isActing(now.name) && siteOf(now);
    const tail = on ? `on ${on}` : steps[1] && `Step ${steps.length}`;
    return row(doing(now), { live: true, tail });
  }
  const did = sentence(calls);
  const [first] = steps;
  const stopped = now || calls.some((c) => c.state === "cancelled");
  if (stopped && more.switchedTo) return row(`Stopped. You switched to ${more.switchedTo}`);
  if (stopped)
    return row(more.byYou ? "You stopped it" : "Stopped", {
      tail: did || first?.text.replace("Stopped ", ""),
    });
  const no = calls.find((c) => c.state === "rejected");
  if (no) {
    const onlyLooked = calls.every((c) => c.state !== "completed" || broke(c) || isLook(c.name));
    if (!declined(no))
      return row(did ? `${did}, ${saidMidway(no)}, refused` : `${doing(no)}, refused`);
    if (!onlyLooked) return row(`${did}, then you said no`);
    const so = isActing(no.name) ? "it only looked" : "nothing changed";
    return row(`You said no, so ${so}`);
  }
  // Nothing worked: it names what failed.
  if (first && calls.every(broke) && steps.every((s) => s.text === first.text))
    return row(first.text, { tail: first.meta, stack: ["cross"], openable: false });
  if (calls.length === 1 && only.name === "bash")
    return row(did, { tail: first?.meta, stack: first?.tone === "bad" ? [first.icon] : stack });
  const saved = calls.length === 1 && savedMemory(only);
  // The row is cut to one line, and this opens to all of it.
  if (saved) return row(did, { changes: [{ label: "Saved", now: saved }], openable: true });
  if (calls.length > 1 || only.name !== "change_profile") return row(did);
  const changes = profileChanges(only.input);
  const at = only.interaction?.outcome === "accepted" && more.endedAt?.(only.callId);
  return row(did, { changes, openable: !!changes, tail: at ? clock(at) : undefined });
}

/** The turning ring around what runs now. */
const Ring = ({ size, of, d }: { size: number; of: number; d: string }) => (
  <svg
    className="tool-ring spin"
    width={size}
    height={size}
    viewBox={`0 0 ${of} ${of}`}
    aria-hidden
  >
    <path d={d} />
  </svg>
);

export function ToolRow(props: {
  row: Row;
  onWatch?: () => void;
  /** Last on the line, so that nothing moves as it grows. */
  time?: ReactNode;
}) {
  const { row, onWatch } = props;
  const inner = (
    <>
      <span className="tool-stack" aria-hidden="true">
        {row.stack.map((icon, index) => (
          <span key={icon}>
            <Icon name={icon} size={11} />
            {row.live && index === row.stack.length - 1 && (
              <Ring size={20} of={24} d="M12 1a11 11 0 0 1 11 11" />
            )}
          </span>
        ))}
      </span>
      <span className={row.live ? "trunc shimmer" : "trunc"}>{row.says}</span>
      {row.tail && <span className="tool-tail">{row.tail}</span>}
    </>
  );
  return (
    <Collapsible.Root className="tools">
      <div className="tool-line">
        {row.openable ? (
          <Collapsible.Trigger className="tool-row">
            {inner}
            <Icon name="chevron" size={12} />
          </Collapsible.Trigger>
        ) : (
          <p className="tool-row">{inner}</p>
        )}
        {onWatch && (
          <Button className="tool-watch" onClick={onWatch}>
            Watch
          </Button>
        )}
        {props.time}
      </div>
      {row.openable && (
        <Collapsible.Panel>
          {row.changes ? <Changes changes={row.changes} /> : <ToolSteps steps={row.steps} />}
        </Collapsible.Panel>
      )}
    </Collapsible.Root>
  );
}

/** What was, struck through, and what it is now. */
export const ChangeWords = ({ was, now }: Change) => (
  <>
    {was && (
      <>
        <del>{was}</del>
        <Icon name="arrow" size={11} />
        <span className="sr-only"> is now </span>
      </>
    )}
    <span>{now}</span>
  </>
);

const Changes = ({ changes }: { changes: readonly Change[] }) => (
  <dl className="tool-changes">
    {changes.map((change) => (
      <div key={change.label}>
        <dt>{change.label}</dt>
        <dd>
          <ChangeWords {...change} />
        </dd>
      </div>
    ))}
  </dl>
);

/** One line per step. A search opens to its results; a page opens in the person's own browser. */
export function ToolSteps({ steps }: { steps: readonly Step[] }) {
  return (
    <ol className="tool-steps" aria-label="What it did">
      {steps.map((step) => (
        <li key={step.id} data-tone={step.tone}>
          <span className="tool-rail" aria-hidden="true">
            <span className="tool-mark">
              <Icon name={step.icon} size={12} />
              {step.tone === "live" && <Ring size={24} of={28} d="M14 1a13 13 0 0 1 13 13" />}
            </span>
          </span>
          <div className="tool-step">
            <StepLine step={step} />
          </div>
        </li>
      ))}
    </ol>
  );
}

function StepLine({ step }: { step: Step }) {
  const inner = (
    <>
      <span className={step.tone === "live" ? "trunc shimmer" : "trunc"}>{step.text}</span>
      {step.meta && <span className="tool-tail">{step.meta}</span>}
    </>
  );
  if (step.results?.length)
    return (
      <Collapsible.Root>
        <Collapsible.Trigger className="tool-call">
          {inner}
          <Icon name="chevron" size={12} />
        </Collapsible.Trigger>
        <Collapsible.Panel render={<ul className="tool-results" aria-label="Results" />}>
          {step.results.map((result) => {
            const both = (
              <>
                <span className="trunc">{result.title}</span>
                <span className="tool-site">{result.site}</span>
              </>
            );
            return (
              <li key={`${result.href ?? ""} ${result.title}`}>
                {result.href ? (
                  <a className="tool-result" href={result.href} target="_blank" rel="noreferrer">
                    {both}
                  </a>
                ) : (
                  <span className="tool-result">{both}</span>
                )}
              </li>
            );
          })}
        </Collapsible.Panel>
      </Collapsible.Root>
    );
  if (step.href)
    return (
      <a className="tool-call" href={step.href} target="_blank" rel="noreferrer">
        {inner}
        <Icon name="open" size={11} />
        <span className="sr-only">
          {window.thisMac?.browser ? ", opens in the Browser" : ", opens in your browser"}
        </span>
      </a>
    );
  return <p className="tool-call">{inner}</p>;
}
