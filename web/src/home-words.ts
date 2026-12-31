// What Home says: a greeting, and one sentence made only of what the hub knows. How many things need the
// person, who works on what and how far that is, what is done, and when they are free. A part that nobody
// knows is left out, and the sentence still reads.
import { timeIn } from "./data/settings.ts";
import type { Today } from "./data/today.ts";
import { inWords, quoted, upper } from "./who.tsx";

/** A piece of it. `loud` is the point of the page; one that does something has a line under it. */
export type HomeWord = {
  text: string;
  loud?: true;
  /** `cards` shows or hides what stands on the right; `chat` opens that one, and has its agent's stamp. */
  does?: { what: "cards" } | { what: "chat"; id: string | null; agent: string };
};

export type AtWork = {
  /** The agent's id, and what it is called. */
  agent: string;
  name: string;
  /** The chat it works in. */
  chat: string | null;
  title?: string;
  progress?: { done: number; of: number };
};

export type HomeFacts = {
  now: number;
  /** The person's own, "" until they have one. */
  timeZone: string;
  /** What the person is called, all of it. */
  name?: string | null;
  /** The very first day, and what the main agent is called, if it has a name by now. */
  first?: { agent?: string };
  /** How many things wait for them; unset until the hub has said it. */
  needs?: number;
  working?: readonly AtWork[];
  /** What was done since last night, by its title. */
  done?: readonly { title: string }[];
  calendar?: Today["calendar"];
};

/** The first of their names, as one greets a person. */
export const firstName = (name?: string | null) => name?.trim().split(/\s+/)[0] || undefined;

/** By their own clock. The night still belongs to the evening. */
export function greetingAt(timeZone: string, now: number): string {
  const hour = Number(timeIn(timeZone, now).slice(0, 2));
  if (hour >= 5 && hour < 12) return "Good morning";
  return hour >= 12 && hour < 17 ? "Good afternoon" : "Good evening";
}

/** Six in the evening of the day before, by their own clock. */
export function lastNight(timeZone: string, now: number): number {
  const [hours, minutes] = timeIn(timeZone, now).split(":").map(Number);
  // ponytail: an hour off on the two days when the clocks change.
  return now - (hours + 6) * 3_600_000 - minutes * 60_000;
}

/** How far it is, from 0 to 1; unset where the job did not say. */
const share = ({ progress }: AtWork) =>
  progress && progress.of > 0 ? progress.done / progress.of : undefined;

/** The one that tells the most: a title and how far it is, then a title, then that it is at work at all. */
const telling = (one: AtWork) => (one.title ? 1 + (share(one) ?? 0) : 0);

function worksOn(one: AtWork): string {
  if (!one.title) return " is at work";
  const title = quoted(one.title);
  const far = share(one);
  if (!far || !one.progress) return ` works on ${title}`;
  if (far >= 1) return ` is finishing ${title}`;
  if (far >= 0.8) return ` has ${title} nearly done`;
  return ` is at ${one.progress.done} of ${one.progress.of} in ${title}`;
}

/** Whom the person has not named is "Your agent", which only begins a sentence with a capital. */
const midway = (name: string) => (name === "Your agent" ? "your agent" : name);

/** The parts of the sentence, each as it stands in the middle of one. */
function clauses(facts: HomeFacts): HomeWord[][] {
  const { working = [], done = [], calendar, now, timeZone } = facts;
  const all: HomeWord[][] = [];
  const [first, ...rest] = working.toSorted((a, b) => telling(b) - telling(a));
  if (first) {
    const does = { what: "chat" as const, id: first.chat, agent: first.agent };
    all.push([{ text: first.name, does }, { text: worksOn(first) }]);
    const others = new Map(rest.map((one) => [one.agent, one.name]));
    others.delete(first.agent);
    const [name] = others.values();
    if (others.size === 1) all.push([{ text: `${midway(name)} is at work too` }]);
    if (others.size > 1) all.push([{ text: `${inWords(others.size)} others are at work too` }]);
  } else if (done.length === 1) {
    all.push([{ text: `${quoted(done[0].title)} is done` }]);
  } else if (done.length) {
    all.push([{ text: `${inWords(done.length)} things are done since last night` }]);
  }
  const { free, next } = calendar ?? {};
  const time = (at: string) => timeIn(timeZone, Date.parse(at));
  if (free && Date.parse(free.until) > now) {
    const isNow = Date.parse(free.at) <= now;
    all.push([
      { text: `you are free ${isNow ? `until ${time(free.until)}` : `from ${time(free.at)}`}` },
    ]);
  } else if (next && Date.parse(next.at) > now) {
    all.push([{ text: `${quoted(next.title)} is at ${time(next.at)}` }]);
  }
  return all;
}

/** "a.", "a, and b.", "a, b, and c.", with a capital in front. */
function sentence(all: readonly HomeWord[][]): HomeWord[] {
  const words = all.flatMap((clause, at) => {
    const before = at === all.length - 1 ? ", and " : ", ";
    return at ? [{ text: before }, ...clause] : clause;
  });
  if (!words.length) return [];
  const [first, ...rest] = words;
  return [{ ...first, text: upper(first.text) }, ...rest, { text: "." }];
}

/** What is said in one voice is one piece. */
function joined(words: readonly HomeWord[]): HomeWord[] {
  const all: HomeWord[] = [];
  for (const word of words) {
    const last = all.at(-1);
    if (last && !last.does && !word.does && last.loud === word.loud) last.text += word.text;
    else all.push({ ...word });
  }
  return all;
}

const needsYou = (count: number) => {
  if (!count) return "Nothing needs you.";
  return `${upper(inWords(count))} ${count === 1 ? "thing needs" : "things need"} you.`;
};

export function homeWords(facts: HomeFacts): HomeWord[] {
  const { needs, first, now, timeZone } = facts;
  const name = firstName(facts.name);
  const greet = (hello: string): HomeWord => ({
    ...{ text: name ? `${hello}, ${name}. ` : `${hello}. `, loud: true },
  });
  const cards = { does: { what: "cards" as const } };
  if (first) {
    const who = first.agent ? `${first.agent}, your chief of staff` : "your chief of staff";
    return [
      greet("Welcome"),
      { text: `I am ${who}. Ask me for anything, or ` },
      { text: "start here.", ...cards },
    ];
  }
  const rest = sentence(clauses(facts));
  return joined([
    greet(greetingAt(timeZone, now)),
    ...(needs === undefined ? [] : [{ text: needsYou(needs), loud: true as const, ...cards }]),
    ...(needs !== undefined && rest.length ? [{ text: " " }] : []),
    ...rest,
  ]);
}
