// A reply keeps the caller its message came with. These hold it to who is in the team now
// (agent/hooks/in-team.ts, agent/memory/person.ts); test/mac-turn.test.ts does so in a running hub.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import inTeamHook from "#hooks/in-team.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { memoryActorId } from "#lib/memory.ts";
import personSlot from "../agent/memory/person.ts";
import { startAgentCoreMemoryStandIn } from "./agentcore-memory-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

describe("what a removed person's running reply may still do", needsDatabase, () => {
  let db: HubDatabase;
  let memory: Awaited<ReturnType<typeof startAgentCoreMemoryStandIn>>;
  let person: Person;

  before(async () => {
    db = await freshHubDatabase();
    memory = await startAgentCoreMemoryStandIn();
    person = await personFor("org_in_team", "user_in_team", "In Team Co");
  });
  after(async () => {
    await memory?.close();
    await db?.drop();
  });
  beforeEach(async () => {
    mock.restoreAll();
    memory.reset();
    await db.superuser("update person set removed_at = null");
  });

  const remove = () => db.superuser("update person set removed_at = now()");
  const caller = () => ({
    principalType: "user",
    principalId: person.personId,
    authenticator: "workos",
    attributes: { org_id: person.orgId, person_id: person.personId, role: person.role },
  });

  /** Why each kind of step was stopped, if it was. */
  async function stops(current: object | null = caller()) {
    const reasons: (string | undefined)[] = [];
    for (const type of ["model.requested", "call.started"] as const) {
      let reason: string | undefined;
      const ctx = {
        session: { id: "ses_1", auth: { current } },
        cancel: (why: string) => {
          reason = why;
        },
      };
      const step = inTeamHook.events?.[type] as (event: unknown, ctx: unknown) => Promise<void>;
      await step({ type, data: {} }, ctx);
      reasons.push(reason);
    }
    return reasons;
  }

  test("someone in the team goes on; once removed, no model and no tool runs for them", async () => {
    assert.deepEqual(await stops(), [undefined, undefined]);
    await remove();
    const gone = "they are no longer in the team";
    assert.deepEqual(await stops(), [gone, gone]);
  });

  test("a caller who is no person of ours, as under `eve dev`, is not asked about", async () => {
    await remove();
    assert.deepEqual(await stops(null), [undefined, undefined]);
  });

  /** Runs this while the database cannot say who is in the team. */
  async function unknowing<T>(work: () => Promise<T>): Promise<T> {
    await db.superuser("alter table person rename to person_away");
    try {
      return await work();
    } finally {
      await db.superuser("alter table person_away rename to person");
    }
  }

  test("when the hub cannot know, the reply stops, and the hook does not throw", async () => {
    const log = mock.method(console, "error", () => {});
    const [model, tool] = await unknowing(() => stops());
    assert.ok(model && tool);
    assert.deepEqual(log.mock.calls[0]?.arguments[1], { session: "ses_1", error: "error" });
  });

  /** Ends a reply of theirs, and says how much of it their memory was given. */
  async function kept() {
    const content = [{ role: "user", content: "I like oat milk." }];
    await personSlot.provider.capture["turn.completed"]({
      abortSignal: new AbortController().signal,
      channel: "eve",
      memory: { scope: { value: [person.orgId, person.personId] }, slot: "person" },
      messages: content,
      operationId: "op_1",
      session: { id: "ses_1", auth: { current: caller() } },
      turn: { id: "turn_1", input: content },
    } as never);
    return memory.events.filter(({ actorId }) => actorId === memoryActorId(person)).length;
  }

  test("a reply that ends after its person was removed is not kept in their memory", async () => {
    const { memoryId, region, endpoint } = memory.settings;
    Object.assign(process.env, {
      HUB_MEMORY_ID: memoryId,
      HUB_MEMORY_REGION: region,
      HUB_MEMORY_ENDPOINT: endpoint,
    });
    try {
      assert.equal(await kept(), 1);
      memory.reset();
      await remove();
      assert.equal(await kept(), 0);
      await db.superuser("update person set removed_at = null");
      // Nor while the hub cannot know, and the reply is not failed for it.
      mock.method(console, "error", () => {});
      assert.equal(await unknowing(kept), 0);
    } finally {
      for (const name of ["HUB_MEMORY_ID", "HUB_MEMORY_REGION", "HUB_MEMORY_ENDPOINT"])
        delete process.env[name];
    }
  });
});
