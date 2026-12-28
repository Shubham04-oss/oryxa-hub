// @vitest-environment happy-dom
// A chat that an older version of eve ran, read out by eve itself as the hub sends it after an upgrade.
import { expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import { Conversation } from "./pages/chat.tsx";
import { PanelProvider } from "./panel.tsx";
import { draw, named, noop } from "./test-kit.tsx";

/** One turn as eve writes it down; without a `reply`, the old hub went down in the middle of it. */
function turn(n: number, asked: string, reply?: string) {
  const [turnId, runId, deliveryId] = [`turn_${n}`, `run_${n}`, `d${n}`];
  const partId = `${runId}.0`;
  const [ofTurn, ofRun] = [{ turnId }, { turnId, runId }];
  const principal = { id: "p1", type: "user" };
  const source = { channel: "channel:eve" };
  const facts: [string, object, object?][] = [
    ["delivery.admitted", { deliveryId, principal, source }],
    [
      "turn.started",
      { turnId, cause: { deliveryId }, follows: n ? `turn_${n - 1}` : null },
      ofTurn,
    ],
    ["delivery.consumed", { deliveryId, turnId, parts: [{ kind: "text", text: asked }] }, ofTurn],
    ["model.requested", { runId, owner: { turnId } }, ofRun],
    ["model.started", { runId, attempt: 0, modelId: "m" }, ofRun],
  ];
  if (reply)
    facts.push(
      ["content.completed", { runId, partId, kind: "text", phase: "reply", value: reply }, ofRun],
      ["model.settled", { runId, outcome: "completed", finishReason: "stop" }, ofRun],
      ["turn.settled", { turnId, outcome: "completed", reply: [partId] }, ofTurn],
      ["delivery.settled", { deliveryId, turnId, outcome: "handled" }],
    );
  return facts.map(([type, data, scope]) => ({ type, data, ...(scope && { scope }) }));
}

/** The chat drawn as it opens after the upgrade, whose history the hub answers with. */
async function openOld(history: () => Response) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/session/s1/stream")) {
      const whole = url.includes("follow=false");
      asked.push(whole ? "history" : "live");
      if (whole) return history();
      const body = { ok: false, code: "session_stranded", eveVersion: "1.18.0" };
      return Response.json(body, { status: 409 });
    }
    const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
    return Response.json({ ok: true, person: "p1", role: "member", agent, agents: [agent] });
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  const session = { person: { id: "p1" }, refresh: async () => true, expire: noop };
  const saved = { session: { sessionId: "s1", streamIndex: 0 } };
  const at = await draw(
    <SessionProvider value={session as unknown as Session}>
      <AgentsProvider chats={[]}>
        <PanelProvider>
          <Conversation id="c1" saved={saved} reopen={noop} />
        </PanelProvider>
      </AgentsProvider>
    </SessionProvider>,
  );
  return { at, asked };
}

const OVER = "This conversation can’t continue after an update.";

it("can still be read, says that it is over, and shows nothing as under way", async () => {
  const facts = [...turn(0, "A train to Goa?", "The 07:10."), ...turn(1, "Book it.")];
  const lines = facts.map((fact) =>
    JSON.stringify({ at: "2026-12-28T07:46:38.800Z", facts: [fact] }),
  );
  const { at, asked } = await openOld(
    () =>
      new Response(`${lines.join("\n")}\n`, {
        headers: {
          "content-type": "application/x-ndjson; charset=utf-8",
          "x-eve-session-id": "s1",
          "x-eve-stream-format": "ndjson",
          "x-eve-stream-tail-index": String(lines.length - 1),
          "x-eve-stream-version": "27",
        },
      }),
  );
  await vi.waitFor(() => expect(at.textContent).toContain("The 07:10."));
  for (const words of ["A train to Goa?", "Book it.", OVER])
    expect(at.textContent).toContain(words);
  expect(at.querySelector("textarea")?.disabled).toBe(true);
  expect(named("button", "Stop", at)).toBeUndefined();
  expect(at.querySelector(".planet.nod")).toBeNull();
  expect(asked).toEqual(["live", "history"]);
});

it("says that it is over when its history can't be read either, and asks once", async () => {
  const { at, asked } = await openOld(() => Response.json({ ok: false }, { status: 404 }));
  await vi.waitFor(() => expect(asked).toEqual(["live", "history"]));
  await vi.waitFor(() => expect(at.textContent).toContain(OVER));
  expect(asked).toEqual(["live", "history"]);
});
