import { defineTool } from "eve/tools";
import { type EditFileToolOutput, editFile } from "eve/tools/edit_file";
import { personOf } from "#lib/auth-person.ts";
import { resolveWorkspacePath, SandboxUnavailable } from "#lib/cf-sandbox.ts";
import { counted } from "#lib/events.ts";
import { vmFromEnv } from "#lib/vm.ts";

// Operates strictly inside the person's VM /workspace; auto-allowed on ask & do_anything.
export default defineTool({
  ...editFile,
  description:
    "Edit a file inside /workspace in the person's cloud computer using exact text replacement. " +
    "Every edits[].oldText must match a unique, non-overlapping region of the original file.",
  execute: (input, ctx): Promise<EditFileToolOutput> =>
    counted(
      ctx,
      "edit_file",
      async () => {
        const steeredBy = ctx.session.auth.steeredBy;
        if (Array.isArray(steeredBy) && steeredBy.length > 0) {
          throw new Error("Refusing sandbox access during a steered turn.");
        }
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a cloud computer.");
        if (!vmFromEnv()) throw new SandboxUnavailable();
        const path = resolveWorkspacePath(input.path);
        return (await editFile.execute({ ...input, path }, ctx)) as EditFileToolOutput;
      },
      () => ({}),
    ),
});
