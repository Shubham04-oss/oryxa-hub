// A `mail` block of a reply: what in the person's mail needs them, for cards. The agent wrote it from what
// others wrote (agent/lib/about.ts), so it is read as plain text, and nothing else in it is kept.
import { words } from "../chart.tsx";

export type Mail = {
  from: string;
  /** The sender's own address. An agent of an older hub does not say it. */
  address?: string;
  /** As the agent says it: "10:42", "Yesterday". */
  at?: string;
  /** What it wants of them: "They hold the corner room for you". */
  needs: string;
  /** What a click is for: words back, or only to see it. */
  act: "answer" | "look";
  /** Until when, if the mail says so: "Until noon". */
  by?: string;
};
export type Mails = {
  /** The most urgent first. */
  mails: readonly Mail[];
  /** How many can wait, and what those are. */
  rest?: { count: number; what: string };
};

const MOST = 6;
const read = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

/** What a block says, or nothing where it has no mail: it then shows as the text that it is. */
export function mailsIn(raw: string): Mails | undefined {
  const { mails, rest, about } = Object(read(raw));
  const all = (Array.isArray(mails) ? mails : []).flatMap((one): Mail[] => {
    const { from, address, at, needs, do: act, by } = Object(one);
    const [who, wants, when, until] = [words(from, 60), words(needs), words(at, 24), words(by, 40)];
    const its = words(address, 254);
    if (!who || !wants) return [];
    return [
      {
        ...{ from: who, needs: wants, act: act === "answer" ? act : "look" },
        ...(its && { address: its }),
        ...(when && { at: when }),
        ...(until && { by: until }),
      },
    ];
  });
  if (!all.length) return undefined;
  // One that is left out here is still a mail of theirs, so it is counted.
  const count = (Number.isSafeInteger(rest) && rest > 0 ? rest : 0) + all.slice(MOST).length;
  return {
    mails: all.slice(0, MOST),
    ...(count > 0 && { rest: { count, what: words(about, 200) } }),
  };
}

/** What a click on a card's button puts into the message box, for the person to finish or send. */
export const saysOf = ({ from, act }: Mail) =>
  act === "answer" ? `Tell ${from} ` : `Show me the mail from ${from}`;
