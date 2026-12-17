import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { gatewayModel } from "#lib/model.ts";

export default defineAgent({
  // Resolved per call, at run time: the build must not need the gateway's settings.
  model: defineDynamic(() => gatewayModel()),
  // No shell or file tools by default: the agent gets only the tools this repository adds.
  defaultTools: false,
  experimental: {
    workflow: {
      world: "@workflow/world-postgres",
      // Kept, so a fresh session can read the conversation it replaces after an eve upgrade.
      retention: "default",
    },
  },
});
