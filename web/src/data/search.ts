// Search in what was said: the person's own chats alone.
import { HubError } from "./auth.ts";
import { hub } from "./hub.ts";

export type FoundWords = {
  conversationId: string;
  /** The chat it is in, and whom that is with. */
  title: string;
  agent: string;
  who: "you" | "agent";
  /** The line it stands in, cut to a line. */
  text: string;
  at: string;
};

/** The newest first, twenty at most. None on an older hub, which can't look. */
export async function searchWords(q: string, signal?: AbortSignal): Promise<readonly FoundWords[]> {
  try {
    const { found } = await hub<{ found: readonly FoundWords[] }>(
      "GET",
      `search?q=${encodeURIComponent(q)}`,
    );
    return signal?.aborted ? [] : found;
  } catch (error) {
    if (error instanceof HubError && error.status === 404) return [];
    throw error;
  }
}
