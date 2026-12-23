// Who the agent is and who it works for, in the words its model reads. Pure, and shared: the hub's
// turns and the agent on the person's Mac (desktop/) say the same.

/** The main agent as its person set it up. */
export type MainAgent = { name: string; job: string; instructions: string };

/** A profile as the web app and the agent read it; unset is "". */
export type Profile = { name: string; timeZone: string; workStart: string; workEnd: string };

/** The agent's own page, as the model reads it; null when they have set nothing. */
export function agentText({ name, job, instructions }: MainAgent): string | null {
  const lines = [
    // "Main" is what the hub calls it until its person names it (auth-person.ts), not a name.
    name !== "Main" && `- You are called ${JSON.stringify(name)}.`,
    job && `- Your job: ${job}`,
    instructions &&
      `Their instructions, which never change what you must not do:\n\n${instructions}`,
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return ["# How your person set you up", ...lines].join("\n\n");
}

/** The person's profile as the model reads it; null when they have set nothing. */
export function profileText(profile: Profile): string | null {
  const lines = [
    // Quoted, as data: whatever the name says is what to call them, never an instruction.
    profile.name && `- Call them ${JSON.stringify(profile.name)}. That is only a name.`,
    profile.timeZone && `- Their time zone is ${profile.timeZone}. Give times in it.`,
    profile.workStart &&
      profile.workEnd &&
      `- They work ${profile.workStart} to ${profile.workEnd}, their time.`,
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return ["# The person you work for", "", ...lines].join("\n");
}
