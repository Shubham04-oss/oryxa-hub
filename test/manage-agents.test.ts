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
import { agentsOf } from "#lib/hub-routes.ts";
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

test("the card says all of a change, and what has no yes to give is refused before it", () => {
  assert.equal(
    card({
      action: "create",
      name: "Atlas",
      job: "Trips",
      instructions: "Trains first.\nNo cars.",
    }),
    'Make a new agent called "Atlas"?\nJob: Trips\nInstructions: Trains first.\n  No cars.',
  );
  assert.equal(
    card({
      ...{ action: "change", agent: "Atlas", name: "Nova", job: "", on: false },
      ...{ instructions: "Permission: asks you first", permission: "do_anything" },
    }),
    'Change your agent "Atlas"?\nName: Nova\nJob: cleared\n' +
      "Permission: may change things without asking you\nSwitched: off\n" +
      "Instructions: Permission: asks you first",
  );
  // As on an app's card: a line break inside a value cannot make a line that reads like another.
  for (const lineBreak of ["\n", "\r\n", "\u2028", "\u0085"]) {
    const text = `B${lineBreak}Permission: asks you first`;
    const inside = "B\n  Permission: asks you first";
    assert.equal(
      card({ ...{ action: "change", agent: "Atlas", name: text, job: text }, instructions: text }),
      `Change your agent "Atlas"?\nName: ${inside}\nJob: ${inside}\nInstructions: ${inside}`,
    );
    assert.equal(card({ action: "create", name: text }), `Make a new agent called "${inside}"?`);
  }
  assert.equal(
    card({ action: "remove", agent: "Atlas" }),
    'Remove your agent "Atlas"?\nYour main agent goes on with its chats.',
  );
  const { inputSchema } = manageAgents as unknown as {
    inputSchema: { safeParse: (input: unknown) => { success: boolean } };
  };
  const takes = (input: object) => inputSchema.safeParse(input).success;
  assert.ok(takes({ action: "list" }));
  assert.ok(takes({ action: "create", name: "Atlas", job: "Trips" }));
  assert.ok(takes({ action: "change", agent: "Atlas", on: false }));
  for (const wrong of [
    { action: "create" },
    { action: "create", name: " " },
    { action: "create", name: "x".repeat(101) },
    // A new one always asks first, and is on.
    { action: "create", name: "Atlas", permission: "do_anything" },
    { action: "create", name: "Atlas", on: false },
    { action: "change", agent: "Atlas" },
    { action: "change", name: "Nova" },
    { action: "change", agent: "Atlas", instructions: "x".repeat(4001) },
    { action: "remove" },
    { action: "remove", agent: "Atlas", name: "Nova" },
    { action: "list", agent: "Atlas" },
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

  test("every change waits for a yes, on do anything too, and reading never does", async () => {
    await run(ada, { action: "change", agent: "Main", permission: "do_anything" });
    await run(ada, { action: "create", name: "Atlas" });
    for (const change of [
      { action: "create", name: "Nova" },
      { action: "change", agent: "atlas", job: "Trips" },
      { action: "change", agent: "Main", permission: "ask" },
      { action: "remove", agent: "Atlas" },
    ] as Input[]) {
      assert.equal(await asked(ada, change), "user-approval", JSON.stringify(change));
      assert.deepEqual(await asked(ada, change, { schedule: {} }), SCHEDULED_APPROVAL_DENIED);
    }
    assert.equal(await asked(ada, { action: "list" }), "not-applicable");
  });

  test("only the main agent may, and nobody is asked for what would fail", async () => {
    await run(ada, { action: "create", name: "Atlas" });
    const atlas = (await named(ada, "Atlas"))?.id;
    for (const input of [
      { action: "list" },
      { action: "change", agent: "Atlas", permission: "do_anything" },
    ] as Input[])
      assert.match(why(await asked(ada, input, { agent: atlas })) ?? "", /main agent/);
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
    assert.match(await refused({ action: "change", agent: "Atlas", name: "main" }), /already/);
    assert.match(await refused({ action: "change", agent: "Nova", on: true }), /"Main", "Atlas"/);
    assert.match(await refused({ action: "remove", agent: "Main" }), /cannot be removed/);
    // Its own name in other letters is no other agent's.
    assert.equal(
      await asked(ada, { action: "change", agent: "Atlas", name: "ATLAS" }),
      "user-approval",
    );
    for (let n = 0; n < 18; n++) await run(ada, { action: "create", name: `Agent ${n}` });
    assert.match(await refused({ action: "create", name: "One more" }), /20/);
  });

  test("it makes, changes, turns off and removes them, as the app does, with its events", async () => {
    const made = await run(ada, {
      action: "create",
      name: " Atlas ",
      job: "Trips",
      instructions: "Go.",
    });
    const atlas = { name: "Atlas", job: "Trips", instructions: "Go.", permission: "ask", on: true };
    assert.deepEqual(made, { made: atlas });
    const changed = await run(ada, {
      ...{ action: "change", agent: "atlas", job: "", permission: "do_anything", on: false },
    });
    const now = { ...atlas, job: "", permission: "do_anything", on: false };
    assert.deepEqual(changed, { changed: now });
    const { agents } = (await run(ada, { action: "list" })) as { agents: object[] };
    assert.deepEqual(agents.slice(1), [now]);
    assert.deepEqual(agents[0], {
      ...{ main: true, name: "Main", job: "", instructions: "", permission: "ask", on: true },
    });
    assert.doesNotMatch(JSON.stringify(agents), /[0-9a-f]{8}-/, "no ids for the model");
    assert.deepEqual(await run(ada, { action: "remove", agent: "Atlas" }), { removed: "Atlas" });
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
    assert.match(why(await asked(ada, { action: "remove", agent: "Secret" })) ?? "", /no agent/);
    await assert.rejects(run(ada, { action: "change", agent: "Secret", on: false }), /no agent/);
    assert.equal((await named(bob, "Secret"))?.paused, false);
    const { agents } = (await run(ada, { action: "list" })) as { agents: object[] };
    assert.equal(agents.length, 1);
  });
});
