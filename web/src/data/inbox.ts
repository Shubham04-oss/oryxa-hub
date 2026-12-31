// Everything waiting for the person's yes, no or answer. One answer settles an item everywhere.
import { useState } from "react";
import type { Answer, AnswerState } from "../ui.tsx";
import { authApi, hubFetch, isCode } from "./auth.ts";
import { touchChat } from "./chats.ts";
import { frameChanged } from "./frame.ts";
import { hub, signedIn } from "./hub.ts";
import { answering, keptLent, keptSeat, keptWork } from "./this-mac.ts";

/** What a conversation asks, as eve holds it: the same words its own card in the chat shows. */
export type OpenItem = {
  id: string;
  kind: "approval" | "question";
  /** Empty when the prompt says it all. */
  title: string;
  prompt: string;
  /** The tool it asks about. */
  tool: string | null;
  options: readonly { id: string; label: string; description?: string }[];
  /** Whether the person may answer in their own words. */
  freeform: boolean;
  since: string;
  conversationId: string | null;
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
};

export type DecidedItem = {
  id: string;
  title: string;
  /** The tool it was about; unset by a hub older than this page. */
  tool?: string | null;
  choice: string;
  at: string;
};

/** Both newest first. */
export type Inbox = { open: OpenItem[]; decided: DecidedItem[] };

export const loadInbox = () => hub<Inbox>("GET", "inbox");

export async function answer(
  { id, ask, conversationId, job }: OpenItem,
  given: Answer,
): Promise<"ok" | "already"> {
  // A job answers to whoever runs it, whatever is picked here: only the hub knows who that is.
  if (job || !ask || !("text" in given))
    return (await hub<{ status: "ok" | "already" }>("POST", `inbox/${id}`, given)).status;
  // The next message answers it, as in the chat: to whoever the person picked to answer here.
  const person = (await authApi.me())?.id ?? "";
  const seat = answering({ seat: keptSeat(person), lent: keptLent(person) });
  const headers = {
    "x-oryxa-answers": id,
    ...(conversationId && { "x-oryxa-chat": conversationId }),
    ...(seat !== "cloud" && { "x-oryxa-seat": seat }),
    ...(seat !== "cloud" && keptWork(person) === "mac" && { "x-oryxa-work": "mac" }),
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

/**
 * Answering, shared by all that show an item: busy while sending, then the list and the count follow.
 * `done` once it has its answer, from here or from elsewhere.
 */
export function useAnswers(done: (item: OpenItem) => void) {
  const [states, setStates] = useState<Record<string, AnswerState>>({});
  const set = (id: string, state: AnswerState) => setStates((s) => ({ ...s, [id]: state }));
  const respond = (item: OpenItem, given: Answer) => {
    const { id } = item;
    set(id, "sending");
    answer(item, given).then(
      (result) => {
        set(id, result === "already" ? "already" : "sent");
        done(item);
        frameChanged();
      },
      () => set(id, "failed"),
    );
  };
  return { states, respond };
}
