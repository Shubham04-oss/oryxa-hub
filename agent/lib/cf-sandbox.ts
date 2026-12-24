// Custom eve sandbox provider backed by per-person Cloudflare Container VMs.
// Enforces verified-session principal binding on both start() and resume(), and preserves
// the person's shared VM across turns and session ends.
import type { SandboxProcess } from "eve/sandbox";
import {
  defineSandboxProvider,
  SANDBOX_AGENT_ENV,
  type SandboxConnection,
  type SandboxSessionContext,
} from "eve/sandbox/provider";
import { type Person, personOf } from "#lib/auth-person.ts";
import {
  type VmClient,
  type VmSettings,
  VmUnavailable,
  vmClient,
  vmFromEnv,
  vmIdFor,
} from "#lib/vm.ts";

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
  const { orgId, personId, vmId } = candidate;
  if (
    typeof orgId !== "string" ||
    typeof personId !== "string" ||
    typeof vmId !== "string" ||
    !ID_PATTERN.test(orgId) ||
    !ID_PATTERN.test(personId)
  ) {
    throw new Error("Malformed CloudflareSandbox session state.");
  }
  if (vmId !== vmIdFor({ orgId, personId })) {
    throw new Error("CloudflareSandbox session state vmId mismatch.");
  }
  return { orgId, personId, vmId };
}

function sanitizeSessionTempDir(sessionId: string): string | null {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 96);
  return safe ? `/tmp/.eve/sessions/${safe}` : null;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function createConnection(
  client: VmClient,
  person: Person,
  network: "offline" | "online",
): SandboxConnection {
  // Tracks local in-flight HTTP controllers so close() releases local handles without destroying the VM.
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

      // Deferred execution when stdin is requested: buffer written bytes until EOF, then execute.
      const stdinChunks: Uint8Array[] = [];
      let resolveStdin!: (bytes: Uint8Array | null) => void;
      let stdinSettled = false;
      const stdinReady = new Promise<Uint8Array | null>((resolve) => {
        resolveStdin = (bytes) => {
          if (stdinSettled) return;
          stdinSettled = true;
          resolve(bytes);
        };
      });

      const onAbort = () => resolveStdin(null);
      if (combined.aborted) resolveStdin(null);
      else combined.addEventListener("abort", onAbort, { once: true });

      const stdinStream = new WritableStream<Uint8Array>({
        write(chunk) {
          stdinChunks.push(chunk);
        },
        close() {
          resolveStdin(concatChunks(stdinChunks));
        },
        abort() {
          resolveStdin(null);
        },
      });

      let outCtrl!: ReadableStreamDefaultController<Uint8Array>;
      let errCtrl!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({
        start(c) {
          outCtrl = c;
        },
      });
      const stderr = new ReadableStream<Uint8Array>({
        start(c) {
          errCtrl = c;
        },
      });

      const pipeTo = async (
        source: ReadableStream<Uint8Array>,
        target: ReadableStreamDefaultController<Uint8Array>,
      ) => {
        const reader = source.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            target.enqueue(value);
          }
        } finally {
          reader.releaseLock();
        }
      };

      const done = (async (): Promise<{ readonly exitCode: number }> => {
        try {
          const inputBytes = await stdinReady;
          combined.removeEventListener("abort", onAbort);
          if (inputBytes === null || combined.aborted) return { exitCode: 137 };
          const stream = await client.execStream(person, {
            command,
            cwd: workingDirectory,
            env: mergedEnv,
            stdin: inputBytes,
            network,
            signal: combined,
          });
          const [, , result] = await Promise.all([
            pipeTo(stream.stdout, outCtrl),
            pipeTo(stream.stderr, errCtrl),
            stream.wait(),
          ]);
          return result;
        } finally {
          release();
          try {
            outCtrl.close();
          } catch {
            // Already closed.
          }
          try {
            errCtrl.close();
          } catch {
            // Already closed.
          }
        }
      })();

      return {
        stdin: stdinStream,
        stdout,
        stderr,
        wait: () => done,
        async kill() {
          local.abort();
          resolveStdin(null);
          await done.catch(() => {});
        },
      };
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
      try {
        await client.writeFiles(person, files, { signal: combined });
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

/**
 * eve custom sandbox provider for per-person Cloudflare Container VMs.
 *
 * - `prepare()` makes zero network calls so `eve build` succeeds without credentials.
 * - `start()` binds the session strictly to the verified `personOf(ctx.session.auth.current)`.
 * - `resume()` re-verifies the caller matches the recorded `{ orgId, personId }` and refuses
 *   steered turns.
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
  environment(options) {
    return {
      async prepare() {
        // Zero network calls: container image and Worker are built and deployed independently.
        return { version: 1 };
      },

      async start(ctx, open) {
        const person = verifiedCaller(ctx);
        const settings = resolveSettings(options);
        const client = vmClient(settings);
        const vmId = vmIdFor(person);
        return {
          connection: createConnection(client, person, open?.network ?? "offline"),
          state: { orgId: person.orgId, personId: person.personId, vmId },
        };
      },

      async resume(ctx, _artifact, rawState) {
        const state = validateState(rawState);
        const person = verifiedCaller(ctx);
        if (person.orgId !== state.orgId || person.personId !== state.personId) {
          throw new Error(
            "Sandbox session principal mismatch: refusing to resume another user's VM.",
          );
        }
        const settings = resolveSettings(options);
        const client = vmClient(settings);
        return createConnection(client, person, "offline");
      },

      async onSessionEnd(ctx, rawState, endOptions) {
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
            signal: endOptions.signal,
          })
          .catch(() => {});
      },
    };
  },
});

/** Preconfigured CloudflareSandbox environment with `idleTimeoutMs: false` (Cloudflare manages sleep). */
export const cloudflareSandboxEnvironment = (options: CloudflareSandboxEnvironmentOptions = {}) =>
  CloudflareSandbox.environment({ ...options, idleTimeoutMs: false });
