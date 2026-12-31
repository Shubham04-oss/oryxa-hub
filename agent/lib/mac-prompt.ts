// The durable workflow part of agent/tools/mac_prompt.ts. Kept in its own module with zero Node
// built-in imports so eve's workflow compiler bundles it cleanly.
import type { WorkflowToolContext } from "eve/tools";
import { createHook } from "eve/workflow";
import {
  describeMacPrompt,
  type MacPromptCancel,
  type MacPromptInput,
  type MacPromptOutcome,
  macPromptToken,
  parseMacPromptAnswer,
} from "#lib/mac-prompt-schema.ts";

/**
 * Waits durably for the person to answer a live-parked prompt from their Mac's Claude Code (or
 * Codex), while also listening for an out-of-band cancellation/completion from that Mac (such as
 * `control_cancel_request` or `elicitation_complete`).
 */
export async function runMacPrompt(
  input: MacPromptInput,
  ctx: WorkflowToolContext,
): Promise<MacPromptOutcome> {
  "use workflow";
  const token = macPromptToken(ctx.session.id, input.call);
  const cancel = createHook<MacPromptCancel>({ token });
  const controller = new AbortController();
  let cancelledByMac: MacPromptCancel | undefined;
  try {
    const conflict = await cancel.getConflict();
    if (!conflict) {
      void Promise.resolve(cancel).then(
        (signal) => {
          cancelledByMac = signal;
          controller.abort();
        },
        () => undefined,
      );
    }
    const request = describeMacPrompt(input.prompt, input.text);
    const answer = await ctx.ask(request, { signal: controller.signal });
    // eve docs: if the person's answer won the race against signal.abort(), status is "answered".
    if (answer.status === "answered") {
      return parseMacPromptAnswer(input.prompt, {
        optionId: answer.optionId,
        text: answer.text,
      });
    }
    if (cancelledByMac) {
      if (input.prompt.kind === "elicitation") {
        return {
          kind: "elicitation",
          action: cancelledByMac.reason === "completed" ? "accept" : "cancel",
        };
      }
      if (input.prompt.kind === "dialog") return { kind: "dialog", behavior: "cancelled" };
      return { kind: input.prompt.kind, status: "cancelled" };
    }
    if (input.prompt.kind === "elicitation") return { kind: "elicitation", action: "cancel" };
    if (input.prompt.kind === "dialog") return { kind: "dialog", behavior: "cancelled" };
    return { kind: input.prompt.kind, status: "cancelled" };
  } finally {
    cancel.dispose();
  }
}
