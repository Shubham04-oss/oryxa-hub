import { defineTool } from "eve/tools";
import { type WriteFileToolOutput, writeFile } from "eve/tools/write_file";
import { personOf } from "#lib/auth-person.ts";
import { resolveWorkspacePath, SandboxUnavailable } from "#lib/cf-sandbox.ts";
import { counted } from "#lib/events.ts";
import { vmFromEnv } from "#lib/vm.ts";

// Operates strictly inside the person's VM /workspace; auto-allowed on ask & do_anything.
export default defineTool({
  ...writeFile,
  description:
    "Write a file inside /workspace in the person's cloud computer, creating missing parent " +
    "directories and overwriting any existing file at that path. Prefer edit_file for targeted edits.",
  execute: (input, ctx): Promise<WriteFileToolOutput> =>
    counted(
      ctx,
      "write_file",
      async () => {
        const steeredBy = ctx.session.auth.steeredBy;
        if (Array.isArray(steeredBy) && steeredBy.length > 0) {
          throw new Error("Refusing sandbox access during a steered turn.");
        }
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a cloud computer.");
        if (!vmFromEnv()) throw new SandboxUnavailable();
        const filePath = resolveWorkspacePath(input.filePath);
        return (await writeFile.execute({ ...input, filePath }, ctx)) as WriteFileToolOutput;
      },
      () => ({}),
    ),
});
