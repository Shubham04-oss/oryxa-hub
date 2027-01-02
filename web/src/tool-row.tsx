// What a reply did, as a row of round marks, one for each step, and a sentence that opens to the steps.
import { Collapsible } from "@base-ui/react/collapsible";
import type { EveMessage, EveToolPart } from "eve/react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { type AppId, appName, isAppId } from "./data/connections.ts";
import { timeZoneNow } from "./data/frame.ts";
import { MAC_PROMPT_TOOL, macPromptIn } from "./data/mac-prompt.ts";
import { timeIn } from "./data/settings.ts";
import { safeUrl } from "./markdown.tsx";
import { appIcon } from "./pages/apps.tsx";
import { AppMark } from "./parts/app-mark.tsx";
import { Face } from "./parts/people.tsx";
import { Sign } from "./parts/sign.tsx";
import { Tip } from "./parts/tip.tsx";
import { plainly } from "./results/args.ts";
import { useShared } from "./shared.tsx";
import { Button, Icon, type IconName, type Option } from "./ui.tsx";
import { inWords, upper } from "./words.ts";

type Part = EveMessage["parts"][number];
export type Result = { title: string; site: string; href?: string };
export type Step = {
  id: string;
  icon: IconName;
  /** Its own logo is in place of the icon, unless it did not work. */
  app?: AppId;
  /** In place of the icon: the first letter of the site it was on. */
  letter?: string;
  /** The person's own part in it, a yes or an answer: their face, in place of the icon. */
  you?: true;
  text: string;
  meta?: string;
  /** "Web search", "Google Calendar". */
  where?: string;
  /** When it was over: "09:12". */
  at?: string;
  href?: string;
  results?: Result[];
  /** `wants`: it waits for the person's yes. */
  tone?: "live" | "bad" | "wants";
};
/** One thing about the person that a yes changes; `was` only when it is known. */
export type Change = { label: string; was?: string; now: string };
export type Row = {
  /** What it did, or is doing, in one sentence. */
  says: string;
  live: boolean;
  /** Said quietly after it. */
  tail?: string;
  steps: Step[];
  changes?: Change[];
  openable: boolean;
};

const shown = (part: Part): part is EveToolPart =>
  part.type === "tool" && !part.hidden && part.kind !== "control";

// A tool's output is the web's, so every field is read as maybe missing.
export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

export const words = (value: unknown, key: string) => {
  const found = field(value, key);
  return typeof found === "string" ? found : "";
};

/** What an app answered: Composio wraps it in words, in a list, or in `data`. */
export function answerOf(output: unknown, depth = 0): unknown {
  if (depth > 6) return undefined;
  if (typeof output === "string") {
    const parsed = parseJson(output);
    return parsed === undefined ? undefined : answerOf(parsed, depth + 1);
  }
  if (Array.isArray(output)) {
    const said = output.map((one) => (field(one, "type") === "text" ? field(one, "text") : one));
    return said.length === 1 ? answerOf(said[0], depth + 1) : said;
  }
  for (const key of ["structuredContent", "content", "data", "response_data"]) {
    const inner = field(output, key);
    if (inner !== undefined && inner !== null) return answerOf(inner, depth + 1);
  }
  return output;
}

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
/** Mid-sentence, but not for a name in capitals. */
const lower = (text: string) => text.replace(/^[A-Z](?=[a-z ])/, (first) => first.toLowerCase());

