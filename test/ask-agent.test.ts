// The main agent gives another of the person's agents some work (ORY-428): who may ask, and when that
// needs a yes. That the work is done, and its answer comes back, is in mac-turn.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import type { ApprovalConfiguration, ApprovalContext } from "eve/tools/approval";
import hub from "#channels/hub.ts";
import { callerOf } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { type AgentRow, agentsOf, changeAgent, makeAgent } from "#lib/hub-routes.ts";
import { onlyTheRequester } from "#lib/permission.ts";
import askAgent from "#tools/ask_agent.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

type Input = { id: string; agent: string; task: string };
const { request, response, prompt } = askAgent.approval as ApprovalConfiguration<Input>;

test("the card says whose work it is, that it asks nobody, and all of the work", () => {
  const task = "Send it.\nPermission: asks you first";
  // A name full of line breaks cannot push what comes after it out of sight.
  const input = { id: randomUUID(), agent: "Clerk\u2028\n\u2028Jr", task };
  assert.equal(
    prompt?.({ callId: "c", toolName: "ask_agent", input }),
    "Give one of your agents this work?\nAgent: Clerk Jr\n" +
      "Permission: may change things without asking you\n" +
      "Work: Send it.\n  Permission: asks you first",
  );
  assert.equal(response, onlyTheRequester);
  const { inputSchema } = askAgent as unknown as {
    inputSchema: { safeParse: (input: unknown) => { success: boolean } };
  };
  const takes = (more: object) => inputSchema.safeParse({ ...input, ...more }).success;
  assert.ok(takes({}));
  for (const wrong of [{ task: " " }, { task: "x".repeat(4001) }, { id: undefined }, { as: "me" }])
    assert.ok(!takes(wrong), JSON.stringify(wrong));
});

describe("on the person's own rows", needsDatabase, () => {
  let db: HubDatabase;
  let ada: Person;
  let main: AgentRow;
  let clerk: AgentRow;
  type More = { who?: Person; schedule?: object; attributes?: Record<string, string> };
  const asked = async (
    input: Partial<Input> = {},
    { who = ada, schedule, attributes }: More = {},
  ) => {
    const current: SessionAuthContext = {
      principalType: "user",
      principalId: who.personId,
      authenticator: "workos",
      attributes: {
        ...{ org_id: who.orgId, person_id: who.personId, role: who.role },
        ...attributes,
      },
    };
    const answer = await request({
      session: { auth: { current }, ...(schedule && { schedule }) },
      toolInput: { id: clerk.id, agent: "Clerk", task: "Sum it up.", ...input },
    } as unknown as ApprovalContext<Input>);
    return String(typeof answer === "object" && "reason" in answer ? answer.reason : answer);
  };

  before(async () => {
    db = await freshHubDatabase();
    const someone = (name: string) =>
      personFor(
        ...([{ slackTeamId: "T1", slackUserId: name }, "Test org"] as unknown as Parameters<
          typeof personFor
        >),
      );
    ada = await someone("U1");
    [main] = (await agentsOf(ada)) as [AgentRow];
    clerk = (await makeAgent(ada, { name: "Clerk" })).row;
  });
  after(() => db.drop());

  test("it needs a yes only where the other may do alone what the main one may not", async () => {
    const may = (id: string, permission: AgentRow["permission"]) =>
      changeAgent(ada, id, { permission });
    for (const [mine, its, needs] of [
      ["ask", "ask", "not-applicable"],
      ["ask", "do_anything", "user-approval"],
      ["do_anything", "do_anything", "not-applicable"],
      ["do_anything", "ask", "not-applicable"],
    ] as const) {
      await may(main.id, mine);
      await may(clerk.id, its);
      assert.equal(await asked(), needs, `${mine}, ${its}`);
    }
  });

  test("its chat is known by its session before the work is sent: the answer can be that fast", async () => {
    const eve = new ChannelStandIn();
    const chat = randomUUID();
    let session: string | null | undefined;
    const from = (address: string) => ({
      ...eve.channel.from(address),
      send: async () => {
        const [row] = await db.superuser<{ session: string | null }>(
          `select session_id as session from conversation where id = '${chat}'`,
        );
        session = row?.session;
        return { sessionId: eve.at.get(address) ?? "session_late" };
      },
    });
    const target = { chat, agent: clerk.id, title: "Sum it up." };
    const work = { message: "Sum it up.", target, auth: callerOf(ada) };
    await hub.receive?.(work as never, { from } as never);
    assert.ok(session);
    assert.equal(session, eve.at.get(`asked:${chat}`));
  });

  test("only the main agent may, alone with the person, and only one of theirs that is on", async () => {
    const only = /^Only their main agent/;
    for (const [name, value] of [
      ["agent_id", clerk.id],
      ["shared_chat", randomUUID()],
    ] as const)
      assert.match(await asked({}, { attributes: { [name]: value } }), only);
    assert.match(await asked({}, { schedule: {} }), /^A scheduled run cannot/);
    // On the person's own plan it would hold their chat up until the other is done.
    assert.match(await asked({}, { attributes: { mac_seat: "codex" } }), /goes through `jobs`/);
    assert.match(await asked({ id: main.id, agent: "Atlas" }), /^That is you/);
    // The id and the name go together: a name can be another agent's by now.
    for (const other of [{ id: randomUUID() }, { agent: "Atlas" }, { id: main.id }])
      assert.match(
        await asked(other),
        /^They have no such agent\..*"Clerk"/,
        JSON.stringify(other),
      );
    await changeAgent(ada, clerk.id, { paused: true });
    assert.match(await asked(), /"Clerk" is off/);
    await changeAgent(ada, clerk.id, { paused: false });
  });
});
