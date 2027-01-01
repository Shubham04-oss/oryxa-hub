// @vitest-environment happy-dom
// A message from the press of Send until the agent has heard it: where it is shown, what Stop does with
// it, and the orders in which the hub may answer.

import { ClientError } from "eve/client";
import { act, useReducer } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import { forgetChats, sessionIn } from "./data/chats.ts";
import { keepSeat } from "./data/this-mac.ts";
import { useOwnApps } from "./own-app.tsx";
import { Conversation } from "./pages/chat.tsx";
import { PanelProvider } from "./panel.tsx";
import { draw, noop, pickSeat, press, type } from "./test-kit.tsx";

vi.mock("./live-view.tsx", () => ({ default: () => null }));

type Turn = { turnId: string; modelId: string; outcome?: string; said: Told[]; back?: boolean };
type Told = { id: string; text: string; files: string[] };

/** eve as the page sees it, and the hub behind it: what waits behind a stop is dropped (taken-back.ts). */
const eve = vi.hoisted(() => ({
  turns: [] as Turn[],
  queue: [] as Told[],
  stops: 0,
  status: "idle",
  error: undefined as unknown,
  resume: undefined as unknown as () => Promise<void>,
  send: undefined as unknown as (...asked: unknown[]) => Promise<object>,
  cancel: undefined as unknown as () => Promise<object>,
  redraws: new Set<() => void>(),
}));
vi.mock("eve/react", async () => {
  const { useEffect, useState } = await import("react");
  return {
    useEveAgent: ({ initialSession }: { initialSession?: object }) => {
      const [, redraw] = useReducer((n: number) => n + 1, 0);
      // What this page gave eve shows on it at once, and on no other.
      const [mine] = useState<{ text: string; id?: string; failed?: boolean }[]>([]);
      useEffect(() => {
        eve.redraws.add(redraw);
        return () => void eve.redraws.delete(redraw);
      }, []);
      const user = (
        turnId: string | undefined,
        { text, files }: Partial<Told>,
        status?: string,
      ) => ({
        id: `${turnId} ${text}`,
        role: "user",
        metadata: { turnId, status },
        parts: [
          ...(text ? [{ type: "text", text }] : []),
          ...(files ?? []).map((filename) => ({ type: "file", filename, mediaType: "x/y" })),
        ],
      });
      const placed = new Set(eve.turns.flatMap(({ said }) => said.map(({ id }) => id)));
      return {
        session: initialSession,
        status: eve.status,
        error: eve.error,
        events: [],
        messages: [
          ...eve.turns.flatMap(({ turnId, said, modelId }) => [
            ...said.map((one) => user(turnId, one)),
            {
              id: `${turnId}a`,
              role: "assistant",
              metadata: { turnId },
              parts: modelId ? [{ type: "text", text: `${turnId} answers`, state: "done" }] : [],
            },
          ]),
          ...mine.flatMap((one) =>
            one.id && placed.has(one.id)
              ? []
              : [user(undefined, one, one.failed ? "failed" : "submitted")],
          ),
        ],
        view: {
          turns: eve.turns.map((one) => ({ ...one })),
          deliveries: Object.fromEntries([
            ...eve.turns.flatMap(({ turnId, outcome, said }) =>
              said.map(({ id }) => [id, { turnId, status: outcome ? "settled" : "consumed" }]),
            ),
            ...Array.from({ length: eve.stops }, (_, n) => [`c${n + 1}`, { status: "settled" }]),
          ]),
        },
        send: async (what: string | { text?: string; filename?: string }[], more?: object) => {
          const parts = typeof what === "string" ? [{ text: what }] : what;
          const text = parts.flatMap((part) => part.text ?? []).join("");
          const one = { text } as (typeof mine)[number];
          mine.push(one);
          redraw();
          try {
            const taken = (await eve.send(what, more)) as { deliveryId: string };
            one.id = taken.deliveryId;
            return taken;
          } catch (error) {
            one.failed = true;
            throw error;
          } finally {
            redraw();
          }
        },
        cancel: () => eve.cancel(),
        resume: () => eve.resume(),
      };
    },
  };
});
vi.mock("eve/events", () => {
  type View = { turns: Turn[]; deliveries: Record<string, object> };
  return {
    openInteractions: () => [],
    session: () => ({ status: "open" }),
    activeTurn: (view: View) => view.turns.find(({ outcome }) => !outcome),
    turns: (view: View) => view.turns,
    turn: (view: View, id: string) => view.turns.find(({ turnId }) => turnId === id),
    delivery: (view: View, id: string) => view.deliveries[id],
    runs: (view: View, of?: { turnId: string }) =>
      view.turns.filter(({ turnId, modelId }) => modelId && (!of || turnId === of.turnId)),
    data: (view: View) => view.turns.filter(({ back }) => back),
    part: () => undefined,
    call: () => undefined,
  };
});

