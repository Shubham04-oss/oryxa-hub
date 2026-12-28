// Custom eve sandbox provider backed by per-person Cloudflare Container VMs.
// Enforces verified-session principal binding on both start() and resume(), and preserves
// the person's shared VM across turns and session ends.
import { posix } from "node:path";
import type { SandboxProcess } from "eve/sandbox";
import {
  defineSandboxProvider,
  SANDBOX_AGENT_ENV,
  type SandboxConnection,
  type SandboxPrepareContext,
  type SandboxSessionContext,
} from "eve/sandbox/provider";
import { type Person, personOf } from "#lib/auth-person.ts";
import { fileStored, isSentFile } from "#lib/files.ts";
import { PageRefused } from "#lib/read-page.ts";
import {
  type VmClient,
  type VmSettings,
  VmUnavailable,
  vmClient,
  vmFromEnv,
  vmIdFor,
} from "#lib/vm.ts";

/** The cloud computer is not set up on this hub: HUB_SANDBOX_URL is unset, as under `eve dev`. */
export class SandboxUnavailable extends Error {
  override name = "SandboxUnavailable";
  constructor(message = "The cloud computer is not set up on this hub.") {
    super(message);
  }
}

/** A tool tried to read, write, edit, or change directory outside `/workspace`. */
export class SandboxPathRefused extends PageRefused {
  override name = "SandboxPathRefused";
}

export const WORKSPACE_ROOT = "/workspace";

/**
 * Resolves a caller-supplied path against `/workspace` and refuses anything outside it, including
 * `~`, `$HOME`, NUL bytes, and `..` traversals.
 */
