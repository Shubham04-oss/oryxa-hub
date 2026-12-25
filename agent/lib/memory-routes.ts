import { HttpError } from "eve/channels/auth";
import {
  crossSite,
  fromWebApp,
  readCookie,
  type SessionData,
  sessions,
  type WorkosSettings,
} from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { answer, body, refuse } from "#lib/auth-routes.ts";
import { eventId, publish } from "#lib/events.ts";
import type { HubHandler } from "#lib/hub-routes.ts";
import {
  type MemorySdkClient,
  type MemorySettings,
  MemoryUnavailable,
  memoryStore,
  validateMemoryRecordId,
  validateMemoryText,
} from "#lib/memory.ts";

type Context = {
  params: Readonly<Record<string, string>>;
  waitUntil: (task: Promise<unknown>) => void;
};

const memoryNotFound = () => refuse(404, "memory_not_found", "You have no such memory.");
const invalidMemory = () => refuse(400, "invalid_memory", "A memory is 1 to 1,000 characters.");
const memoryUnavailable = () =>
  refuse(502, "memory_unavailable", "Memory is temporarily unavailable.");

const strictKeys = (input: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(input).length > 0 && Object.keys(input).every((key) => allowed.includes(key));

function contentIn(input: Record<string, unknown>): string {
  if (!strictKeys(input, ["content"])) throw invalidMemory();
  const content = validateMemoryText(input.content);
  if (!content) throw invalidMemory();
  return content;
}

function recordIdParam(param: string | undefined): string {
  const id = validateMemoryRecordId(param);
  if (!id) throw memoryNotFound();
  return id;
}

const now = () => new Date().toISOString();

/**
 * Settings → Memory routes under /eve/v1/hub/memories (ORY-399).
 * Identity comes strictly from verified session auth; every operation is partitioned to the
 * caller's `/users/<orgId>_<personId>/` namespace prefix and verifies ownership before update/delete.
 */
export function memoryHandlers(
  settings: WorkosSettings | null,
  memorySettings: MemorySettings | null = null,
  options: { client?: MemorySdkClient } = {},
) {
  const hub = settings && sessions(settings);
  const store = memorySettings ? memoryStore(memorySettings, { client: options.client }) : null;

  const route =
    (
      handle: (
        request: Request,
        person: Person,
        context: Context,
        activeStore: NonNullable<typeof store>,
      ) => Promise<Response>,
    ): HubHandler =>
    async (request, context) => {
      if (!settings || !hub) {
        return answer(404, {
          ok: false,
          code: "not_configured",
          error: "Sign-in is not configured.",
        });
      }
      try {
        if (!fromWebApp(request, settings)) throw crossSite();
        const sealed = readCookie(request, "session");
        const session = await hub.cookies.open<SessionData>("session", sealed);
        if (!session) throw refuse(401, "sign_in_required", "Sign in to continue.");
        const person = await hub.personOf(session);
        if (!store) throw refuse(404, "not_configured", "Memory is not configured.");
        return await handle(request, person, context, store);
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        if (error instanceof MemoryUnavailable) return memoryUnavailable().response;
        throw error;
      }
    };

  return {
    /** GET /eve/v1/hub/memories */
    list: route(async (_request, person, _context, activeStore) => {
      const memories = await activeStore.list(person);
      return answer(200, { memories });
    }),

    /** POST /eve/v1/hub/memories (used by Settings Undo after delete) */
    create: route(async (request, person, { waitUntil }, activeStore) => {
      const content = contentIn(await body(request));
      const memory = await activeStore.save(person, content);
      waitUntil(
        publish({
          id: eventId("memory.saved", person.personId, memory.id),
          version: 1,
          time: now(),
          org: person.orgId,
          person: person.personId,
          type: "memory.saved",
          data: { memory: memory.id },
        }),
      );
      return answer(200, { ok: true, memory });
    }),

    /** PATCH /eve/v1/hub/memories/:id */
    update: route(async (request, person, { params, waitUntil }, activeStore) => {
      const id = recordIdParam(params.id);
      const content = contentIn(await body(request));
      const memory = await activeStore.update(person, id, content);
      if (!memory) throw memoryNotFound();
      const time = now();
      waitUntil(
        publish({
          id: eventId("memory.changed", person.personId, memory.id, time),
          version: 1,
          time,
          org: person.orgId,
          person: person.personId,
          type: "memory.changed",
          data: { memory: memory.id },
        }),
      );
      return answer(200, { ok: true, memory });
    }),

    /** DELETE /eve/v1/hub/memories/:id */
    remove: route(async (_request, person, { params, waitUntil }, activeStore) => {
      const id = recordIdParam(params.id);
      const removed = await activeStore.remove(person, id);
      if (!removed) throw memoryNotFound();
      waitUntil(
        publish({
          id: eventId("memory.deleted", person.personId, id),
          version: 1,
          time: now(),
          org: person.orgId,
          person: person.personId,
          type: "memory.deleted",
          data: { memory: id },
        }),
      );
      return answer(200, { ok: true });
    }),

    /** DELETE /eve/v1/hub/memories */
    clear: route(async (_request, person, { waitUntil }, activeStore) => {
      const { deleted } = await activeStore.clear(person);
      const time = now();
      waitUntil(
        publish({
          id: eventId("memory.cleared", person.personId, time),
          version: 1,
          time,
          org: person.orgId,
          person: person.personId,
          type: "memory.cleared",
          data: { deleted },
        }),
      );
      return answer(200, { ok: true, deleted });
    }),
  };
}