const redraw = () => {
  for (const one of eve.redraws) one();
};
let count = 0;
let writes = "mac/claude";
const begin = (said: Told[], more: Partial<Turn> = {}) =>
  eve.turns.push({ turnId: `t${eve.turns.length}`, modelId: writes, said, ...more });
/** eve takes a message: it begins a turn, or waits for the one that runs. */
const take = (what: unknown) => {
  const parts = typeof what === "string" ? [{ text: what }] : (what as Record<string, string>[]);
  const one = {
    id: `d${++count}`,
    text: parts.flatMap((part) => part.text ?? []).join(""),
    files: parts.flatMap((part) => part.filename ?? []),
  };
  if (eve.turns.some(({ outcome }) => !outcome)) eve.queue.push(one);
  else begin([one]);
  return { sessionId: "s1", deliveryId: one.id };
};
/** The reply ends, and what waited is heard, or dropped if that was a stop. */
const end = (outcome: "completed" | "cancelled") => {
  const last = eve.turns.find((one) => !one.outcome);
  if (last) last.outcome = outcome;
  const said = eve.queue.splice(0);
  if (said.length)
    begin(said, outcome === "cancelled" ? { outcome, back: true, modelId: "" } : undefined);
  redraw();
};
const stopped = async () => {
  const deliveryId = `c${eve.stops + 1}`;
  end("cancelled");
  eve.stops++;
  redraw();
  return { deliveryId };
};

type Asked = { path: string; method?: string; body?: string; headers: Headers };
const hub = { calls: [] as Asked[], answer: (_: Asked): unknown => undefined };

beforeEach(() => {
  Object.assign(eve, { turns: [], queue: [], stops: 0, status: "idle", error: undefined });
  eve.send = vi.fn(async (what) => take(what));
  eve.cancel = vi.fn(stopped);
  eve.resume = vi.fn(async () => {});
  Object.assign(hub, { calls: [], answer: () => undefined });
  writes = "mac/claude";
  forgetChats();
  sessionStorage.clear();
  localStorage.clear();
  keepSeat("p1", "claude", "cloud");
  vi.stubGlobal("thisMac", { check: async () => ({ status: "ready" }) });
  vi.stubGlobal("fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = String(url).replace(/^.*\/eve\/v1\//, "");
    const { method, body } = init;
    const asked = { path, method, body: String(body), headers: new Headers(init.headers) };
    hub.calls.push(asked);
    const answer = await hub.answer(asked);
    if (answer instanceof Response) return answer;
    const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
    const me = { person: "p1", organization: { name: "Acme" }, role: "member" };
    return Response.json({ ...me, agent, agents: [agent], ok: true, ...(answer as object) });
  });
});
afterEach(() => vi.unstubAllGlobals());

