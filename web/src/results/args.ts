// What a tool was called with, as rows for the person: every one of them in full, so that nobody says yes to
// what is not shown.
import type { ArgRow } from "./result.tsx";

const ARG_LABELS: Record<string, string> = {
  recipient_email: "To",
  recipients: "To",
  to: "To",
  cc: "Cc",
  bcc: "Bcc",
  subject: "Subject",
  body: "Body",
  message_body: "Body",
  text: "Message",
  markdown_text: "Message",
  channel: "Channel",
  channel_id: "Channel",
  title: "Title",
  summary: "Summary",
  description: "Description",
  start_datetime: "Start",
  start_time: "Start",
  start: "Start",
  end_datetime: "End",
  end_time: "End",
  end: "End",
  attendees: "Attendees",
  location: "Location",
  team_id: "Team",
  assignee_id: "Assignee",
  priority: "Priority",
  state_id: "Status",
  parent_id: "Parent",
  page_id: "Page",
  database_id: "Database",
  issue_id: "Issue",
  thread_id: "Thread",
  message_id: "Message ID",
  event_id: "Event ID",
  calendar_id: "Calendar",
  is_html: "HTML",
};

/** What an argument is called to the person: "To" for `recipient_email`. */
export function formatArgKey(key: string): string {
  const lower = key.toLowerCase();
  const known = Object.hasOwn(ARG_LABELS, key)
    ? ARG_LABELS[key]
    : Object.hasOwn(ARG_LABELS, lower)
      ? ARG_LABELS[lower]
      : undefined;
  if (known) return known;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

/**
 * With the number of each letter that turns others around, that nobody sees or that only a terminal hears, so
 * that what is read before a yes is what it is to. Those that Arabic, Hindi and emoji are written with stay,
 * but for a second one in a row, which only hides something.
 */
export const plainly = (text: string) =>
  text.replace(
    /\r(?!\n)|(?![\n\t\r])\p{Cc}|(?!\u061c|[\u200c-\u200f]|[\ufe00-\ufe0f])\p{Default_Ignorable_Code_Point}|(?<=[\ufe00-\ufe0f])[\ufe00-\ufe0f]|(?<=[\u200c-\u200f])[\u200c-\u200f]/gu,
    (one) => `⟨U+${one.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );

/** Formats every structured tool argument in full so nobody approves an app action blind. */
export function formatToolArgs(input: unknown): ArgRow[] {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const rows: ArgRow[] = [];
    for (const [key, val] of Object.entries(input)) {
      if (val === undefined) continue;
      const label = plainly(formatArgKey(key));
      if (val === null || val === "" || (Array.isArray(val) && !val.length))
        rows.push({ key, label, value: "None", code: false });
      else if (typeof val === "string") rows.push({ key, label, value: plainly(val), code: false });
      else if (typeof val === "number") rows.push({ key, label, value: String(val), code: false });
      else if (typeof val === "boolean")
        rows.push({ key, label, value: val ? "Yes" : "No", code: false });
      else if (
        Array.isArray(val) &&
        val.every(
          (item) =>
            typeof item === "string" || typeof item === "number" || typeof item === "boolean",
        )
      ) {
        rows.push({ key, label, value: plainly(val.map(String).join(", ")), code: false });
      } else {
        rows.push({ key, label, value: plainly(JSON.stringify(val, null, 2)), code: true });
      }
    }
    return rows;
  }
  if (input === undefined || input === null) return [];
  return [
    {
      key: "input",
      label: "Details",
      value: plainly(typeof input === "string" ? input : JSON.stringify(input, null, 2)),
      code: typeof input !== "string",
    },
  ];
}
