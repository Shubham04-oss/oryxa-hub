// Every other thing that a tool does or asks for: what it is, all that it was called with, and how it stands.
import { type ReactNode, useState } from "react";
import { actLabel, describeAppTool, field, type Is } from "../tool-row.tsx";
import { Button, type IconName } from "../ui.tsx";
import { upper } from "../words.ts";
import { formatToolArgs } from "./args.ts";
import { ArgRows, type Doing, Result } from "./result.tsx";

const ICONS: Record<string, IconName> = {
  bash: "terminal",
  browser_act: "globe",
  browser_open: "globe",
  computer: "screen",
  change_profile: "person",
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
  const [open, setOpen] = useState(false);
  const app = describeAppTool(name);
  const rows = app ? formatToolArgs(input) : [];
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
      {children || (asked?.line && <p className="result-line selectable">{asked.line}</p>)}
      {(asked || open) && <ArgRows rows={rows} />}
      {asked && name && !saysAll(name) && <p className="caption">Action: {name}</p>}
      {doing.why && <p className="result-line">{doing.why}</p>}
    </Result>
  );
}
