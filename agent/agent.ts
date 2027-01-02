import { defineAgent } from "eve";
import { createMaxStepsHarness, defineHarness } from "eve/experimental/harness";
import { defineDynamic } from "eve/models";
import { agentIn, sharedIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { filesHarness } from "#lib/files.ts";
import { macModel, pickedIn, seatOf, worksInCloud } from "#lib/mac-model.ts";
import { gatewayModel } from "#lib/model.ts";
import { oneBrowser, onlyPrepares, onlyTells, preparesOnly, tellsOnly } from "#lib/permission.ts";

export default defineAgent({
  // Resolved per call, at run time: the build must not need the gateway's settings.
  model: defineDynamic(({ session, turn }) => {
    const auth = session.auth.current;
    const app = seatOf(auth);
    // Asked of an app that is not offered: the cloud, which costs money, never steps in.
    if (turn && !app && auth?.attributes.mac_seat)
      throw new Error("an app that is not offered was asked");
    // Between turns eve only summarizes, which is no message to the Mac.
    if (!app || !turn) return gatewayModel(session.id);
    const person = personOf(auth);
    if (!person) throw new Error("a turn on a Mac belongs to a signed-in person");
    return macModel({
      ...{ person, agent: agentIn(auth), app, session: session.id, turn: turn.id },
      picked: pickedIn(auth),
      sharedChat: sharedIn(auth),
      browses: Boolean(auth?.attributes.mac_browser),
      files: auth?.attributes.mac_files !== undefined,
      noBrowser: auth?.attributes.no_browser !== undefined,
      cloud: worksInCloud(auth),
      // Nobody is there for an hourly look either.
      alone: session.schedule !== undefined || onlyPrepares(auth),
      tells: onlyTells(auth),
      prepares: onlyPrepares(auth),
    });
  }),
  approval: (ctx) => tellsOnly(ctx) ?? preparesOnly(ctx) ?? oneBrowser(ctx),
  // No shell or file tools by default: the agent gets only the tools this repository adds.
  defaultTools: false,
  experimental: {
    // eve has no limit of its own, so a reply stuck in a loop would go on spending. After these steps
    // it gets no more tools and is asked for its answer.
    harness: defineHarness([filesHarness, createMaxStepsHarness(200, { onExceed: "wrapUp" })]),
    workflow: {
      world: "@workflow/world-postgres",
      // Kept, so a fresh session can read the conversation it replaces after an eve upgrade.
      retention: "default",
    },
  },
});
