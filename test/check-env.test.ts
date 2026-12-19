import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The image's first step (Dockerfile CMD): a missing setting stops the service before eve starts.
const script = fileURLToPath(new URL("../scripts/check-env.ts", import.meta.url));
const required = {
  HUB_MODEL: "dynamic/any-route",
  HUB_MODEL_CONTEXT_TOKENS: "200000",
  HUB_AI_GATEWAY_URL: "https://gateway.invalid/compat",
  HUB_AI_GATEWAY_KEY: "not-a-real-key",
  WORKFLOW_POSTGRES_URL: "postgres://hub_eve@db.invalid/eve_world",
  WORKFLOW_POSTGRES_ENCRYPTION_KEYS: "[]",
  HUB_DATABASE_URL: "postgres://hub_app@db.invalid/hub",
  WORKOS_CLIENT_ID: "client_0",
  WORKOS_API_KEY: "not-a-real-key",
  HUB_SESSION_SECRET: "not-a-real-secret-not-a-real-secret",
  HUB_WEB_ORIGIN: "https://hub.example.com",
  HUB_EVENT_BUS_ARN: "arn:aws:events:ap-south-1:000000000000:event-busv2/mock",
};
const slack = {
  SLACK_BOT_TOKEN: "not-a-real-token",
  SLACK_SIGNING_SECRET: "not-a-real-secret",
  SLACK_TEAM_ID: "T0",
};

const check = (env: Record<string, string>) =>
  spawnSync(process.execPath, [script], { env, encoding: "utf8" });

test("the service starts without Slack: the web app is the front door", () => {
  const run = check(required);
  assert.equal(run.status, 0, run.stderr);
});

test("the service starts with all of Slack's settings", () => {
  const run = check({ ...required, ...slack });
  assert.equal(run.status, 0, run.stderr);
});

test("half of Slack's settings stops the service, naming the missing ones", () => {
  const run = check({ ...required, SLACK_BOT_TOKEN: slack.SLACK_BOT_TOKEN });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /SLACK_SIGNING_SECRET, SLACK_TEAM_ID/);
  assert.doesNotMatch(run.stderr, /SLACK_BOT_TOKEN/);
});

test("a missing required setting still stops the service", () => {
  const { HUB_WEB_ORIGIN: _, ...rest } = required;
  const run = check(rest);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /HUB_WEB_ORIGIN/);
});
