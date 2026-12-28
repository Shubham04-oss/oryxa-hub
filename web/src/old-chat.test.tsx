// @vitest-environment happy-dom
// A chat that is over, read out by eve itself as the hub sends it: an older version of eve ran it, or
// it ended.
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import { boxOf, forgetChats } from "./data/chats.ts";
import { Conversation } from "./pages/chat.tsx";
import { PanelProvider } from "./panel.tsx";
import { draw, key, named, noop, press, type } from "./test-kit.tsx";

beforeEach(forgetChats);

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

const drawn = () => {
  const session = { person: { id: "p1" }, refresh: async () => true, expire: noop };
  const saved = { session: { sessionId: "s1", streamIndex: 0 } };
  return draw(
    <SessionProvider value={session as unknown as Session}>
      <AgentsProvider chats={[]}>
        <PanelProvider>
          <Conversation id="c1" saved={saved} reopen={noop} />
        </PanelProvider>
      </AgentsProvider>
    </SessionProvider>,
  );
};
const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
const me = { ok: true, person: "p1", role: "member", agent, agents: [agent] };

/** What eve has written down of a chat, as the hub sends it. */
function streamOf(facts: object[]) {
  const at = "2026-12-28T07:46:38.800Z";
  const lines = facts.map((fact) => JSON.stringify({ at, facts: [fact] }));
  return new Response(`${lines.join("\n")}\n`, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "x-eve-session-id": "s1",
      "x-eve-stream-format": "ndjson",
      "x-eve-stream-tail-index": String(lines.length - 1),
      "x-eve-stream-version": "27",
    },
  });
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
    return Response.json(me);
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  return { at: await drawn(), asked };
}

const OVER = "This chat can’t continue after an update.";

it("can still be read, says that it is over, and shows nothing as under way", async () => {
  const facts = [...turn(0, "A train to Goa?", "The 07:10."), ...turn(1, "Book it.")];
  const { at, asked } = await openOld(() => streamOf(facts));
  await vi.waitFor(() => expect(at.textContent).toContain("The 07:10."));
  for (const words of ["A train to Goa?", "Book it.", OVER])
    expect(at.textContent).toContain(words);
  expect(at.querySelector("textarea")?.disabled).toBe(true);
  expect(named("button", "Stop", at)).toBeUndefined();
  expect(at.querySelector(".line-mascot.nod")).toBeNull();
  expect(asked).toEqual(["live", "history"]);
});

it("still has the file its agent gave, to download", async () => {
  const ofRun = { turnId: "turn_0", runId: "run_0" };
  const file = { path: "/workspace/fares.xlsx", name: "fares.xlsx", size: 4096, sha256: "a" };
  const capability = { kind: "tool", name: "share_file", label: "Getting fares.xlsx ready" };
  const input = { path: file.path };
  const settled = { outcome: "completed", output: file, label: "Gave you fares.xlsx" };
  const facts: [string, object][] = [
    ["call.requested", { owner: { runId: "run_0" }, capability, input }],
    ["call.started", {}],
    ["call.settled", settled],
  ];
  const call = facts.map(([type, data]) => ({
    type,
    data: { callId: "c1", ...data },
    scope: ofRun,
  }));
  const history = turn(0, "The fares?", "Here they are.").toSpliced(5, 0, ...call);
  const { at } = await openOld(() => streamOf(history));
  await vi.waitFor(() => expect(at.textContent).toContain("Here they are."));
  expect(at.textContent).toContain("Gave you fares.xlsx");
  expect(at.querySelector(".message-cards h2")?.textContent).toBe("fares.xlsx");
  expect(at.querySelector(".message-cards")?.textContent).toContain("4 KB");
  expect(named("button", "Download", at)).toBeDefined();
});

it("says that it is over when its history can't be read either, and asks once", async () => {
  const { at, asked } = await openOld(() => Response.json({ ok: false }, { status: 404 }));
  await vi.waitFor(() => expect(asked).toEqual(["live", "history"]));
  await vi.waitFor(() => expect(at.textContent).toContain(OVER));
  expect(asked).toEqual(["live", "history"]);
});

const ENDED = "This chat has ended.";
/** A chat that eve ended, and what the hub answers to a message in it. */
async function openEnded(facts: object[], whenSent = () => new Response()) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/session/s1/stream")) return streamOf(facts);
    if (url.endsWith("/session/s1") && init?.method === "POST") return whenSent();
    return Response.json(me);
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  return drawn();
}
const boxIn = (at: ParentNode) => at.querySelector("textarea") as HTMLTextAreaElement;

it.each([
  ["by a file, in the middle of a reply", turn(0, "Read this."), "failed"],
  ["after 30 days without a word", turn(0, "A train to Goa?", "The 07:10."), "completed"],
])("says that it ended %s, and offers a new one", async (_, facts, outcome) => {
  const error = { code: "SESSION_FAILED", message: "no" };
  const data = { outcome, ...(outcome === "failed" && { error }) };
  const at = await openEnded([...facts, { type: "session.ended", data }]);
  await vi.waitFor(() => expect(at.textContent).toContain(ENDED));
  expect(boxIn(at).disabled).toBe(true);
  expect(named("button", "New chat", at)).toBeDefined();
  for (const words of ["Try again", "Stop"]) expect(named("button", words, at)).toBeUndefined();
  expect(at.querySelector(".line-mascot.nod")).toBeNull();
});

it("takes what was written along to the new chat when it ended while open", async () => {
  const body = { code: "session_not_active", error: "Session is not active.", ok: false };
  const at = await openEnded(turn(0, "A train to Goa?", "The 07:10."), () =>
    Response.json(body, { status: 409 }),
  );
  await vi.waitFor(() => expect(at.textContent).toContain("The 07:10."));
  expect(at.textContent).not.toContain(ENDED);
  await vi.waitFor(() => expect(boxIn(at).disabled).toBe(false));
  await type(boxIn(at), "And back?");
  await key(boxIn(at), "Enter");
  await vi.waitFor(() => expect(at.textContent).toContain(ENDED));
  expect(at.textContent).not.toContain("Cannot reach your agent.");
  expect(boxIn(at).value).toBe("And back?");
  await act(() => press("button", "New chat", at));
  expect(boxOf("p1", "c2", true).now().draft).toBe("And back?");
  expect(boxIn(at).value).toBe("");
});