const saved = { agent: "a1", session: { sessionId: "s1", streamIndex: 0 } };
function Page(props: { saved: object; reopen: () => void; onReady: (leave: () => void) => void }) {
  const [isGone, leave] = useReducer(() => true, false);
  props.onReady(leave);
  return isGone ? null : <Conversation id="c1" saved={props.saved} reopen={props.reopen} />;
}
async function open(
  as: object = saved,
  before: (session: Pick<Session, "refresh">) => void = noop,
) {
  let go = noop;
  const reopen = vi.fn();
  const session = {
    person: { id: "p1" },
    reload: vi.fn(),
    refresh: vi.fn(async () => true),
    expire: vi.fn(),
    signOut: noop,
  };
  before(session);
  const at = await draw(
    <SessionProvider value={session as unknown as Session}>
      <AgentsProvider chats={[]}>
        <PanelProvider>
          <Looks />
          <Page saved={as} reopen={reopen} onReady={(leave) => (go = leave)} />
        </PanelProvider>
      </AgentsProvider>
    </SessionProvider>,
  );
  const leave = () => act(async () => go());
  return { at, leave, reopen, session };
}
const box = (at: ParentNode) => at.querySelector("textarea")?.value;
/** What of the person's the chat shows; one that was not sent says so. */
const mine = (at: ParentNode) =>
  [...at.querySelectorAll("[data-role=user]")].map((line) =>
    [...line.children]
      .slice(1)
      .map((part) => part.textContent)
      .join(" | "),
  );
const say = async (at: ParentNode, words: string) => {
  await type(at.querySelector("textarea") as HTMLTextAreaElement, words);
  await press("button", "Send", at);
};
const runs = () => {
  eve.status = "busy";
  begin([{ id: "d0", text: "Compare them", files: [] }]);
};
/** Outside act(), which would draw nothing until it is over. */
const soon = async (check: () => void) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  await vi.waitFor(check).finally(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
};
/** What the frame round every page does for it: looks at the person's own apps. */
function Looks() {
  useOwnApps();
  return null;
}
/** Holds back every answer to this, until it is called with the way to go on. */
function slow(which: (asked: Asked) => boolean) {
  const waits: ((answer?: unknown) => void)[] = [];
  hub.answer = (asked) => (which(asked) ? new Promise((done) => waits.push(done)) : undefined);
  return (n = 0, answer?: unknown) => act(async () => waits[n]?.(answer));
}
/** A stop that is under way until it is let go on. */
function slowStop() {
  let go = noop;
  eve.cancel = vi.fn(() => new Promise<object>((done) => (go = () => void stopped().then(done))));
  return () => act(async () => go());
}
const isPut = ({ method }: Asked) => method === "PUT";
const HEARS = "Claude hears this when it is done.";

it("says that their own Claude hears a follow-up later, and nothing of our cloud", async () => {
  runs();
  const { at } = await open();
  expect(at.textContent).not.toContain(HEARS);
  await say(at, "In euros");
  expect(mine(at)).toEqual(["Compare them", "In euros"]);
  expect(at.textContent).toContain(HEARS);
  await act(async () => end("completed"));
  expect(mine(at)).toEqual(["Compare them", "In euros"]);
  expect(at.textContent).not.toContain(HEARS);
});

it("says nothing where our cloud answers", async () => {
  writes = "any-route";
  runs();
  keepSeat("p1", "cloud", "cloud");
  const { at } = await open();
  await say(at, "In euros");
  expect(at.textContent).not.toContain("when it is done");
});

it("Stop gives back what was not heard, and it runs only once it is sent again", async () => {
  runs();
  const go = slowStop();
  const { at } = await open();
  await say(at, "In euros");
  await say(at, "And in yen");
  await press("button", "Stop", at);
  // They write on before it is there again.
  await type(at.querySelector("textarea") as HTMLTextAreaElement, "Typed");
  await go();
  await soon(() => expect(box(at)).toBe("In euros\n\nAnd in yen\n\nTyped"));
  expect(mine(at)).toEqual(["Compare them"]);
  expect(at.textContent).not.toContain(HEARS);
  await press("button", "Send", at);
  expect(mine(at)).toEqual(["Compare them", "In euros\n\nAnd in yen\n\nTyped"]);
  expect(eve.send).toHaveBeenCalledTimes(3);
});

it("Stop and send now has it heard at once, all of it as one message", async () => {
  runs();
  const { at } = await open();
  await say(at, "In euros");
  await say(at, "And in yen");
  await press("button", "Stop and send now", at);
  await soon(() => expect(eve.send).toHaveBeenCalledTimes(3));
  expect(vi.mocked(eve.send).mock.lastCall?.[0]).toBe("In euros\n\nAnd in yen");
  expect([mine(at), box(at)]).toEqual([["Compare them", "In euros\n\nAnd in yen"], ""]);
  expect(eve.cancel).toHaveBeenCalledOnce();
});

