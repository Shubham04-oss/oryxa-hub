// An app's own logo as its company draws it: never in another colour or shape, and with nothing on or around it.
// The files are as Composio, which connects the apps, has them: https://logos.composio.dev/api/gmail. They are
// kept here, so that nobody outside hears who opens a page. The marks belong to their companies.
import type { AppId } from "../data/connections.ts";
import gmail from "./logos/gmail.svg";
import googlecalendar from "./logos/googlecalendar.svg";
import linear from "./logos/linear.svg";
import notion from "./logos/notion.svg";
import slack from "./logos/slack.svg";

const LOGOS: Record<AppId, string> = { gmail, googlecalendar, slack, notion, linear };

/** Without a `size` it has the one of the words that it stands in. */
export const AppMark = ({ app, size }: { app: AppId; size?: number }) => (
  <img className="app-mark" src={LOGOS[app]} alt="" width={size} height={size} />
);
