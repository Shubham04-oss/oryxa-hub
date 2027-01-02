// What the agent did in the open chat, one row for each step with its time: as a tool of its own, and under
// the cloud computer the ones it did there.

import type { EveMessage, EveToolPart } from "eve/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useAgent, useAgents } from "./agents.tsx";
import { type AppId, appName } from "./data/connections.ts";
import { useTimeZone } from "./data/frame.ts";
import { MAC_PROMPT_TOOL } from "./data/mac-prompt.ts";
import { datesIn } from "./data/settings.ts";
import { useFade } from "./fade.ts";
import { OfChat, ToolEmpty, ToolSheet, usePanel } from "./panel.tsx";
import { AppMark } from "./parts/app-mark.tsx";
import { Face } from "./parts/people.tsx";
import { Sign } from "./parts/sign.tsx";
import {
  type Change,
  ChangeWords,
  field,
  PAGES,
  parseAppTool,
  plural,
  type Result,
  type Step,
  siteOf,
  toolRow,
  words,
  YOU_DECIDE,
} from "./tool-row.tsx";
import { IconButton, type IconName } from "./ui.tsx";
import { upper } from "./words.ts";

export type Did = {
  id: string;
  /** The message it is in. */
  of: string;
  name: string;
  /** Where it did that, or what came of it. */
  where?: string;
  /** What stands in front: an icon, an app's logo, the first letter of a site, or the person's own face. */
  mark: { icon: IconName } | { app: AppId } | { letter: string } | "you";
  /** When it ended, by eve's clock. */
  at?: string;
  tone?: Step["tone"];
  /** What a press shows: a page, a file or a document, or the cloud computer. */
  opens?: { url: string } | { file: string } | { doc: { id: string; title: string } } | "computer";
  results?: readonly Result[];
  changes?: readonly Change[];
  /** It was done on the cloud computer. */
  isThere: boolean;
};

/** What was said in one of eve's sessions, and when its calls began and ended. */
export type Said = {
  messages: readonly EveMessage[];
  timeOf?: (callId: string) => { startedAt?: string; endedAt?: string } | undefined;
};

/** What works on the person's computer in the cloud, beside the browser there. */
const CLOUD: Record<string, string> = {
  bash: "Terminal",
  read_file: "Files",
  write_file: "Files",
  edit_file: "Files",
  share_file: "Files",
  computer: "Cloud computer",
};
const PLACES: Record<string, string> = {
  ...CLOUD,
  web_search: "Web search",
  read_page: "Web page",
  document: "Files",
  skill: "Skills",
  person__remember: "Memory",
  change_profile: "Your profile",
  schedules: "Reminders and routines",
  morning_brief: "Morning brief",
  manage_agents: "Your agents",
  team: "Your team",
  mac_command: "Terminal on this Mac",
  mac_read: "Files on this Mac",
  mac_write: "Files on this Mac",
  mac_search: "Files on this Mac",
  mac_web: "Web search",
  mac_page: "Web page",
  mac_tool: "On this Mac",
};
const isOnMac = ({ output }: EveToolPart) => field(output, "browser") === "mac";
/** Whether a call works on the cloud computer: with its files, in its terminal or with its screen. */
export const runsThere = ({ name }: Pick<EveToolPart, "name">): boolean =>
  Object.hasOwn(CLOUD, name);
/** The same, or in its browser. Until a step says which it was in, it is the Mac app's own where there is one. */
const isOnComputer = (call: EveToolPart): boolean =>
  runsThere(call) ||
  (call.name.startsWith("browser_") && (call.output ? !isOnMac(call) : !window.thisMac?.browser));

function placeOf(call: EveToolPart): string | undefined {
  const app = parseAppTool(call.name)?.app;
  if (app) return appName(app);
  if (call.name.startsWith("browser_")) {
    if (isOnMac(call)) return "Browser on this Mac";
    return call.output ? "Browser on the cloud computer" : "Browser";
  }
  if (call.name === "connect_app") return "Your apps";
  return Object.hasOwn(PLACES, call.name) ? PLACES[call.name] : undefined;
}

function nameOf(call: EveToolPart, { text, tone }: Step): string {
  if (tone) return text;
  const query = call.name === "web_search" && words(call.input, "query");
  if (query) return `Searched “${query}”`;
  const file = call.name === "share_file" && words(call.output, "name");
  if (file) return `Made ${file}`;
  const skill = call.name === "skill" && words(call.output, "skill");
  if (skill) return `Read the skill ${skill}`;
  const title = call.name === "document" && words(call.output, "title");
  if (title) return text.startsWith("Read") ? `Read ${title}` : `Wrote ${title}`;
  return (PAGES.has(call.name) && siteOf(call) && `Read ${siteOf(call)}`) || text;
}

