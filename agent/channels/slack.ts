import { defaultSlackAuth, slackChannel } from "eve/channels/slack";
import { uploadPolicy } from "#lib/files.ts";
import { mayUseAgent } from "#lib/slack-access.ts";

export default slackChannel({
  uploadPolicy,
  onDirectMessage: (ctx, message) =>
    mayUseAgent(message, process.env.SLACK_TEAM_ID)
      ? { auth: defaultSlackAuth(message, ctx) }
      : null,
  // Direct messages only, until the team space exists.
  onAppMention: () => null,
  onMessage: () => null,
});
