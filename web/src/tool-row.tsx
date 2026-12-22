// A reply's tool calls as one quiet row, folded into counts, that opens to one line per call
// (ORY-387, phase 1).
import type { EveMessage, EveToolPart } from "eve/react";
import { Fragment, useState } from "react";
import { safeUrl } from "./markdown.tsx";
import { Icon } from "./ui.tsx";

type Part = EveMessage["parts"][number];
export type RowTone = "plain" | "live" | "needs-you";
export type Result = { title: string; site: string; href?: string };
export type CallLine = {
  id: string;
  text: string;
  meta?: string;
  href?: string;
  results?: Result[];
};
export type Row = {
  glyph: "running" | "done" | "stopped" | "waiting" | "refused";
  parts: { text: string; tone: RowTone }[];
  calls: CallLine[];
  openable: boolean;
};

const shown = (part: Part): part is EveToolPart =>
  part.type === "tool" && !part.hidden && part.kind !== "control";

// A tool's output is the web's, so every field is read as maybe missing.
export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** An address's site without "www.", or nothing when it isn't an address with a host. */
export function site(url: unknown): string {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const PAGES = new Set(["read_page", "browser_open"]);
/** A step in the browser refused because the person had the page (agent/lib/browser.ts). */
const held = (call: EveToolPart) => call.error?.name === "PageHeld";
const refusal = (call: EveToolPart) =>
  call.interaction?.outcome === "declined" ? "you said no" : "refused";
const times = (n: number) => (n === 1 ? "" : n === 2 ? " twice" : ` ${n} times`);

function line(call: EveToolPart): CallLine {
  const id = call.callId;
  if (held(call)) return { id, text: call.label, meta: "waited for you" };
  if (call.state === "rejected") return { id, text: call.label, meta: refusal(call) };
  if (call.state === "failed" && PAGES.has(call.name))
    return {
      id,
      text: `Couldn't ${call.name === "read_page" ? "read" : "open"} ${site(field(call.input, "url")) || "a page"}`,
      meta: "didn't load",
    };
  if (call.state === "failed") return { id, text: call.label, meta: "failed" };
  const found = field(call.output, "results");
  if (call.name === "web_search" && Array.isArray(found)) {
    const results = found.map((result) => {
      const url = String(field(result, "url") ?? "");
      return { title: String(field(result, "title") ?? ""), site: site(url), href: safeUrl(url) };
    });
    return { id, text: call.label, meta: plural(results.length, "result"), results };
  }
  const url = field(call.output, "url");
  if (PAGES.has(call.name) && typeof url === "string") {
    const title = call.name === "browser_open" && field(call.output, "title");
    const text = title ? `Opened ${title}` : call.label;
    return { id, text, meta: site(url) || undefined, href: safeUrl(url) };
  }
  return { id, text: call.label };
}

/**
 * The row for one message's parts, or none when it made no call worth showing. `live` is whether
 * its turn is still streaming: a call left unfinished after that was stopped.
 */
export function toolRow(parts: readonly Part[], live: boolean): Row | undefined {
  const calls = parts.filter(shown);
  if (!calls.length) return undefined;
  const out: Row["parts"] = [];
  const say = (text: string, tone: RowTone = "plain") => out.push({ text, tone });
  const done = calls.filter((c) => c.state === "completed");
  const searches = done.filter((c) => c.name === "web_search").length;
  const pages = done.filter((c) => c.name === "read_page").length;
  if (searches) say(`Searched the web${times(searches)}`);
  if (pages) say(`Read ${plural(pages, "page")}`);
  const acts = done.filter((c) => c.name === "browser_act");
  const others = done.filter(
    (c) => !["web_search", "read_page"].includes(c.name) && (acts.length < 2 || !acts.includes(c)),
  );
  for (const label of new Set(others.map((c) => c.label))) say(label);
  if (acts.length > 1) say(plural(acts.length, "step"));
  if (done.some((c) => c.interaction?.outcome === "accepted")) say("you said yes");
  const failed = calls.filter((c) => c.state === "failed" && !held(c));
  if (failed.length)
    say(
      failed.every((c) => PAGES.has(c.name))
        ? `${failed.length} didn't load`
        : `${failed.length} failed`,
    );
  if (calls.some(held)) say(out.length ? "waited for you" : "Waited for you");

  let glyph: Row["glyph"] = "done";
  const refused = calls.find((c) => c.state === "rejected");
  if (refused) {
    say(refused.label);
    say(refusal(refused));
    glyph = "refused";
  }
  const waiting = calls.find((c) => c.state === "approval");
  const unfinished = calls.findLast((c) =>
    ["streaming", "requested", "running", "blocked"].includes(c.state),
  );
  if (waiting) {
    say(waiting.label);
    say("Waiting for your yes", "needs-you");
    glyph = "waiting";
  } else if (unfinished && live) {
    say(unfinished.label, "live");
    glyph = "running";
  } else if (unfinished || calls.some((c) => c.state === "cancelled")) {
    say("Stopped");
    glyph = "stopped";
  }
  const lines = calls.filter((c) => !["streaming", "approval"].includes(c.state)).map(line);
  return {
    glyph,
    parts: out,
    calls: lines,
    openable: lines.length > 1 || lines.some((l) => l.href || l.results?.length),
  };
}

const glyphs = {
  running: <Icon name="spinner" />,
  done: <Icon name="check" />,
  stopped: <Icon name="stop" />,
  refused: <Icon name="close" />,
  waiting: <span className="dot" aria-hidden="true" />,
};

export function ToolRow({ row }: { row: Row }) {
  const [open, setOpen] = useState(false);
  const words = (
    <>
      {glyphs[row.glyph]}
      <span className="tool-row-text">
        {row.parts.map((part, index) => (
          <Fragment key={part.text}>
            {index > 0 && (
              <span className="tool-row-dot" aria-hidden="true">
                ·
              </span>
            )}
            <span
              className={
                part.tone === "live" ? "loading" : part.tone === "plain" ? undefined : part.tone
              }
              data-text={part.tone === "live" ? part.text : undefined}
            >
              {part.text}
            </span>
          </Fragment>
        ))}
      </span>
    </>
  );
  if (!row.openable) return <p className="tool-row">{words}</p>;
  return (
    <>
      <button
        type="button"
        className="tool-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {words}
        <Icon name="forward" />
      </button>
      {open && <ToolCalls calls={row.calls} />}
    </>
  );
}

/** One line per call. The first search starts open on its results; pages open in the browser. */
export function ToolCalls({ calls }: { calls: readonly CallLine[] }) {
  const [open, setOpen] = useState(() => {
    const first = calls.find((c) => c.results)?.id;
    return new Set(first ? [first] : []);
  });
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const words = (call: CallLine) => (
    <>
      <span className="tool-call-text">{call.text}</span>
      {call.meta && <span className="tool-call-meta">{call.meta}</span>}
    </>
  );
  return (
    <ul className="tool-calls" aria-label="Steps">
      {calls.map((call) => (
        <li key={call.id}>
          {call.results ? (
            <>
              <button
                type="button"
                className="tool-call"
                aria-expanded={open.has(call.id)}
                onClick={() => toggle(call.id)}
              >
                <Icon name="search" />
                {words(call)}
                <Icon name="forward" />
              </button>
              {open.has(call.id) && (
                <ul className="tool-results" aria-label="Results">
                  {call.results.map((result) => {
                    const inner = (
                      <>
                        <span className="tool-call-text">{result.title}</span>
                        <span className="tool-call-meta">{result.site}</span>
                      </>
                    );
                    return (
                      <li key={`${result.href ?? ""} ${result.title}`}>
                        {result.href ? (
                          <a
                            className="tool-result"
                            href={result.href}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {inner}
                          </a>
                        ) : (
                          <span className="tool-result">{inner}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : call.href ? (
            <a className="tool-call" href={call.href} target="_blank" rel="noreferrer">
              <Icon name="page" />
              {words(call)}
              <Icon name="open" />
              <span className="sr-only">, opens in your browser</span>
            </a>
          ) : (
            <p className="tool-call">{words(call)}</p>
          )}
        </li>
      ))}
    </ul>
  );
}