it("Stop pressed while that is under way wins: it is in the box, and nothing is sent", async () => {
  runs();
  const go = slowStop();
  const { at } = await open();
  await say(at, "In euros");
  await press("button", "Stop and send now", at);
  await press("button", "Stop", at);
  await go();
  await soon(() => expect(box(at)).toBe("In euros"));
  expect(eve.send).toHaveBeenCalledOnce();
  expect(mine(at)).toEqual(["Compare them"]);
});

it("a stop that fails leaves the message where it waits, and says so", async () => {
  runs();
  eve.cancel = vi.fn(async () => Promise.reject(new TypeError("Failed to fetch")));
  const { at } = await open();
  await say(at, "In euros");
  await press("button", "Stop and send now", at);
  await soon(() => expect(at.textContent).toContain("Cannot reach your agent."));
  expect([mine(at), box(at)]).toEqual([["Compare them", "In euros"], ""]);
  await act(async () => end("completed"));
  expect([mine(at), box(at)]).toEqual([["Compare them", "In euros"], ""]);
});

it("a reply that was over by itself as Stop was pressed: the next one stops too, and stays", async () => {
  runs();
  const { at } = await open();
  await say(at, "In euros");
  eve.cancel = vi.fn(async () => {
    if (eve.stops) return stopped();
    end("completed");
    eve.stops++;
    redraw();
    return { deliveryId: "c1" };
  });
  await press("button", "Stop", at);
  await soon(() => expect(eve.cancel).toHaveBeenCalledTimes(2));
  await soon(() => expect(eve.turns.at(-1)?.outcome).toBe("cancelled"));
  expect([mine(at), box(at)]).toEqual([["Compare them", "In euros"], ""]);
});

it("one still on its way as Stop is pressed is in the box once the hub has dropped it", async () => {
  runs();
  let go = noop;
  eve.send = vi.fn(
    (what) =>
      new Promise<object>((done) => {
        const taken = take(what);
        go = () => done(taken);
      }),
  );
  const { at } = await open();
  await say(at, "In euros");
  await press("button", "Stop", at);
  expect(box(at)).toBe("");
  await act(async () => go());
  await soon(() => expect(box(at)).toBe("In euros"));
  expect(mine(at)).toEqual(["Compare them"]);
});

it("one that has not gone yet as Stop is pressed never goes", async () => {
  runs();
  const go = slow(isPut);
  const { at } = await open();
  await say(at, "In euros");
  expect(mine(at)).toEqual(["Compare them", "In euros"]);
  await press("button", "Stop", at);
  expect([mine(at), box(at)]).toEqual([["Compare them"], "In euros"]);
  await go();
  expect(eve.send).not.toHaveBeenCalled();
  expect([mine(at), box(at)]).toEqual([["Compare them"], "In euros"]);
});

it("a file comes back with what is in it", async () => {
  runs();
  const { at } = await open();
  const input = at.querySelector("input[type=file]") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new File(["x"], "a.pdf")] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await soon(() => expect(at.textContent).toContain("a.pdf"));
  await say(at, "Read it");
  await press("button", "Stop", at);
  await soon(() => expect(box(at)).toBe("Read it"));
  expect(at.querySelector("[aria-label=Attached]")?.textContent).toBe("a.pdf1 byte");
  expect(at.textContent).not.toContain("Could not keep");
});

it("picking another one sends what was not heard along, once", async () => {
  runs();
  const { at } = await open();
  await say(at, "In euros");
  await pickSeat(at, "Claude", "Codex");
  await say(at, "And in yen");
  await soon(() => expect(eve.send).toHaveBeenCalledTimes(2));
  expect(vi.mocked(eve.send).mock.lastCall).toEqual([
    "In euros\n\nAnd in yen",
    { headers: { "x-oryxa-seat": "codex" } },
  ]);
  expect([mine(at), box(at)]).toEqual([["Compare them", "In euros\n\nAnd in yen"], ""]);
});

