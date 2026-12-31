// Asking the person's main agent from outside its chat: the small window under the Mac's menu bar icon,
// which has no page of a chat to send with.
import { hubFetch, isCode } from "./auth.ts";
import { mainChat, newChatId, touchChat } from "./chats.ts";
import { signedIn } from "./hub.ts";
import { answering, keptGone, keptLent, keptSeat, keptWork } from "./this-mac.ts";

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
    // One they had picked that is not offered any more: the hub is told, and refuses.
    const gone = keptGone(person);
    const seat = gone ?? answering({ seat: keptSeat(person), lent: keptLent(person) });
    await touchChat(id, text);
    const path = `/eve/v1/session${session ? `/${encodeURIComponent(session)}` : ""}`;
    try {
      await signedIn(() =>
        hubFetch(
          "POST",
          path,
          { message: text },
          {
            "x-oryxa-chat": id,
            ...(seat !== "cloud" && { "x-oryxa-seat": seat }),
            ...(!gone &&
              seat !== "cloud" &&
              keptWork(person) === "mac" && { "x-oryxa-work": "mac" }),
          },
        ),
      );
      return id;
    } catch (error) {
      // eve takes nothing more in that session, so it goes once more, in the chat's next one.
      if (session && !over && isCode(error, "session_not_active")) return say(session);
      throw error;
    }
  };
  return say();
}
