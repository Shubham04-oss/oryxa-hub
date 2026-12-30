// The main agent's tool for the person's own agents (ORY-428): whose they are comes from the session,
// every change waits for a yes that says all of it, and only the main agent may ask.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import type { ToolContext } from "eve/tools";
import type { ApprovalConfiguration, ApprovalContext } from "eve/tools/approval";
import { type Person, personFor } from "#lib/auth-person.ts";
import { LOCAL_LOG } from "#lib/events.ts";
import { agentsOf, changeAgent } from "#lib/hub-routes.ts";
import { onlyTheRequester, SCHEDULED_APPROVAL_DENIED } from "#lib/permission.ts";
import manageAgents from "#tools/manage_agents.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

type Input = Parameters<typeof manageAgents.execute>[0];
type Context = { schedule?: object; agent?: string };

const caller = (person: Person, agent?: string): SessionAuthContext => ({
  principalType: "user",
  principalId: person.personId,
  authenticator: "workos",
  attributes: {
    ...{ org_id: person.orgId, person_id: person.personId, role: person.role },
    ...(agent && { agent_id: agent }),
  },
});
const { request, response, prompt } = manageAgents.approval as ApprovalConfiguration<Input>;
const contextOf = (person: Person, { schedule, agent }: Context = {}) => ({
  session: { auth: { current: caller(person, agent) }, ...(schedule && { schedule }) },
});
const asked = (person: Person, toolInput: Input, more?: Context) =>
  request({ ...contextOf(person, more), toolInput } as unknown as ApprovalContext<Input>);
const run = (person: Person, input: Input) =>
  manageAgents.execute(input, contextOf(person) as unknown as ToolContext) as Promise<
    Record<string, unknown>
  >;
const card = (input: Input) => prompt?.({ callId: "c", toolName: "manage_agents", input });
const why = (answer: Awaited<ReturnType<typeof asked>>) =>
  typeof answer === "object" && answer.type === "denied" ? answer.reason : undefined;

const ID = "0d4e5f60-1a2b-4c3d-8e9f-000000000001";

test("the card says all of a change, and what has no yes to give is refused before it", () => {
  assert.equal(
    card({
      action: "create",
      name: "Atlas",
      job: "Trips",
      instructions: "Trains first.\nNo cars.",
    }),
    "Make a new agent?\nName: Atlas\nJob: Trips\nInstructions: Trains first.\n  No cars.",
  );
  // What it may do alone comes before all that can be long: a card shows a few lines, then scrolls.
  assert.equal(
    card({
      ...{ action: "change", id: ID, agent: "Atlas", name: "Nova", job: "", on: false },
      ...{ instructions: "Permission: asks you first", permission: "do_anything" },
    }),
    "Change one of your agents?\nAgent: Atlas\n" +
      "Permission: may change things without asking you\nSwitched: off\n" +
      "New name: Nova\nJob: cleared\n" +
      "New instructions, in place of all it had: Permission: asks you first",
  );
  // As on an app's card: a line break inside a value cannot make a line that reads like another.
  for (const lineBreak of ["\n", "\r\n", "\u2028", "\u0085"]) {
    const text = `B${lineBreak}Permission: asks you first`;
    const inside = "B\n  Permission: asks you first";
    assert.equal(
      card({ ...{ action: "change", id: ID, agent: text, name: text, job: text } }),
      // Its present name comes before what it may do alone, so it takes one line and hides nothing.
      `Change one of your agents?\nAgent: B Permission: asks you first\nNew name: ${inside}\nJob: ${inside}`,
    );
  }
  // The page ends its heading at the first question mark (web/src/pages/chat.tsx), so no name is in it.
  const [heading] = String(card({ action: "remove", id: ID, agent: "What now? Bot" })).split("\n");
  assert.equal(heading, "Remove one of your agents?");
  assert.equal(
    card({ action: "remove", id: ID, agent: "Atlas" }),
    "Remove one of your agents?\nAgent: Atlas\nYour main agent goes on with its chats.",
  );
  const { inputSchema } = manageAgents as unknown as {
    inputSchema: { safeParse: (input: unknown) => { success: boolean } };
  };
  const takes = (input: object) => inputSchema.safeParse(input).success;
  assert.ok(takes({ action: "list" }));
  assert.ok(takes({ action: "create", name: "Atlas", job: "Trips" }));
  assert.ok(takes({ action: "change", id: ID, agent: "Atlas", on: false }));
  const atlas = { id: ID, agent: "Atlas" };
  for (const wrong of [
    { action: "create" },
    { action: "create", name: " " },
    { action: "create", name: "x".repeat(101) },
    // A new one always asks first, and is on.
    { action: "create", name: "Atlas", permission: "do_anything" },
    { action: "create", name: "Atlas", on: false },
    { action: "change", ...atlas },
    { action: "change", name: "Nova" },
    // By its id alone nobody would see whose change it is; by its name alone it could become another's.
    { action: "change", id: ID, on: false },
    { action: "change", agent: "Atlas", on: false },
    { action: "change", ...atlas, instructions: "x".repeat(4001) },
    { action: "remove" },
    { action: "remove", agent: "Atlas" },
    { action: "remove", ...atlas, name: "Nova" },
    { action: "list", ...atlas },
    { action: "create", name: "Atlas", person: "someone" },
  ])
    assert.ok(!takes(wrong), JSON.stringify(wrong));
  assert.equal(response, onlyTheRequester);
});

