import { defineTool, toolOutput } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { resolveWorkspacePath, SandboxUnavailable, WORKSPACE_ROOT } from "#lib/cf-sandbox.ts";
import { counted } from "#lib/events.ts";
import { askFirst, onlyTheRequester } from "#lib/permission.ts";
import { vmClient, vmFromEnv } from "#lib/vm.ts";

const MAX_STREAM_CHARS = 50_000;
const COMMAND_TIMEOUT_MS = 120_000;

type BashInput = {
  command: string;
  cwd?: string;
  network?: boolean;
};

export type BashOutput = {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut?: boolean;
};

/** Offline commands run inside the person's isolated VM without asking; networked commands follow `askFirst`. */
export const askForNetworkedBash: ApprovalPolicy<BashInput> = async (ctx) => {
  if (!personOf(ctx.session.auth.current)) {
    return { type: "denied", reason: "Only a signed-in person's agent can run commands." };
  }
  if (ctx.toolInput?.network !== true) return "not-applicable";
  return askFirst(ctx as Parameters<typeof askFirst>[0]);
};

function cap(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_STREAM_CHARS) return { text, truncated: false };
  return { text: text.slice(-MAX_STREAM_CHARS), truncated: true };
}

export default defineTool({
  description:
    "Run a bash command inside the person's isolated cloud computer (/workspace). Commands run " +
    "offline by default without network access. Set network: true only when the command needs " +
    "outbound internet access: its home folder is empty and read-only, so keep what it needs in " +
    "/workspace. A command is stopped after 2 minutes: split longer work.",
  inputSchema: z.strictObject({
    command: z
      .string()
      .min(1)
      .max(20_000)
      .describe("The bash command to run in the cloud computer."),
    cwd: z
      .string()
      .trim()
      .min(1)
      .max(1024)
      .optional()
      .describe("Working directory inside /workspace. Defaults to /workspace."),
    network: z
      .boolean()
      .optional()
      .describe(
        "Set true only when the command needs outbound internet access. Defaults to false (offline).",
      ),
  }),
  label: {
    start: ({ network }) => (network ? "Running a networked command" : "Running a command"),
    complete: ({ network }) => (network ? "Ran a networked command" : "Ran a command"),
  },
  approval: {
    request: askForNetworkedBash,
    response: onlyTheRequester,
    prompt: ({ input }) =>
      `Run this networked command in your cloud computer` +
      (input.cwd ? ` (in ${input.cwd})` : "") +
      `?\n${input.command}`,
  },
  execute: (input, ctx): Promise<BashOutput> =>
    counted(
      ctx,
      "bash",
      async () => {
        const steeredBy = ctx.session.auth.steeredBy;
        if (Array.isArray(steeredBy) && steeredBy.length > 0) {
          throw new Error("Refusing sandbox access during a steered turn.");
        }
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a cloud computer.");
        const settings = vmFromEnv();
        if (!settings) throw new SandboxUnavailable();

        const cwd = input.cwd ? resolveWorkspacePath(input.cwd) : WORKSPACE_ROOT;
        const runOffline = async () => {
          const sandbox = await ctx.getSandbox();
          // Counted from here, so waking the computer takes nothing from the command's time.
          const limit = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
          const result = await sandbox.run({
            command: input.command,
            workingDirectory: cwd,
            signal: AbortSignal.any([ctx.abortSignal, limit]),
          });
          // eve's sandbox only gives the exit code of a killed command, not that the limit killed it.
          const timedOut = limit.aborted && !ctx.abortSignal.aborted && result.exitCode !== 0;
          return { ...result, timedOut };
        };
        // For networked commands, let the daemon enforce COMMAND_TIMEOUT_MS while vmClient's fetch
        // timeout sits 10s higher so partial stdout/stderr + timedOut: true return cleanly.
        const raw: {
          exitCode: number;
          stdout: string;
          stderr: string;
          truncated?: boolean;
          timedOut?: boolean;
        } =
          input.network === true
            ? await vmClient(settings).exec(person, {
                command: input.command,
                cwd,
                network: "online",
                timeoutMs: COMMAND_TIMEOUT_MS,
                signal: ctx.abortSignal,
              })
            : await runOffline();

        const stdout = cap(raw.stdout);
        const stderr = cap(raw.stderr);
        return {
          exitCode: raw.exitCode,
          stdout: stdout.text,
          stderr: stderr.text,
          truncated: stdout.truncated || stderr.truncated || Boolean(raw.truncated),
          ...(raw.timedOut ? { timedOut: true } : {}),
        };
      },
      () => ({}),
    ),
  toModelOutput(output) {
    const parts: string[] = [];
    if (output.stdout) parts.push(output.stdout);
    if (output.stderr) parts.push(`[stderr]\n${output.stderr}`);
    if (parts.length === 0) parts.push("(no output)");
    if (output.truncated) parts.push("[output truncated]");
    if (output.timedOut) parts.push("[stopped after 2 minutes, the longest a command may run]");
    if (output.exitCode !== 0) {
      parts.push(`[exit code: ${output.exitCode}]`);
      return toolOutput.errorText(parts.join("\n"));
    }
    return toolOutput.text(parts.join("\n"));
  },
});