function opensOf(call: EveToolPart, { href }: Step): Did["opens"] {
  const { name, output, state } = call;
  if (href && (name === "read_page" || isOnMac(call))) return { url: href };
  const [path, id, title] = ["path", "id", "title"].map((key) => words(output, key));
  if (state === "completed" && name === "share_file" && path) return { file: path };
  if (state === "completed" && name === "document" && id) return { doc: { id, title } };
  return isOnComputer(call) ? "computer" : undefined;
}

/** What the person answered to a question: the ticket they took, or their own words. */
function answerTo({ input, output }: EveToolPart, agent: string): Pick<Did, "name" | "where"> {
  const answer = words(output, "answer");
  const [asked = ""] = words(input, "question").split("\n");
  if (answer === YOU_DECIDE) return { name: `You left it to ${agent}`, where: asked };
  const options = field(input, "options");
  const taken = Array.isArray(options) && options.find((one) => field(one, "label") === answer);
  const ticket = field(taken, "ticket");
  const big = words(ticket, "big");
  if (big)
    return {
      name: `You said yes to ${big}`,
      where: words(ticket, "price") || words(ticket, "under") || "In this chat",
    };
  return { name: `You said “${answer}”`, where: asked };
}

/**
 * Every step of these messages, the oldest first, and what the person said yes to on the way. `isLive` is
 * whether the turn of a message goes on.
 */
export function stepsIn(
  said: readonly Said[],
  { agent, isLive }: { agent: string; isLive: (message: EveMessage) => boolean },
): Did[] {
  return said.flatMap(({ messages, timeOf }) =>
    messages.flatMap((message) => {
      const row = toolRow(message.parts, isLive(message));
      if (!row) return [];
      const calls = new Map(
        message.parts.flatMap((part) => (part.type === "tool" ? [[part.callId, part]] : [])),
      );
      // The row has a yes of the person's as a step of its own, with no call: it comes with its call here.
      return row.steps.flatMap((step): Did[] => {
        const call = calls.get(step.id);
        if (!call) return [];
        const { startedAt, endedAt } = timeOf?.(step.id) ?? {};
        const one = {
          ...{ id: step.id, of: message.id, at: endedAt ?? startedAt },
          isThere: isOnComputer(call),
        };
        if (call.name === "ask_question" && words(call.output, "answer"))
          return [{ ...one, ...answerTo(call, agent), mark: "you" }];
        if (call.name === MAC_PROMPT_TOOL)
          return [{ ...one, name: step.text, where: step.meta, mark: "you" }];
        const place = placeOf(call);
        // A page's site is its name here, and a search that found nothing counts nothing.
        const isSaid = !step.tone && (call.name === "read_page" || step.results?.length === 0);
        const came = isSaid ? undefined : step.meta;
        const where =
          step.tone === "wants"
            ? "Waits for your yes"
            : step.tone === "bad" && call.name !== "bash" && came
              ? upper(came)
              : [place, came].filter(Boolean).join(", ");
        const did: Did = {
          ...one,
          name: nameOf(call, step),
          where: where || undefined,
          mark: step.letter
            ? { letter: step.letter }
            : step.app
              ? { app: step.app }
              : { icon: step.icon },
          tone: step.tone,
          opens: step.tone === "bad" || step.tone === "wants" ? undefined : opensOf(call, step),
          results: step.results?.length ? step.results : undefined,
          changes: row.changes,
        };
        if (call.interaction?.outcome !== "accepted") return [did];
        const yes = { ...one, id: `${step.id} yes`, at: startedAt ?? endedAt, isThere: false };
        return [{ ...yes, name: "You said yes", where: "In this chat", mark: "you" }, did];
      });
    }),
  );
}

/** What the agent of the open chat did in it, as a tool. Only while that is open. */
export const StepsTool = ({ read }: { read: () => readonly Did[] }) => (
  <OfChat view="steps">{() => <Steps all={read()} />}</OfChat>
);

function Steps({ all }: { all: readonly Did[] }) {
  const { begins } = usePanel();
  const { name } = useAgent();
  const title = `What ${name} did`;
  return (
    <ToolSheet title={title} more={all.length ? plural(all.length, "step") : undefined}>
      {all.length ? (
        <StepList all={all} label={title} begins={begins} opens />
      ) : (
        <ToolEmpty
          title="Nothing done yet"
          line={`Each thing ${name} does in this chat shows here, one by one.`}
        />
      )}
    </ToolSheet>
  );
}

