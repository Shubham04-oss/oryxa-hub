// The agent's chart instructions: offered in the app only, never in Slack.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import capabilities from "#instructions/capabilities.ts";
import { capabilitiesText } from "#lib/about.ts";

async function resolved(who: SessionAuthContext | null): Promise<{ content?: string } | null> {
  const [dynamic] = Object.getOwnPropertySymbols(capabilities);
  const run = (
    capabilities as unknown as Record<
      symbol,
      (ctx: unknown) => Promise<{ content?: string } | null>
    >
  )[dynamic as symbol];
  return run({
    session: { id: "ses_chart", auth: { current: who } },
    turn: { id: "turn_1" },
    memo: async (_key: unknown, load: () => Promise<unknown>) => load(),
  });
}

describe("chart instructions in capabilitiesText", () => {
  const tools = ["web_search", "read_page"];

  test("tells the agent how and when to write a chart block in the app", () => {
    const text = capabilitiesText({ tools, connected: [], connectable: [] });
    assert.match(text, /chart/i);
    assert.match(text, /```?chart|`chart`/);
    assert.match(text, /"bar"\|"stacked"\|"line"/);
    assert.match(text, /four numbers/i);
    assert.match(text, /in the app only/i);
  });

  test("omits chart instructions outside the app (such as Slack)", async () => {
    const outside = capabilitiesText({ tools, connected: [], connectable: [], inApp: false });
    assert.doesNotMatch(outside, /chart/i);

    // A Slack caller is never offered charts even if a person row were attached.
    const slackCaller: SessionAuthContext = {
      principalType: "user",
      principalId: "slack:T1:U1",
      authenticator: "slack-webhook",
      attributes: {},
    };
    const result = await resolved(slackCaller);
    assert.equal(result, null);
  });
});
