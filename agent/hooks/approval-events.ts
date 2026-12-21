import type { InteractionOutcome } from "eve/events";
import { interaction } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { approvalEvent, publish } from "#lib/events.ts";

// An approval opening and settling becomes an event each; the audit log subscribes to the bus.
async function publishApproval(
  ctx: HookContext,
  interactionId: string,
  outcome?: InteractionOutcome,
) {
  try {
    const asked = interaction(ctx.view, interactionId);
    // Not silently: an approval missing from the view would be a lost event.
    if (!asked) throw Object.assign(new Error(), { name: "NotInView" });
    // Questions and sign-ins are not approvals; an approval is always about one call.
    if (asked.request.kind !== "approval" || !asked.call) return;
    await publish(
      approvalEvent({
        session: ctx.session.id,
        turn: asked.turnId,
        interactionId,
        tool: asked.call.name,
        outcome,
        attributes: ctx.session.auth.current?.attributes,
        now: ctx.now,
      }),
    );
  } catch (error) {
    // A hook that throws fails the turn; a lost event must not. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("approval event not built", { session: ctx.session.id, interactionId, name });
  }
}

export default defineHook({
  events: {
    "interaction.opened": (event, ctx) => publishApproval(ctx, event.data.interactionId),
    "interaction.settled": (event, ctx) =>
      publishApproval(ctx, event.data.interactionId, event.data.outcome),
  },
});
