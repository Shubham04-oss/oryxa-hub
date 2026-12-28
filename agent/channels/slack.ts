import { defaultSlackAuth, slackChannel } from "eve/channels/slack";
import { mayAnswer, mayUseAgent } from "#lib/slack-access.ts";
import { VM_MAX_WRITE_BYTES } from "#lib/vm.ts";

export default slackChannel({
  uploadPolicy: { maxBytes: VM_MAX_WRITE_BYTES },
  onDirectMessage: (ctx, message) =>
    mayUseAgent(message, process.env.SLACK_TEAM_ID)
      ? { auth: defaultSlackAuth(message, ctx) }
      : null,
  onAnswers: (ctx) =>
    mayAnswer(ctx.slack, process.env.SLACK_TEAM_ID) ? { auth: ctx.defaultAuth } : null,
  // No `onStop`: without one, eve lets only the person a turn belongs to stop it.
  // Direct messages only, until the team space exists.
  onAppMention: () => null,
  onMessage: () => null,
});
