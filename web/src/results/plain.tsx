// Every other thing that a tool does or asks for: what it is, all that it was called with, and how it stands.
import { type ReactNode, useContext, useState } from "react";
import { datesIn } from "../data/settings.ts";
import { actLabel, describeAppTool, field, type Is } from "../tool-row.tsx";
import { Button, type IconName } from "../ui.tsx";
import { upper } from "../words.ts";
import { formatToolArgs, plainly } from "./args.ts";
import { type ArgRow, ArgRows, AroundIt, type Doing, Result } from "./result.tsx";

const ICONS: Record<string, IconName> = {
  bash: "terminal",
  browser_act: "globe",
  browser_open: "globe",
  computer: "screen",
  change_profile: "person",
  team: "mates",
};
/** The hub's own, whose questions say all that they do (agent/tools/). */
const OWN = new Set([
  ...["ask_agent", "jobs", "manage_agents", "morning_brief", "schedules", ...Object.keys(ICONS)],
]);
/** Whether its question says all of it: of any other tool its name is a part of what is asked. */
export const saysAll = (tool: string) => !!describeAppTool(tool) || OWN.has(tool);
/** What has happened once each of the buttons did what it says. */
const DONE: Record<string, string> = {
  Add: "added",
  Change: "changed",
  Create: "made",
  Delete: "deleted",
  Forward: "sent",
  "Open it": "opened",
  Post: "posted",
  Reply: "sent",
  Schedule: "scheduled",
  Send: "sent",
};

function wordFor(tool: string, is: Is): string {
  const act = actLabel({ id: "approve", label: "" }, tool);
  const done = Object.hasOwn(DONE, act) ? DONE[act] : "done";
  if (is === "asks") return `Not ${done} yet`;
  if (is === "works") return "Working on it";
  if (is === "failed") return "Did not work";
  return is === "left" ? `Not ${done}` : upper(done);
}

/** What a yes does that its button does not say (docs.composio.dev), read from what the app is given. */
export function reallyDoes(tool: string, input: unknown): string | undefined {
  const [, action = ""] = tool.split("__");
  // The Inbox has each of them in words.
  const says = (key: string) => String(field(input, key) ?? "");
  const isTrash =
    (action === "NOTION_UPDATE_PAGE" && says("archived") === "true") ||
    (action === "NOTION_UPDATE_ROW_DATABASE" && says("delete_row") === "true") ||
    (action === "GMAIL_ADD_LABEL_TO_EMAIL" && /\bTRASH\b/.test(says("add_label_ids")));
  if (isTrash) return "This puts it in the trash.";
  const isToAll =
    tool.startsWith("slack__") &&
    /<!(?:channel|here|everyone)\b|\btype\W+broadcast\b/.test(JSON.stringify(input) ?? "");
  return isToAll ? "Everybody in the channel is notified." : undefined;
}

/** Slack's own count of seconds as a time that a person reads, with the number beside it. */
function timesIn(rows: readonly ArgRow[], tool: string, zone?: string): readonly ArgRow[] {
  const key = { SCHEDULE_MESSAGE: "post_at", CREATE_A_REMINDER: "time" }[tool.split("__SLACK_")[1]];
  return rows.map((row) => {
    if (row.key !== key || !/^\d+$/.test(row.value)) return row;
    const seconds = Number(row.value);
    // A reminder takes those up to a day from now too.
    if (key === "time" && seconds <= 86_400)
      return { ...row, value: `${row.value} seconds from now` };
    return { ...row, value: `${datesIn(zone).when(seconds * 1000)} (${row.value})` };
  });
}

/** What tells one from another in a line: the channel, the title. */
const GIST = ["channel", "channel_name", "title", "summary", "name", "subject", "query"];

export function Plain({
  doing,
  children,
}: {
  doing: Doing;
  /** What it asks, where a page draws that in its own way. */
  children?: ReactNode;
}) {
  const { name, input, is, asked } = doing;
  const { zone } = useContext(AroundIt);
  const [open, setOpen] = useState(false);
  const app = describeAppTool(name);
  const rows = app ? timesIn(formatToolArgs(input), name, zone) : [];
  const really = asked && reallyDoes(name, input);
  const gist = GIST.map((key) => field(input, key)).find((one) => typeof one === "string" && one);
  const title =
    asked?.title ??
    (app
      ? {
          asks: app.ask,
          works: app.present,
          done: app.past,
          failed: app.failed,
          // "Send a Slack message", and beside it that it was not sent.
          left: app.ask.replace(/\?$/, ""),
        }[is]
      : "");
  return (
    <Result
      is={is}
      label={title}
      app={app?.app}
      icon={app?.icon ?? (Object.hasOwn(ICONS, name) ? ICONS[name] : "chat")}
      title={title}
      line={asked || !gist ? undefined : String(gist)}
      word={wordFor(name, is)}
      asked={asked}
      more={
        !asked &&
        rows.length > 0 && (
          <Button kind="bare" size={28} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide it" : "Show it"}
          </Button>
        )
      }
    >
      {really && <p className="result-line">{really}</p>}
      {children || (asked?.line && <p className="result-line selectable">{plainly(asked.line)}</p>)}
      {(asked || open) && <ArgRows rows={rows} />}
      {asked && name && !saysAll(name) && <p className="caption">Action: {name}</p>}
      {doing.why && <p className="result-line">{doing.why}</p>}
    </Result>
  );
}
