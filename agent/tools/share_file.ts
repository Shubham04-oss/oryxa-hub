import { posix } from "node:path";
import { defineTool, toolOutput } from "eve/tools";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { SandboxUnavailable } from "#lib/cf-sandbox.ts";
import { counted } from "#lib/events.ts";
import { countIn, readShared, type SharedFile } from "#lib/shared-file.ts";
import { vmClient, vmFromEnv } from "#lib/vm.ts";

// Only to the person whose computer it is on, so it never asks. The web app draws its card from the
// result (web/src/file-card.tsx).
export default defineTool({
  description:
    "Give the person a file from /workspace in their cloud computer: a card with a Download button " +
    "in this chat. They cannot open paths on it, so call this for every file they asked for, and " +
    "again after you change one. One file at a time, up to 8 MB.",
  inputSchema: z.strictObject({
    path: z.string().trim().min(1).max(1024).describe("The file, inside /workspace."),
  }),
  label: {
    start: ({ path }) => `Getting ${posix.basename(path)} ready`,
    complete: ({ path }) => `Gave you ${posix.basename(path)}`,
  },
  execute: ({ path }, ctx): Promise<SharedFile> =>
    counted(
      ctx,
      "share_file",
      async () => {
        const steeredBy = ctx.session.auth.steeredBy;
        if (Array.isArray(steeredBy) && steeredBy.length > 0) {
          throw new Error("Refusing sandbox access during a steered turn.");
        }
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a cloud computer.");
        const settings = vmFromEnv();
        if (!settings) throw new SandboxUnavailable();
        const vm = vmClient(settings);
        const { file } = await readShared(vm, person, path, { signal: ctx.abortSignal });
        return { ...file, ...(await countIn(vm, person, file.path, ctx.abortSignal)) };
      },
      () => ({}),
    ),
  toModelOutput: ({ name }) =>
    toolOutput.text(
      `The person now has a card for ${JSON.stringify(name)} in this chat, with Download.`,
    ),
});