export function StepList(props: {
  all: readonly Did[];
  label: string;
  /** The message whose steps are to be in sight; the newest are without one. */
  begins?: { at: string };
  /** Each leads to what it did. */
  opens?: boolean;
}) {
  const { all, begins } = props;
  const list = useRef<HTMLOListElement>(null);
  useFade(list);
  const dates = datesIn(useTimeZone());
  // As it opens, and once for each time it is asked for.
  useEffect(() => {
    const rows = [...(list.current?.children ?? [])] as HTMLElement[];
    const first = begins && rows.find(({ dataset }) => dataset.of === begins.at);
    if (first) first.scrollIntoView({ block: "start" });
    else rows.at(-1)?.scrollIntoView({ block: "nearest" });
  }, [begins]);
  const today = dates.day(Date.now());
  let day = today;
  return (
    <ol className="steps" aria-label={props.label} ref={list}>
      {all.map((one) => {
        const its = one.at ? dates.day(Date.parse(one.at)) : day;
        const isNew = its !== day;
        day = its;
        return (
          <li key={one.id} data-of={one.of} data-tone={one.tone}>
            {isNew && <h3 className="step-day">{its === today ? "Today" : its}</h3>}
            <StepRow
              did={one}
              opens={props.opens}
              time={
                one.tone === "live" || one.tone === "wants"
                  ? "Now"
                  : one.at && dates.time(Date.parse(one.at))
              }
            />
          </li>
        );
      })}
    </ol>
  );
}

function StepRow({ did, opens, time }: { did: Did; opens?: boolean; time?: string }) {
  const { you, working } = usePanel();
  const { chatId } = useAgents();
  const [isOpen, setIsOpen] = useState(false);
  const seeIt = useSeeIt(did.opens);
  const { mark, results, changes } = did;
  const isLive = did.tone === "live";
  const progress = working?.find(({ conversationId }) => conversationId === chatId)?.progress;
  const far = isLive && progress && `${progress.done} of ${progress.of}`;
  const more = results ? "what it found" : changes && "what changed";
  return (
    <>
      <div className="step">
        <span className="step-ball" aria-hidden="true">
          {mark === "you" ? (
            <Face name={you} tone={0} />
          ) : "letter" in mark ? (
            mark.letter
          ) : "app" in mark ? (
            <AppMark app={mark.app} size={20} />
          ) : (
            <Sign name={mark.icon} size={16} pen={1.8} />
          )}
          {isLive && (
            <svg className="ring" width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
              <circle cx="17" cy="17" r="16" strokeWidth="2" strokeDasharray="27 102" />
            </svg>
          )}
        </span>
        <span className="step-says">
          <span className="cut selectable">{did.name}</span>
          <span className="cut">{[did.where, far].filter(Boolean).join(", ")}</span>
        </span>
        <span className="step-at">{time}</span>
        {opens && more && (
          <IconButton
            {...{ icon: "chevron", iconSize: 14, pen: 2, tip: "left" }}
            className="step-turn"
            label={`${isOpen ? "Hide" : "Show"} ${more}`}
            aria-expanded={isOpen}
            onClick={() => setIsOpen(!isOpen)}
          />
        )}
        {opens && !more && seeIt && (
          <IconButton
            {...{ icon: "forward", iconSize: 14, pen: 2, tip: false }}
            label={`See it: ${did.name}`}
            onClick={({ currentTarget }) => seeIt(currentTarget)}
          />
        )}
      </div>
      {isOpen && (results ? <Results results={results} /> : <Changes changes={changes ?? []} />)}
    </>
  );
}

/** Shows what a step did: the page in the Browser, the file in Files, or the computer. */
function useSeeIt(what: Did["opens"]): ((from: HTMLElement) => void) | undefined {
  const { show, openDocument } = usePanel();
  if (!what) return;
  if (what === "computer") return () => show("computer");
  if ("file" in what) return () => show("files", what.file);
  if ("doc" in what) return (from) => openDocument(what.doc, from);
  const { url } = what;
  const browser = window.thisMac?.browser;
  if (!browser) return () => void window.open(url, "_blank", "noreferrer");
  return () =>
    void browser.open(url).then(
      (here) => here && show("browser"),
      () => undefined,
    );
}

const Under = ({ children }: { children: ReactNode }) => (
  <div className="step-more">{children}</div>
);

const Results = ({ results }: { results: readonly Result[] }) => (
  <Under>
    <ul aria-label="Results">
      {results.map(({ title, site, href }) => (
        <li key={`${href ?? ""} ${title}`}>
          {href ? (
            <a href={href} target="_blank" rel="noreferrer">
              <span className="cut">{title}</span>
              <span>{site}</span>
            </a>
          ) : (
            <p>
              <span className="cut">{title}</span>
              <span>{site}</span>
            </p>
          )}
        </li>
      ))}
    </ul>
  </Under>
);

const Changes = ({ changes }: { changes: readonly Change[] }) => (
  <Under>
    <dl>
      {changes.map((one) => (
        <div key={one.label}>
          <dt>{one.label}</dt>
          <dd className="selectable">
            <ChangeWords {...one} />
          </dd>
        </div>
      ))}
    </dl>
  </Under>
);
