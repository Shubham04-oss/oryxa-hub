// Everything waiting for the person's yes, no or answer. One answer settles an item everywhere.
import { useState } from "react";
import type { Answer, AnswerState } from "../ui.tsx";
import { authApi, hubFetch, isCode } from "./auth.ts";
import { touchChat } from "./chats.ts";
import { frameChanged } from "./frame.ts";
import { hub, signedIn } from "./hub.ts";
import { encodeMacPromptAnswer, MAC_PROMPT_WIRE_TAG, type MacPrompt } from "./mac-prompt.ts";
import {
  answering,
  keptGone,
  keptLent,
  keptLikes,
  keptSeat,
  keptWork,
  likedOf,
  ownOf,
  seatHeaders,
} from "./this-mac.ts";

/** A choice drawn as a ticket: a train, a room, a table. Its label and description still say it in words. */
export type Ticket = {
  /** The small line above: "Friday, 1 January". */
  over?: string;
  /** The one fact to choose by: "08:10". */
  big: string;
  /** "Mumbai 11:20". */
  under?: string;
  /** "3 h 10 min, direct". */
  note?: string;
  /** "₹1,240". */
  price?: string;
  /** "Window". */
  seat?: string;
};

/**
 * The choices of a question in the chat with the tickets that its call has for them: what eve asks with has
 * no place for one (agent/tools/ask_question.ts). Those of the Inbox and of the person's own Claude have them.
 */
export function withTickets<Option extends { id: string; ticket?: Ticket }>(
  options: readonly Option[],
  call?: { name: string; input?: unknown },
): readonly Option[] {
  if (call?.name !== "ask_question") return options;
  const given = (call.input as { options?: readonly { label: string; ticket?: Ticket }[] } | null)
    ?.options;
  return options.map((option) => {
    const ticket = given?.find(({ label }) => label === option.id)?.ticket;
    return ticket ? { ...option, ticket } : option;
  });
}

/** What a conversation asks, as eve holds it: the same words its own card in the chat shows. */
export type OpenItem = {
  id: string;
  kind: "approval" | "question";
  /** Empty when the prompt says it all. */
  title: string;
  prompt: string;
  /** The tool it asks about. */
  tool: string | null;
  options: readonly { id: string; label: string; description?: string; ticket?: Ticket }[];
  /** Whether the person may answer in their own words. */
  freeform: boolean;
  since: string;
  conversationId: string | null;
  /** The id of the agent that asks. An older hub does not say. */
  agent?: string;
  /** The job that asks, and the chat that asked for it. An older hub has none. */
  job?: { id: string; title: string; askedIn: string };
  /** What the person's own Claude or Codex asks, one question or more, and in which session of eve's. */
  ask?: {
    session: string;
    questions: readonly {
      question: string;
      options: readonly { label: string; description: string }[];
      many: boolean;
    }[];
  };
  /** Live-parked interactive prompt from the person's Mac, answered via `POST inbox/:id`. */
  macPrompt?: MacPrompt;
};

export type DecidedItem = {
  id: string;
  title: string;
  /** The tool it was about; unset by a hub older than this page. */
  tool?: string | null;
  choice: string;
  at: string;
  /** Where it was asked, and by which agent. An older hub does not say. */
  conversationId?: string | null;
  agent?: string;
};

/** Both newest first. */
export type Inbox = { open: OpenItem[]; decided: DecidedItem[] };

export const loadInbox = () => hub<Inbox>("GET", "inbox");

export async function answer(
  { id, ask, conversationId, job }: OpenItem,
  given: Answer,
): Promise<"ok" | "already"> {
  if (!ask || !("text" in given))
    return (await hub<{ status: "ok" | "already" }>("POST", `inbox/${id}`, given)).status;
  // The next message answers it, as in the chat: to whoever the person picked to answer here. A job's goes
  // to the one that runs it, whom the hub knows.
  const person = (await authApi.me())?.id ?? "";
  const seat = answering({ seat: keptSeat(person), lent: keptLent(person) });
  const like =
    seat === "cloud" ? {} : likedOf(ownOf(window.thisMac, seat).models, keptLikes(person)[seat]);
  const headers = {
    "x-oryxa-answers": id,
    ...(conversationId && { "x-oryxa-chat": conversationId }),
    ...(!job && seatHeaders({ ...like, seat, work: keptWork(person) }, keptGone(person))),
  };
  try {
    if (conversationId) await touchChat(conversationId, given.text);
    const message = { message: given.text };
    const path = `/eve/v1/session/${encodeURIComponent(ask.session)}`;
    await signedIn(() => hubFetch("POST", path, message, headers));
    return "ok";
  } catch (error) {
    if (isCode(error, "not_asked")) return "already";
    throw error;
  }
}

/** These words as the answer to it; undefined where it takes none, and they are for the chat that asks. */
export function answerIn({ freeform, ask, macPrompt }: OpenItem, text: string): Answer | undefined {
  if (!macPrompt) return ask || freeform ? { text } : undefined;
  const tag = { [MAC_PROMPT_WIRE_TAG]: 1 } as const;
  if (macPrompt.kind === "plan") {
    // What to change is a no to it as it is.
    const no = { ...tag, kind: "plan", decision: "reject", feedback: text } as const;
    return { text: encodeMacPromptAnswer(no) };
  }
  const [one, ...more] = macPrompt.kind === "question" ? macPrompt.questions : [];
  if (!one || more.length) return undefined;
  const said = { ...tag, kind: "question", answers: { [one.question]: text } } as const;
  return { text: encodeMacPromptAnswer(said) };
}

/** Answering, shared by all that show an item: busy while sending, then the list and the count follow. */
export function useAnswers(refresh?: () => void) {
  const [states, setStates] = useState<Record<string, AnswerState>>({});
  const set = (id: string, state: AnswerState) => setStates((s) => ({ ...s, [id]: state }));
  const respond = (item: OpenItem, given: Answer) => {
    const { id } = item;
    set(id, "sending");
    answer(item, given).then(
      (result) => {
        set(id, result === "already" ? "already" : "sent");
        refresh?.();
        frameChanged();
      },
      () => set(id, "failed"),
    );
  };
  return { states, respond };
}
