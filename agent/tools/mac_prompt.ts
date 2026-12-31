import { defineDynamic, defineWorkflowTool } from "eve/tools";
import { seatOf } from "#lib/mac-model.ts";
import { runMacPrompt } from "#lib/mac-prompt.ts";
import { macPromptInputSchema } from "#lib/mac-prompt-schema.ts";

// Internal bridge tool for live-parked interactive prompts from the person's Mac (AskUserQuestion,
// ExitPlanMode, MCP Elicitation, CLI User Dialogs). Never offered to our cloud model, never offered
// to Claude Code's MCP list (excluded from FOR_MAC in agent/lib/tools.ts), and disabled on scheduled
// runs. Only `macModel` emits calls to it when Electron sends a validated `Up: prompt` event.
const macPrompt = defineWorkflowTool({
  description: "Internal hub bridge for interactive prompts from the person's Mac.",
  inputSchema: macPromptInputSchema,
  label: {
    start: () => "Waiting for your answer",
    complete: () => "Answered",
  },
  execute: runMacPrompt,
});

export default defineDynamic(({ session }) =>
  seatOf(session.auth.current) && session.schedule === undefined ? macPrompt : null,
);
