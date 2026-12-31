// Which card a call has, while it asks and once it is over.
import type { EveToolPart } from "eve/react";
import type { ReactNode } from "react";
import { FAILED, field, howIs, parseAppTool, why } from "../tool-row.tsx";
import { CalendarChange, isCalendar } from "./calendar.tsx";
import { Command } from "./command.tsx";
import { isLetter, Letter } from "./letter.tsx";
import { Plain } from "./plain.tsx";
import type { Doing } from "./result.tsx";

const hasWords = (input: unknown) =>
  typeof input === "object" && input !== null && Object.keys(input).length > 0;

export function CardOf({ doing, children }: { doing: Doing; children?: ReactNode }) {
  const { name, input } = doing;
  // Without what it was called with there is only the question to show.
  if (isLetter(name) && hasWords(input)) return <Letter doing={doing} />;
  if (isCalendar(name) && hasWords(input)) return <CalendarChange doing={doing} />;
  if (name === "bash" && field(input, "command")) return <Command doing={doing} />;
  return <Plain doing={doing}>{children}</Plain>;
}

/** Whether what came of it stays in the chat as a card: what the person was asked for, in an app or as a command. */
export const keepsCard = ({ name, state, interaction }: EveToolPart) =>
  !!interaction &&
  state !== "approval" &&
  state !== "streaming" &&
  (name === "bash" || !!parseAppTool(name));

/** A call that nobody is asked about any more. */
export function doingOf(
  call: EveToolPart,
  live: boolean,
  times?: { at?: string; took?: number },
): Doing {
  const is = howIs(call, live);
  return {
    ...{ id: call.callId, name: call.name, input: call.input, output: call.output, is },
    ...times,
    why:
      is === "failed" && call.name !== "bash" && why(call) !== FAILED ? `${why(call)}.` : undefined,
  };
}

/**
 * What the hub asks of a tool in words, one argument to a line (`askWords`, agent/lib/apps.ts), back as the
 * arguments: the Inbox has only those words. A line that goes on is indented, so none passes for another.
 */
export function inputIn(prompt: string): Record<string, string> | undefined {
  const [, ...lines] = prompt.split("\n");
  // The names that an app gave stand before an empty line, and only they do.
  const names = lines.indexOf("");
  const all: [string, string][] = [];
  for (const line of lines.slice(names + 1)) {
    const [, key, value] = /^([A-Z][\w .-]*): (.*)$/.exec(line) ?? [];
    const last = all.at(-1);
    if (key) all.push([key.toLowerCase().replaceAll(" ", "_"), value === "(empty)" ? "" : value]);
    else if (last && line.startsWith("  ")) last[1] += `\n${line.slice(2)}`;
    else return undefined;
  }
  return all.length ? Object.fromEntries(all) : undefined;
}