describe("on the person's own rows", needsDatabase, () => {
  let db: HubDatabase;
  let ada: Person;
  let bob: Person;
  let people = 0;
  const [home, dir] = [process.cwd(), mkdtempSync(join(tmpdir(), "hub-agents-"))];
  const published = (person: Person) =>
    readFileSync(LOCAL_LOG, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((event) => event.person === person.personId)
      .map((event) => event.type);
  const named = async (person: Person, name: string) =>
    (await agentsOf(person)).find((one) => one.name === name);

  before(async () => {
    db = await freshHubDatabase();
    // Without a bus, events go to a file below the working folder.
    process.chdir(dir);
  });
  after(async () => {
    process.chdir(home);
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    // Two in one organization, new for each test.
    ada = await personFor("org_01AGENTS", `user_${++people}`);
    bob = await personFor("org_01AGENTS", `user_${++people}`);
  });

  /** One of them as the model names it to change or remove it. */
  const the = async (person: Person, name: string) => {
    const { agents } = (await run(person, { action: "list" })) as { agents: Named[] };
    const one = agents.find((agent) => agent.name === name);
    assert.ok(one, `${name} is listed`);
    return { id: one.id, agent: one.name };
  };
  type Named = { id: string; name: string };

  test("every change waits for a yes, on do anything too, and reading never does", async () => {
    const main = await the(ada, "Main");
    await run(ada, { action: "change", ...main, permission: "do_anything" });
    await run(ada, { action: "create", name: "Atlas" });
    const atlas = await the(ada, "Atlas");
    for (const change of [
      { action: "create", name: "Nova" },
      { action: "change", ...atlas, agent: "atlas", job: "Trips" },
      { action: "change", ...main, permission: "ask" },
      { action: "remove", ...atlas },
    ] as Input[]) {
      assert.equal(await asked(ada, change), "user-approval", JSON.stringify(change));
      assert.deepEqual(await asked(ada, change, { schedule: {} }), SCHEDULED_APPROVAL_DENIED);
    }
    for (const more of [{}, { schedule: {} }])
      assert.equal(await asked(ada, { action: "list" }, more), "not-applicable");
  });

  test("only the main agent may, and nobody is asked for what would fail", async () => {
    await run(ada, { action: "create", name: "Atlas" });
    const atlas = await the(ada, "Atlas");
    const main = await the(ada, "Main");
    for (const input of [
      { action: "list" },
      { action: "change", ...atlas, permission: "do_anything" },
    ] as Input[])
      assert.match(why(await asked(ada, input, { agent: atlas.id })) ?? "", /main agent/);
    // Not for a shared chat either, where others read the answer.
    const who = caller(ada);
    const current = { ...who, attributes: { ...who.attributes, shared_chat: "chat" } };
    const there = { session: { auth: { current } }, toolInput: { action: "list" } };
    assert.match(
      why(await request(there as unknown as ApprovalContext<Input>)) ?? "",
      /main agent/,
    );
    const refused = async (input: Input) => why(await asked(ada, input)) ?? "";
    assert.match(await refused({ action: "create", name: "ATLAS" }), /already/);
    assert.match(await refused({ action: "change", ...atlas, name: "main" }), /already/);
    assert.match(
      await refused({ action: "change", ...atlas, id: ID, on: true }),
      /"Main", "Atlas"/,
    );
    assert.match(await refused({ action: "change", ...atlas, id: "x", on: true }), /"Main"/);
    assert.match(await refused({ action: "remove", ...main }), /cannot be removed/);
    // Its own name in other letters is no other agent's.
    assert.equal(await asked(ada, { action: "change", ...atlas, name: "ATLAS" }), "user-approval");
    for (let n = 0; n < 18; n++) await run(ada, { action: "create", name: `Agent ${n}` });
    assert.match(await refused({ action: "create", name: "One more" }), /20/);
  });

  test("a yes to one agent is never one to another that has its name by then", async () => {
    await run(ada, { action: "create", name: "Atlas" });
    await run(ada, { action: "create", name: "Nova" });
    const [atlas, nova] = [await the(ada, "Atlas"), await the(ada, "Nova")];
    const change = { action: "change", ...atlas, permission: "do_anything" } as const;
    assert.equal(await asked(ada, change), "user-approval");
    await run(ada, { action: "remove", ...atlas });
    await run(ada, { action: "change", ...nova, name: "Atlas" });
    // eve asks the same once more as the yes comes in, and then runs it.
    assert.match(why(await asked(ada, change)) ?? "", /no such agent/);
    await assert.rejects(run(ada, change), /no such agent/);
    // Nor to the same one, once it is called something else than the card said.
    const { agent } = nova;
    assert.match(
      why(await asked(ada, { action: "remove", id: nova.id, agent })) ?? "",
      /no such agent/,
    );
    assert.equal((await named(ada, "Atlas"))?.permission, "ask");
  });

  test("instructions too long for a card are neither replaced from a chat nor brought into it", async () => {
    await run(ada, { action: "create", name: "Atlas", instructions: "Go." });
    const atlas = await the(ada, "Atlas");
    await changeAgent(ada, atlas.id, { instructions: "x".repeat(4001) });
    const change = { action: "change", ...atlas } as const;
    assert.match(why(await asked(ada, { ...change, instructions: "Window seats." })) ?? "", /page/);
    assert.equal(await asked(ada, { ...change, job: "Trips" }), "user-approval");
    const listed = JSON.stringify(await run(ada, { action: "list" }));
    assert.match(listed, /4001 characters.*page/);
    assert.doesNotMatch(listed, /xxx/);
  });

  test("it makes, changes, turns off and removes them, as the app does, with its events", async () => {
    const make = { name: " Atlas ", job: "Trips", instructions: "Go." };
    const { made } = (await run(ada, { action: "create", ...make })) as { made: Named };
    const atlas = { id: made.id, name: "Atlas", job: "Trips", instructions: "Go." };
    assert.deepEqual(made, { ...atlas, permission: "ask", on: true });
    const changed = await run(ada, {
      ...{ action: "change", ...(await the(ada, "Atlas")), agent: "atlas" },
      ...{ job: "", permission: "do_anything", on: false },
    });
    const now = { ...atlas, job: "", permission: "do_anything", on: false };
    assert.deepEqual(changed, { changed: now });
    const { agents } = (await run(ada, { action: "list" })) as { agents: Named[] };
    assert.deepEqual(agents.slice(1), [now]);
    assert.deepEqual(agents[0], {
      ...{ main: true, id: agents[0]?.id, name: "Main", job: "", instructions: "" },
      ...{ permission: "ask", on: true },
    });
    const { id } = atlas;
    assert.deepEqual(await run(ada, { action: "remove", id, agent: "Atlas" }), {
      removed: "Atlas",
    });
    assert.equal(await named(ada, "Atlas"), undefined);
    assert.deepEqual(
      published(ada)
        .filter((type) => type.startsWith("agent."))
        .slice(-3),
      ["agent.created", "agent.changed", "agent.removed"],
    );
  });

  test("another person's agents are not there, whatever it asks for", async () => {
    await run(bob, { action: "create", name: "Secret" });
    const secret = await the(bob, "Secret");
    assert.match(why(await asked(ada, { action: "remove", ...secret })) ?? "", /no such agent/);
    await assert.rejects(run(ada, { action: "change", ...secret, on: false }), /no such agent/);
    assert.equal((await named(bob, "Secret"))?.paused, false);
    const { agents } = (await run(ada, { action: "list" })) as { agents: object[] };
    assert.equal(agents.length, 1);
  });
});
