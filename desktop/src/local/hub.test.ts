import assert from "node:assert/strict";
import { test } from "node:test";
import { agentOnHub, signedInAgent, unknown } from "./hub.ts";

const profile = { name: "Ann", timeZone: "Asia/Kolkata", workStart: "", workEnd: "" };
const main = { kind: "main", name: "Atlas", job: "", instructions: "Be brief.", permission: "ask" };
const hub =
  (...agents: object[]) =>
  async (route: string) =>
    route === "agents" ? { agents, laptopPaired: false } : { profile };

test("is the person's main agent, by its name and instructions, working for them", async () => {
  const { about, permission } = await agentOnHub(hub({ ...main, kind: "specialist" }, main));
  assert.match(about, /You are called "Atlas"[\s\S]*Be brief\.[\s\S]*Call them "Ann"/);
  assert.equal(permission, "ask");
});

test("acts without asking only on the hub's own word for it", async () => {
  const permissionOf = async (permission: string) =>
    (await agentOnHub(hub({ ...main, permission }))).permission;
  assert.equal(await permissionOf("do_anything"), "do_anything");
  assert.equal(await permissionOf("Do_Anything"), "ask");
  assert.equal(await permissionOf(""), "ask");
});

test("is nobody in particular, and asks, without a main agent; a refusal is passed on", async () => {
  assert.deepEqual(await agentOnHub(hub()), unknown);
  assert.equal(unknown.permission, "ask");
  await assert.rejects(
    agentOnHub(async () => Promise.reject(new Error("401"))),
    /401/,
  );
});

test("is off only on the hub's own word for it", async () => {
  const off = async (state: string) => (await agentOnHub(hub({ ...main, state }))).paused;
  assert.equal(await off("paused"), true);
  assert.equal(await off("idle"), false);
  assert.equal(unknown.paused, false);
});

/** A hub whose every answer the test gives, in any order. */
function answering() {
  const asked: { route: string; say: (answer: unknown) => void; refuse: () => void }[] = [];
  const get = (route: string) =>
    new Promise((say, no) => asked.push({ route, say, refuse: () => no(new Error("401")) }));
  /** Answers the nth look at the hub, which asks for the agents and the profile. */
  const say = (n: number, agent: object) => {
    asked[n * 2]?.say({ agents: [agent] });
    asked[n * 2 + 1]?.say({ profile });
  };
  return { get, say, refuse: (n: number) => asked[n * 2]?.refuse() };
}
const anns = { ...main, permission: "do_anything" };

test("signed out, or not reached, nothing of the last person's agent is left", async () => {
  let answer = hub(anns);
  const agent = signedInAgent((route) => answer(route));
  assert.deepEqual(agent.now(), unknown);
  await agent.refresh();
  assert.equal(agent.now().permission, "do_anything");
  assert.match(agent.now().about, /Atlas/);
  answer = async () => Promise.reject(new Error("the hub answered 401"));
  await agent.refresh();
  assert.deepEqual(agent.now(), unknown);
  assert.equal(agent.now().permission, "ask");
});

test("signed in as someone else, it is theirs, whatever order the answers come in", async () => {
  const { get, say } = answering();
  const agent = signedInAgent(get);
  void agent.refresh();
  void agent.refresh();
  say(1, { ...main, name: "Nova" });
  say(0, anns);
  await agent.settled();
  assert.match(agent.now().about, /Nova/);
  assert.doesNotMatch(agent.now().about, /Atlas/);
  assert.equal(agent.now().permission, "ask");
});

test("what waits for the hub hears of a sign-out before it goes on", async () => {
  const { get, say, refuse } = answering();
  const agent = signedInAgent(get);
  void agent.refresh();
  say(0, anns);
  await agent.settled();
  void agent.refresh();
  const sending = agent.settled().then(() => agent.now());
  refuse(1);
  assert.deepEqual(await sending, unknown);
});

test("a hub that never answers is one that can't be reached", async () => {
  let answer: (route: string) => Promise<unknown> = hub(anns);
  const agent = signedInAgent((route) => answer(route), 5);
  await agent.refresh();
  answer = () => new Promise(() => undefined);
  await agent.refresh();
  assert.deepEqual(agent.now(), unknown);
});

test("a fast newer refresh does not wait behind an earlier stalled one", async () => {
  const { get, say } = answering();
  const agent = signedInAgent(get, 10_000);
  const started = performance.now();
  // First refresh stalls; second answers right away.
  void agent.refresh();
  const latest = agent.refresh();
  say(1, { ...main, name: "Nova" });
  await latest;
  assert.ok(performance.now() - started < 1_000, "should not wait for the stalled 10s timeout");
  assert.match(agent.now().about, /Nova/);
  // When the earlier stalled refresh eventually answers, it is ignored.
  say(0, anns);
  await new Promise(setImmediate);
  assert.match(agent.now().about, /Nova/);
  assert.equal(agent.now().permission, "ask");
});