it("the same that then does not go is all in the box, in its order", async () => {
  runs();
  const { at } = await open();
  await say(at, "In euros");
  await pickSeat(at, "Claude", "Codex");
  eve.send = vi.fn(async () => Promise.reject(new TypeError("Failed to fetch")));
  await say(at, "And in yen");
  await soon(() => expect(box(at)).toBe("In euros\n\nAnd in yen"));
  expect(mine(at)).toEqual(["Compare them"]);
});

it("is there when the person comes back, once, and as eve shows it from then on", async () => {
  runs();
  const first = await open();
  await say(first.at, "In euros");
  await first.leave();
  const { at } = await open();
  expect(mine(at)).toEqual(["Compare them", "In euros"]);
  expect(at.textContent).toContain(HEARS);
  await act(async () => end("completed"));
  expect(mine(at)).toEqual(["Compare them", "In euros"]);
  expect(at.textContent).not.toContain(HEARS);
});

it("Stop after coming back gives it back as well", async () => {
  runs();
  const first = await open();
  await say(first.at, "In euros");
  await first.leave();
  const { at } = await open();
  await press("button", "Stop", at);
  await soon(() => expect(box(at)).toBe("In euros"));
  expect(mine(at)).toEqual(["Compare them"]);
});

it("left as the stop is under way, it is in the box when the person is back", async () => {
  runs();
  let go = noop;
  eve.cancel = vi.fn(() => new Promise<object>((done) => (go = () => void stopped().then(done))));
  const first = await open();
  await say(first.at, "In euros");
  await press("button", "Stop", first.at);
  await first.leave();
  await act(async () => go());
  const { at } = await open();
  await soon(() => expect(box(at)).toBe("In euros"));
  expect(mine(at)).toEqual(["Compare them"]);
});

it("one stopped in another window says that it was not sent, until it is said again", async () => {
  runs();
  eve.queue.push({ id: "x", text: "In euros", files: [] });
  end("cancelled");
  const { at } = await open();
  expect([mine(at), box(at)]).toEqual([["Compare them", "In euros | Not sent"], ""]);
  await say(at, "In euros");
  expect(mine(at)).toEqual(["Compare them", "In euros"]);
});

