import { defineDynamic, defineInstructions } from "eve/instructions";
import { personOf } from "#lib/auth-person.ts";
import { saidBefore } from "#lib/main-chat.ts";

// What was said in a chat before it went on in this session (`LASTS`, main-chat.ts). Read once for the
// session, and kept in its history: the person's next messages come after it.
export default defineDynamic(async (ctx) => {
  const { id, auth } = ctx.session;
  const person = personOf(auth.current);
  if (!person) return null;
  // Caught out here, so one that could not be read is tried again with the next call and not kept as none.
  const content = await ctx
    .memo(["before", id], () => saidBefore(person, id))
    .catch((error: unknown) => {
      const name = error instanceof Error ? error.name : typeof error;
      console.error("earlier session not read", { session: id, error: name });
      return null;
    });
  return content ? defineInstructions({ role: "user", content }) : null;
});
