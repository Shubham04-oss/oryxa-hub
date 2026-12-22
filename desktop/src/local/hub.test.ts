import assert from "node:assert/strict";
import { test } from "node:test";
import { agentOnHub, unknown } from "./hub.ts";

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