const ICONS: Record<string, IconName> = {
  web_search: "search",
  read_page: "page",
  browser_open: "globe",
  browser_act: "globe",
  computer: "screen",
  change_profile: "person",
  team: "mates",
  ask_question: "chat",
  mac_prompt: "chat",
  person__list: "memory",
  person__remember: "memory",
  person__forget: "memory",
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
export const PAGES = new Set(["read_page", "browser_open"]);
/** What only looks: a yes is never needed for it, and a no undoes none of it. */
const LOOKS = new Set([
  ...["web_search", "connect_app", "read_file", "share_file", ...PAGES],
  ...["mac_read", "mac_search", "mac_web", "mac_page"],
]);

type AppToolInfo = {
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
  bash: "Run it",
  browser_open: "Open it",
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
  if (id === "deny") return act ? `Don’t ${lower(act.replace(/ it$/, ""))}` : "No";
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
/** The same for its card: "Ended with error 2". */
export const howBad = (output: unknown): string | undefined => {
  const ended = endedBadly({ name: "bash", state: "completed", output } as EveToolPart);
  return ended && upper(ended);
};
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
/** A command that waits for a yes is on the row too, as the step that comes next. */
const wants = (call: EveToolPart) => call.name === "bash" && call.state === "approval";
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
    const answersObj = field(out, "answers");
    const values =
      typeof answersObj === "object" && answersObj !== null
        ? Object.values(answersObj as Record<string, unknown>).filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
        : [];
    const meta = values.join(", ") || words(out, "text") || "Answered";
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

export const siteOf = ({ input, output }: EveToolPart) =>
  site(field(output, "url")) ||
  site(field(input, "url")) ||
  site(`https://${words(input, "site")}`) ||
  // Their own Claude or Codex says it in words: "Read https://eve.dev".
  site(/https?:\/\/\S+/.exec(words(input, "text"))?.[0]);

/** Whose hands or which app it was. */
function whereOf(call: EveToolPart): string | undefined {
  const app = parseAppTool(call.name)?.app;
  if (app) return appName(app);
  if (call.name === "web_search" || call.name === "mac_web") return "Web search";
  if (call.name === "computer") return "Cloud computer";
  if (call.name.startsWith("browser_"))
    return field(call.output, "browser") === "mac" ? "Browser on this Mac" : "Cloud browser";
  if (onMac(call.name)) return "On your Mac";
  if (onCloud(call.name)) return "On the cloud computer";
  return undefined;
}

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

/** How a call stands. `left`: it was stopped, or the person said no. */
export type Is = "asks" | "works" | "done" | "failed" | "left";
export function howIs(call: EveToolPart, live: boolean): Is {
  if (call.state === "approval") return "asks";
  if (unfinished(call)) return live ? "works" : "left";
  if (call.state === "rejected" || call.state === "cancelled") return "left";
  return broke(call) || endedBadly(call) ? "failed" : "done";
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

/** All that is known of what broke, which a card that did not work says already. */
export const FAILED = "It didn’t work";

export function why({ name, error }: EveToolPart): string {
  if (/longer than|too long/.test(error?.message ?? "")) return "It took too long to answer";
  if (name === "web_search") return "No answer from the search service";
  if (onMac(name) && error?.message === "refused") return "It wasn’t allowed";
  return PAGES.has(name) ? "It didn’t load" : FAILED;
}

/** One thing it did on a page or on the screen. */
function didOn(one: unknown): string {
  const [action, typed] = [words(one, "action"), words(one, "text")];
  const where = words(one, "name") || words(one, "what");
  if (action === "click") return `Clicked “${where}”`;
  const did = action === "type" ? "Typed" : "Chose";
  return [did, typed && `“${typed}”`, where && `in “${where}”`].filter(Boolean).join(" ");
}

/** What each step says; the person's own yes to it is a step before it. */
function stepsOf(
  call: EveToolPart,
  live: boolean,
  endedAt?: (callId: string) => string | undefined,
): Step[] {
  const over = !unfinished(call) && call.state !== "approval" && endedAt?.(call.callId);
  const at = over ? clock(over) : undefined;
  // A page is known by the first letter of its site.
  const isPage = PAGES.has(call.name) || call.name === "mac_page";
  const [letter] = isPage && !broke(call) ? [...siteOf(call)] : [];
  const its = step(call, live);
  const app = its.tone === "bad" ? undefined : appOf(call);
  const said: Step = {
    ...its,
    ...(app && { app }),
    ...(letter && { letter: letter.toUpperCase() }),
    where: whereOf(call),
    at,
  };
  const saidYes =
    call.interaction?.outcome === "accepted" &&
    !ANSWERED.has(call.name) &&
    call.state !== "approval";
  if (!saidYes) return [said];
  const yes = { id: `${call.callId}-yes`, icon: "check", you: true } as const;
  // Not where: eve does not say whether that was here, in the Inbox or in Slack.
  return [{ ...yes, text: "You said yes", at }, said];
}
/** Whose tool it is, or which app it connects. */
const appOf = (call: EveToolPart): AppId | undefined =>
  call.name === "connect_app" ? connectTarget(call).app : parseAppTool(call.name)?.app;
/** What the person says to these is what the step itself is. */
const ANSWERED = new Set(["ask_question", MAC_PROMPT_TOOL]);

function step(call: EveToolPart, live: boolean): Step {
  const { callId: id, input, output } = call;
  if (wants(call))
    return { id, icon: "terminal", text: `Wants to run ${ownWords(call)}`, tone: "wants" };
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
      icon: "alert",
      text: describeAppTool(call.name)?.present ?? (ownWords(call) || call.label),
      meta: declined(call) ? "you said no" : "refused",
      tone: "bad",
    };
  if (broke(call)) {
    const appTool = describeAppTool(call.name);
    if (appTool) return { id, icon: "alert", text: appTool.failed, meta: why(call), tone: "bad" };
    const verb = { web_search: "search", read_page: "read", browser_open: "open" }[call.name];
    const what = call.name === "web_search" ? "the web" : siteOf(call) || "a page";
    const text = verb ? `Couldn’t ${verb} ${what}` : labelOf(call);
    return { id, icon: "alert", text, meta: why(call), tone: "bad" };
  }
  if (call.name === "bash") {
    const ended = endedBadly(call);
    const meta = [field(input, "network") === true && "online", ended].filter(Boolean).join(", ");
    const bad = ended && ({ icon: ended === CUT ? "stop" : "alert", tone: "bad" } as const);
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
      you: true,
      text: words(input, "question") || call.label,
      meta: words(output, "answer") || "not answered",
    };
  if (call.name === MAC_PROMPT_TOOL) {
    const summary = macPromptSummary(call);
    return { ...plain, you: true, text: summary.stepText, meta: summary.meta };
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

const SEARCHED = "searched the web";
/** What was done, one thing after the other: "searched the web and read 3 pages". */
function together(done: readonly string[]): string {
  const [first = "", second, ...more] = done;
  if (!second) return first;
  if (more.length) return `${done.slice(0, -1).join(", ")} and ${done.at(-1)}`;
  if (first === SEARCHED && !second.startsWith("read ")) return `searched, and ${second}`;
  if (/^(wrote|sent) one$/.test(second)) return `${first}, ${second}`;
  return `${first} and ${second}`;
}

const READS_MAIL = /^gmail__GMAIL_FETCH_(EMAILS|MESSAGE_BY_)/;
/** "read 17 mails", where eve kept what Gmail answered; it leaves out what is long. */
function mailsRead(calls: readonly EveToolPart[]): string | undefined {
  let all = 0;
  for (const { name, output } of calls) {
    const answer = answerOf(output);
    const mails = field(answer, "messages") ?? answer;
    if (Array.isArray(mails)) all += mails.length;
    else if (name.endsWith("_MESSAGE_ID") && answer) all += 1;
    else return undefined;
  }
  return all ? `read ${inWords(all)} mail${all === 1 ? "" : "s"}` : undefined;
}

const READS_DAY =
  /^googlecalendar__GOOGLECALENDAR_(EVENTS_LIST|FIND_EVENT|EVENTS_GET|FIND_FREE_SLOTS)$/;
/** "checked both calendars", "checked your Friday": whose, and which day where it is one alone. */
function calendarsRead(calls: readonly EveToolPart[]): string | undefined {
  const whose = new Set<unknown>();
  const days = new Set<string>();
  for (const { name, input } of calls) {
    const items = field(input, "items");
    if (name.endsWith("_FREE_SLOTS") && Array.isArray(items)) {
      // A room's is nobody's.
      for (const id of items)
        if (!String(id).endsWith("@resource.calendar.google.com")) whose.add(id);
    } else whose.add("primary");
    const [from, to] = [
      ["timeMin", "time_min"],
      ["timeMax", "time_max"],
    ].map((keys) => Date.parse(keys.map((key) => words(input, key)).find(Boolean) ?? ""));
    // Up to the midnight after it is still that day.
    const [first, last] = [from, to - 1].map((at) => (Number.isNaN(at) ? "" : weekday(at)));
    days.add(to - from <= DAY_MS && first === last ? first : "");
  }
  if (whose.size > 1) return `checked ${whose.size === 2 ? "both" : inWords(whose.size)} calendars`;
  const [day] = days;
  return days.size === 1 && day ? `checked your ${day}` : undefined;
}
const DAY_MS = 24 * 60 * 60 * 1000;
const weekday = (at: number) =>
  new Date(at).toLocaleDateString("en-GB", { weekday: "long", timeZone: timeZoneNow() });

/** What finished, as one sentence: counts for what repeats, its own words for the rest. */
function sentence(calls: readonly EveToolPart[]): string {
  const done = calls.filter((c) => c.state === "completed" && !broke(c) && !isLeft(c));
  const named = (name: string) => done.filter((c) => c.name === name);
  const out: string[] = [];
  const searches = named("web_search").length;
  if (searches) out.push(searches === 1 ? SEARCHED : `${SEARCHED} ${times(searches)}`);
  const steps = done.filter(isOnScreen);
  const opened = steps.filter(({ name }) => name === "browser_open").length;
  // Pages that were opened and only looked at were read, whichever tool that was.
  const onlyRead = opened > 1 && opened === steps.length;
  const pages = named("read_page").length + (onlyRead ? opened : 0);
  if (pages) out.push(`read ${plural(pages, "page")}`);
  if (!onlyRead) {
    const sites = [...new Set(steps.map(siteOf).filter(Boolean))].join(" and ");
    const all = steps.every((c) => c.name === "computer") ? "the computer" : "the browser";
    if (steps.length > 1) out.push(`used ${sites || all}, ${steps.length} steps`);
    else for (const { label } of steps) out.push(lower(label));
  }
  // What an app only read, said by how much it was; `said` are those that need no words of their own.
  const said = new Set<EveToolPart>();
  const reading = (all: readonly EveToolPart[], says: string | undefined) => {
    if (!all.length || !says) return false;
    out.push(says);
    for (const one of all) said.add(one);
    return true;
  };
  const mails = done.filter(({ name }) => READS_MAIL.test(name));
  const days = done.filter(({ name }) => READS_DAY.test(name));
  const hasMails = reading(mails, mailsRead(mails));
  const hasDays = reading(days, calendarsRead(days));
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
      !said.has(c) &&
      !onMac(c.name) &&
      !onCloud(c.name) &&
      (!Object.hasOwn(ICONS, c.name) ||
        c.name === "change_profile" ||
        c.name === "person__remember" ||
        c.name === "team"),
  );
  for (const call of others) {
    const says = hasMails || hasDays ? afterReading(call) : undefined;
    const clause = says ?? lower(labelOf(call));
    if (!out.includes(clause)) out.push(clause);
  }
  // A look at what it remembers is worth a word only where it did nothing else.
  if (!out.length && done.some(({ name }) => name === "person__list"))
    out.push("looked in its memory");
  const left = calls.filter(isLeft);
  if (left.length) {
    const what = left.every((c) => c.name === "mac_command") ? "command" : "step";
    out.push(`left ${plural(left.length, what)} running`);
  }
  const failed = calls.filter(broke);
  const [lost] = failed;
  const hasFound = named("web_search").some((c) => step(c, false).results?.length);
  if (searches === 1 && out.length === 1 && failed.length === 1 && PAGES.has(lost.name))
    return `${hasFound ? "Found it" : "Searched"}, but the site did not open`;
  const all = [together(out)];
  if (failed.length) {
    const isPages = failed.every((c) => PAGES.has(c.name));
    const what = isPages
      ? `${plural(failed.length, "page")} didn’t load`
      : `${failed.length} failed`;
    all.push(out.length ? `but ${what}` : what);
  }
  const cut = calls.filter((c) => endedBadly(c) === CUT).length;
  const wrong = calls.filter(endedBadly).length - cut;
  // One command alone says it at the row's end.
  if (wrong && calls.length > 1) all.push(`${wrong} ended with an error`);
  if (cut && calls.length > 1) all.push(`${cut} ${CUT}`);
  if (calls.some(held)) all.push(out.length ? "and waited for you" : "waited for you");
  if (calls.some(wants)) all.push("and waits for you");
  return upper(all.filter(Boolean).join(", "));
}

/** What an app did with what it had just read: "read five mails, wrote one". */
function afterReading({ name, input }: EveToolPart): string | undefined {
  switch (name) {
    case "gmail__GMAIL_CREATE_EMAIL_DRAFT":
      return "wrote one";
    case "gmail__GMAIL_SEND_EMAIL":
    case "gmail__GMAIL_REPLY_TO_THREAD":
      return "sent one";
    case "googlecalendar__GOOGLECALENDAR_PATCH_EVENT":
      return words(input, "start_time") ? "moved it" : "changed it";
  }
}

/** Whether one step, opened, says more than its row: the page it read, the person's answer, or what still ran. */
const saysMore = (step: Step, row: string) =>
  step.text !== row &&
  (step.href !== undefined ||
    step.meta === LEFT ||
    (step.icon === "chat" && step.meta !== YOU_DECIDE));

const clock = (at: string) => timeIn(timeZoneNow() ?? "", Date.parse(at));

/**
 * The row for one message's parts, or none when it made no call worth showing. `live` is whether
 * its turn is still streaming: a call left unfinished after that was stopped, by the person when
 * `byYou`, who may have picked another to answer: `switchedTo`. `endedAt` is when a call finished, by
 * its id, and `hasCard` whether it has a card of its own: a row with nothing else has no more to say.
 */
export function toolRow(
  parts: readonly Part[],
  live: boolean,
  more: {
    byYou?: boolean;
    switchedTo?: string;
    endedAt?: (callId: string) => string | undefined;
    hasCard?: (callId: string) => boolean;
  } = {},
): Row | undefined {
  const calls = parts.filter(shown).filter((call) => wants(call) || !waits(call));
  const [only] = calls;
  if (!only || calls.every((call) => wants(call) || more.hasCard?.(call.callId))) return undefined;
  const steps = calls.flatMap((call) => stepsOf(call, live, more.endedAt));
  const now = calls.findLast(unfinished);
  const row = (says: string, rest: Partial<Row> = {}): Row => ({
    says,
    live: false,
    steps,
    openable: steps.length > 1 || steps.some((s) => s.results?.length || saysMore(s, says)),
    ...rest,
  });
  if (now && live) {
    const on = isActing(now.name) && siteOf(now);
    const tail = on ? `on ${on}` : calls[1] && `Step ${calls.length}`;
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
  const lost = steps.filter(({ you }) => !you);
  if (first && calls.every(broke) && lost.every((s) => s.text === lost[0].text))
    return row(lost[0].text, { tail: lost[0].meta, openable: false });
  if (calls.length === 1 && only.name === "bash") return row(did, { tail: steps.at(-1)?.meta });
  const saved = calls.length === 1 && savedMemory(only);
  // The row is cut to one line, and this opens to all of it.
  if (saved) return row(did, { changes: [{ label: "Saved", now: saved }], openable: true });
  if (calls.length > 1 || only.name !== "change_profile") return row(did);
  const changes = profileChanges(only.input);
  const at = only.interaction?.outcome === "accepted" && more.endedAt?.(only.callId);
  return row(did, { changes, openable: !!changes, tail: at ? clock(at) : undefined });
}

/** A quarter of a ring around what runs now, which turns. */
const LiveRing = ({ size }: { size: number }) => (
  <svg
    className="ring tool-ring"
    width={size}
    height={size}
    viewBox={`0 0 ${size} ${size}`}
    strokeWidth="2"
    strokeDasharray={`${size * 0.785} ${size * 3}`}
    aria-hidden="true"
  >
    <circle cx={size / 2} cy={size / 2} r={size / 2 - 1} />
  </svg>
);

/** What the tool beside the chat shows: the step that is at it, by its id, or the address of the page. */
export const StepBeside = createContext<string | undefined>(undefined);
const THERE = ["Cloud computer", "On the cloud computer"];
/** A step of which the cloud computer's screen shows what came. */
export const isThere = ({ where = "" }: Step) => THERE.includes(where);

/** One step as a round mark: its icon, an app's logo, the letter of a site, or the person's face. */
function Bead({ step, size }: { step: Step; size: 28 | 34 }) {
  const { person, faces } = useShared();
  const me = faces.get(person);
  const { letter, tone, you, icon, app } = step;
  const small = size === 28;
  const beside = useContext(StepBeside);
  const isBeside = small && !!beside && [step.id, step.href].includes(beside);
  return (
    <span
      className="tool-bead"
      data-size={size}
      data-tone={tone}
      data-beside={isBeside || undefined}
    >
      {you ? (
        <Face name={me?.name ?? "You"} tone={me?.tone ?? 0} size={size} />
      ) : (
        (letter ??
        (app ? (
          <AppMark app={app} size={small ? 16 : 20} />
        ) : (
          <Sign name={icon} size={small ? 14 : 16} pen={small ? 2 : 1.8} />
        )))
      )}
      {tone === "live" && <LiveRing size={size} />}
    </span>
  );
}

/** The most marks on a row: more of them say no more. */
const MOST = 6;

/** A mark for each step, the last ones where there are many. They only repeat what the steps say. */
function Beads({ steps, onPick }: { steps: readonly Step[]; onPick?: () => void }) {
  const [before, last] =
    steps.length > MOST ? [steps.slice(0, 1 - MOST), steps.slice(1 - MOST)] : [[], steps];
  return (
    <span className="tool-beads" aria-hidden="true">
      {before.length > 0 && (
        <span className="tool-bead" data-size="28">
          +{before.length}
        </span>
      )}
      {last.map((step) => {
        const bead = <Bead step={step} size={28} />;
        // As a page opens from the list of steps too; the keyboard finds it there.
        if (step.href)
          return (
            <Tip key={step.id} says={step.text}>
              <a href={step.href} target="_blank" rel="noreferrer" tabIndex={-1}>
                {bead}
              </a>
            </Tip>
          );
        return (
          <Tip key={step.id} says={step.text}>
            <button type="button" tabIndex={-1} onClick={onPick}>
              {bead}
            </button>
          </Tip>
        );
      })}
    </span>
  );
}

export function ToolRow(props: {
  row: Row;
  onWatch?: () => void;
  /** Shows the steps in a place of their own, and not under the row. */
  onOpen?: () => void;
  /** Last on the line, so that nothing moves as it grows. */
  time?: ReactNode;
}) {
  const { row, onWatch, onOpen } = props;
  const [open, setOpen] = useState(false);
  const show = onOpen ?? (() => setOpen(!open));
  const inner = (
    <>
      <span className={row.live ? "trunc shimmer" : "trunc"}>{row.says}</span>
      {row.tail && <span className="tool-tail">{row.tail}</span>}
    </>
  );
  const forward = <Icon name="forward" size={12} pen={2.2} />;
  return (
    <Collapsible.Root className="tools" open={open} onOpenChange={setOpen}>
      <div className="tool-line">
        <Beads steps={row.steps} onPick={row.openable ? show : undefined} />
        {!row.openable ? (
          <p className="tool-row">{inner}</p>
        ) : onOpen ? (
          <button type="button" className="tool-row" onClick={onOpen}>
            {inner}
            {forward}
          </button>
        ) : (
          <Collapsible.Trigger className="tool-row">
            {inner}
            {forward}
          </Collapsible.Trigger>
        )}
        {onWatch && (
          <Button kind="bare" size={28} onClick={onWatch}>
            Watch
          </Button>
        )}
        {props.time}
      </div>
      {row.openable && !onOpen && (
        <Collapsible.Panel className="tool-open">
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
        <del>{plainly(was)}</del>
        <Icon name="arrow" size={11} />
        <span className="sr-only"> is now </span>
      </>
    )}
    <span>{plainly(now)}</span>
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
          <span aria-hidden="true">
            <Bead step={step} size={34} />
          </span>
          <StepLine step={step} />
        </li>
      ))}
    </ol>
  );
}

function StepLine({ step }: { step: Step }) {
  const { where, meta } = step;
  const line = where && meta ? `${where}, ${meta.replace(/^It /, "it ")}` : (where ?? meta);
  const inner = (
    <>
      <span className="tool-says">
        <span className={step.tone === "live" ? "trunc shimmer" : "trunc"}>{step.text}</span>
        {line && <span className="tool-tail trunc">{line}</span>}
      </span>
      {step.at && <span className="tool-at">{step.at}</span>}
    </>
  );
  if (step.results?.length)
    return (
      <Collapsible.Root className="tool-step">
        <Collapsible.Trigger className="tool-call">
          {inner}
          <Icon name="forward" size={14} pen={2.2} />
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
      <a className="tool-call tool-step" href={step.href} target="_blank" rel="noreferrer">
        {inner}
        <Icon name="forward" size={14} pen={2.2} />
        <span className="sr-only">
          {window.thisMac?.browser ? ", opens in the Browser" : ", opens in your browser"}
        </span>
      </a>
    );
  return <p className="tool-call tool-step">{inner}</p>;
}
