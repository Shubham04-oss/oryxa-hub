import type { SlackAnswerContext, SlackMessage } from "eve/channels/slack";

/**
 * Whether the sender may use the agent: a person of the workspace it is installed in. A valid
 * signature proves only that Slack sent the event, and in a conversation two companies share, Slack
 * sends us what the other one's people write too.
 */
// ponytail: one workspace id. A company on Enterprise Grid has several, and its people in the others
// are refused; compare with a list once one of them installs it.
export function mayUseAgent(
  message: Pick<SlackMessage, "author" | "teamId" | "installationTeamId" | "raw">,
  installedTeam: string | undefined,
): boolean {
  if (!installedTeam) return false;
  if (!message.author || message.author.isBot) return false;
  if ((message.installationTeamId ?? message.teamId) !== installedTeam) return false;
  // The sender's own workspace: eve's `teamId` can be the one that received the message.
  return (message.raw.user_team ?? message.raw.team) === installedTeam;
}

/** The same for a click on a card: for one, eve's `teamId` is the workspace of who clicked. */
export function mayAnswer(
  slack: Pick<SlackAnswerContext["slack"], "teamId">,
  installedTeam: string | undefined,
): boolean {
  return Boolean(installedTeam) && slack.teamId === installedTeam;
}
