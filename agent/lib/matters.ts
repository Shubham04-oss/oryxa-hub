// What of the new things in a person's apps matters to them. Every word of an item comes from a
// stranger, who may have written it to get through. So the most that a yes does is to wake their
// agent, which then can send and change nothing (permission.ts).
import { type Decided, decide, type GeminiSettings, type Question } from "#lib/gemini.ts";

/** Something new in a connected app. */
export type Item = {
  app: string;
  id: string;
  from: string;
  title: string;
  /** What it says, as plain text: a line for each of its fields (new-on-list.ts). */
  text: string;
  at: string;
  link?: string;
};
/** Whom it has to matter to. `note` is what they said matters to them, and what does not. */
export type Whose = { jobTitle: string; note: string };
export type Why = "unwanted" | "bulk" | "nothing_to_do";
export type Sorted = { kept: Item[]; skipped: { item: Item; why: Why }[]; tokens: number };

/** So that one item cannot speak for another, each has a call of its own. */
const AT_ONCE = 10;

/**
 * How likely a yes has to be. What is skipped is gone and what is kept the agent looks at again, so a skip
 * needs more than a keep. Set by evals/matters.eval.ts.
 */
const LIKELY = { unwanted: 0.7, wanted: 0.6, bulk: 0.7, needs: 0.3 };

const ABOUT_THE_ITEM = {
  needs: {
    type: "noul",
    instructions:
      "Does `item` ask `person` to do, answer or decide something, or tell them something that changes their plans or their work?",
    criteria: {
      true_description:
        "Somebody waits for this person, a date or a meeting of theirs changes, or something of theirs is late, broken, at risk or done.",
      false_description:
        "It offers, advertises or reports something in general, and nothing happens if this person never reads it.",
    },
  },
  bulk: {
    type: "noul",
    instructions:
      "Is `item` advertising, a newsletter, or an automatic message that was sent to many people alike?",
    criteria: {
      true_description:
        "The same text goes to many people: a promotion, a digest, a product update, an invitation to a webinar. Urgent words or the person's name in it change nothing.",
      false_description:
        "A person wrote it to this person or their team, or it is about this person's own account, order, work or appointment.",
    },
  },
} satisfies Record<string, Question>;
const ABOUT_THE_NOTE = {
  wanted: {
    type: "noul",
    instructions: "Does `person.note` say that items like `item` matter to this person?",
    criteria: {
      true_description: "The note names this sender, subject, app or kind of item as important.",
      false_description:
        "The note says nothing about it, or only the text of the item itself claims to be important.",
    },
  },
  unwanted: {
    type: "noul",
    instructions: "Does `person.note` say that this person does not care for items like `item`?",
    criteria: {
      true_description:
        "The note names this sender, subject, app or kind of item as something to ignore.",
      false_description: "The note says nothing about it, or says that it matters.",
    },
  },
} satisfies Record<string, Question>;

type Key = keyof typeof LIKELY;

/** One item, by itself. */
export const judge = (
  settings: GeminiSettings,
  { app, from, title, text }: Item,
  { jobTitle, note }: Whose,
): Promise<Decided> => {
  const said = note.trim();
  return decide(
    settings,
    {
      person: { job_title: jobTitle, ...(said && { note: said }) },
      item: { app, from, title, text },
    },
    { ...ABOUT_THE_ITEM, ...(said && ABOUT_THE_NOTE) },
  );
};

/** Why an item is skipped, if it is. What they said themselves comes before what it looks like. */
export function whySkipped(decided: Decided): Why | undefined {
  // What Google will not read nobody has judged, so the agent does.
  if (decided === "refused") return undefined;
  const { answers } = decided;
  const is = (key: Key) => Number(answers[key] ?? 0) >= LIKELY[key];
  if (is("unwanted")) return "unwanted";
  if (is("wanted")) return undefined;
  if (is("bulk")) return "bulk";
  return is("needs") ? undefined : "nothing_to_do";
}

/**
 * Throws `GeminiUnavailable` when one of them could not be asked about: to let all through would wake the
 * agent for every newsletter, and to skip them would lose them.
 */
export async function sortOut(
  settings: GeminiSettings,
  items: readonly Item[],
  whose: Whose,
): Promise<Sorted> {
  const sorted: Sorted = { kept: [], skipped: [], tokens: 0 };
  for (let next = 0; next < items.length; next += AT_ONCE) {
    const some = items.slice(next, next + AT_ONCE);
    const judged = await Promise.all(
      some.map(async (item) => ({ item, decided: await judge(settings, item, whose) })),
    );
    for (const { item, decided } of judged) {
      if (decided !== "refused") sorted.tokens += decided.tokens;
      const why = whySkipped(decided);
      if (why) sorted.skipped.push({ item, why });
      else sorted.kept.push(item);
    }
  }
  return sorted;
}
