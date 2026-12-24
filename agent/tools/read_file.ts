import { defineTool } from "eve/tools";
import { type ReadFileToolOutput, readFile } from "eve/tools/read_file";
import { personOf } from "#lib/auth-person.ts";
import { resolveWorkspacePath, SandboxUnavailable } from "#lib/cf-sandbox.ts";
import { counted } from "#lib/events.ts";
import { vmFromEnv } from "#lib/vm.ts";

// Operates strictly inside the person's VM /workspace; auto-allowed on ask & do_anything.
export default defineTool({
  ...readFile,
  description:
    "Read a file inside /workspace in the person's cloud computer. Supports text files (with " +
    "line numbers and offset/limit paging), images (PNG, JPEG, GIF, WebP), and PDFs.",
  execute: (input, ctx): Promise<ReadFileToolOutput> =>
    counted(
      ctx,
      "read_file",
      async () => {
        const steeredBy = ctx.session.auth.steeredBy;
        if (Array.isArray(steeredBy) && steeredBy.length > 0) {
          throw new Error("Refusing sandbox access during a steered turn.");
        }
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a cloud computer.");
        if (!vmFromEnv()) throw new SandboxUnavailable();
        const filePath = resolveWorkspacePath(input.filePath);
        return (await readFile.execute({ ...input, filePath }, ctx)) as ReadFileToolOutput;
      },
      () => ({}),
    ),
});