it("is in the chat while the list saves slowly, also for whoever leaves and comes back", async () => {
  begin([{ id: "d0", text: "Hello", files: [] }], { outcome: "completed" });
  const go = slow(isPut);
  const first = await open();
  await say(first.at, "In euros");
  expect([mine(first.at), box(first.at)]).toEqual([["Hello", "In euros"], ""]);
  await first.leave();
  const { at } = await open();
  expect([mine(at), box(at)]).toEqual([["Hello", "In euros"], ""]);
  hub.answer = ({ path }) => (path.startsWith("session/") ? take("In euros") : undefined);
  await go();
  await soon(() => expect(eve.turns).toHaveLength(2));
  await act(async () => redraw());
  expect([mine(at), box(at)]).toEqual([["Hello", "In euros"], ""]);
  // By a plain request alone: eve's own part of the page that was left would open its stream again.
  expect(eve.send).not.toHaveBeenCalled();
  const asked = hub.calls.filter(({ path }) => path.startsWith("session"));
  expect(asked.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST session/s1"]);
});

it("is in the box when it fails after the person has left and come back", async () => {
  begin([{ id: "d0", text: "Hello", files: [] }], { outcome: "completed" });
  const go = slow(isPut);
  const first = await open();
  await say(first.at, "In euros");
  await first.leave();
  const { at } = await open();
  await go(0, Response.json({ code: "x" }, { status: 500 }));
  expect([mine(at), box(at)]).toEqual([["Hello"], "In euros"]);
});

it("a first message that goes after its page was left begins the chat, which then opens", async () => {
  const go = slow(isPut);
  const first = await open({});
  await say(first.at, "Hello");
  await first.leave();
  const back = await open({ agent: "a1" });
  expect(mine(back.at)).toEqual(["Hello"]);
  hub.answer = ({ path, headers }) => {
    if (path !== "session") return;
    expect(headers.get("x-oryxa-chat")).toBe("c1");
    expect(headers.get("x-oryxa-seat")).toBe("claude");
    return Response.json(take("Hello"), { headers: { "x-eve-session-id": "s1" } });
  };
  await go();
  await soon(() => expect(back.reopen).toHaveBeenCalledOnce());
  expect(sessionIn("p1", "c1")).toBe("s1");
  await back.leave();
  const { at } = await open();
  expect([mine(at), box(at)]).toEqual([["Hello"], ""]);
});

it("a second message waits for the hub's answer to the first, which is never overtaken", async () => {
  begin([{ id: "d0", text: "Hello", files: [] }], { outcome: "completed" });
  let go = noop;
  eve.send = vi.fn(async (what) => {
    if (what === "Cancel it") await new Promise<void>((done) => (go = done));
    return take(what);
  });
  const { at } = await open();
  await say(at, "Cancel it");
  await say(at, "Book the train");
  expect(eve.send).toHaveBeenCalledOnce();
  expect(mine(at)).toEqual(["Hello", "Cancel it", "Book the train"]);
  await act(async () => go());
  await soon(() => expect(eve.send).toHaveBeenCalledTimes(2));
  expect([...(eve.turns.at(-1)?.said ?? []), ...eve.queue].map(({ text }) => text)).toEqual([
    ...["Cancel it", "Book the train"],
  ]);
});

it("two that go after their page was left are one chat, in their order", async () => {
  const go = slow(isPut);
  const { at, leave } = await open({});
  await say(at, "Hello");
  await say(at, "In euros");
  await leave();
  let answer = noop;
  hub.answer = ({ path, body = "" }) => {
    if (!path.startsWith("session")) return;
    const taken = take(JSON.parse(body).message);
    if (path !== "session") return taken;
    return new Promise((done) => {
      answer = () => done(Response.json(taken, { headers: { "x-eve-session-id": "s1" } }));
    });
  };
  await go(1);
  await go(0);
  await act(async () => answer());
  await soon(() => expect(eve.queue.map(({ text }) => text)).toEqual(["In euros"]));
  const asked = hub.calls.filter(({ path }) => path.startsWith("session"));
  expect(asked.map(({ path }) => path)).toEqual(["session", "session/s1"]);
});

it("nothing goes for someone who has signed out since", async () => {
  const go = slow(isPut);
  const { at, leave } = await open();
  await say(at, "In euros");
  await leave();
  forgetChats();
  hub.answer = () => undefined;
  await go();
  expect(hub.calls.filter(({ path }) => path.startsWith("session"))).toEqual([]);
  expect(eve.send).not.toHaveBeenCalled();
});

const REFUSED = () =>
  Promise.reject(new ClientError(409, JSON.stringify({ code: "session_recorded" })));

it.each([
  ["the same, is in the chat alone", "Hello", ["Hello"], ""],
  ["another one, is in the box", "Hello again", ["Hello"], "Hello again"],
])("a first message that the hub refuses, as it had one: %s", async (_, words, shown, left) => {
  eve.send = vi.fn(REFUSED);
  const { at, reopen, leave } = await open({ agent: "a1" });
  await say(at, words);
  await soon(() => expect(reopen).toHaveBeenCalledOnce());
  await leave();
  begin([{ id: "d0", text: "Hello", files: [] }]);
  eve.status = "resuming";
  const back = await open();
  eve.status = "busy";
  await act(async () => redraw());
  expect([mine(back.at), box(back.at)]).toEqual([shown, left]);
  expect(back.at.textContent).not.toContain("may have been sent");
});

it("a sign-in renewed after the page was left opens no stream", async () => {
  let renewed = noop;
  const { leave, session } = await open(saved, (session) => {
    session.refresh = vi.fn(() => new Promise<boolean>((done) => (renewed = () => done(true))));
    eve.error = new ClientError(401, JSON.stringify({ code: "invalid_token" }));
  });
  expect(session.refresh).toHaveBeenCalledOnce();
  await leave();
  await act(async () => renewed());
  expect(eve.resume).not.toHaveBeenCalled();
});
