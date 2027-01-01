// An app's own logo as its company draws it: never in another colour or shape, and with nothing on or around it.
// The files are from gilbarbara/logos (CC0), and the marks belong to their companies.
import type { AppId } from "../data/connections.ts";
import gmail from "./logos/gmail.svg";
import googlecalendar from "./logos/googlecalendar.svg";
import linear from "./logos/linear.svg";
import linearLight from "./logos/linear-light.svg";
import notion from "./logos/notion.svg";
import slack from "./logos/slack.svg";

/** The second is the company's own for a dark ground, where the first would not be seen on one. */
const LOGOS: Record<AppId, readonly [src: string, onDark?: string]> = {
  gmail: [gmail],
  googlecalendar: [googlecalendar],
  slack: [slack],
  notion: [notion],
  linear: [linear, linearLight],
};

/** Its size is the one that is given to `.app-mark` there. */
export function AppMark({ app }: { app: AppId }) {
  const [src, onDark] = LOGOS[app];
  return (
    <span className="app-mark">
      <img src={src} alt="" data-on={onDark && "light"} />
      {onDark && <img src={onDark} alt="" data-on="dark" />}
    </span>
  );
}
