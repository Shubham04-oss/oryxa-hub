import assert from "node:assert/strict";
import { test } from "node:test";
import { mayAnswer, mayUseAgent } from "#lib/slack-access.ts";

const person = {
  userId: "U1",
  userName: undefined,
  fullName: undefined,
  isBot: false,
  isMe: false,
};
const from = (over: object) => ({
  author: person,
  teamId: "T1",
  installationTeamId: undefined,
  raw: { team: "T1" },
  ...over,
});

test("a person in the installed workspace may use the agent", () => {
  assert.equal(mayUseAgent(from({}), "T1"), true);
});

test("the installation's workspace wins over the event's", () => {
  assert.equal(mayUseAgent(from({ teamId: "T2", installationTeamId: "T1" }), "T1"), true);
  assert.equal(mayUseAgent(from({ teamId: "T1", installationTeamId: "T2" }), "T1"), false);
});

test("someone from another company, in a conversation shared with ours, is refused", () => {
  const theirs = { teamId: "T1", installationTeamId: "T1" };
  assert.equal(mayUseAgent(from({ ...theirs, raw: { team: "T2" } }), "T1"), false);
  assert.equal(mayUseAgent(from({ ...theirs, raw: { team: "T1", user_team: "T2" } }), "T1"), false);
  assert.equal(mayUseAgent(from({ ...theirs, raw: { team: "T2", user_team: "T1" } }), "T1"), true);
  // Not known is no.
  assert.equal(mayUseAgent(from({ ...theirs, raw: {} }), "T1"), false);
});

test("only someone in the installed workspace may answer a card", () => {
  assert.equal(mayAnswer({ teamId: "T1" }, "T1"), true);
  assert.equal(mayAnswer({ teamId: "T2" }, "T1"), false);
  assert.equal(mayAnswer({ teamId: undefined }, "T1"), false);
  assert.equal(mayAnswer({ teamId: undefined }, undefined), false);
});

test("another workspace, a bot, and a message with no author are refused", () => {
  assert.equal(mayUseAgent(from({ teamId: "T2" }), "T1"), false);
  assert.equal(mayUseAgent(from({ author: { ...person, isBot: true } }), "T1"), false);
  assert.equal(mayUseAgent(from({ author: undefined }), "T1"), false);
});

test("with no installed workspace configured, everyone is refused", () => {
  assert.equal(mayUseAgent(from({}), undefined), false);
  assert.equal(mayUseAgent(from({}), ""), false);
});
