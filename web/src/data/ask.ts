// Asking the person's main agent from outside its chat: the small window under the Mac's menu bar icon,
// which has no page of a chat to send with.
import { hubFetch, isCode } from "./auth.ts";
import { chatHeaders, mainChat, newChatId, touchChat } from "./chats.ts";
import { signedIn } from "./hub.ts";
import { keptHeaders } from "./this-mac.ts";

/**
 * Says it in the main chat, to whoever the person picked to answer, and gives the chat's id. An older hub
 * has no main chat: there it begins a new one. Rejects when it did not go.
 * ponytail: eve has it join a reply that another of their picks is writing; only the chat's own page stops
 * that one first.
 */
export async function askMain(person: string, text: string): Promise<string> {
  const say = async (over?: string): Promise<string> => {
    const main = await mainChat(over);
    const id = main?.id ?? newChatId();
    const session = main?.session?.sessionId;
    await touchChat(id, text);
    const path = `/eve/v1/session${session ? `/${encodeURIComponent(session)}` : ""}`;
    try {
      await signedIn(() =>
        hubFetch("POST", path, { message: text }, { ...chatHeaders(id), ...keptHeaders(person) }),
      );
      return id;
    } catch (error) {
      // eve takes nothing more in that session, which is over or of a version before this one, so it goes
      // once more, in the chat's next one.
      const isOver = ["session_not_active", "session_stranded"].some((code) => isCode(error, code));
      if (session && !over && isOver) return say(session);
      throw error;
    }
  };
  return say();
}