export function resolveWorkspacePath(rawPath: string, root = WORKSPACE_ROOT): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new SandboxPathRefused("File path must stay inside /workspace.");
  }
  if (/^(?:~|\$HOME|\$\{HOME\})(?:\/|$)/.test(trimmed)) {
    throw new SandboxPathRefused("File path must stay inside /workspace.");
  }
  const normalizedRoot = posix.resolve(root);
  const resolved = posix.resolve(normalizedRoot, trimmed);
  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}/`)) {
    throw new SandboxPathRefused("File path must stay inside /workspace.");
  }
  return resolved;
}

export type CloudflareSandboxEnvironmentOptions = {
  /** Override environment settings (primarily for tests); defaults to `vmFromEnv()`. */
  readonly settings?: VmSettings;
};

export type CloudflareSandboxOpenOptions = {
  /** Command network mode inside the VM; defaults to `"offline"`. */
  readonly network?: "offline" | "online";
};

export type CloudflareSandboxArtifact = {
  readonly version: 1;
};

export type CloudflareSandboxState = {
  readonly orgId: string;
  readonly personId: string;
  readonly vmId: string;
  readonly network: "offline" | "online";
};

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function resolveSettings(options: CloudflareSandboxEnvironmentOptions): VmSettings {
  const settings = options.settings ?? vmFromEnv();
  if (!settings) {
    throw new VmUnavailable("Cloudflare Sandbox VM is not configured on this hub.");
  }
  return settings;
}

/** Resolves the verified signed-in person and refuses unverified or steered callers. */
function verifiedCaller(ctx: SandboxSessionContext): Person {
  const steeredBy = ctx.session.auth.steeredBy;
  if (Array.isArray(steeredBy) && steeredBy.length > 0) {
    throw new Error("Refusing sandbox access during a steered turn.");
  }
  const person = personOf(ctx.session.auth.current);
  if (!person) {
    throw new Error("CloudflareSandbox requires a verified signed-in person.");
  }
  return person;
}

function validateState(state: unknown): CloudflareSandboxState {
  if (!state || typeof state !== "object") {
    throw new Error("Invalid CloudflareSandbox session state.");
  }
  const candidate = state as Record<string, unknown>;
  const { orgId, personId, vmId, network } = candidate;
  if (
    typeof orgId !== "string" ||
    typeof personId !== "string" ||
    typeof vmId !== "string" ||
    !ID_PATTERN.test(orgId) ||
    !ID_PATTERN.test(personId) ||
    (network !== "offline" && network !== "online")
  ) {
    throw new Error("Malformed CloudflareSandbox session state.");
  }
  if (vmId !== vmIdFor({ orgId, personId })) {
    throw new Error("CloudflareSandbox session state vmId mismatch.");
  }
  return { orgId, personId, vmId, network };
}

function sanitizeSessionTempDir(sessionId: string): string | null {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 96);
  return safe ? `/tmp/.eve/sessions/${safe}` : null;
}

function createConnection(
  client: VmClient,
  person: Person,
  network: "offline" | "online",
  session: string,
): SandboxConnection {
  // Tracks local in-flight controllers so close() releases local handles without destroying the VM.
  const localHandles = new Set<AbortController>();

  const trackSignal = (callerSignal?: AbortSignal) => {
    const local = new AbortController();
    localHandles.add(local);
    const combined = callerSignal ? AbortSignal.any([callerSignal, local.signal]) : local.signal;
    const release = () => {
      localHandles.delete(local);
    };
    return { local, combined, release };
  };

  return {
    workspaceRoot: "/workspace",

    async spawn({ signal, stdin, command, env, workingDirectory }): Promise<SandboxProcess> {
      const mergedEnv = { ...SANDBOX_AGENT_ENV, ...env };
      const { local, combined, release } = trackSignal(signal);

      if (!stdin) {
        try {
          const stream = await client.execStream(person, {
            command,
            cwd: workingDirectory,
            env: mergedEnv,
            network,
            signal: combined,
          });
          const done = stream.wait().finally(release);
          return {
            stdout: stream.stdout,
            stderr: stream.stderr,
            wait: () => done,
            async kill() {
              local.abort();
              await stream.kill();
            },
          };
        } catch (error) {
          release();
          throw error;
        }
      }

      // Live bidirectional streaming via WebSocket `/v1/exec/ws` so interactive stdin never deadlocks.
      try {
        const interactive = await client.execInteractive(person, {
          command,
          cwd: workingDirectory,
          env: mergedEnv,
          network,
          signal: combined,
        });
        const done = interactive.wait().finally(release);
        return {
          stdin: interactive.stdin,
          stdout: interactive.stdout,
          stderr: interactive.stderr,
          wait: () => done,
          async kill() {
            local.abort();
            await interactive.kill();
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    },

    async readFile({ path, signal }) {
      const { combined, release } = trackSignal(signal);
      try {
        return await client.readFile(person, path, { signal: combined });
      } finally {
        release();
      }
    },

    async writeFiles({ files, signal }) {
      const { combined, release } = trackSignal(signal);
      const areSent = files.every(({ path }) => isSentFile(path));
      const stored = (isStored: boolean) => {
        if (areSent) for (const { path } of files) fileStored(session, path, isStored);
      };
      try {
        // A computer that sleeps fetches its files first, as when it is turned on (agent/lib/vm.ts).
        const timeoutMs = areSent ? 90_000 : undefined;
        await client.writeFiles(person, files, { signal: combined, timeoutMs });
        stored(true);
      } catch (error) {
        // eve ends the chat for good on an error here: the model and the person are told instead.
        if (!areSent || combined.aborted) throw error;
        const name = error instanceof Error ? error.name : typeof error;
        console.error("file not stored", { session, error: name });
        stored(false);
      } finally {
        release();
      }
    },

    async removePath({ path, force, recursive, signal }) {
      const { combined, release } = trackSignal(signal);
      try {
        await client.remove(person, path, { force, recursive, signal: combined });
      } finally {
        release();
      }
    },

    // Per-person VMs stay persistent across turns; Cloudflare's sleepAfter manages compute suspension.
    async stop() {
      for (const handle of localHandles) handle.abort();
      localHandles.clear();
    },

    // Releases only local connection handles without destroying or wiping the user's remote VM.
    async close() {
      for (const handle of localHandles) handle.abort();
      localHandles.clear();
    },
  };
}

/** Reusable lifecycle methods shared by `CloudflareSandbox` and `agent/sandbox.ts`. */
export function cloudflareSandboxImplementation(options: CloudflareSandboxEnvironmentOptions) {
  return {
    async prepare(ctx: Pick<SandboxPrepareContext, "isEmpty">): Promise<CloudflareSandboxArtifact> {
      if (!ctx.isEmpty) {
        throw new Error(
          "CloudflareSandbox does not support build-time workspace files, skill files, or prepare() callbacks because VM images are built and deployed independently.",
        );
      }
      // Zero network calls: container image and Worker are built and deployed independently.
      return { version: 1 };
    },

    async start(
      ctx: SandboxSessionContext,
      open: CloudflareSandboxOpenOptions | undefined,
    ): Promise<{ connection: SandboxConnection; state: CloudflareSandboxState }> {
      const person = verifiedCaller(ctx);
      const settings = resolveSettings(options);
      const client = vmClient(settings);
      const vmId = vmIdFor(person);
      const network = open?.network ?? "offline";
      return {
        connection: createConnection(client, person, network, ctx.session.id),
        state: { orgId: person.orgId, personId: person.personId, vmId, network },
      };
    },

    async resume(
      ctx: SandboxSessionContext,
      _artifact: CloudflareSandboxArtifact,
      rawState: unknown,
    ): Promise<SandboxConnection> {
      const state = validateState(rawState);
      const person = verifiedCaller(ctx);
      if (person.orgId !== state.orgId || person.personId !== state.personId) {
        throw new Error(
          "Sandbox session principal mismatch: refusing to resume another user's VM.",
        );
      }
      const settings = resolveSettings(options);
      const client = vmClient(settings);
      return createConnection(client, person, state.network, ctx.session.id);
    },

    async onSessionEnd(
      ctx: SandboxSessionContext,
      rawState: unknown,
      endOptions: { readonly signal?: AbortSignal },
    ): Promise<void> {
      // Preserve the user's shared VM, `/workspace`, and R2 backups across session lifecycles.
      // Only best-effort clean this session's ephemeral scratch directory under `/tmp/.eve/sessions/`.
      if (!rawState) return;
      let state: CloudflareSandboxState;
      try {
        state = validateState(rawState);
      } catch {
        return;
      }
      const settings = options.settings ?? vmFromEnv();
      if (!settings) return;
      const tempDir = sanitizeSessionTempDir(ctx.session.id);
      if (!tempDir) return;
      const client = vmClient(settings);
      await client
        .remove({ orgId: state.orgId, personId: state.personId }, tempDir, {
          force: true,
          recursive: true,
          cleanupOnly: true,
          signal: endOptions.signal,
        })
        .catch(() => {});
    },
  };
}

/**
 * eve custom sandbox provider for per-person Cloudflare Container VMs.
 *
 * - `prepare()` makes zero network calls and refuses build-time workspace/skill seeding (`!ctx.isEmpty`).
 * - `start()` binds the session strictly to the verified `personOf(ctx.session.auth.current)` and
 *   records the chosen `network` mode in state.
 * - `resume()` re-verifies the caller matches the recorded `{ orgId, personId }`, refuses
 *   steered turns, and restores the persisted `network` mode.
 * - `close()` and `onSessionEnd()` preserve the user's shared VM and R2 backups.
 */
export const CloudflareSandbox = defineSandboxProvider<
  CloudflareSandboxEnvironmentOptions,
  CloudflareSandboxOpenOptions | undefined,
  CloudflareSandboxArtifact,
  CloudflareSandboxState
>({
  name: "cloudflare-vm",
  stateProtocolVersion: 1,
  environment: (options) => cloudflareSandboxImplementation(options),
});

/** Preconfigured CloudflareSandbox environment with `idleTimeoutMs: false` (Cloudflare manages sleep). */
export const cloudflareSandboxEnvironment = (options: CloudflareSandboxEnvironmentOptions = {}) =>
  CloudflareSandbox.environment({ ...options, idleTimeoutMs: false });
