import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { kindOf } from "#lib/apps.ts";
import { publish, toolEvent } from "#lib/events.ts";

// A connected app's call becomes `tool.used`, as the hub's own tools publish it themselves
// (`counted`): which tool, how it ended and how long it took, never what was asked or answered.
export default defineHook({
  events: {
    async "call.settled"(event, ctx) {
      const { callId } = event.data;
      try {
        const settled = call(ctx.view, callId);
        // The hub's own tools count themselves.
        if (!settled || !kindOf(settled.name)) return;
        // Refused, or stopped, perhaps before it ran: not a use. Its approval is an event already.
        if (settled.outcome !== "completed" && settled.outcome !== "failed") return;
        // Composio can answer a call the app refused as one that worked, with `successful: false`.
        const output = settled.output as { successful?: unknown } | null | undefined;
        const ok = settled.outcome === "completed" && output?.successful !== false;
        const ended = settled.endedAt ?? ctx.now.toISOString();
        await publish(
          toolEvent({
            session: ctx.session.id,
            turn: settled.turnId ?? ctx.session.turn.id,
            callId,
            tool: settled.name,
            outcome: ok ? "ok" : "failed",
            sizes: {},
            // Wall time from when the model asked, including any wait for the person's yes.
            durationMs: Date.parse(ended) - Date.parse(settled.startedAt ?? ended),
            attributes: ctx.session.auth.current?.attributes,
            now: ctx.now,
          }),
        );
      } catch (error) {
        // A hook that throws fails the turn; a lost event must not. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("app event not built", { session: ctx.session.id, id: callId, name });
      }
    },
  },
});
