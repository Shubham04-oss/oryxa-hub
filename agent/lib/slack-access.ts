import type { SlackMessage } from "eve/channels/slack";

/** A valid signature proves Slack sent the event, not that the sender may use the agent. */
export function mayUseAgent(
  message: Pick<SlackMessage, "author" | "teamId" | "installationTeamId">,
  installedTeam: string | undefined,
): boolean {
  if (!installedTeam) return false;
  if (!message.author || message.author.isBot) return false;
  return (message.installationTeamId ?? message.teamId) === installedTeam;
}
