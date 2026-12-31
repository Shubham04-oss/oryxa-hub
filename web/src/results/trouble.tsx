// An app or a page that did not work: what, why in the agent's own words, and the two ways on.
import type { EveMessage, EveToolPart } from "eve/react";
import { useState } from "react";
import { describeAppTool, FAILED, howIs, siteOf, why } from "../tool-row.tsx";
import { Button, type IconName } from "../ui.tsx";
import { Result } from "./result.tsx";

type Part = EveMessage["parts"][number];
const isCall = (part: Part): part is EveToolPart =>
  part.type === "tool" && !part.hidden && part.kind !== "control";

/** The title is one short sentence of the agent's. */
const FIRST = /^([^\n.!?]{1,60}[^\n.!?\s])\.\s+(?=\S)/;
/** A list, a table or a heading is more than the reason, and is said as it was written. */
const isPlainText = (text: string) =>
  !/^\s*(?:[-*#>|]|\d+\.|`{3})/m.test(text) && text.length <= 400;

export type Lost = {
  call: EveToolPart;
  title: string;
  /** Where it was: a site, an app. */
  where?: string;
  why: string;
  /** The words that the card says for the reply. */
  words?: Part;
};

/**
 * What a reply that is over ended on without success: its last call failed, a page or an app, and all it had
 * left was to say so.
 */
export function lostIn(parts: readonly Part[]): Lost | undefined {
  const call = parts.filter(isCall).at(-1);
  if (!call || howIs(call, false) !== "failed" || call.error?.name === "PageHeld") return undefined;
  const app = describeAppTool(call.name);
  const isPage = ["read_page", "browser_open", "browser_act"].includes(call.name);
  if (!app && !isPage) return undefined;
  const site = isPage ? siteOf(call) : "";
  const after = parts.slice(parts.indexOf(call) + 1).filter((part) => part.type === "text");
  const [words] = after;
  const text = words?.text.trim() ?? "";
  const its = after.length === 1 && isPlainText(text) ? words : undefined;
  const [all, first] = (its && FIRST.exec(text)) ?? [];
  const title = first ?? app?.failed ?? `${site || "The page"} did not open`;
  return {
    call,
    title,
    where: site || undefined,
    why: its ? (all ? text.slice(all.length) : text) : why(call) === FAILED ? "" : `${why(call)}.`,
    words: its,
  };
}

export function Trouble({ lost, onAgain }: { lost: Lost; onAgain?: () => void }) {
  const [left, setLeft] = useState(false);
  const icon: IconName = describeAppTool(lost.call.name)?.icon ?? "globe";
  return (
    <Result
      is={left ? "left" : "failed"}
      label="What did not work"
      icon={icon}
      title={lost.title}
      line={lost.where}
      word={left ? "Left it" : "Did not work"}
    >
      {lost.why && <p className="result-why selectable">{lost.why}</p>}
      {onAgain && !left && (
        <div className="result-acts">
          <Button kind="do" size={34} onClick={onAgain}>
            Try again
          </Button>
          <Button size={34} onClick={() => setLeft(true)}>
            Leave it
          </Button>
        </div>
      )}
    </Result>
  );
}
