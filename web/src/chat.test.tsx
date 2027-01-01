// @vitest-environment happy-dom
// The conversation in each of its states, the agent's Markdown, and what each hub answer means.
import { useLocation } from "@tanstack/react-router";
import { act, type ReactNode, useReducer } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { waitingFor } from "./asked.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import { Choice } from "./choice.tsx";
import { forgetChats, giveTo } from "./data/chats.ts";
import { type Frame, forgetTimeZone, frameChanges } from "./data/frame.ts";
import { forgetJobs } from "./data/jobs.ts";
import {
  type Check,
  check,
  comesBack,
  forgetSeat,
  keptLent,
  keptPicks,
  keptSeat,
  type Picks,
  pickFor,
  startsAgain,
  type ThisMac,
} from "./data/this-mac.ts";
import { AgentText } from "./markdown.tsx";
import { notify } from "./notify.ts";
import { NowProvider } from "./now.ts";
import { useOwnApps } from "./own-app.tsx";
import { ChatView, Conversation, classify, retryOnExpired, wholeReplies } from "./pages/chat.tsx";
import { ModelsPage } from "./pages/settings/models.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { formatToolArgs } from "./results/args.ts";
import { sawChat } from "./seen.ts";
import {
  draw,
  keepsNothing,
  key,
  named,
  noop,
  openSeats,
  pickSeat,
  pickWork,
  press,
  render,
  seatSays,
  type,
} from "./test-kit.tsx";

vi.mock("./notify.ts", { spy: true });
vi.mock("./seen.ts", { spy: true });
// noVNC can only draw against a live server (browser-pane.test.tsx has what is round it).
vi.mock("./live-view.tsx", () => ({ default: () => null }));

// eve's side of a conversation, as the tests set it.
const eve = vi.hoisted(() => ({
  now: {} as Record<string, unknown>,
  options: {} as {
    onFinish?: (snapshot: unknown) => void;
    headers?: Record<string, string>;
  },
  redraw: () => {},
}));
vi.mock("eve/react", () => ({
  useEveAgent: (options: typeof eve.options) => {
    [, eve.redraw] = useReducer((n: number) => n + 1, 0);
    eve.options = options;
    return eve.now;
  },
}));
vi.mock("eve/events", () => ({
  openInteractions: (view: { prompts?: unknown[] }) => view.prompts ?? [],
  session: (view: { status?: string }) => ({ status: view.status ?? "open" }),
  activeTurn: (view: { active?: unknown }) => view.active,
  turns: (view: { turns?: unknown[] }) => view.turns ?? [],
  turn: (view: { turns?: { turnId: string }[] }, id: string) =>
    view.turns?.find(({ turnId }) => turnId === id),
  delivery: (view: { deliveries?: Record<string, object> }, id: string) =>
    view.deliveries ? view.deliveries[id] : { status: "settled" },
  // What eve saves of who wrote what, by the turn alone: who-wrote.test.tsx has eve's own.
  runs: (view: { runs?: { turnId: string }[] }, of?: { turnId: string }) =>
    (view.runs ?? []).filter(({ turnId }) => !of || turnId === of.turnId),
  data: (view: { data?: unknown[] }) => view.data ?? [],
  part: () => undefined,
  call: () => undefined,
}));

let switchOver = noop;
/** Draws `first`, then `then` in its place. */
function Switches(props: { first: ReactNode; then: ReactNode }) {
  const [over, now] = useReducer(() => true, false);
  switchOver = now;
  return over ? props.then : props.first;
}

let changeTo: (next: object) => void = noop;
/** Draws `view` of what it was given first, and of each change since. */
function Changes<T extends object>(props: { first: T; view: (now: T) => ReactNode }) {
  const [now, change] = useReducer((was: T, next: object) => ({ ...was, ...next }), props.first);
  changeTo = change;
  return props.view(now);
}

let where = "";
function Where() {
  where = useLocation().href;
  return null;
}

let panel: Panel;
/** What the frame round every page does for it: looks at the person's own apps. */
function Looks() {
  useOwnApps();
  return null;
}

function PanelProbe() {
  panel = usePanel();
  return null;
}

/** The hub, as each test sets it: who is signed in, their agent, and every call it was sent. */
const hub = { person: "p1", state: "idle", down: false, calls: [] as string[] };

beforeEach(() => {
  Object.assign(hub, { person: "p1", state: "idle", down: false, calls: [] });
  forgetChats();
  forgetJobs();
  forgetTimeZone();
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(notify).mockClear();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const asked = `${init.method} ${url.replace("/eve/v1/", "")}`;
    hub.calls.push(asked);
    if (hub.down) return Response.json({ code: "auth_unavailable" }, { status: 503 });
    if (asked === "PATCH hub/agents/a1") Object.assign(hub, JSON.parse(String(init.body)));
    const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: hub.state };
    const me = { person: hub.person, organization: { name: "Acme" }, role: "member" };
    return Response.json({ ...me, agent, agents: [agent], ok: true });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The open conversation c1 of the person signed in, with eve as `as` says. */
async function open(
  as: object = {},
  beside?: ReactNode,
  saved = {},
  address?: string,
  id = "c1",
  frame?: Frame,
) {
  eve.now = {
    messages: [],
    status: "idle",
    view: {},
    events: [],
    send: vi.fn(async () => ({ sessionId: "s1", deliveryId: "d1" })),
    cancel: vi.fn(async () => ({ result: async () => {} })),
    ...as,
  };
  const session = {
    person: { id: hub.person },
    reload: vi.fn(),
    refresh: async () => true,
    expire: noop,
    signOut: noop,
  } as unknown as Session;
  const reopen = vi.fn();
  const at = await draw(
    <SessionProvider value={session}>
      <AgentsProvider chats={[]}>
        <NowProvider value={{ frame, stateOf: () => "Idle", reachable: true }}>
          <PanelProvider>
            <Looks />
            <Switches
              first={<Conversation id={id} saved={saved} reopen={reopen} />}
              then={undefined}
            />
            {beside}
          </PanelProvider>
        </NowProvider>
      </AgentsProvider>
    </SessionProvider>,
    address,
  );
  const now = switchOver;
  return { at, session, reopen, leave: () => act(async () => now()) };
}

/** Picks a file, as the browser's own window gives it. */
async function attach(at: ParentNode, name: string, size = 1) {
  const input = at.querySelector("input[type=file]") as HTMLInputElement;
  const file = Object.defineProperty(new File(["x"], name), "size", { value: size });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await vi.waitFor(() => expect(at.textContent).toContain(name));
  // It stands there at once, and goes along once it is read.
  await vi.waitFor(() => expect(at.querySelector("[aria-busy]")).toBeNull());
}

/** What eve was sent, and each answer still to come. */
function slowly() {
  const sent: unknown[] = [];
  const answers: { take: () => Promise<void>; refuse: () => Promise<void> }[] = [];
  const send = vi.fn(
    (message: unknown) =>
      new Promise((resolve, reject) => {
        sent.push(message);
        answers.push({
          take: () => act(async () => resolve({ sessionId: "s1", deliveryId: "d1" })),
          refuse: () => act(async () => reject(new TypeError("aborted"))),
        });
      }),
  );
  return { send, sent, answers };
}

/** A reply in which their own Claude or Codex asks one thing, and what it said after, if anything. */
const asksYear = (turnId: string, after = "") => {
  const words = "Which year?";
  const questions = [{ question: words, options: [], many: false }];
  const ask = { type: "tool", callId: "q1", name: "mac_ask", state: "completed", output: "done" };
  const parts = [
    { ...ask, label: "mac_ask", input: { text: words, questions } },
    { type: "text", text: words + after, state: "done" },
  ];
  return { id: `${turnId}a`, role: "assistant", metadata: { turnId }, parts };
};
const ownAnswer = (at: ParentNode) => at.querySelector(".pick-own") as HTMLInputElement;

describe("agent replies", () => {
  const md = (text: string) => renderToStaticMarkup(<AgentText text={text} />);

  it("renders lists, links, tables and code", () => {
    const html = md(
      "- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n`x`\n\n[site](https://example.com)",
    );
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<table>");
    expect(html).toContain("<code>x</code>");
    expect(html).toContain(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>',
    );
  });

  it("never renders raw HTML", () => {
    const html = md('Hi <script>alert(1)</script> <img src=x onerror="alert(1)"> <b>bold</b>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("onerror");
  });

  it("keeps only http and https links", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "/relative",
      "mailto:a@b.c",
    ]) {
      const html = md(`[go](${bad})`);
      expect(html, bad).not.toContain("href");
      expect(html).toContain("go");
    }
    expect(md("[go](http://example.com)")).toContain('href="http://example.com"');
    expect(md("![tracker](https://example.com/p.png)")).not.toContain("<img");
  });

  it("copes with a reply that is still streaming", () => {
    expect(md("Steps:\n\n- one\n- tw")).toContain("<li>tw</li>");
    const words = (html: string) => html.replace(/<[^>]*>/g, "");
    expect(words(md("```js\nconst a = 1;\nconst"))).toBe("const a = 1;\nconst\n");
    expect(md("| a | b |\n| - |")).toBeTruthy();
    expect(md("[half a link](https://exa")).toContain("half a link");
  });
});

describe("chat", () => {
  type Props = Parameters<typeof ChatView>[0];
  const view = (props: Partial<Props>) => (
    <ChatView
      name="Pluto"
      held={[]}
      off={false}
      onTurnOn={noop}
      onOurCloud={noop}
      messages={[]}
      working={false}
      canStop={false}
      resuming={false}
      prompts={[]}
      answers={{}}
      draft=""
      onDraft={noop}
      files={[]}
      onAttach={noop}
      onRemove={noop}
      onSend={noop}
      onRetry={noop}
      onStop={noop}
      onSignOut={noop}
      onNew={noop}
      onAnswer={noop}
      {...props}
    />
  );
  const chat = (props: Partial<Props>) => render(view(props));
  const reply = {
    id: "m2",
    role: "assistant",
    parts: [
      {
        type: "tool",
        callId: "c1",
        stepIndex: 0,
        kind: "tool",
        name: "fetch",
        label: "Reading a page",
        state: "completed",
      },
      { type: "text", id: "t1", text: "Here it is." },
    ],
  } as const;
  const sent = { id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] } as const;
  const asking = {
    id: "m4",
    role: "assistant",
    parts: [
      {
        type: "tool",
        callId: "c4",
        stepIndex: 0,
        kind: "tool",
        name: "change_profile",
        label: "Changing your profile",
        state: "approval",
      },
    ],
  } as const;
  const profilePrompt = {
    interactionId: "q4",
    turnId: "t1",
    stepIndex: 0,
    status: "open",
    request: { kind: "approval", prompt: "Change your profile? Name: Shubham." },
    call: { callId: "c4", name: "change_profile", input: {} },
  } as const;

  it("starts with the box, ready, which has the place of what Home says once something is said", async () => {
    const html = await chat({});
    expect(html).toContain("What do you need?");
    expect(html).toMatch(/<textarea(?![^>]*disabled)/);
    expect(html).not.toContain("<img");
    // Catching up on one that is there already is not a new one.
    for (const props of [{ resuming: true }, { messages: [sent] }])
      expect(await chat(props)).not.toContain("What do you need?");
    // As Home it is only that, whatever was said, and takes a message at once.
    const home = await chat({
      start: true,
      day: <h1>Good morning.</h1>,
      messages: [sent],
      resuming: true,
    });
    expect(home).toContain("<h1>Good morning.</h1>");
    expect(home).not.toContain("message-mine");
    expect(home).toMatch(/<textarea(?![^>]*disabled)[^>]*placeholder="What do you need\?"/);
  });

  it("keeps the box, and what has the keyboard, when the first message makes it a conversation", async () => {
    const at = await draw(<Switches first={view({})} then={view({ messages: [sent] })} />);
    const box = at.querySelector("textarea");
    box?.focus();
    await act(async () => switchOver());
    expect(at.textContent).toContain("Hello");
    expect(at.querySelector("textarea")).toBe(box);
    expect(document.activeElement).toBe(box);
  });

  it("an approval's first line is its question, and the rest is what a yes means", async () => {
    const html = await chat({
      prompts: [
        {
          interactionId: "i",
          request: {
            kind: "approval",
            prompt: "Use hetzner.com for you?\nFirst: click “Compare plans”.",
            options: [{ id: "approve", label: "Approve" }],
          },
        },
      ] as unknown as Props["prompts"],
    });
    expect(html).toMatch(/<h2[^>]*>Use hetzner.com for you\?<\/h2>/);
    expect(html).toContain("First: click “Compare plans”.");
  });

  it("streams with the tool row showing and Stop available while working", async () => {
    const html = await chat({ messages: [sent, reply], working: true, canStop: true });
    expect(html).toContain("Hello");
    expect(html).toContain("Here it is.");
    expect(html).toContain('class="tool-row"');
    expect(html).toContain("Reading a page");
    expect(html).not.toContain("<details>");
    expect(html).toContain('aria-label="Stop"');
    // Whose words they are, for a screen reader: the agent's own name.
    expect(html).toContain('<span class="sr-only">Pluto</span>');
  });

  it("a reply with no words shows what came of its one tool all the same", async () => {
    const alone = (part: object) =>
      ({ id: "m9", role: "assistant", parts: [{ ...reply.parts[0], ...part }] }) as never;
    const sentIt = {
      ...{ name: "gmail__GMAIL_SEND_EMAIL", state: "completed", output: { successful: true } },
      input: { recipient_email: "ada@example.com", subject: "Hello", body: "Hi" },
      interaction: { status: "settled", outcome: "accepted" },
    };
    expect(await chat({ messages: [sent, alone(sentIt)] })).toContain(">Hello</h2>");
    // While it is on its way its card says so, and nothing else says that it works.
    const goes = { ...sentIt, state: "running", output: undefined };
    const html = await chat({ messages: [sent, alone(goes)], working: true });
    expect(html).toContain("Sending");
    expect(html).not.toContain("Working");
    const lost = {
      name: "read_page",
      state: "failed",
      output: undefined,
      error: { message: "status 503" },
    };
    expect(await chat({ messages: [sent, alone(lost)] })).toContain("Did not work");
  });

  it("keeps the tool row once the reply is done", async () => {
    const html = await chat({ messages: [sent, reply] });
    expect(html).toContain('class="tool-row"');
    expect(html).not.toContain("Stop");
  });

  it("says Working only until a call's own words take over", async () => {
    expect(await chat({ messages: [sent], working: true })).toContain("Working");
    const reading = {
      id: "m3",
      role: "assistant",
      parts: [{ ...reply.parts[0], label: "Reading ovhcloud.com", state: "running" }],
    } as const;
    const html = await chat({ messages: [sent, reading], working: true });
    expect(html).toContain("Reading ovhcloud.com");
    expect(html).not.toContain("Working");
  });

  it("keeps a reply's running call live while its turn runs, even after the person writes again", async () => {
    const reading = {
      id: "m5",
      role: "assistant",
      metadata: { turnId: "t5" },
      parts: [{ ...reply.parts[0], label: "Reading ovhcloud.com", state: "running" }],
    } as const;
    const steer = {
      id: "m6",
      role: "user",
      parts: [{ type: "text", text: "Only EU, please." }],
    } as const;
    const html = await chat({ messages: [sent, reading, steer], working: true, liveTurn: "t5" });
    expect(html).toContain('shimmer">Reading ovhcloud.com');
    expect(html).not.toContain("Stopped");
    // The same call after its turn ended for good was stopped.
    expect(await chat({ messages: [sent, reading, steer] })).toContain("Stopped");
  });

  const yesNo = [
    { id: "approve", label: "Yes" },
    { id: "deny", label: "No" },
  ];
  /** A yes that is waited for, about no call. */
  const wants = (id: string, prompt: string, more: object = {}) =>
    ({
      ...{ interactionId: id, turnId: "t1", stepIndex: 0, status: "open" },
      request: { kind: "approval", prompt, options: yesNo },
      ...more,
    }) as unknown as Props["prompts"][number];
  const asked = (at: ParentNode) => at.querySelector(".asking h2")?.textContent;
  const told = (at: ParentNode) => at.querySelector(".chat-foot > [role=status]")?.textContent;
  /** The page with these props, and a way to change them. */
  const changing = async (first: Partial<Props>) => {
    const at = await draw(<Changes first={first} view={view} />);
    return { at, change: (next: Partial<Props>) => act(async () => changeTo(next)) };
  };
  const holdTime = () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    return () => act(async () => void vi.advanceTimersByTime(700));
  };

  it("an open question stands at the end of the conversation, and is no part of the message", async () => {
    const at = await draw(
      view({ messages: [sent, asking], prompts: [profilePrompt], working: true }),
    );
    expect(asked(at)).toBe("Change your profile?");
    expect(at.querySelector(".thread .asking:last-child .post")).not.toBeNull();
    // What the page does not know how to draw is said in the agent's own words.
    expect(at.querySelector(".asking")?.textContent).toContain("Name: Shubham.");
    expect(at.querySelector(".thread")?.textContent).not.toContain("Working");
    // Its buttons and fields are no part of the message.
    expect(at.querySelector("form[aria-label=Message] .post, form form")).toBeNull();
  });

  it("shows one question at a time, the oldest first, and says how many more there are", async () => {
    const onAnswer = vi.fn();
    const [one, two] = [wants("i1", "Send the first?"), wants("i2", "Send the second?")];
    const { at, change } = await changing({ prompts: [one, two], onAnswer });
    expect(at.querySelectorAll(".asking .post")).toHaveLength(1);
    expect(asked(at)).toBe("Send the first?");
    expect(at.querySelector(".asking-more")?.textContent).toBe("1 more");
    // One that turns out to be older does not take its place under a click.
    await change({ prompts: [wants("i0", "Send another?"), one, two] });
    expect(asked(at)).toBe("Send the first?");
    expect(at.querySelector(".asking-more")?.textContent).toBe("2 more");
    await press("button", "Yes", at);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("i1", { optionId: "approve" });
    await change({ prompts: [two] });
    expect(asked(at)).toBe("Send the second?");
    expect(at.querySelector(".asking-more")).toBeNull();
  });

  it("puts what their own app asks among the rest by when it was asked", async () => {
    const own = asksYear("t1");
    const call = (callId: string) => ({ ...asking.parts[0], callId });
    const about = (callId: string) =>
      wants("i", "Send it?", { call: { callId, name: "x", input: {} } });
    const first = async (...parts: object[]) =>
      asked(await draw(view({ messages: [{ ...own, parts } as never], prompts: [about("c9")] })));
    expect(await first(call("c9"), ...own.parts)).toBe("Send it?");
    expect(await first(...own.parts, call("c9"))).toBe("Which year?");
  });

  it("its buttons say what a yes does, by the tool and not the title, and send what they did", async () => {
    const onAnswer = vi.fn();
    const call = { callId: "c1", name: "gmail__GMAIL_SEND_EMAIL", input: {} };
    const at = await draw(view({ prompts: [wants("i1", "Delete it?", { call })], onAnswer }));
    const says = [...at.querySelectorAll(".result-acts button")].map((b) => b.textContent);
    expect(says).toEqual(["Don’t send", "Send"]);
    // It is not called as the box's own, which sends no email.
    expect(named("button", "Send", at)).toBe(at.querySelector(".composer-button.send"));
    expect(named("button", "Send it", at)).toBeDefined();
    await press("button", "Don’t send", at);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("i1", { optionId: "deny" });
  });

  it("the box says that they can write instead, only where a message takes the request back", async () => {
    const hint = async (props: Partial<Props>) => {
      const at = await draw(view({ to: "Scout", prompts: [wants("i1", "Send it?")], ...props }));
      expect(at.querySelector("form[aria-label=Message] label")?.textContent).toBe("Message");
      return at.querySelector("textarea")?.placeholder;
    };
    expect(await hint({})).toBe("Or say what to change");
    expect(await hint({ answers: { i1: "failed" } })).toBe("Or say what to change");
    const question = { request: { kind: "question", prompt: "Which year?" } };
    for (const props of [
      { prompts: [] },
      { prompts: [wants("i1", "", question)] },
      // Their own app asks, and their message is the answer.
      { prompts: [], messages: [asksYear("t1") as never] },
      // The yes is on its way, or something else ended it.
      { answers: { i1: "sending" } },
      { answers: { i1: "already" } },
      // The message would wait here, or can't go.
      { off: true },
      { own: "Signed out.", waits: true },
      { failure: "no-organization" },
    ] satisfies Partial<Props>[])
      expect(await hint(props)).toBe("Message Scout");
  });

  it("one that comes or takes another's place takes no click or key meant for something else", async () => {
    const look = holdTime();
    const { at, change } = await changing({ messages: [sent] });
    const ask = () => at.querySelector<HTMLElement>(".asking");
    const held = () => [ask()?.inert, ask()?.style.pointerEvents];
    await change({ prompts: [wants("i1", "Send the first?"), wants("i2", "Send the second?")] });
    expect(held()).toEqual([true, "none"]);
    await look();
    expect(held()).toEqual([false, ""]);
    await change({ prompts: [wants("i2", "Send the second?")] });
    expect(held()).toEqual([true, "none"]);
    await look();
    // A file above the line moves it up: no press then, but the keyboard keeps its place.
    await change({ files: [{ type: "file", data: "", mediaType: "x", filename: "a.txt" }] });
    expect(held()).toEqual([false, "none"]);
    await look();
    expect(held()).toEqual([false, ""]);
  });

  it("Enter in the box sends the message, and answers nothing", async () => {
    const look = holdTime();
    const [onAnswer, onSend] = [vi.fn(), vi.fn()];
    const at = await draw(
      view({ prompts: [wants("i1", "Send it?")], draft: "And Asha?", onAnswer, onSend }),
    );
    await look();
    await key(at.querySelector("textarea") as HTMLElement, "Enter");
    expect(onSend).toHaveBeenCalledOnce();
    expect(onAnswer).not.toHaveBeenCalled();
    // Nor does an answer send what is typed.
    await press("button", "Yes", at);
    expect(onAnswer).toHaveBeenCalledOnce();
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("an answer in their own words does not send what is in the box", async () => {
    const [onAnswer, onSend] = [vi.fn(), vi.fn()];
    const request = { kind: "question", prompt: "Which year?", allowFreeform: true };
    const at = await draw(
      view({ prompts: [wants("q", "", { request })], draft: "Later", onAnswer, onSend }),
    );
    await type(ownAnswer(at), "2026");
    await act(async () => at.querySelector<HTMLFormElement>("form.choose")?.requestSubmit());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("q", { text: "2026" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("leaves the keyboard in the box as a question comes, and brings it back once answered", async () => {
    const look = holdTime();
    const { at, change } = await changing({ messages: [sent] });
    const box = at.querySelector("textarea");
    box?.focus();
    await change({ prompts: [wants("i1", "Send it?")] });
    expect(at.querySelector("textarea")).toBe(box);
    expect(document.activeElement).toBe(box);
    await look();
    await act(async () => named("button", "Yes", at)?.focus());
    await change({ answers: { i1: "sending" } });
    expect(document.activeElement?.textContent).toBe("Yes");
    await change({ prompts: [wants("i2", "And this?")] });
    expect(document.activeElement).toBe(box);
  });

  it("tells a screen reader that a question came, and another that asks the same", async () => {
    const { at, change } = await changing({ messages: [sent] });
    const place = at.querySelector(".chat-foot > [role=status]");
    expect(told(at)).toBe("");
    await change({ prompts: [wants("i1", "Change your profile? Name: Shubham.")] });
    expect(at.querySelector(".chat-foot > [role=status]")).toBe(place);
    expect(told(at)).toBe("Waiting for your yes: change your profile");
    const words = place?.firstChild;
    await change({ prompts: [wants("i2", "Change your profile? Name: Shubham.")] });
    expect(place?.firstChild).not.toBe(words);
    await change({ prompts: [wants("i2", "Send it?"), wants("i3", "Send it?")] });
    expect(told(at)).toBe("Waiting for your yes: send it. 1 more");
    const question = { request: { kind: "question", prompt: "Who is it for?" } };
    expect(waitingFor(wants("q", "", question))).toBe("Waiting for your answer: Who is it for?");
  });

  it("the conversation, with the question at its end, can be scrolled with the keyboard", async () => {
    const at = await draw(view({ prompts: [wants("i1", "Send it?\nAll of it.")] }));
    const scrolls = at.querySelector<HTMLElement>(".thread");
    expect(scrolls?.tabIndex).toBe(0);
    expect(scrolls?.querySelector(".asking")?.textContent).toContain("All of it.");
  });

  it("shows an approval with its buttons, and keeps the box usable", async () => {
    const prompt = {
      interactionId: "q1",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      request: {
        kind: "approval",
        prompt: "Post the update to #team",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    } as const;
    const html = await chat({ prompts: [prompt] });
    expect(html).toContain("Post the update to #team");
    expect(html.indexOf("Post the update to #team")).toBeGreaterThan(
      html.indexOf('class="thread"'),
    );
    expect(html).toContain(">Yes<");
    expect(html).toContain(">No<");
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(await chat({ prompts: [prompt], answers: { q1: "sending" } })).toContain(
      "Sending your answer",
    );
  });

  it("shows the agent's change in full before its buttons, and says when an answer did not go through", async () => {
    const prompt = {
      interactionId: "q2",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      // As eve opens it for agent/tools/change_profile.ts on an agent set to ask.
      request: {
        kind: "approval",
        prompt: "Change your profile? Time zone: Asia/Kolkata; Work ends: cleared.",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
      call: {
        callId: "c2",
        name: "change_profile",
        input: { timeZone: "Asia/Kolkata", workEnd: "" },
      },
    } as const;
    const html = await chat({ prompts: [prompt] });
    const words = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(words).toContain(
      "Change your profile? Not changed yet Time zone Asia/Kolkata Work ends Not set Don’t change Change",
    );
    // One with something this page does not know yet is said in the agent's own words, and any other
    // tool by its name too.
    const more = { ...prompt, call: { ...prompt.call, input: { quietStart: "22:00" } } };
    expect(await chat({ prompts: [more] })).toContain(
      "Time zone: Asia/Kolkata; Work ends: cleared.",
    );
    const other = { ...prompt, call: { ...prompt.call, name: "send_email" } };
    expect(await chat({ prompts: [other] })).toContain("Action: send_email");
    const failed = await chat({ prompts: [prompt], answers: { q2: "failed" } });
    expect(failed).toContain("Could not send your answer. Try again.");
    // The buttons stay, so the person can answer again.
    expect(failed).toContain(">Change<");
  });

  it("renders qualified app approval cards with plain-language titles and full structured arguments", async () => {
    const longBody = `Hi Alice,\n\n${"Paragraph detail. ".repeat(40)}End of email.`;
    const gmailPrompt = {
      interactionId: "q-app-1",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      request: {
        kind: "approval",
        prompt: "Allow gmail__GMAIL_SEND_EMAIL?",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
      call: {
        callId: "c-app-1",
        name: "gmail__GMAIL_SEND_EMAIL",
        input: {
          recipient_email: "alice@example.com",
          cc: ["bob@example.com", "carol@example.com"],
          subject: "Q4 update",
          body: longBody,
          is_html: false,
          metadata: { thread: 42 },
        },
      },
    } as const;
    const html = await chat({ prompts: [gmailPrompt] });
    // Raw tool name is replaced with a plain-language title and never shown as "Action: gmail__...".
    expect(html).toContain("Send an email?");
    expect(html).not.toContain("gmail__GMAIL_SEND_EMAIL");
    expect(html).toContain("alice@example.com");
    expect(html).toContain("bob@example.com, carol@example.com");
    expect(html).toContain("Q4 update");
    // Every word of the full body is rendered with zero silent truncation.
    for (const paragraph of longBody.split("\n\n")) expect(html).toContain(`<p>${paragraph}</p>`);
    expect(html).toContain("End of email.");
    // Said only where it is not a mail like any other.
    expect(html).not.toContain("<dt>HTML</dt>");
    const { input } = gmailPrompt.call;
    const marked = {
      ...gmailPrompt,
      call: { ...gmailPrompt.call, input: { ...input, is_html: true } },
    };
    expect(await chat({ prompts: [marked] })).toContain("<dt>HTML</dt><dd>Yes</dd>");
    expect(html).toContain("&quot;thread&quot;: 42");

    // When eve supplies a plain-language approval prompt, it is preserved cleanly.
    const linearPrompt = {
      ...gmailPrompt,
      interactionId: "q-app-2",
      request: {
        ...gmailPrompt.request,
        prompt: "Create Linear issue in Engineering?",
      },
      call: {
        callId: "c-app-2",
        name: "linear__LINEAR_CREATE_LINEAR_ISSUE",
        input: { title: "Fix OAuth return", priority: 2, team_id: "ENG" },
      },
    } as const;
    const linearHtml = await chat({ prompts: [linearPrompt] });
    expect(linearHtml).toContain("Create Linear issue in Engineering?");
    expect(linearHtml).toContain("<dt>Title</dt><dd>Fix OAuth return</dd>");
    expect(linearHtml).toContain("<dt>Priority</dt><dd>2</dd>");
    expect(linearHtml).toContain("<dt>Team</dt><dd>ENG</dd>");

    expect(formatToolArgs({ customField: "x", nested_item: null, omitted: undefined })).toEqual([
      { key: "customField", label: "Custom field", value: "x", code: false },
      { key: "nested_item", label: "Nested item", value: "None", code: false },
    ]);
  });

  it("renders multi-line askWords prompts with only the first line as heading and every argument once", async () => {
    const askWordsPrompt = {
      interactionId: "q-app-multiline",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      request: {
        kind: "approval",
        prompt:
          "Send an email with Gmail?\nRecipient email: ada@example.com\nSubject: Hello\nBody: Line 1\n  Line 2",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
      call: {
        callId: "c-app-multiline",
        name: "gmail__GMAIL_SEND_EMAIL",
        input: {
          recipient_email: "ada@example.com",
          subject: "Hello",
          body: "Line 1\nLine 2",
        },
      },
    } as const;
    const at = await draw(view({ prompts: [askWordsPrompt] }));
    // The letter shows every argument, so the prompt's own lines are not there again.
    const letter = at.querySelector(".letter") as HTMLElement;
    expect(letter.getAttribute("aria-label")).toBe("Send an email with Gmail?");
    expect(at.querySelector(".result-line")).toBeNull();
    expect(at.textContent?.match(/ada@example\.com/g)).toHaveLength(1);
    expect(at.textContent?.match(/Line 1/g)).toHaveLength(1);
    expect(at.textContent?.match(/Line 2/g)).toHaveLength(1);
    expect(letter.textContent).toContain("To ada@example.com");
    expect(letter.querySelector("h2")?.textContent).toBe("Hello");
    expect(letter.querySelector(".letter-words")?.textContent).toBe("Line 1\nLine 2");

    // When title and prompt are both provided alongside structured args, the prompt body is still not duplicated.
    const withTitle = {
      ...askWordsPrompt,
      interactionId: "q-app-title",
      request: {
        ...askWordsPrompt.request,
        title: "Send an email with Gmail?",
        prompt: "Recipient email: ada@example.com\nSubject: Hello",
      },
    } as const;
    const titledAt = await draw(view({ prompts: [withTitle] }));
    expect(titledAt.querySelector(".letter")?.getAttribute("aria-label")).toBe(
      "Send an email with Gmail?",
    );
    expect(titledAt.querySelector(".result-line")).toBeNull();
    expect(titledAt.textContent?.match(/ada@example\.com/g)).toHaveLength(1);

    // If no structured input was provided, the prompt's remaining lines still appear so nobody approves blind.
    const noInput = {
      ...askWordsPrompt,
      interactionId: "q-app-empty",
      call: { ...askWordsPrompt.call, input: {} },
    } as const;
    const fallbackAt = await draw(view({ prompts: [noInput] }));
    expect(fallbackAt.querySelector(".result-rows")).toBeNull();
    expect(fallbackAt.querySelector(".result-line")?.textContent).toContain(
      "Recipient email: ada@example.com",
    );
  });

  it("has the question over its tickets, unless the reply right above ends on it", async () => {
    const question = "Shall I pay this with the company card?\nIt cannot be refunded.";
    const ticket = { big: "08:10", price: "₹1,240" };
    const options = [{ label: "Book the 08:10", description: "By train.", ticket }];
    const asked = {
      interactionId: "q-tickets",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      request: {
        kind: "question",
        prompt: question,
        allowFreeform: true,
        options: options.map(({ label, description }) => ({ id: label, label, description })),
      },
      call: { callId: "c-tickets", name: "ask_question", input: { question, options } },
    } as const;
    const ends = (text: string) =>
      ({ ...reply, parts: [{ type: "text", id: "t1", text }] }) as const;
    const at = await draw(view({ messages: [ends("One is left.")], prompts: [asked] }));
    const tickets = at.querySelector(".choose-ticket");
    expect(tickets?.querySelector("h2")?.textContent).toBe(question.split("\n")[0]);
    expect(tickets?.textContent).toContain("It cannot be refunded.");
    const said = await draw(
      view({ messages: [ends(`One is left.\n\n${question}`)], prompts: [asked] }),
    );
    expect(said.querySelector(".choose-ticket h2")).toBeNull();
    // Far above it is no more in sight than anywhere else.
    const far = await draw(
      view({ messages: [ends(`${question}\n\nOne.\n\nTwo.`)], prompts: [asked] }),
    );
    expect(far.querySelector(".choose-ticket h2")).not.toBeNull();
  });

  it("shows the name an app gave above the arguments, and still each id", async () => {
    const named = "Google Calendar named ev1 “Team lunch”.\nGoogle Calendar named c1 “Work”.";
    const input = { calendar_id: "c1", event_id: "ev1" };
    const asked = (prompt: string) =>
      ({
        interactionId: "q-named",
        turnId: "t1",
        stepIndex: 0,
        status: "open",
        request: { kind: "approval", prompt, options: [{ id: "approve", label: "Approve" }] },
        call: { callId: "c-named", name: "googlecalendar__GOOGLECALENDAR_DELETE_EVENT", input },
      }) as const;
    const args = "Calendar id: c1\nEvent id: ev1";
    const ask = "Delete an event with Google Calendar?";
    const at = await draw(view({ prompts: [asked(`${ask}\n${named}\n\n${args}`)] }));
    expect(at.querySelector(".asking .post")?.getAttribute("aria-label")).toBe(ask);
    expect(at.querySelector(".asking h2")?.textContent).toBe("Team lunch");
    expect(at.querySelector(".result-line")?.textContent).toBe("Google Calendar named c1 “Work”.");
    expect(at.querySelector(".result-rows")?.textContent).toContain("Event IDev1");

    // A line break inside an argument is indented by the hub, so it never ends in an empty line.
    const written = await draw(view({ prompts: [asked(`${ask}\nText: ${named}\n  \n  ${args}`)] }));
    expect(written.querySelector(".result-line")).toBeNull();
  });

  it("renders inline connect_app cards for not_connected and needs_reconnect, and switches to Carry on once connected", async () => {
    const connectMessage = (app: string, name: string, status: string, callId = "conn-1") =>
      ({
        id: `m-${callId}`,
        role: "assistant",
        parts: [
          {
            type: "tool",
            callId,
            stepIndex: 0,
            kind: "tool",
            name: "connect_app",
            label: "connect_app",
            state: "completed",
            input: { app },
            output: { app, name, status },
          },
        ],
      }) as const;

    const notConnected = await chat({
      messages: [sent, connectMessage("gmail", "Gmail", "not_connected")],
    });
    expect(notConnected).toContain("Connect Gmail to do this");
    expect(notConnected).toContain("Connect");
    expect(notConnected).toContain("Not now");
    expect(notConnected).toContain("In the Mac app, your own Claude or Codex sees what it reads.");

    window.thisMac = {} as ThisMac;
    const reconnect = await chat({
      messages: [sent, connectMessage("slack", "Slack", "needs_reconnect")],
    });
    delete window.thisMac;
    expect(reconnect).toContain("In your browser. Your Claude or Codex sees what it reads.");
    expect(reconnect).toContain("Sign in to Slack");
    expect(reconnect).toContain(">Sign in<");
    expect(reconnect).toContain("Not now");

    const readyCard = await chat({
      messages: [sent, connectMessage("gmail", "Gmail", "not_connected")],
      appStates: { gmail: "connected" },
    });
    expect(readyCard).toContain("Gmail is connected");
    expect(readyCard).toContain("Carry on");
    expect(readyCard).not.toContain("Not now");

    // Already connected or unavailable outputs render no connect card.
    expect(
      await chat({ messages: [sent, connectMessage("gmail", "Gmail", "connected")] }),
    ).not.toContain("Connect Gmail to do this");
    expect(
      await chat({ messages: [sent, connectMessage("gmail", "Gmail", "unavailable")] }),
    ).not.toContain("Connect Gmail to do this");

    // Once the person has replied afterwards, older connect cards go away.
    expect(
      await chat({
        messages: [
          sent,
          connectMessage("gmail", "Gmail", "not_connected"),
          { id: "m-later", role: "user", parts: [{ type: "text", text: "Gmail is connected." }] },
        ],
      }),
    ).not.toContain("Connect Gmail to do this");
  });

  it("says of a file what the agent could not do with it, under its message", async () => {
    const missed = (value: Record<string, string>, n: number) =>
      ({ type: "data", kind: "file-missed", value, stepIndex: n }) as const;
    const html = await chat({
      messages: [
        sent,
        {
          id: "m2",
          role: "assistant",
          parts: [
            missed({ name: "prices.csv", why: "not_stored" }, 0),
            missed({ name: "long.pdf", why: "not_read" }, 0),
            missed({ name: "new.txt", why: "something later" }, 0),
          ],
        },
      ],
    });
    expect(html).toContain("prices.csv did not reach the cloud computer. Send it again.");
    expect(html).toContain(
      "long.pdf is too long for Pluto to read whole. It is saved on the cloud computer.",
    );
    expect(html).not.toContain("new.txt");
  });

  it("renders each failure", async () => {
    expect(await chat({ failure: "failed" })).toContain("Try again");
    expect(await chat({ failure: "stranded" })).toContain(
      "This chat can’t continue after an update.",
    );
    const down = await chat({ failure: "unreachable", draft: "kept" });
    expect(down).toContain("Cannot reach your agent.");
    expect(down).toContain("kept");
  });

  it("403 organization_required: says so, and the box is off", async () => {
    const html = await chat({ failure: "no-organization" });
    expect(html).toContain("not part of an organization yet");
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });

  it("403 person_removed: says so, and only Sign out", async () => {
    const html = await chat({ failure: "removed", messages: [sent] });
    expect(html).toContain("You are no longer in this team.");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("Hello");
  });

  it("503 auth_unavailable: the one line with Try again, what was typed kept", async () => {
    const html = await chat({ failure: "unreachable", draft: "kept" });
    expect(html).toContain("Cannot reach your agent.");
    expect(html).toContain("Try again");
    expect(html).toContain("kept");
    expect(html).not.toContain("Sign out");
  });

  it("takes words but sends nothing while it catches up, and keeps the keyboard", async () => {
    const onSend = vi.fn();
    const props = { onSend, draft: "Hello" };
    const at = await draw(
      <Switches first={view(props)} then={view({ ...props, resuming: true })} />,
    );
    const box = at.querySelector("textarea") as HTMLTextAreaElement;
    box.focus();
    await act(async () => switchOver());
    expect([box.disabled, document.activeElement === box]).toEqual([false, true]);
    await key(box, "Enter");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("classifies failures", async () => {
    const { ClientError } = await import("eve/client");
    const stranded = new ClientError(409, JSON.stringify({ code: "session_stranded" }));
    expect(classify(stranded)).toBe("stranded");
    expect(classify(new ClientError(500, "{}"))).toBe("failed");
    expect(classify(new TypeError("Failed to fetch"))).toBe("unreachable");
  });
});

describe("the box", () => {
  const box = (at: ParentNode) => at.querySelector("textarea") as HTMLTextAreaElement;

  it("Send is off until there is something to send, and Enter does nothing then", async () => {
    const { at } = await open();
    expect(named("button", "Send", at)?.getAttribute("aria-disabled")).toBe("true");
    await press("button", "Send", at);
    await key(box(at), "Enter");
    expect(eve.now.send).not.toHaveBeenCalled();
    await type(box(at), "Hello");
    expect(named("button", "Send", at)?.getAttribute("aria-disabled")).toBe("false");
    await key(box(at), "Enter");
    expect(eve.now.send).toHaveBeenCalledWith("Hello");
    expect(box(at).value).toBe("");
  });

  it("while it answers its button is Stop, and Send once something is typed, when ⌘. stops", async () => {
    const { at } = await open({ status: "busy", view: { active: { turnId: "t1" } } });
    expect([!!named("button", "Stop", at), !!named("button", "Send", at)]).toEqual([true, false]);
    await type(box(at), "Only EU, please.");
    expect([!!named("button", "Stop", at), !!named("button", "Send", at)]).toEqual([false, true]);
    await act(async () => {
      const stop = { key: ".", metaKey: true, bubbles: true, cancelable: true };
      box(at).dispatchEvent(new KeyboardEvent("keydown", stop));
    });
    expect(eve.now.cancel).toHaveBeenCalledOnce();
  });

  it("attaches files, one after another, and takes one away", async () => {
    const { at } = await open();
    await attach(at, "a.pdf");
    await attach(at, "b.pdf");
    await press("button", "Remove a.pdf", at);
    expect(at.querySelector("[aria-label=Attached]")?.textContent).toBe("b.pdf1 byte");
    expect(document.activeElement).toBe(box(at));
    // A file alone is something to send, and goes alone: eve refuses words that are empty.
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenCalledWith([
      expect.objectContaining({ type: "file", filename: "b.pdf" }),
    ]);
  });

  it("a file over 8 MB is named and not taken, with those that can go", async () => {
    const { at } = await open();
    await type(box(at), "Read these.");
    await attach(at, "film.mov", 8 * 1024 * 1024 + 1);
    const alert = () => at.querySelector("[role=alert]")?.textContent;
    expect(alert()).toBe("film.movToo large, 8 MB at most");
    expect(box(at).value).toBe("Read these.");
    await attach(at, "a.pdf", 8 * 1024 * 1024);
    expect(at.querySelector("[aria-label=Attached]")?.textContent).toBe(`${alert()}a.pdf1 byte`);
    await press("button", "Remove film.mov", at);
    expect(alert()).toBeUndefined();
    await attach(at, "film.mov", 8 * 1024 * 1024 + 1);
    // It stays behind, and what can go goes.
    await press("button", "Send", at);
    expect(alert()).toBeUndefined();
    const [sent] = (eve.now.send as ReturnType<typeof vi.fn>).mock.lastCall ?? [];
    expect(sent.map((part: { filename?: string }) => part.filename)).toEqual([undefined, "a.pdf"]);
  });

  it("what the hub finds too large is in the box again, and said", async () => {
    const { ClientError } = await import("eve/client");
    const send = async () => {
      throw new ClientError(413, JSON.stringify({ ok: false, error: "exceeds the limit" }));
    };
    const { at } = await open({ send });
    await type(box(at), "Read it.");
    await attach(at, "a.pdf");
    await press("button", "Send", at);
    expect(at.querySelector("[role=alert]")?.textContent).toMatch(/^That is too large to send\./);
    expect(at.querySelector("[aria-label=Attached]")?.textContent).toBe("a.pdf1 byte");
    expect([box(at).value, box(at).disabled]).toEqual(["Read it.", false]);
  });

  it("gives back what did not go through, before what was typed meanwhile", async () => {
    let refuse = (_: Error) => {};
    const { at } = await open({
      send: vi.fn(
        () =>
          new Promise((_, reject) => {
            refuse = reject;
          }),
      ),
    });
    await type(box(at), "First");
    await key(box(at), "Enter");
    await type(box(at), "Second");
    await act(async () => refuse(new TypeError("Failed to fetch")));
    expect(box(at).value).toBe("First\n\nSecond");
    expect(at.textContent).toContain("Cannot reach your agent.");
  });

  /** eve, which keeps what did not go through as a message of its own, one for every try. */
  function refusing(...codes: string[]) {
    const messages: object[] = [];
    const send = vi.fn(async (message: string | { text?: string; filename?: string }[]) => {
      const { ClientError } = await import("eve/client");
      const text =
        typeof message === "string"
          ? message
          : message.map((p) => p.text ?? `[file: ${p.filename}]`).join("\n");
      const code = codes.shift();
      messages.push({
        id: `optimistic:${messages.length}:user`,
        role: "user",
        metadata: { optimistic: true, status: code ? "failed" : "submitted" },
        parts: [{ type: "text", text }],
      });
      eve.now.messages = [...messages];
      eve.redraw();
      // eve holds on to what went wrong until the next one.
      eve.now.error =
        code && new ClientError(code === "invalid_token" ? 401 : 500, `{"code":"${code}"}`);
      if (code) throw eve.now.error;
      return { sessionId: "s1" };
    });
    return { send, messages };
  }
  const mine = (at: ParentNode) =>
    [...at.querySelectorAll(".message-mine")].map((p) => p.textContent);

  it("is the one place of what did not go through, however often it was tried", async () => {
    const { at } = await open(refusing("no", "no"));
    await attach(at, "a.pdf");
    await type(box(at), "Hello");
    await key(box(at), "Enter");
    expect([mine(at), box(at).value]).toEqual([[], "Hello"]);
    await press("button", "Try again", at);
    expect([mine(at), box(at).value]).toEqual([[], "Hello"]);
    expect(at.querySelector("[aria-label=Attached]")?.textContent).toBe("a.pdf1 byte");
    await press("button", "Try again", at);
    expect([mine(at), box(at).value]).toEqual([["Hello\n[file: a.pdf]"], ""]);
  });

  it("nor is there a second one of what went after the sign-in was renewed", async () => {
    const { at } = await open(refusing("invalid_token"));
    await type(box(at), "Hello");
    await key(box(at), "Enter");
    expect([mine(at), box(at).value]).toEqual([["Hello"], ""]);
  });

  it("a message that the hub took and then refused is not in the box, so it stays", async () => {
    const eves = refusing();
    const { at } = await open(eves);
    await type(box(at), "Hello");
    await key(box(at), "Enter");
    await act(async () => {
      eve.now.messages = eves.messages.map((m) => ({ ...m, metadata: { status: "failed" } }));
      eve.redraw();
    });
    expect([mine(at), box(at).value]).toEqual([["Hello"], ""]);
    expect(at.textContent).toContain("Not sent");
  });

  it("emptied by the person after that, Try again sends nothing older in its place", async () => {
    const { send } = refusing("no");
    const { at } = await open({ send });
    await type(box(at), "Hello");
    await key(box(at), "Enter");
    await type(box(at), "");
    await press("button", "Try again", at);
    expect(send).toHaveBeenCalledOnce();
    expect(named("button", "Try again", at)).toBeUndefined();
  });

  it("sending empties it for good, and the next new conversation starts with an empty one", async () => {
    const { at, leave } = await open();
    await type(box(at), "Hello");
    await key(box(at), "Enter");
    await type(box(at), "And one more thing");
    await leave();
    expect(box((await open({}, undefined, {}, "/", "c2")).at).value).toBe("");
    expect(box((await open()).at).value).toBe("And one more thing");
  });

  it("has what did not go through, also when the person had left by then", async () => {
    const { send, answers } = slowly();
    const { at, leave } = await open({ send });
    await attach(at, "a.pdf");
    await type(box(at), "First");
    await key(box(at), "Enter");
    await leave();
    const again = await open();
    expect(box(again.at).value).toBe("");
    await type(box(again.at), "Second");
    await answers[0]?.refuse();
    expect(box(again.at).value).toBe("First\n\nSecond");
    expect(again.at.querySelector("[aria-label=Attached]")?.textContent).toBe("a.pdf1 byte");
  });

  it("a first message the hub never heard of is in the next new conversation", async () => {
    const { at, leave } = await open();
    hub.down = true;
    await type(box(at), "Hello");
    await key(box(at), "Enter");
    expect(box(at).value).toBe("Hello");
    await leave();
    expect(box((await open({}, undefined, {}, "/", "c2")).at).value).toBe("Hello");
  });

  it("the same after New chat was pressed: it is in that one, with what was typed there", async () => {
    const usual = globalThis.fetch;
    let refuse = () => {};
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Promise((_, reject) => {
            refuse = () => reject(new TypeError("away"));
          })
        : usual(url, init),
    );
    const { at, leave } = await open();
    await type(box(at), "Hello");
    await key(box(at), "Enter");
    await type(box(at), "And this");
    await leave();
    const next = await open({}, undefined, {}, "/", "c2");
    await type(box(next.at), "Something else");
    await act(async () => refuse());
    expect(box(next.at).value).toBe("Hello\n\nAnd this\n\nSomething else");
    // Back at the first one's address it is the same box, not a second copy.
    await next.leave();
    expect(box((await open()).at).value).toBe("Hello\n\nAnd this\n\nSomething else");
  });

  it("two first messages that fail once New chat was pressed are both in the next new one", async () => {
    const usual = globalThis.fetch;
    const refuse: (() => void)[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Promise((_, reject) => refuse.push(() => reject(new TypeError("away"))))
        : usual(url, init),
    );
    const { at, leave } = await open();
    for (const words of ["First", "Second"]) {
      await type(box(at), words);
      await key(box(at), "Enter");
    }
    await leave();
    const next = await open({}, undefined, {}, "/", "c2");
    await act(async () => {
      for (const no of refuse) no();
    });
    expect(box(next.at).value.split("\n\n").sort()).toEqual(["First", "Second"]);
  });

  describe("left before the hub has answered, which has eve drop the request", () => {
    const user = (text: string) => ({ id: text, role: "user", parts: [{ type: "text", text }] });
    const saved = { agent: "a1", session: { sessionId: "s1", streamIndex: 0 } };
    /** Sends "Order it" where the hub has said the same before, and leaves. */
    async function dropped(now: object = saved, as: object = { messages: [user("Order it")] }) {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      onTestFinished(() => void vi.useRealTimers());
      let drop = () => {};
      const send = () =>
        new Promise((_, reject) => {
          drop = () => reject(new DOMException("aborted", "AbortError"));
        });
      const { at, leave } = await open({ send, ...as }, undefined, now);
      await type(box(at), "Order it");
      await key(box(at), "Enter");
      await leave();
      await act(async () => drop());
    }
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

    it("a message that the hub has is in the chat alone", async () => {
      await dropped();
      const messages = [user("Order it"), user("Order it")];
      const { at } = await open({ messages, resume: vi.fn(async () => {}) }, undefined, saved);
      expect([mine(at), box(at).value]).toEqual([["Order it", "Order it"], ""]);
      await pass(60_000);
      expect([mine(at), box(at).value]).toEqual([["Order it", "Order it"], ""]);
      expect(eve.now.resume).not.toHaveBeenCalled();
    });

    it("one that it does not have is shown until that is sure, and then in the box", async () => {
      await dropped();
      const resume = vi.fn(async () => {});
      const { at } = await open({ messages: [user("Order it")], resume }, undefined, saved);
      expect([mine(at), box(at).value]).toEqual([["Order it", "Order it"], ""]);
      await pass(60_000);
      expect(resume).toHaveBeenCalledOnce();
      expect([mine(at), box(at).value]).toEqual([["Order it"], "Order it"]);
    });

    it("one like an earlier one is not lost where the chat had not caught up with that", async () => {
      await dropped(saved, { error: new TypeError("away") });
      const resume = vi.fn(async () => {});
      const { at } = await open({ messages: [user("Order it")], resume }, undefined, saved);
      await pass(60_000);
      expect([mine(at), box(at).value]).toEqual([["Order it"], "Order it"]);
    });

    it("one that comes late is not in the box, nor while the hub is away or a turn goes on", async () => {
      await dropped();
      const resume = vi.fn(async () => {});
      const old = [user("Order it")];
      const { at } = await open({ messages: old, status: "busy", resume }, undefined, saved);
      const change = (now: object) =>
        act(async () => {
          Object.assign(eve.now, now);
          eve.redraw();
        });
      await pass(60_000);
      await change({ status: "idle", error: new TypeError("away") });
      await pass(20_000);
      expect([mine(at), box(at).value]).toEqual([["Order it", "Order it"], ""]);
      await change({ error: undefined, messages: [...old, user("Order it")] });
      await pass(60_000);
      expect([mine(at), box(at).value]).toEqual([["Order it", "Order it"], ""]);
    });

    it("one that waited for the agent is in the chat too, and what waited behind it in the box", async () => {
      hub.state = "paused";
      let drop = () => {};
      const send = vi.fn(
        () =>
          new Promise((_, reject) => {
            drop = () => reject(new DOMException("aborted", "AbortError"));
          }),
      );
      const { at, leave } = await open({ send }, undefined, saved);
      for (const words of ["And in euros?", "And in yen?"]) {
        await type(box(at), words);
        await key(box(at), "Enter");
      }
      hub.state = "idle";
      await act(async () => void frameChanges.dispatchEvent(new Event("change")));
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      await leave();
      await act(async () => drop());
      const { at: back } = await open({ resume: vi.fn(async () => {}) }, undefined, saved);
      expect([mine(back), box(back).value]).toEqual([["And in euros?"], "And in yen?"]);
    });

    it("the first of a chat is in the box, as the hub has no conversation to show it in", async () => {
      await dropped({});
      const { at } = await open({}, undefined, { agent: "a1" });
      expect([mine(at), box(at).value]).toEqual([[], "Order it"]);
    });

    const may = "This may have been sent. If you send it again, it may run twice.";
    it.each([
      ["typed in", (at: ParentNode) => type(box(at), "Order it now")],
      ["emptied", (at: ParentNode) => type(box(at), "")],
      ["sent", (at: ParentNode) => key(box(at), "Enter")],
    ])(
      "the first of a chat says that it may be out already, until the box is %s",
      async (_, act) => {
        await dropped({});
        const { at } = await open({}, undefined, { agent: "a1" });
        expect([...at.querySelectorAll("[role=alert]")].map((e) => e.textContent)).toEqual([may]);
        await act(at);
        expect(at.textContent).not.toContain(may);
      },
    );

    it("a file alone says so too, until it is taken out", async () => {
      const send = async () => Promise.reject(new DOMException("aborted", "AbortError"));
      const { at, leave } = await open({ send });
      await attach(at, "notes.txt");
      await press("button", "Send", at);
      await leave();
      const { at: back } = await open({}, undefined, { agent: "a1" });
      expect(back.textContent).toContain(may);
      await press("button", "Remove notes.txt", back);
      expect(back.textContent).not.toContain(may);
    });

    it.each([
      ["a dead connection", new TypeError("Failed to fetch")],
      ["a refusal", Object.assign(new Error("no"), { status: 500, code: "no" })],
      ["Cloudflare", Object.assign(new Error("no"), { status: 502, code: "http_error" })],
    ])("the first of a chat that failed for sure does not: %s", async (_, error) => {
      const { at, leave } = await open({ send: async () => Promise.reject(error) });
      await type(box(at), "Order it");
      await key(box(at), "Enter");
      expect([box(at).value, at.textContent?.includes(may)]).toEqual(["Order it", false]);
      await leave();
      const { at: back } = await open({}, undefined, { agent: "a1" });
      expect([box(back).value, back.textContent?.includes(may)]).toEqual(["Order it", false]);
    });

    it("one of a chat that the hub shows says so too, as a late one is not on it yet", async () => {
      await dropped();
      const { at } = await open(
        { messages: [user("Order it")], resume: vi.fn(async () => {}) },
        undefined,
        saved,
      );
      await pass(60_000);
      expect([box(at).value, at.textContent?.includes(may)]).toEqual(["Order it", true]);
    });
  });

  describe("reloaded before the hub has answered, which drops the request with no word of it", () => {
    const user = (text: string) => ({ id: text, role: "user", parts: [{ type: "text", text }] });
    const saved = { agent: "a1", session: { sessionId: "s1", streamIndex: 0 } };
    const may = "This may have been sent. If you send it again, it may run twice.";
    let drop: (() => void)[] = [];
    beforeEach(() => {
      drop = [];
    });
    const never = () =>
      new Promise((_, reject) => drop.push(() => reject(new TypeError("Failed to fetch"))));
    /** Only what this tab keeps is left of the page, which still hears that its requests failed. */
    async function reload() {
      await act(async () => {
        for (const one of drop) one();
      });
      const kept = [sessionStorage, localStorage].map((one) => [one, { ...one }] as const);
      forgetChats();
      for (const [storage, had] of kept)
        for (const [key, value] of Object.entries(had)) storage.setItem(key, value);
    }
    /** What is there once the hub has had the time to take in what was on its way. */
    async function reloaded(messages: object[], as: object = saved) {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      onTestFinished(() => void vi.useRealTimers());
      await reload();
      const { at } = await open({ messages, resume: vi.fn(async () => {}) }, undefined, as);
      const first = mine(at);
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
      return { first, over: mine(at), box: box(at).value, says: at.textContent?.includes(may) };
    }
    const says = async (at: ParentNode, words: string) => {
      await type(box(at), words);
      await key(box(at), "Enter");
    };

    it("a message that the hub has is in the chat alone", async () => {
      const { at } = await open({ send: never }, undefined, saved);
      await says(at, "Order it");
      expect(await reloaded([user("Order it")])).toEqual({
        ...{ first: ["Order it"], over: ["Order it"], box: "", says: false },
      });
      expect(sessionStorage.length).toBe(0);
    });

    it("one that it does not have is shown until that is sure, and then in the box, which says so", async () => {
      const { at } = await open({ send: never }, undefined, saved);
      await attach(at, "a.pdf");
      await says(at, "Order it");
      expect(await reloaded([])).toEqual({
        ...{ first: ["Order it"], over: [], box: "Order it", says: true },
      });
      expect(document.body.textContent).toContain("a.pdf1 byte");
    });

    it("the same words twice are told apart: the hub has the first, and not the second", async () => {
      const { at } = await open({ send: never }, undefined, saved);
      await says(at, "Yes");
      await says(at, "Yes");
      expect(await reloaded([user("Yes")])).toEqual({
        ...{ first: ["Yes", "Yes"], over: ["Yes"], box: "Yes", says: true },
      });
    });

    it("one still waiting to go, as the list saves slowly, is there too", async () => {
      const usual = globalThis.fetch;
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
        init?.method === "PUT" ? never() : usual(url, init),
      );
      const { at } = await open({}, undefined, saved);
      await says(at, "Order it");
      expect(eve.now.send).not.toHaveBeenCalled();
      expect(await reloaded([])).toMatchObject({
        first: ["Order it"],
        box: "Order it",
        says: true,
      });
    });

    it.each(["as it goes to eve", "as the list saves slowly"])(
      "the first of a chat that the hub has not heard of is in its box: %s",
      async (when) => {
        const usual = globalThis.fetch;
        vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
          init?.method === "PUT" && when !== "as it goes to eve" ? never() : usual(url, init),
        );
        const { at } = await open({ send: never });
        await says(at, "Order it");
        expect(await reloaded([], {})).toMatchObject({ box: "Order it", says: true });
      },
    );

    it("one that waited for the agent says it too, with what waited behind it", async () => {
      hub.state = "paused";
      const { at } = await open({ send: vi.fn(never) }, undefined, saved);
      await says(at, "First");
      await says(at, "Second");
      hub.state = "idle";
      await act(async () => void frameChanges.dispatchEvent(new Event("change")));
      await vi.waitFor(() => expect(eve.now.send).toHaveBeenCalledOnce());
      expect(await reloaded([])).toEqual({
        ...{ first: ["First"], over: [], box: "First\n\nSecond", says: true },
      });
    });

    it("a moment later one that the hub has answered is kept no more, nor one that failed", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const { send, answers } = slowly();
      const { at } = await open({ send }, undefined, saved);
      await says(at, "Order it");
      await answers[0]?.take();
      expect(sessionStorage).toHaveLength(1);
      vi.advanceTimersByTime(1000);
      expect(sessionStorage).toHaveLength(0);
      await says(at, "And this");
      await answers[1]?.refuse();
      expect([box(at).value, sessionStorage.length]).toEqual(["And this", 1]);
      vi.advanceTimersByTime(1000);
      expect(sessionStorage).toHaveLength(0);
    });

    it("one written elsewhere goes once its chat opens, as nothing of it had gone", async () => {
      giveTo("p1", "c1", { text: "Order it", files: [] });
      await reload();
      const { at } = await open({}, undefined, saved);
      expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Order it");
      expect(box(at).value).toBe("");
      await vi.waitFor(() => expect(sessionStorage).toHaveLength(0), 2000);
    });

    it("signing out leaves none of it", async () => {
      const { at } = await open({ send: never }, undefined, saved);
      await says(at, "Order it");
      await says(at, "And this");
      // One of them failed just now.
      await act(async () => drop[0]?.());
      forgetChats();
      expect(sessionStorage).toHaveLength(0);
      await new Promise((done) => setTimeout(done, 1100));
      expect(sessionStorage).toHaveLength(0);
    });
  });

  it("gets the keyboard when the button it was on goes away, and not when it was a mouse's", async () => {
    const turn = { status: "busy", view: { active: { turnId: "t1" } } };
    const { at } = await open(turn);
    const stop = named("button", "Stop", at) as HTMLElement;
    const over = () =>
      act(async () => {
        Object.assign(eve.now, { status: "idle", view: {} });
        eve.redraw();
      });
    // What the browser says of a button that was reached with a mouse or a finger.
    const matches = vi.spyOn(stop, "matches").mockReturnValue(false);
    await act(async () => stop.focus());
    await over();
    expect(document.activeElement).toBe(document.body);
    matches.mockRestore();
    const again = await open(turn);
    await act(async () => named("button", "Stop", again.at)?.focus());
    await over();
    expect(document.activeElement).toBe(box(again.at));
  });
});

describe("a reply that lost the hub", () => {
  const comeBack = () => act(async () => window.dispatchEvent(new Event("focus")));
  const lost = () => ({ error: new TypeError("away"), resume: vi.fn(async () => {}) });

  it("is caught up with once the hub is there again, and not before", async () => {
    const { at } = await open(lost());
    expect(at.textContent).toContain("Cannot reach your agent.");
    hub.down = true;
    await comeBack();
    expect(eve.now.resume).not.toHaveBeenCalled();
    hub.down = false;
    await comeBack();
    expect(eve.now.resume).toHaveBeenCalledOnce();
  });

  it.each([502, 530])("is known by what stands before a hub that is down, a %i", async (status) => {
    const { ClientError } = await import("eve/client");
    const page = new ClientError(status, "<html>error code: 1033</html>");
    const { at } = await open({ ...lost(), error: page });
    expect(at.textContent).toContain("Cannot reach your agent.");
    await comeBack();
    expect(eve.now.resume).toHaveBeenCalledOnce();
    // The hub's own word for a failure of its own is not that.
    expect(classify(new ClientError(502, JSON.stringify({ code: "model_failed" })))).toBe("failed");
  });

  it("is left alone when the hub answers only after the person has gone, or it came back", async () => {
    const usual = globalThis.fetch;
    let answer = () => {};
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url.endsWith("/health")
        ? new Promise((resolve) => {
            answer = () => resolve(Response.json({ ok: true }));
          })
        : usual(url, init),
    );
    const { leave } = await open(lost());
    await comeBack();
    await leave();
    await act(async () => answer());
    expect(eve.now.resume).not.toHaveBeenCalled();
    await open(lost());
    await comeBack();
    await act(async () => {
      eve.now.error = undefined;
      eve.redraw();
    });
    await act(async () => answer());
    expect(eve.now.resume).not.toHaveBeenCalled();
  });

  it("goes on once the person has emptied the box of what did not go", async () => {
    const send = vi.fn(async () => {
      eve.now.error = new TypeError("away");
      throw eve.now.error;
    });
    const session = { sessionId: "s1", streamIndex: 4 };
    const { at } = await open({ ...lost(), error: undefined, session, send });
    const field = at.querySelector("textarea") as HTMLTextAreaElement;
    await type(field, "Hello");
    await press("button", "Send", at);
    await type(field, "");
    await press("button", "Try again", at);
    expect(eve.now.resume).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it("a message that did not go waits for the person", async () => {
    const send = vi.fn(async () => {
      eve.now.error = new TypeError("away");
      throw eve.now.error;
    });
    const { at } = await open({ ...lost(), error: undefined, send });
    await type(at.querySelector("textarea") as HTMLTextAreaElement, "Hello");
    await press("button", "Send", at);
    await comeBack();
    expect(eve.now.resume).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("Try again after a reply that failed", () => {
  const notes = { type: "file", mediaType: "text/plain", filename: "notes.txt" };
  /** eve as it is once the turn that answered these parts has failed: of a file only its name is left. */
  async function failed(parts: object[]) {
    const { ClientError } = await import("eve/client");
    return {
      error: new ClientError(500, "{}"),
      messages: [{ id: "u", role: "user", metadata: { turnId: "t1", status: "complete" }, parts }],
      view: { deliveries: { d1: { turnId: "t1", status: "settled" } } },
    };
  }
  const words = (text: string) => ({ type: "text", text });
  const taken = () => vi.fn(async () => ({ sessionId: "s1", deliveryId: "d1" }));
  const lastSent = () => vi.mocked(eve.now.send as () => void).mock.calls.at(-1);

  it.each([["Read this"], [""]])("sends its files again too, with the words %j", async (text) => {
    const { at } = await open({ send: taken() });
    await attach(at, "notes.txt");
    await type(at.querySelector("textarea") as HTMLTextAreaElement, text);
    await press("button", "Send", at);
    const first = lastSent();
    expect(JSON.stringify(first)).toContain("base64");
    const now = await failed([...(text ? [words(text)] : []), notes]);
    await act(async () => {
      Object.assign(eve.now, now);
      eve.redraw();
    });
    await press("button", "Try again", at);
    expect(eve.now.send).toHaveBeenCalledTimes(2);
    expect(lastSent()).toEqual(first);
    // It is on its way, so there is nothing to press a second time.
    expect(named("button", "Try again", at)).toBeUndefined();
  });

  it("asks for a file that this page does not have, and sends nothing without it", async () => {
    const { at } = await open({ send: taken(), ...(await failed([words("Read this"), notes])) });
    await press("button", "Try again", at);
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(at.querySelector("textarea")?.value).toBe("Read this");
    expect(at.textContent).toContain("Could not keep notes.txt. Attach it again.");
    expect(named("button", "Try again", at)).toBeUndefined();
  });

  it("asked for twice, the words and the name of the file are there once", async () => {
    const now = await failed([words("Read this"), notes]);
    const first = await open({ send: taken(), ...now });
    await press("button", "Try again", first.at);
    await first.leave();
    // eve says again what went wrong, as the chat is opened again.
    const { at } = await open({ send: taken(), ...now });
    await press("button", "Try again", at);
    expect(at.querySelector("textarea")?.value).toBe("Read this");
    expect(at.textContent).toContain("Could not keep notes.txt. Attach it again.");
  });

  it("does not take the files of another message for its own", async () => {
    const { at } = await open({ send: taken() });
    await attach(at, "other.txt");
    await press("button", "Send", at);
    const now = await failed([words("From another window"), notes]);
    await act(async () => {
      Object.assign(eve.now, now);
      eve.redraw();
    });
    await press("button", "Try again", at);
    expect(eve.now.send).toHaveBeenCalledOnce();
    expect(at.textContent).toContain("Could not keep notes.txt.");
  });
});

describe("a conversation with another agent than the main one", () => {
  const scout = { id: "s1", kind: "specialist", name: "Scout", permission: "ask", state: "idle" };
  const puts: unknown[] = [];

  beforeEach(() => {
    puts.length = 0;
    Object.assign(scout, { state: "idle" });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const body = init.body && JSON.parse(String(init.body));
      if (init.method === "PUT") puts.push([url.replace("/eve/v1/hub/", ""), body]);
      if (init.method === "PATCH" && url.endsWith("agents/s1")) Object.assign(scout, body);
      const main = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
      const me = { person: "p1", organization: { name: "Acme" }, role: "member" };
      return Response.json({ ...me, agent: { ...scout }, agents: [main, { ...scout }], ok: true });
    });
  });

  const write = async (at: HTMLElement, text: string) => {
    await type(at.querySelector("textarea") as HTMLTextAreaElement, text);
    await key(at.querySelector("textarea") as Element, "Enter");
  };

  it("says whom it is to, starts with that agent, and names itself to the hub each time", async () => {
    const { at } = await open({}, undefined, {}, "/chat/c1?agent=s1");
    expect(at.querySelector("textarea")?.placeholder).toBe("Message Scout");
    await write(at, "A train to Goa");
    expect(puts).toEqual([["conversations/c1", { title: "A train to Goa", agent: "s1" }]]);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("A train to Goa");
    // eve sends these with every request it makes for the conversation, the answers included.
    expect(eve.options.headers).toEqual({ "x-oryxa-chat": "c1", "x-oryxa-draws": "mail, ticket" });
  });

  it("one that can't go on after an update makes way for another with the same agent", async () => {
    const { ClientError } = await import("eve/client");
    const stranded = new ClientError(409, JSON.stringify({ code: "session_stranded" }));
    const { at } = await open({ error: stranded }, <Where />, {}, "/chat/c1?agent=s1");
    await press("button", "New chat", at);
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=s1$/);
  });

  it("one that was removed elsewhere is found out, and the words are in the box again", async () => {
    let gone = false;
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (gone && init.method === "PUT") {
        return Response.json({ ok: false, code: "agent_not_found" }, { status: 404 });
      }
      const answer = await usual(url, init);
      if (!gone || !url.endsWith("hub/agents")) return answer;
      return Response.json({ agents: (await answer.json()).agents.slice(0, 1) });
    });
    const { at } = await open({}, undefined, {}, "/chat/c1?agent=s1");
    gone = true;
    await write(at, "A train to Goa");
    const field = at.querySelector("textarea");
    expect([field?.value, field?.placeholder]).toEqual(["A train to Goa", "Message Atlas"]);
    expect(eve.now.send).not.toHaveBeenCalled();
  });

  it("only that agent being off holds a message, which remembers whom it is to", async () => {
    scout.state = "paused";
    const { at } = await open({}, undefined, {}, "/chat/c1?agent=s1");
    await write(at, "A train to Goa");
    expect(at.textContent).toContain("Scout is off.");
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem("oryxa.held:p1:c1") ?? "[]")).toMatchObject([
      { text: "A train to Goa", agent: "s1" },
    ]);
    await press("button", "Turn on", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("A train to Goa");
    expect(puts).toEqual([["conversations/c1", { title: "A train to Goa", agent: "s1" }]]);
  });
});

describe("while your agent is off", () => {
  const text = "Compare them.";
  const say = async (at: ParentNode, words = text) => {
    const box = at.querySelector("textarea") as HTMLTextAreaElement;
    await type(box, words);
    await key(box, "Enter");
  };
  const look = () => act(async () => window.dispatchEvent(new Event("focus")));
  const words = (at: ParentNode) => at.querySelector("textarea")?.value;

  it("a message stays here, nothing goes to the hub, and Turn on sends it", async () => {
    hub.state = "paused";
    const { at } = await open();
    await say(at);
    expect(at.textContent).toContain(text);
    expect(at.textContent).toContain("Atlas is off.");
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(hub.calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
    await press("button", "Turn on", at);
    expect(hub.calls.filter((c) => !c.startsWith("GET"))).toEqual([
      "PATCH hub/agents/a1",
      "PUT hub/conversations/c1",
      "PATCH hub/conversations/c1",
    ]);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith(text);
    expect(at.textContent).not.toContain("Atlas is off.");
  });

  it("keeps the message, and says so, when it cannot be turned on", async () => {
    hub.state = "paused";
    const { at } = await open();
    await say(at);
    hub.down = true;
    await press("button", "Turn on", at);
    expect(at.textContent).toContain("Could not turn it on. Try again.");
    expect(at.textContent).toContain(text);
    expect(eve.now.send).not.toHaveBeenCalled();
    hub.down = false;
    await press("button", "Turn on", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith(text);
  });

  it("a reload keeps what waits, and signing out leaves none of it", async () => {
    hub.state = "paused";
    await say((await open()).at);
    const again = await open();
    expect(again.at.textContent).toContain(text);
    expect(again.at.textContent).toContain("Atlas is off.");
    forgetChats();
    expect((await open()).at.textContent).not.toContain(text);
  });

  it("learns that another window turned it off, and sends when that one turns it on", async () => {
    const { at } = await open();
    hub.state = "paused";
    await look();
    await say(at);
    await say(at, "And their backups.");
    expect(eve.now.send).not.toHaveBeenCalled();
    hub.state = "idle";
    await look();
    expect(vi.mocked(eve.now.send as () => void).mock.calls).toEqual([
      [text],
      ["And their backups."],
    ]);
    await vi.waitFor(() => expect(sessionStorage).toHaveLength(0), 2000);
  });

  it("is still off when one look at the hub fails, so what is sent then waits too", async () => {
    hub.state = "paused";
    const { at } = await open();
    await say(at, "First");
    hub.down = true;
    await look();
    hub.down = false;
    expect(at.textContent).toContain("Atlas is off.");
    await say(at, "Second");
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(at.textContent).toContain("FirstYouSecond");
  });

  it("gives back all that waits when it does not go through", async () => {
    hub.state = "paused";
    const { at } = await open({ send: vi.fn(async () => Promise.reject(new TypeError("down"))) });
    await say(at);
    await say(at, "And their backups.");
    await press("button", "Turn on", at);
    const all = `${text}\n\nAnd their backups.`;
    expect(words(at)).toBe(all);
    expect(at.textContent).toContain("Cannot reach your agent.");
    // It waits no more: after a reload it is in the box again, and nothing goes by itself.
    const again = await open();
    expect(words(again.at)).toBe(all);
    expect(eve.now.send).not.toHaveBeenCalled();
    await key(again.at.querySelector("textarea") as Element, "Enter");
    await vi.waitFor(() => expect(sessionStorage).toHaveLength(0), 2000);
  });

  const turnOn = async () => {
    hub.state = "idle";
    await look();
  };

  it("what waits is its own person's: never shown to the next, or sent as theirs", async () => {
    hub.state = "paused";
    const { at, session } = await open();
    await say(at);
    // Someone else signs in in this tab, with an agent that is on.
    Object.assign(hub, { person: "p2", state: "idle" });
    expect((await open()).at.textContent).not.toContain(text);
    expect(eve.now.send).not.toHaveBeenCalled();
    // Or in another tab, and the first person's own, still open, is looked at again.
    await look();
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(session.reload).toHaveBeenCalled();
    hub.person = "p1";
    await open();
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith(text);
  });

  it("turned off again, what has not gone yet waits on, with what was sent since", async () => {
    hub.state = "paused";
    const { send, sent, answers } = slowly();
    const { at } = await open({ send });
    await say(at, "First");
    await say(at, "Second");
    await turnOn();
    hub.state = "paused";
    await look();
    await say(at, "Third");
    await answers[0]?.take();
    expect(sent).toEqual(["First"]);
    expect(at.textContent).toContain("SecondYouThird");
    await turnOn();
    await answers[1]?.take();
    await answers[2]?.take();
    expect(sent).toEqual(["First", "Second", "Third"]);
    await vi.waitFor(() => expect(sessionStorage).toHaveLength(0), 2000);
  });

  it("what is written while the rest still goes, goes after it", async () => {
    hub.state = "paused";
    const { send, sent, answers } = slowly();
    const { at } = await open({ send });
    await say(at, "First");
    await say(at, "Second");
    await turnOn();
    await say(at, "Third");
    for (const n of [0, 1, 2]) await answers[n]?.take();
    expect(sent).toEqual(["First", "Second", "Third"]);
  });

  it("left while one is on its way, all of it is in the box again, and none goes by itself", async () => {
    hub.state = "paused";
    const { send, sent, answers } = slowly();
    const { at, leave } = await open({ send });
    await say(at, "First");
    await say(at, "Second");
    await turnOn();
    // A reload, or another conversation: eve drops the request, which the hub may have had already.
    await leave();
    await answers[0]?.refuse();
    const again = await open();
    expect(sent).toEqual(["First"]);
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(words(again.at)).toBe("First\n\nSecond");
    // Sent from the box, it no longer waits.
    await key(again.at.querySelector("textarea") as Element, "Enter");
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("First\n\nSecond");
    await vi.waitFor(() => expect(sessionStorage).toHaveLength(0), 2000);
  });

  it("a tab made as a copy of this one does not send it again", async () => {
    hub.state = "paused";
    const first = await open();
    await say(first.at);
    const copy = await open();
    expect(copy.at.textContent).toContain(text);
    await turnOn();
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith(text);
    // The one that did not send it opens the conversation again, as the hub has it now.
    expect(first.reopen.mock.calls.length + copy.reopen.mock.calls.length).toBe(1);
  });

  it("says which file was too big to keep, and does not send the words without it", async () => {
    hub.state = "paused";
    // A tab with room for words, and none for a file.
    const tab = sessionStorage;
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => tab.getItem(key),
      removeItem: (key: string) => tab.removeItem(key),
      setItem: (key: string, value: string) => {
        if (value.includes("base64")) throw new Error("full");
        tab.setItem(key, value);
      },
    });
    const { at, leave } = await open();
    await attach(at, "contract.pdf");
    await say(at);
    await leave();
    const again = await open();
    await turnOn();
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(words(again.at)).toBe(text);
    expect(again.at.textContent).toContain("Could not keep contract.pdf. Attach it again.");
  });

  it("does not say it did not turn on before anyone has tried again", async () => {
    hub.state = "paused";
    const { at } = await open();
    await say(at);
    hub.down = true;
    await press("button", "Turn on", at);
    hub.down = false;
    await turnOn();
    hub.state = "paused";
    await look();
    await say(at, "Second");
    expect(at.textContent).toContain("Atlas is off.");
    expect(at.textContent).not.toContain("Could not turn it on.");
  });
});

describe("who answers", () => {
  const text = "What changed in the plan?";
  /** The Mac app's window, on a Mac where these apps can answer. */
  function onMac(...ready: string[]) {
    const check = vi.fn(async (app: string) => ({
      status: ready.includes(app) ? ("ready" as const) : ("signed_out" as const),
    }));
    window.thisMac = { check } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);
    return { check, ready };
  }
  const pill = (at: ParentNode) => at.querySelector(".composer-seat")?.textContent;
  const say = async (at: ParentNode, words = text) => {
    await type(at.querySelector("textarea") as HTMLTextAreaElement, words);
    await press("button", "Send", at);
  };
  /** The hub refuses the first message with this code, and takes the next. */
  async function refusing(code: string) {
    const { ClientError } = await import("eve/client");
    const no = new ClientError(409, JSON.stringify({ ok: false, code, error: "message" }));
    // eve keeps what went wrong with a message as its own error too, until the next one goes.
    const send = async (..._: unknown[]) => {
      eve.now.error = undefined;
      eve.redraw();
      return { sessionId: "s1" };
    };
    return vi.fn(send).mockImplementationOnce(async () => {
      eve.now.error = no;
      throw no;
    });
  }

  it("a browser has no pick, and says nothing of one, whatever is kept there", async () => {
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    const { at } = await open();
    expect(pill(at)).toBeUndefined();
    await say(at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith(text);
  });

  describe("a file for their own Claude or Codex", () => {
    const frame = { displayName: null, inboxCount: 0 };
    /** What the box says with each of them, in a chat where a file is attached. */
    async function says(app: string, now?: Frame) {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(`Chrome/142 OryxaHubMac/${app}`);
      onMac("claude", "codex");
      const { at } = await open({}, undefined, {}, undefined, undefined, now);
      const line = () => at.querySelector(".chat-foot .notice-line")?.textContent;
      await attach(at, "notes.txt");
      const all = [line()];
      await pickSeat(at, "Our cloud", "Claude");
      all.push(line());
      await pickSeat(at, "Claude", "Codex");
      all.push(line());
      await press("button", "Remove notes.txt", at);
      return [...all, line()];
    }

    it.each([
      ["with today's Mac app and hub", { ...frame, filesToMac: true as const }],
      ["before the hub has said what it can", undefined],
    ])("nothing is said of it %s", async (_, now) => {
      expect(await says("0.7.0", now)).toEqual(Array(4).fill(undefined));
    });

    it.each([
      ["Mac app", "0.6.0", { ...frame, filesToMac: true as const }],
      ["hub", "0.7.0", frame],
    ])(
      "does not with an older %s, which the box says while one is attached",
      async (_, app, now) => {
        expect(await says(app, now)).toEqual([
          undefined,
          "A file does not reach your own Claude yet. To have it read, pick Our cloud.",
          "A file does not reach your own Codex yet. To have it read, pick Our cloud.",
          undefined,
        ]);
      },
    );
  });

  const all = () =>
    [...(named("radiogroup", "Who answers")?.querySelectorAll("[role=radio]") ?? [])].map((one) => [
      one.textContent,
      one.getAttribute("aria-checked"),
    ]);

  it("the Mac app shows all of them, and one signed in to elsewhere can answer from then on", async () => {
    const mac = onMac();
    const { at } = await open();
    expect(pill(at)).toBe("Our cloud");
    await openSeats(at, "Our cloud");
    expect(all()).toEqual([
      ["Claude", "false"],
      ["Codex", "false"],
      ["Cloud", "true"],
    ]);
    await pickSeat(at, "Our cloud", "Codex");
    expect(seatSays()).toBe("You’re signed out of Codex.");
    mac.ready.push("codex");
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(seatSays()).toBeUndefined();
  });

  it.each([
    ["ready", undefined],
    ["signed_out", "You’re signed out of Claude."],
    ["too_old", "Claude Code is too old. Update it first."],
    ["limit", "Your Claude plan is used up."],
    ["a word of a newer app's", undefined],
  ])("says why the one picked can't answer: %s", async (status, why) => {
    onMac().check.mockResolvedValue({ status } as never);
    const { at } = await open();
    await pickSeat(at, "Our cloud", "Claude");
    expect(pill(at)).toBe("Claude");
    expect(seatSays()).toBe(why);
  });

  it("one that is not on this Mac is shown with what helps, and picked once it is there", async () => {
    const mac = onMac();
    mac.check.mockResolvedValue({ status: "not_installed" } as never);
    const { at } = await open();
    await pickSeat(at, "Our cloud", "Codex");
    expect(seatSays()).toBe("Codex isn’t on this Mac.");
    expect(document.querySelector(".seat-ways")?.textContent).toBe("Get CodexCheck again");
    expect(pill(at)).toBe("Our cloud");
    mac.check.mockResolvedValue({ status: "ready" });
    await press("button", "Check again");
    expect([pill(at), seatSays()]).toEqual(["Codex", undefined]);
  });

  it("opens at once, though the Mac takes its time or will not say", async () => {
    const mac = onMac();
    let answer = noop;
    mac.check.mockImplementationOnce(() => new Promise((_, no) => (answer = () => no("busy"))));
    const { at } = await open();
    await pickSeat(at, "Our cloud", "Claude");
    expect(seatSays()).toBeUndefined();
    await act(async () => answer());
    expect(seatSays()).toBe("Could not check.");
  });

  it("our cloud answers until the person picks, and each message says who they picked", async () => {
    onMac("claude", "codex");
    const { at } = await open();
    await say(at);
    expect(eve.now.send).toHaveBeenLastCalledWith(text);
    await pickSeat(at, "Our cloud", "Claude");
    await say(at);
    expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: { "x-oryxa-seat": "claude" } });
    await pickSeat(at, "Claude", "Codex");
    await say(at);
    expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: { "x-oryxa-seat": "codex" } });
    await pickSeat(at, "Codex", "Our cloud");
    await say(at);
    expect(eve.now.send).toHaveBeenLastCalledWith(text);
  });

  it("is remembered for that person alone, until they sign out", async () => {
    onMac("claude");
    const first = await open();
    await pickSeat(first.at, "Our cloud", "Claude");
    await first.leave();
    expect(pill((await open()).at)).toBe("Claude");
    hub.person = "p2";
    expect(pill((await open()).at)).toBe("Our cloud");
    hub.person = "p1";
    forgetSeat();
    expect(pill((await open()).at)).toBe("Our cloud");
    // Nobody's pick is nobody's.
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "", seat: "claude" }));
    expect(keptSeat("")).toBe("cloud");
  });

  const now = async (as: object) => {
    Object.assign(eve.now, as);
    await act(async () => eve.redraw());
    return panel.who;
  };

  it("tells the panel who answers: the pick, and in a turn under way the model it runs on", async () => {
    onMac("claude");
    const { at } = await open({}, <PanelProbe />);
    // An app without a Browser works on its Mac.
    expect(panel.who).toEqual({ seat: "cloud", work: "mac", answers: true });
    await pickSeat(at, "Our cloud", "Claude");
    expect(panel.who).toEqual({ seat: "claude", work: "mac", answers: true });
    const turnOn = (...models: (string | undefined)[]) => ({
      status: "busy",
      view: {
        active: { turnId: "t1" },
        runs: models.map((modelId) => ({ turnId: "t1", modelId })),
      },
    });
    // Asked of our cloud, from here before the pick or from another window.
    expect((await now(turnOn("dynamic/any-route")))?.seat).toBe("cloud");
    // Its next step has no model yet.
    expect((await now(turnOn("dynamic/any-route", undefined)))?.seat).toBe("cloud");
    await pickSeat(at, "Claude", "Our cloud");
    // It is answering, whatever the Mac last said of it.
    expect(await now(turnOn("mac/codex"))).toMatchObject({ seat: "codex", answers: true });
    expect((await now(turnOn()))?.seat).toBe("cloud");
    // Until it has caught up, nobody can say who is at work in it.
    expect(await now({ status: "resuming", view: {} })).toBeUndefined();
  });

  it("says their plan cannot answer when it is not ready, or its last reply said it is used up", async () => {
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    const mac = onMac();
    await open({}, <PanelProbe />);
    expect(panel.who).toMatchObject({ seat: "claude", answers: false });
    mac.ready.push("claude");
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(panel.who?.answers).toBe(true);
    const ended = (turnId: string, words: string) => ({
      messages: [
        {
          ...{ id: turnId, role: "assistant", metadata: { turnId } },
          parts: [{ type: "text", text: words, state: "done" }],
        },
      ],
      view: { turns: [{ turnId, endedAt: new Date().toISOString() }] },
    });
    // The Mac forgets one with no time to it, and says it is ready.
    const used = "Half of it.\n\nYour Claude plan is used up for now.";
    expect((await now(ended("m1", used)))?.answers).toBe(false);
    expect((await now(ended("m2", "All done.")))?.answers).toBe(true);
    // Looked at again after a reply that says so, as it was ready before.
    mac.ready.length = 0;
    const out =
      "Claude is signed out on your Mac. Sign in from Settings → This Mac, then ask again.";
    expect((await now(ended("m3", out)))?.answers).toBe(false);
  });

  it("where it works is the turn's own, and a new pick is for the next one", async () => {
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    onMac("claude");
    Object.assign(window.thisMac as object, { browser: { watch: () => noop, place: noop } });
    const { at } = await open({}, <PanelProbe />);
    expect(panel.who?.work).toBe("cloud");
    const turn = (turnId: string) => ({ status: "busy", view: { active: { turnId } } });
    await now(turn("t1"));
    await openSeats(at, "Claude, on the cloud computer");
    await pickWork("This Mac");
    expect(panel.who?.work).toBe("cloud");
    expect((await now(turn("t2")))?.work).toBe("mac");
    await openSeats(at, "Claude, on this Mac");
    await pickWork("Cloud");
    expect((await now({ status: "idle", view: {} }))?.work).toBe("cloud");
  });

  it("knows what Settings found out of their plan, and a sign-in there", async () => {
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    const mac = onMac("claude");
    const signIn = vi.fn(async () => ({ status: "ready" as const }));
    Object.assign(window.thisMac as object, {
      signIn,
      version: async () => "0.3.0",
      opensAtLogin: async () => false,
    });
    await open({}, <PanelProbe />);
    expect(panel.who?.answers).toBe(true);
    // Signed out since, outside the app.
    mac.ready.length = 0;
    const settings = await draw(
      <SessionProvider value={{ person: { id: "p1" } } as unknown as Session}>
        <ModelsPage mac={window.thisMac as ThisMac} person="p1" />
      </SessionProvider>,
    );
    expect(settings.textContent).toContain("You’re signed out of Claude");
    expect(panel.who?.answers).toBe(false);
    await press("button", "Sign in", settings);
    expect(signIn).toHaveBeenCalledExactlyOnceWith("claude");
    expect(panel.who?.answers).toBe(true);
  });

  it("the one picked stays there to move off, when it can no longer answer", async () => {
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    onMac();
    const { at } = await open();
    await pickSeat(at, "Claude", "Our cloud");
    expect(pill(at)).toBe("Our cloud");
    await say(at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith(text);
  });

  describe("where its commands and files go", () => {
    const seat = { "x-oryxa-seat": "claude" };
    /** An app new enough to work on the cloud computer: it has a Browser too. */
    function onNewMac() {
      onMac("claude");
      Object.assign(window.thisMac as ThisMac, { browser: { watch: () => () => {} } });
    }
    it("is the cloud computer until the person picks this Mac, which the button then says", async () => {
      onNewMac();
      const { at } = await open();
      await openSeats(at, "Our cloud");
      expect(named("radiogroup", "Works on")).toBeUndefined();
      await pickSeat(at, "Our cloud", "Claude");
      await say(at);
      expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: seat });
      await openSeats(at, "Claude, on the cloud computer");
      const works = [...(named("radiogroup", "Works on")?.querySelectorAll("[role=radio]") ?? [])];
      expect(works.map((one) => [one.textContent, one.getAttribute("aria-checked")])).toEqual([
        ["Cloud", "true"],
        ["This Mac", "false"],
      ]);
      await pickWork("This Mac");
      expect(pill(at)).toBe("Claude");
      await say(at);
      const headers = { ...seat, "x-oryxa-work": "mac" };
      expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers });
      await openSeats(at, "Claude, on this Mac");
      await pickWork("Cloud");
      expect(pill(at)).toBe("Claude");
      await say(at);
      expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: seat });
    });

    it("is remembered for that person, and says nothing while our cloud answers", async () => {
      onNewMac();
      const kept = { person: "p1", seat: "claude", work: "mac" };
      localStorage.setItem("oryxa.seat", JSON.stringify(kept));
      const { at, leave } = await open();
      expect(named("button", "Who answers: Claude, on this Mac", at)).toBeDefined();
      await pickSeat(at, "Claude, on this Mac", "Our cloud");
      expect(pill(at)).toBe("Our cloud");
      await say(at);
      expect(eve.now.send).toHaveBeenLastCalledWith(text);
      await leave();
      hub.person = "p2";
      const other = (await open()).at;
      await pickSeat(other, "Our cloud", "Claude");
      expect(pill(other)).toBe("Claude");
    });

    it("an older app always works on its Mac, so there is nothing to pick or say", async () => {
      onMac("claude");
      const kept = { person: "p1", seat: "claude", work: "mac" };
      localStorage.setItem("oryxa.seat", JSON.stringify(kept));
      const { at } = await open();
      expect(pill(at)).toBe("Claude");
      await openSeats(at, "Claude");
      expect(named("radiogroup", "Works on")).toBeUndefined();
      await say(at);
      expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: seat });
    });
  });

  it("409 mac_not_connected: says so, and our cloud answers only once the person says so", async () => {
    onMac("claude");
    const { at } = await open({ send: await refusing("mac_not_connected") });
    await pickSeat(at, "Our cloud", "Claude");
    await say(at);
    expect(at.textContent).toContain("This Mac is not connected to the hub right now.");
    expect(at.querySelector("textarea")?.value).toBe(text);
    expect(eve.now.send).toHaveBeenCalledOnce();
    await press("button", "Carry on in our cloud", at);
    expect(eve.now.send).toHaveBeenCalledTimes(2);
    expect(eve.now.send).toHaveBeenLastCalledWith(text);
    expect(pill(at)).toBe("Our cloud");
    expect(at.textContent).not.toContain("is not connected");
    expect(at.querySelector("textarea")?.value).toBe("");
  });

  it("one picked before that is not offered is refused, and nobody else answers until they pick", async () => {
    onMac("claude");
    const gone = { headers: { "x-oryxa-seat": "opencode" } };
    // Also where our cloud stood in for it.
    const before = { person: "p1", seat: "opencode", lent: { until: "2999-01-01T00:00:00Z" } };
    const refused = async () => {
      localStorage.setItem("oryxa.seat", JSON.stringify(before));
      const { at } = await open({ send: await refusing("app_not_offered") });
      await say(at);
      expect(eve.now.send).toHaveBeenLastCalledWith(text, gone);
      expect(at.textContent).toContain("The AI app you picked can’t answer here.");
      expect(at.querySelector("textarea")?.value).toBe(text);
      return at;
    };
    const one = await refused();
    await pickSeat(one, "Our cloud", "Claude");
    expect(one.textContent).not.toContain("can’t answer here");
    await press("button", "Send", one);
    expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: { "x-oryxa-seat": "claude" } });

    const other = await refused();
    await press("button", "Carry on in our cloud", other);
    expect(eve.now.send).toHaveBeenLastCalledWith(text);
    expect(other.textContent).not.toContain("can’t answer here");
  });

  it("the pick counts in a browser that keeps nothing, and is the one shown", async () => {
    onMac("claude");
    keepsNothing();
    const { at } = await open();
    await pickSeat(at, "Our cloud", "Claude");
    expect(pill(at)).toBe("Claude");
    await say(at);
    expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: { "x-oryxa-seat": "claude" } });
  });

  it("what is shown is what answers, whatever another window picked since", async () => {
    onMac("claude", "codex");
    const { at } = await open();
    await pickSeat(at, "Our cloud", "Claude");
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "codex" }));
    expect(pill(at)).toBe("Claude");
    await say(at);
    expect(eve.now.send).toHaveBeenLastCalledWith(text, { headers: { "x-oryxa-seat": "claude" } });
  });

  it("Carry on in our cloud does so even when the browser cannot keep that", async () => {
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    onMac("claude");
    const { at } = await open({ send: await refusing("mac_not_connected") });
    await say(at);
    keepsNothing();
    await press("button", "Carry on in our cloud", at);
    expect(eve.now.send).toHaveBeenCalledTimes(2);
    expect(eve.now.send).toHaveBeenLastCalledWith(text);
    expect(pill(at)).toBe("Our cloud");
    expect(at.textContent).not.toContain("is not connected");
  });

  it("picking our cloud by hand answers the notice about the Mac, and keeps the message", async () => {
    onMac("claude", "codex");
    const { at } = await open({ send: await refusing("mac_not_connected") });
    await pickSeat(at, "Our cloud", "Claude");
    await say(at);
    // Codex is on the same Mac.
    await pickSeat(at, "Claude", "Codex");
    expect(at.textContent).toContain("is not connected");
    await pickSeat(at, "Codex", "Our cloud");
    expect(at.textContent).not.toContain("is not connected");
    expect(at.querySelector("textarea")?.value).toBe(text);
    expect(eve.now.send).toHaveBeenCalledOnce();
  });

  it("the box gets the keyboard once Turn on has worked and its notice is gone", async () => {
    const { at } = await open({ send: await refusing("agent_paused") });
    hub.state = "paused";
    await say(at);
    await act(async () => named("button", "Turn on", at)?.focus());
    await press("button", "Turn on", at);
    expect(at.textContent).not.toContain("Atlas is off.");
    expect(document.activeElement).toBe(at.querySelector("textarea"));
  });

  it("409 agent_paused: says it is off, keeps the message, and Turn on turns it on", async () => {
    const { at } = await open({ send: await refusing("agent_paused") });
    hub.state = "paused";
    await say(at);
    expect(at.textContent).toContain("Atlas is off.");
    expect(at.querySelector("textarea")?.value).toBe(text);
    await press("button", "Turn on", at);
    expect(hub.state).toBe("idle");
    expect(at.textContent).not.toContain("Atlas is off.");
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenCalledTimes(2);
  });

  it("says so when it cannot be turned on", async () => {
    const { at } = await open({ send: await refusing("agent_paused") });
    await say(at);
    hub.down = true;
    await press("button", "Turn on", at);
    expect(at.textContent).toContain("Cannot reach your agent.");
    expect(at.querySelector("textarea")?.value).toBe(text);
  });
});

describe("when their own Claude or Codex can't go on", () => {
  type Said = Parameters<typeof wholeReplies>[0][number];
  const claude = { headers: { "x-oryxa-seat": "claude" } };
  const until = new Date(2026, 11, 22, 18, 0).toISOString();
  /** The Mac app, where Claude, which the person picked, is as `now` says, and Codex as it was. */
  function onMac(now: Check, picked = "claude") {
    const mac = {
      now,
      check: vi.fn(
        async (app: string): Promise<Check> => (app === "claude" ? mac.now : { status: "ready" }),
      ),
      signIn: vi.fn(async (): Promise<Check> => mac.now),
    };
    window.thisMac = mac as unknown as ThisMac;
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: picked }));
    onTestFinished(() => void delete window.thisMac);
    return mac;
  }
  const at9 = () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 20, 9, 0), toFake: ["Date", "setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
  };
  const line = (at: ParentNode) =>
    [...at.querySelectorAll(".notice-line")].map((one) => one.textContent);
  const pill = (at: ParentNode) => at.querySelector(".composer-seat")?.textContent;
  const write = (at: ParentNode, words: string) =>
    type(at.querySelector("textarea") as HTMLTextAreaElement, words);
  const canSend = (at: ParentNode) =>
    named("button", "Send", at)?.getAttribute("aria-disabled") === "false";
  const comesBackToWindow = () => act(async () => void window.dispatchEvent(new Event("focus")));
  const said = (role: "user" | "assistant", text: string, id: string = role) =>
    ({
      ...{ id, role, metadata: { turnId: id } },
      parts: [{ type: "text", id: `${id}0`, text }],
    }) as unknown as Said;
  const asked = said("user", "Compare them");
  const words = (at: ParentNode) => at.querySelector(".message-body")?.textContent?.trim();

  it.each([
    ["signed_out", "You’re signed out of Claude.", ["Sign in"]],
    ["not_installed", "Claude Code isn’t on this Mac.", ["Check again", "Get it"]],
    ["too_old", "Claude Code is too old. Update it first.", ["Check again"]],
  ] as const)(
    "says so with the button that helps, and keeps the message: %s",
    async (status, says, does) => {
      onMac({ status });
      const { at } = await open();
      await write(at, "Hi");
      expect(line(at)).toEqual([says + does.join("")]);
      expect([...at.querySelectorAll(".notice-line .btn")].map((b) => b.textContent)).toEqual(does);
      expect(canSend(at)).toBe(false);
      await key(at.querySelector("textarea") as HTMLElement, "Enter");
      expect(eve.now.send).not.toHaveBeenCalled();
      expect(at.querySelector("textarea")?.value).toBe("Hi");
      // Another one is the person's to pick.
      await pickSeat(at, "Claude", "Codex");
      expect(line(at)).toEqual([]);
      expect(canSend(at)).toBe(true);
    },
  );

  it("signs in from the chat, and the message can go", async () => {
    const mac = onMac({ status: "signed_out" });
    let finish: (check: Check) => void = noop;
    mac.signIn.mockImplementation(() => new Promise((done) => (finish = done)));
    const { at } = await open();
    await write(at, "Hi");
    await press("button", "Sign in", at);
    expect(mac.signIn).toHaveBeenCalledExactlyOnceWith("claude");
    expect(line(at)).toEqual(["Finish in your browser."]);
    expect(canSend(at)).toBe(false);
    await act(async () => finish({ status: "ready" }));
    expect(line(at)).toEqual([]);
    // Nothing goes by itself.
    expect(eve.now.send).not.toHaveBeenCalled();
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Hi", claude);
  });

  it("takes no answer to its question until it is put right, and keeps what was said", async () => {
    const mac = onMac({ status: "signed_out" });
    const { at } = await open({ messages: [asksYear("t1")] });
    await type(ownAnswer(at), "2026");
    await press("button", "Answer", at);
    // Enter in the field is the same.
    await act(async () => at.querySelector<HTMLFormElement>("form.pick")?.requestSubmit());
    await press("button", "You decide", at);
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(line(at)).toEqual(["You’re signed out of Claude.Sign in"]);
    mac.now = { status: "ready" };
    await press("button", "Sign in", at);
    expect(ownAnswer(at).value).toBe("2026");
    await press("button", "Answer", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Which year?\n2026", claude);
  });

  it("another one picked can be told the answer in its place", async () => {
    onMac({ status: "signed_out" });
    const { at } = await open({ messages: [asksYear("t1")] });
    await pickSeat(at, "Claude", "Our cloud");
    await press("button", "You decide", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Which year?\nYou decide.");
  });

  it("a reply that asked and then ran into the limit shows both, and neither twice", async () => {
    onMac({ status: "limit" });
    const limit = "\n\nYour Claude plan is used up for now.";
    const { at } = await open({ messages: [asksYear("t1", limit)] });
    expect(line(at)).toEqual(["Your Claude plan is used up.Use our cloud"]);
    expect(ownAnswer(at)).not.toBeNull();
    expect(at.textContent?.match(/used up/g)).toHaveLength(1);
    expect(at.querySelector(".thread")?.textContent?.match(/Which year\?/g)).toHaveLength(1);
  });

  it("its line yields while the menu says the same, and no other line does", async () => {
    onMac({ status: "limit" });
    const { at } = await open();
    // The rule of styles/box.css that takes it away.
    const yields = () => document.querySelector(":root:has(.seat-ways) .own-notice");
    expect(line(at)).toHaveLength(1);
    expect(yields()).toBeNull();
    await openSeats(at, "Claude");
    expect(seatSays()).toBe("Your Claude plan is used up.");
    expect(yields()?.textContent).toBe("Your Claude plan is used up.Use our cloud");
    await press("button", "Go on in our cloud");
    expect(yields()).toBeNull();
    expect(line(at)).toEqual(["Used up. On our cloud.Stop"]);
  });

  it("sees what was put right outside the window once the person is back", async () => {
    const mac = onMac({ status: "not_installed" });
    const { at } = await open();
    expect(line(at)).toHaveLength(1);
    mac.now = { status: "ready" };
    await comesBackToWindow();
    expect(line(at)).toEqual([]);
  });

  it("stays out of the way while the Mac looks, or when it will not say", async () => {
    const mac = onMac({ status: "signed_out" });
    let answer = noop;
    mac.check.mockImplementationOnce(() => new Promise((_, no) => (answer = () => no("busy"))));
    const { at } = await open();
    await write(at, "Hi");
    for (const then of [answer, noop]) {
      expect(line(at)).toEqual([]);
      expect(canSend(at)).toBe(true);
      await act(async () => then());
    }
  });

  it("a used-up plan: our cloud answers from the button alone, until Stop", async () => {
    at9();
    onMac({ status: "limit", until });
    const { at } = await open();
    expect(line(at)).toEqual([
      "Your Claude plan is used up. It starts again on Tuesday at 18:00.Use our cloud",
    ]);
    await write(at, "First");
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenLastCalledWith("First", claude);
    await write(at, "Second");
    await act(async () => named("button", "Use our cloud", at)?.focus());
    await press("button", "Use our cloud", at);
    expect(eve.now.send).toHaveBeenLastCalledWith("Second");
    expect(line(at)).toEqual(["Used up. On our cloud until Tue 18:00.Stop"]);
    expect(pill(at)).toBe("Our cloud");
    expect(document.activeElement).toBe(at.querySelector("textarea"));
    await write(at, "Third");
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenLastCalledWith("Third");
    await press("button", "Stop", at);
    expect(line(at)).toEqual([
      "Your Claude plan is used up. It starts again on Tuesday at 18:00.Use our cloud",
    ]);
    expect(pill(at)).toBe("Claude");
    await write(at, "Fourth");
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenLastCalledWith("Fourth", claude);
  });

  it("is not called used up any more once it has answered after all", async () => {
    const mac = onMac({ status: "limit", until: new Date(Date.now() + 3_600_000).toISOString() });
    const { at } = await open({ messages: [asked], status: "busy" });
    expect(line(at)).toHaveLength(1);
    mac.now = { status: "ready" };
    await act(async () => {
      Object.assign(eve.now, { messages: [asked, said("assistant", "All")], status: "busy" });
      eve.redraw();
    });
    expect(line(at)).toHaveLength(1);
    await act(async () => {
      eve.now.status = "idle";
      eve.redraw();
    });
    expect(line(at)).toEqual([]);
  });

  it("goes back to their own when the time comes, in a chat opened since too", async () => {
    at9();
    onMac({ status: "limit", until });
    const first = await open();
    await press("button", "Use our cloud", first.at);
    // An empty box and no reply that broke off: there is nothing to send.
    expect(eve.now.send).not.toHaveBeenCalled();
    await first.leave();
    const { at } = await open();
    expect(line(at)).toEqual(["Used up. On our cloud until Tue 18:00.Stop"]);
    await act(async () => void vi.advanceTimersByTime(3 * 24 * 3_600_000));
    expect(line(at)).toEqual([]);
    expect(pill(at)).toBe("Claude");
    await write(at, "Hi");
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenLastCalledWith("Hi", claude);
    // A clock set back brings nothing to our cloud.
    vi.setSystemTime(new Date(2026, 11, 20, 9, 0));
    await act(async () => eve.redraw());
    expect(pill(at)).toBe("Claude");
  });

  it("any pick of theirs ends it, and our cloud picked by hand is not until some time", async () => {
    at9();
    onMac({ status: "limit", until });
    const { at } = await open();
    await press("button", "Use our cloud", at);
    await pickSeat(at, "Our cloud", "Codex");
    expect(line(at)).toEqual([]);
    expect(pill(at)).toBe("Codex");
    await pickSeat(at, "Codex", "Our cloud");
    expect(line(at)).toEqual([]);
    expect(keptLent("p1")).toBeUndefined();
  });

  it.each([undefined, "soon"])("gives no time that it does not know: %s", async (until) => {
    onMac({ status: "limit", until });
    const { at } = await open();
    expect(line(at)).toEqual(["Your Claude plan is used up.Use our cloud"]);
    await press("button", "Use our cloud", at);
    expect(line(at)).toEqual(["Used up. On our cloud.Stop"]);
    expect(pill(at)).toBe("Our cloud");
  });

  it("a plan that is back by now is not called used up", async () => {
    onMac({ status: "limit", until: "2020-01-01T00:00:00.000Z" });
    const { at } = await open();
    expect(line(at)).toEqual([]);
    await openSeats(at, "Claude");
    expect(seatSays()).toBeUndefined();
  });

  it("a reply that ran into the limit is told once, in the line, and goes on in our cloud", async () => {
    at9();
    const mac = onMac({ status: "ready" });
    const { at } = await open({ messages: [asked] });
    expect(line(at)).toEqual([]);
    mac.now = { status: "limit", until };
    const ran = "This action may already have run — check before trying again.";
    const ends = "Your Claude plan is used up until 22 Dec 2026, 18:00.";
    await act(async () => {
      eve.now.messages = [asked, said("assistant", `Two of thr\n\n${ends} ${ran}`)];
      eve.redraw();
    });
    expect(line(at)).toEqual([
      "Your Claude plan is used up. It starts again on Tuesday at 18:00.Use our cloud",
    ]);
    expect(words(at)).toBe(`Two of thr\n${ran}`);
    expect(eve.now.send).not.toHaveBeenCalled();
    await press("button", "Use our cloud", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Carry on.");
  });

  /** Settings, which lies over the open chat, keeps another pick. */
  const inSettings = (change: Partial<Picks>) =>
    act(async () => pickFor("p1", { ...keptPicks("p1"), ...change }));

  it("goes on with the other one of theirs, as they said in Settings, until the plan is back", async () => {
    at9();
    const mac = onMac({ status: "limit", until });
    const { at } = await open();
    expect(line(at)).toEqual([
      "Your Claude plan is used up. It starts again on Tuesday at 18:00.Use our cloud",
    ]);
    await inSettings({ spent: "codex" });
    expect(line(at)).toEqual(["Used up. On Codex until Tue 18:00.Stop"]);
    expect(pill(at)).toBe("Codex");
    // Nothing was said for them: only what they write goes to it.
    expect(eve.now.send).not.toHaveBeenCalled();
    await write(at, "Hi");
    await press("button", "Send", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Hi", {
      headers: { "x-oryxa-seat": "codex" },
    });
    mac.now = { status: "ready" };
    await act(async () => void vi.advanceTimersByTime(Date.parse(until) - Date.now()));
    expect(line(at)).toEqual([]);
    expect(pill(at)).toBe("Claude");
    expect(keptPicks("p1")).toMatchObject({ seat: "claude", lent: undefined, spent: "codex" });
  });

  it("asks again after Stop, and never goes on with one that can't answer", async () => {
    at9();
    const mac = onMac({ status: "limit", until });
    const { at } = await open();
    await inSettings({ spent: "codex" });
    await press("button", "Stop", at);
    expect(line(at)[0]).toContain("Use our cloud");
    expect(keptPicks("p1").spent).toBe("ask");
    mac.check.mockImplementation(async (app) =>
      app === "claude" ? mac.now : { status: "signed_out" },
    );
    await inSettings({ spent: "codex" });
    await act(async () => check(window.thisMac as ThisMac, "codex"));
    expect(line(at)[0]).toContain("Use our cloud");
    expect(pill(at)).toBe("Claude");
  });

  it("waits in the box until the plan is back, where they said so, and offers no cloud", async () => {
    at9();
    onMac({ status: "limit", until });
    const { at } = await open();
    await write(at, "Hi");
    expect(canSend(at)).toBe(true);
    await inSettings({ spent: "wait" });
    expect(line(at)).toEqual(["Your Claude plan is used up. It starts again on Tuesday at 18:00."]);
    expect(canSend(at)).toBe(false);
    await act(async () => void vi.advanceTimersByTime(Date.parse(until) - Date.now()));
    expect([line(at), canSend(at)]).toEqual([[], true]);
  });

  it("answers with what was picked in Settings while it was open", async () => {
    onMac({ status: "ready" });
    const { at } = await open();
    expect(pill(at)).toBe("Claude");
    await inSettings({ seat: "cloud" });
    expect(pill(at)).toBe("Our cloud");
    // One who signs in after them on this Mac has picks of their own.
    await act(async () => pickFor("p2", { ...keptPicks("p1"), seat: "codex" }));
    expect(pill(at)).toBe("Our cloud");
  });

  it("a restarted app has forgotten the limit: the reply still knows, until its time has come", async () => {
    at9();
    onMac({ status: "ready" });
    const answered = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
      url.endsWith("hub/profile")
        ? Response.json({ profile: { timeZone: "Asia/Tokyo" } })
        : answered(url, init),
    );
    // Six in the evening of the 22nd in Tokyo, wherever this browser is.
    const time = new Date("2026-12-22T09:00:00Z");
    const broke = said("assistant", "Two\n\nYour Claude plan is used up until 22 Dec 2026, 18:00.");
    const { at } = await open({ messages: [asked, broke] });
    const back = comesBack(time.toISOString());
    expect(line(at)).toEqual([
      `Your Claude plan is used up. It starts again ${startsAgain(time.toISOString())}.Use our cloud`,
    ]);
    expect(words(at)).toBe("Two");
    // Wherever else its state shows, it is the same: the menu here, Tools and Settings beside it.
    await openSeats(at, "Claude");
    expect(seatSays()).toMatch(/^Your Claude plan is used up/);
    await press("button", "Use our cloud", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Carry on.");
    expect(line(at)).toEqual([`Used up. On our cloud until ${back}.Stop`]);
    await press("button", "Stop", at);
    await act(async () => void vi.advanceTimersByTime(time.getTime() - Date.now()));
    expect(line(at)).toEqual([]);
    await openSeats(at, "Claude");
    expect(seatSays()).toBeUndefined();
    expect(words(at)).toContain("used up until 22 Dec 2026, 18:00.");
  });

  it("a limit without a time counts for an hour after its reply, and in an old chat for nothing", async () => {
    at9();
    onMac({ status: "ready" });
    const ends = "Your Claude plan is used up for now.";
    const messages = [asked, said("assistant", ends)];
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    const over = (n: number) => ({ turns: [{ turnId: "assistant", endedAt: minutesAgo(n) }] });
    const old = await open({ messages, view: over(61) });
    expect(line(old.at)).toEqual([]);
    expect(words(old.at)).toBe(ends);
    await openSeats(old.at, "Claude");
    expect(seatSays()).toBeUndefined();
    const { at } = await open({ messages, view: over(50) });
    expect(line(at)).toEqual(["Your Claude plan is used up.Use our cloud"]);
    await act(async () => void vi.advanceTimersByTime(10 * 60_000));
    expect(line(at)).toEqual([]);
    expect(words(at)).toBe(ends);
  });

  it("a limit without a time is known from the reply alone, until something else is said", async () => {
    onMac({ status: "ready" });
    const broke = said("assistant", "Your Claude plan is used up for now.");
    const view = { turns: [{ turnId: "assistant", endedAt: new Date().toISOString() }] };
    const { at } = await open({ messages: [asked, broke], view });
    expect(line(at)).toEqual(["Your Claude plan is used up.Use our cloud"]);
    await openSeats(at, "Claude");
    expect(seatSays()).toMatch(/^Your Claude plan is used up/);
    await act(async () => {
      eve.now.messages = [asked, broke, said("user", "And now?", "u2")];
      eve.redraw();
    });
    expect(line(at)).toEqual([]);
    expect(seatSays()).toBeUndefined();
    expect(words(at)).toBe("Your Claude plan is used up for now.");
  });

  it("a reply that found them signed out goes on after the sign-in, wherever that was", async () => {
    const mac = onMac({ status: "signed_out" });
    const ends =
      "Claude is signed out on your Mac. Sign in from Settings → Models and usage, then ask again.";
    const { at } = await open({ messages: [asked, said("assistant", `Two\n\n${ends}`)] });
    expect(line(at)).toEqual(["You’re signed out of Claude.Sign in"]);
    expect(words(at)).toBe("Two");
    mac.now = { status: "ready" };
    await comesBackToWindow();
    expect(line(at)).toEqual(["You’re signed in to Claude.Carry on"]);
    expect(eve.now.send).not.toHaveBeenCalled();
    await press("button", "Carry on", at);
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Carry on.", claude);
  });

  it("a reply of one they moved off, and any reply in a browser, says it itself", async () => {
    const ends = "Your Claude plan is used up for now.";
    onMac({ status: "limit" }, "codex");
    const messages = [asked, said("assistant", ends)];
    const { at } = await open({ messages });
    expect(line(at)).toEqual([]);
    expect(words(at)).toBe(ends);
    delete window.thisMac;
    const browser = await open({ messages });
    expect(line(browser.at)).toEqual([]);
    expect(words(browser.at)).toBe(ends);
  });

  it("another notice comes first, and does not keep the message back", async () => {
    onMac({ status: "signed_out" });
    const refuse = () => Promise.reject(new TypeError("Failed to fetch"));
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "codex" }));
    const { at } = await open({ send: vi.fn(refuse) });
    await write(at, "Hi");
    await press("button", "Send", at);
    await pickSeat(at, "Codex", "Claude");
    expect(line(at)).toEqual(["Cannot reach your agent.Try again"]);
    expect(canSend(at)).toBe(true);
  });
});

describe("who wrote what", () => {
  type Said = Parameters<typeof wholeReplies>[0][number];
  const text = (turnId: string, role: "user" | "assistant", id = `${turnId}${role}`) =>
    ({
      ...{ id, role, metadata: { turnId } },
      parts: [{ type: "text", id: `${id}0`, text: "Words" }],
    }) as unknown as Said;
  const turns = (...models: string[]) => ({
    runs: models.map((modelId, n) => ({ runId: `r${n}`, turnId: `t${n}`, modelId })),
  });
  const marks = (at: ParentNode) =>
    [...at.querySelectorAll(".message")].map(
      (one) => one.querySelector("[role=img]")?.getAttribute("aria-label") ?? "",
    );
  function picked(seat: string) {
    window.thisMac = { check: async () => ({ status: "ready" }) } as unknown as ThisMac;
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat }));
    onTestFinished(() => void delete window.thisMac);
  }

  it("marks each reply of a chat that more than one has written in, wherever it is opened", async () => {
    const messages = ["t0", "t1", "t2"].flatMap((id) => [text(id, "user"), text(id, "assistant")]);
    const { at } = await open({ messages, view: turns("any-route", "mac/claude", "mac/codex") });
    expect(marks(at)).toEqual([
      ...["", "Our cloud wrote this"],
      ...["", "Claude wrote this"],
      ...["", "Codex wrote this"],
    ]);
    // One writer needs no name on every reply.
    const one = await open({ messages, view: turns("mac/claude", "mac/claude", "mac/claude") });
    expect(marks(one.at)).toEqual(Array(6).fill(""));
  });

  it("marks once what one wrote in a row", async () => {
    const view = turns("mac/claude", "mac/codex");
    const messages = [
      text("t0", "assistant"),
      text("t0", "assistant", "b"),
      text("t1", "assistant"),
    ];
    const { at } = await open({ messages, view });
    expect(marks(at)).toEqual(["Claude wrote this", "", "Codex wrote this"]);
  });

  /**
   * eve's part of a chat where turn 0 still runs, or is over by `outcome`. This page sees what happens
   * once `tell` says so, or as it stops a turn, which `slow` holds back. `did` has who really answers
   * each message: one that finds a turn running joins it.
   */
  function going(model: string, outcome?: string) {
    const nameOf = (modelId: string) => modelId.replace("mac/", "");
    const all: { turnId: string; modelId: string; outcome?: string }[] = [
      { turnId: "t0", modelId: model, outcome },
    ];
    let shown = 1;
    const did: string[] = [];
    let stops = 0;
    let holds: Promise<void> | undefined;
    /** The next stop takes hold once this is called. */
    const slow = () => {
      let go = noop;
      holds = new Promise((done) => (go = done));
      return () => act(async () => go());
    };
    const now = () => {
      const seen = all.slice(0, shown);
      const stopped = Array.from({ length: stops }, (_, n) => [`c${n}`, { status: "settled" }]);
      const deliveries = seen.map(({ turnId, outcome }, n) => [
        `d${n}`,
        { turnId, status: outcome ? "settled" : "consumed" },
      ]);
      return {
        messages: seen.flatMap(({ turnId, outcome }) => [
          text(turnId, "user"),
          used(turnId, outcome),
        ]),
        view: {
          runs: seen.map(({ turnId, modelId }) => ({ turnId, modelId })),
          turns: seen.map((one) => ({ ...one })),
          active: seen.findLast(({ outcome }) => !outcome),
          deliveries: Object.fromEntries([...deliveries, ...stopped]),
        },
      };
    };
    const tell = async () => {
      shown = all.length;
      Object.assign(eve.now, now());
      eve.redraw();
    };
    const end = (outcome: string) => {
      const last = all.at(-1);
      if (last && !last.outcome) last.outcome = outcome;
      return tell();
    };
    const send = vi.fn(async (words: unknown, more?: { headers: Record<string, string> }) => {
      const running = all.at(-1)?.outcome ? undefined : all.at(-1);
      const modelId = more ? `mac/${more.headers["x-oryxa-seat"]}` : "any-route";
      if (!running) all.push({ turnId: `t${all.length}`, modelId });
      did.push(`${words} to ${nameOf(running?.modelId ?? modelId)}`);
      return { sessionId: "s1", deliveryId: `d${all.length - 1}` };
    });
    const cancel = vi.fn(async () => {
      did.push(`stop ${nameOf(all.at(-1)?.modelId ?? "")}`);
      const deliveryId = `c${stops}`;
      void Promise.resolve(holds).then(() => {
        stops++;
        return end("cancelled");
      });
      // Its own word may never come: the page goes by what it sees.
      return { deliveryId, result: () => new Promise(noop) };
    });
    /** What was done by now. Outside act(), which would draw nothing until it is over. */
    const has = async (...what: string[]) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
      await vi.waitFor(() => expect(did).toEqual(what));
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    };
    return { did, tell, end, slow, has, eve: { ...now(), send, cancel } };
  }
  /** A reply with a step in it, which the row over it is about. */
  const used = (turnId: string, outcome = "running") =>
    ({
      ...{ id: `${turnId}a`, role: "assistant", metadata: { turnId } },
      parts: [
        {
          ...{
            type: "tool",
            callId: `${turnId}c`,
            name: "mac_command",
            kind: "tool",
            label: "ls",
            input: { text: "ls" },
          },
          state: outcome,
        },
      ],
    }) as unknown as Said;
  const say = async (at: ParentNode, words: string) => {
    await type(at.querySelector("textarea") as HTMLTextAreaElement, words);
    await press("button", "Send", at);
  };
  const rows = (at: ParentNode) =>
    [...at.querySelectorAll(".tool-row .trunc")].map((row) => row.textContent);

  it("a message to another one first stops the one still writing", async () => {
    picked("claude");
    const chat = going("mac/claude");
    const { at } = await open(chat.eve);
    await pickSeat(at, "Claude", "Codex");
    // A pick alone stops nothing: it is for the next message.
    expect(chat.did).toEqual([]);
    await say(at, "And you?");
    await chat.has("stop claude", "And you? to codex");
    expect(rows(at)).toEqual(["Stopped. You switched to Codex"]);
  });

  it("left and back while the stop is under way, it is in the box once and not in the chat", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    onTestFinished(() => void vi.useRealTimers());
    picked("codex");
    const chat = going("mac/claude");
    let drop = noop;
    // eve fails the stop only once the hub has answered it, though the page was left long before.
    const cancel = vi.fn(
      () =>
        new Promise((_, reject) => {
          drop = () => reject(new DOMException("aborted", "AbortError"));
        }),
    );
    const saved = { agent: "a1", session: { sessionId: "s1", streamIndex: 0 } };
    const { at, leave } = await open({ ...chat.eve, cancel }, undefined, saved);
    await say(at, "And you?");
    expect(cancel).toHaveBeenCalledOnce();
    await leave();
    const resume = vi.fn(async () => {});
    const { at: back } = await open({ ...chat.eve, status: "idle", resume }, undefined, saved);
    const has = () => [
      back.querySelector("textarea")?.value,
      back.querySelector(".thread")?.textContent?.includes("And you?"),
    ];
    expect(has()).toEqual(["And you?", false]);
    await act(async () => drop());
    expect(has()).toEqual(["And you?", false]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(has()).toEqual(["And you?", false]);
    expect(chat.did).toEqual([]);
  });

  it("goes only once the stop has taken hold, so the next one hears what was cut short", async () => {
    picked("codex");
    const chat = going("mac/claude");
    const go = chat.slow();
    const { at } = await open(chat.eve);
    await say(at, "And you?");
    expect(chat.did).toEqual(["stop claude"]);
    // It is there meanwhile, and stays if the page goes before the stop has come through.
    expect(at.textContent).toContain("And you?");
    expect(sessionStorage.getItem("oryxa.held:p1:c1")).toContain("And you?");
    await go();
    await chat.has("stop claude", "And you? to codex");
    await vi.waitFor(() => expect(sessionStorage).toHaveLength(0), 2000);
  });

  it("a message right after Stop waits for it too, and that is no switch", async () => {
    picked("claude");
    const chat = going("mac/claude");
    const go = chat.slow();
    const { at } = await open({ ...chat.eve, status: "busy" });
    await press("button", "Stop", at);
    await pickSeat(at, "Claude", "Codex");
    await say(at, "You, then");
    expect(chat.did).toEqual(["stop claude"]);
    await go();
    await chat.has("stop claude", "You, then to codex");
    expect(rows(at)).toEqual(["You stopped it"]);
  });

  it("a stop that never comes through gives the message back, and holds up no other", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    picked("codex");
    const chat = going("mac/claude");
    const go = chat.slow();
    const { at } = await open({ ...chat.eve, status: "busy" });
    const box = at.querySelector("textarea");
    await press("button", "Stop", at);
    await pass(5_000);
    await say(at, "And you?");
    await pass(14_000);
    expect(box?.value).toBe("");
    // One wait for both, not a second one for the message.
    await pass(2_000);
    expect(box?.value).toBe("And you?");
    expect(at.textContent).toContain("Cannot reach your agent.");
    expect(chat.did).toEqual(["stop claude"]);
    await press("button", "Send", at);
    await go();
    await pass(1_000);
    expect(chat.did.slice(1)).toEqual(["stop claude", "And you? to codex"]);
  });

  it("a stop that cannot even be asked for is given up on as well", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    picked("codex");
    const { at } = await open({ ...going("mac/claude").eve, cancel: () => new Promise(noop) });
    await say(at, "And you?");
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(at.querySelector("textarea")?.value).toBe("And you?");
  });

  it("a third message stops the second, whose turn this page has not seen yet", async () => {
    picked("codex");
    const chat = going("mac/claude");
    const { at } = await open(chat.eve);
    await say(at, "Two");
    await chat.has("stop claude", "Two to codex");
    await pickSeat(at, "Codex", "Claude");
    await say(at, "Three");
    await chat.has("stop claude", "Two to codex", "stop codex", "Three to claude");
    await act(chat.tell);
    expect(rows(at).slice(0, 2)).toEqual([
      "Stopped. You switched to Codex",
      "Stopped. You switched to Claude",
    ]);
  });

  it("each goes to the one picked as Send was pressed, in their order, however slow the hub", async () => {
    picked("codex");
    const chat = going("mac/codex");
    const { at } = await open(chat.eve);
    const answered = fetch;
    const waits: (() => void)[] = [];
    vi.stubGlobal("fetch", async (...asked: Parameters<typeof fetch>) => {
      if (asked[1]?.method === "PUT") await new Promise<void>((done) => waits.push(done));
      return answered(...asked);
    });
    await say(at, "Shorter");
    await pickSeat(at, "Codex", "Our cloud");
    await say(at, "Longer");
    await pickSeat(at, "Our cloud", "Claude");
    // The second is let through first.
    await act(async () => waits[1]?.());
    expect(chat.did).toEqual([]);
    await act(async () => waits[0]?.());
    await chat.has("Shorter to codex", "stop codex", "Longer to any-route");
  });

  it("one that waited for the agent goes to the one picked then, also after a reload", async () => {
    picked("claude");
    hub.state = "paused";
    const chat = going("mac/claude", "completed");
    const first = await open(chat.eve);
    await say(first.at, "Compare them");
    await pickSeat(first.at, "Claude", "Our cloud");
    await first.leave();
    const { at } = await open(chat.eve);
    await press("button", "Turn on", at);
    expect(chat.did).toEqual(["Compare them to claude"]);
  });

  it("an answer on a question's card goes to the one picked as it was pressed", async () => {
    picked("codex");
    const chat = going("mac/codex");
    const go = chat.slow();
    const { at } = await open({ ...chat.eve, messages: [asksYear("t0", "\n\nGoing on.")] });
    await pickSeat(at, "Codex", "Claude");
    await type(ownAnswer(at), "2026");
    await press("button", "Answer", at);
    // Codex went on after it asked, so it stops first. The card is answered meanwhile.
    expect(chat.did).toEqual(["stop codex"]);
    expect(at.textContent).toContain("You answered 1 question");
    await pickSeat(at, "Claude", "Our cloud");
    await go();
    await chat.has("stop codex", "Which year?\n2026 to claude");
  });

  it("a message to the same one steers it, and stops nothing", async () => {
    picked("codex");
    const chat = going("mac/codex");
    const { at } = await open(chat.eve);
    await say(at, "Shorter");
    expect(chat.did).toEqual(["Shorter to codex"]);
  });

  it("a message while an approval waits goes at once, and neither answers it nor stops anything", async () => {
    // Left with a question open, the page has the frame count again a second later: not in another test.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const request = { kind: "approval", prompt: "Send it?", options: [{ id: "a", label: "Yes" }] };
    for (const [seat, model] of [
      ["cloud", "any-route"],
      ["codex", "mac/codex"],
    ] as const) {
      picked(seat);
      const chat = going(model);
      const respond = vi.fn();
      const view = { ...chat.eve.view, prompts: [{ interactionId: "i1", request }] };
      const { at } = await open({ ...chat.eve, view, respond });
      const box = at.querySelector("textarea") as HTMLTextAreaElement;
      expect(box.placeholder).toBe("Or say what to change");
      await type(box, "Save it as a draft");
      await key(box, "Enter");
      // What it does there: test/mac-turn.test.ts.
      expect(chat.did).toEqual([`Save it as a draft to ${model.replace("mac/", "")}`]);
      expect(respond).not.toHaveBeenCalled();
    }
  });

  it("a plan that is back by now lets our cloud finish, and answers from the next message on", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 20, 9, 0), toFake: ["Date", "setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const until = new Date(2026, 11, 20, 18, 0).toISOString();
    picked("claude");
    localStorage.setItem(
      "oryxa.seat",
      JSON.stringify({ person: "p1", seat: "claude", work: "cloud", lent: { until } }),
    );
    const chat = going("any-route");
    const { at } = await open(chat.eve);
    await act(async () => void vi.advanceTimersByTime(10 * 3_600_000));
    await say(at, "Shorter");
    expect(chat.did).toEqual(["Shorter to any-route"]);
    await act(() => chat.end("completed"));
    expect(at.querySelector(".composer-seat")?.textContent).toBe("Claude");
    await say(at, "And now?");
    expect(chat.did.slice(1)).toEqual(["And now? to claude"]);
    expect(keptLent("p1")).toBeUndefined();
  });

  it("one answered elsewhere meanwhile says so, with nothing to try again", async () => {
    const { ClientError } = await import("eve/client");
    const prompt = {
      interactionId: "i1",
      request: { kind: "approval", prompt: "Send it?", options: [{ id: "a", label: "Yes" }] },
    };
    const refuse = (error: Error) => vi.fn(() => Promise.reject(error));
    const stale = new ClientError(409, JSON.stringify({ code: "not_asked" }));
    const { at } = await open({ view: { prompts: [prompt] }, respond: refuse(stale) });
    await press("button", "Yes", at);
    expect(at.querySelector(".asking")?.textContent).toContain("This is no longer waiting.");
    expect(named("button", "Yes", at)).toBeUndefined();
    const other = await open({ view: { prompts: [prompt] }, respond: refuse(new TypeError("x")) });
    await press("button", "Yes", other.at);
    expect(other.at.querySelector(".asking")?.textContent).toContain("Try again.");
    expect(named("button", "Yes", other.at)).toBeDefined();
  });

  // "Try again" sends the last message, so beside a question it would have the work done twice.
  it("an answer that did not go is tried again on its question alone", async () => {
    const { ClientError } = await import("eve/client");
    const prompt = {
      interactionId: "i1",
      request: { kind: "approval", prompt: "Send it?", options: [{ id: "a", label: "Yes" }] },
    };
    const error = new ClientError(500, "{}");
    const { at } = await open({
      messages: [text("t0", "user")],
      view: { prompts: [prompt] },
      respond: vi.fn(() => Promise.reject(error)),
    });
    // As eve keeps what it refused with.
    const change = (now: object) =>
      act(async () => {
        Object.assign(eve.now, now);
        eve.redraw();
      });
    await press("button", "Yes", at);
    await change({ error });
    expect(at.querySelector(".asking")?.textContent).toContain("Try again.");
    expect(at.querySelectorAll(".notice-line")).toHaveLength(0);
    // Away from the hub, going back to it is what helps.
    await change({ error: new TypeError("away") });
    expect(at.querySelector(".notice-line")?.textContent).toContain("Cannot reach your agent.");
  });

  it("an answer that nobody waits for any more is no failure to talk about", async () => {
    const { ClientError } = await import("eve/client");
    const stale = new ClientError(409, JSON.stringify({ code: "not_asked" }));
    const { at } = await open({ messages: [text("t0", "user")], error: stale });
    expect(at.querySelectorAll(".notice-line")).toHaveLength(0);
  });

  it("keeps the message when the one writing could not be stopped", async () => {
    picked("codex");
    const view = { ...turns("mac/claude"), active: { turnId: "t0" } };
    const cancel = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const { at } = await open({ messages: [text("t0", "user")], view, cancel });
    await say(at, "And you?");
    expect(eve.now.send).not.toHaveBeenCalled();
    expect(at.querySelector("textarea")?.value).toBe("And you?");
    expect(at.textContent).toContain("Cannot reach your agent.");
  });
});

describe("a reply that pauses while their Mac sleeps", () => {
  type Said = Parameters<typeof wholeReplies>[0][number];
  const message = (id: string, role: "user" | "assistant", ...texts: string[]) =>
    ({
      ...{ id, role, metadata: { turnId: id } },
      parts: texts.map((text, n) => ({ type: "text", id: `${id}${n}`, text })),
    }) as unknown as Said;
  const ASLEEP = "Your Mac is asleep.";
  const asked = message("t0", "user", "Compare them");
  const paused = message("t0a", "assistant", `I found thr\n\n${ASLEEP}`);
  const rest = message("t1", "assistant", "ee of them.\n\nAll good.");
  const notice = (at: ParentNode) =>
    [...at.querySelectorAll(".notice-line")].map((line) => line.textContent);
  const now = (messages: readonly Said[]) =>
    act(async () => {
      eve.now.messages = messages;
      eve.redraw();
    });

  it("says so once, with our cloud only as a button, until the rest comes", async () => {
    const { at } = await open({ messages: [asked, paused] });
    expect(notice(at)).toEqual([`${ASLEEP}Carry on in our cloud`]);
    expect(at.querySelector(".notice-line")?.getAttribute("role")).toBe("status");
    expect(at.querySelector(".message-body")?.textContent?.trim()).toBe("I found thr");
    // Nothing goes to our cloud unasked.
    expect(eve.now.send).not.toHaveBeenCalled();

    await now([asked, paused, rest]);
    expect(notice(at)).toEqual([]);
    // One reply, whole, though it broke off in the middle of a word.
    const replies = [...at.querySelectorAll(".message-body")];
    expect(replies).toHaveLength(1);
    expect([...(replies[0]?.querySelectorAll("p") ?? [])].map((p) => p.textContent)).toEqual([
      "I found three of them.",
      "All good.",
    ]);
  });

  it("warns at once of an action that may have run, whatever else there is to say", async () => {
    const ran = `${ASLEEP} This action may already have run — check before trying again.`;
    const { at } = await open({
      messages: [asked, message("t0a", "assistant", `I sent th\n\n${ran}`)],
    });
    expect(notice(at)).toEqual([`${ran}Carry on in our cloud`]);
    expect(at.querySelector(".message-body")?.textContent?.trim()).toBe("I sent th");

    // Another notice takes that one's place, so the reply says it.
    hub.down = true;
    await type(at.querySelector("textarea") as HTMLTextAreaElement, "Hi");
    await press("button", "Send", at);
    expect(notice(at)).toEqual(["Cannot reach your agent.Try again"]);
    expect(at.querySelector(".message-body")?.textContent).toContain(ran);
  });

  it("goes on in our cloud from the button, with what is in the box if anything is", async () => {
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    window.thisMac = { check: async () => ({ status: "ready" }) } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);
    const { at } = await open({ messages: [asked, paused] });
    await press("button", "Carry on in our cloud", at);
    // No seat: it is our cloud's, though Claude was picked.
    expect(eve.now.send).toHaveBeenCalledExactlyOnceWith("Carry on.");
    expect(keptSeat("p1")).toBe("cloud");

    await now([asked, paused, message("t2", "user", "Carry on.")]);
    expect(notice(at)).toEqual([]);
    // What it said then stays, so the reply does not just stop there.
    expect(at.querySelector(".message-body")?.textContent).toContain(ASLEEP);

    await now([asked, paused]);
    await type(at.querySelector("textarea") as HTMLTextAreaElement, "Only the first");
    await press("button", "Carry on in our cloud", at);
    expect(eve.now.send).toHaveBeenLastCalledWith("Only the first");
  });

  it("is not called done, but its rest is", async () => {
    await open();
    const finish = (...messages: Said[]) =>
      eve.options.onFinish?.({
        view: { turns: [{ turnId: "t", outcome: "completed" }] },
        messages,
      });
    finish(asked, paused);
    expect(notify).not.toHaveBeenCalled();
    // Nor a reminder, which the frame tells of.
    finish(asked, message("t2", "assistant", "\u2063Reminder: Tea"));
    expect(notify).not.toHaveBeenCalled();
    finish(asked, paused, rest);
    expect(notify).toHaveBeenCalledOnce();
  });

  it("joins a rest to its own reply alone", () => {
    const texts = (messages: readonly Said[]) =>
      wholeReplies(messages).map(({ parts }) =>
        parts.map((part) => (part.type === "text" ? part.text : part.type)),
      );
    // Asleep before a word was said, or after a step: there is nothing to join it to.
    const tool = { type: "tool", callId: "c1", name: "mac_command", state: "completed" };
    const step = { ...paused, parts: [tool, ...message("x", "assistant", ASLEEP).parts] } as Said;
    expect(texts([message("a", "assistant", ASLEEP), rest])).toEqual([
      ["", "ee of them.\n\nAll good."],
    ]);
    expect(texts([step, rest])).toEqual([["tool", "", "ee of them.\n\nAll good."]]);
    // Another reply only follows one.
    const plain = message("b", "assistant", "Hello");
    expect(texts([plain, rest])).toHaveLength(2);
    expect(texts([paused, asked, rest])).toHaveLength(3);
    expect(texts([paused, message("d", "assistant", "\u2063Reminder: Tea")])).toHaveLength(2);
    // The agent's own, which only reads like one.
    expect(texts([paused, message("d", "assistant", "Reminder: Tea")])).toHaveLength(1);
    // The person's own words are never taken for it.
    expect(texts([message("c", "user", ASLEEP), rest])).toHaveLength(2);
  });
});

describe("beside the panel", () => {
  const clicking = {
    id: "m",
    role: "assistant",
    metadata: { turnId: "t" },
    parts: [
      {
        type: "tool",
        callId: "b",
        stepIndex: 0,
        kind: "tool",
        name: "browser_act",
        label: "Clicking “Compare plans”",
        state: "running",
        input: { site: "hetzner.com" },
      },
    ],
  };

  it("the time it has worked is with whichever line is live, once, until it waits or ends", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-28T10:00:40Z") });
    onTestFinished(() => void vi.useRealTimers());
    const at = "2026-12-28T10:00:00.000Z";
    const events = [{ type: "turn.started", data: { turnId: "t" }, meta: { at } }];
    const view = { active: { turnId: "t" } };
    const said = { ...clicking, parts: [{ type: "text", text: "On it.", state: "done" }] };
    const drawn = async (now: object) => {
      const chat = await open({ status: "busy", events, view, messages: [clicking], ...now });
      // The box has it too, all along.
      const times = [...chat.at.querySelectorAll(".thread .work-time")].map((el) => el.textContent);
      await chat.leave();
      return times;
    };
    expect(await drawn({})).toEqual(["40 s"]);
    expect(await drawn({ messages: [said] })).toEqual(["· 40 s"]);
    const waits = { interactionId: "i1", request: { kind: "approval", prompt: "Send it?" } };
    expect(await drawn({ view: { ...view, prompts: [waits] } })).toEqual([]);
    expect(await drawn({ status: "idle" })).toEqual([]);
    // It has not heard all of it, or hears no more: then it does not know.
    expect(await drawn({ status: "resuming" })).toEqual([]);
    expect(await drawn({ error: new TypeError("Failed to fetch") })).toEqual([]);

    // Quiet for long, but not while a step runs, one that no row shows too, or a reply is written.
    vi.setSystemTime(Date.parse("2026-12-28T10:03:00Z"));
    expect(await drawn({ messages: [said] })).toEqual(["Nothing new for 3 minutes."]);
    expect(await drawn({})).toEqual(["3 min"]);
    const [step] = clicking.parts;
    const hidden = { ...clicking, parts: [{ ...step, hidden: true }] };
    expect(await drawn({ messages: [hidden] })).toEqual(["· 3 min"]);
    const writing = { ...said, parts: [{ type: "text", text: "On", state: "streaming" }] };
    expect(await drawn({ messages: [writing] })).toEqual(["· 3 min"]);
    // Words come without a time of their own, so they are as new as this page's hearing of them.
    const word = { type: "content.delta", data: { partId: "p", delta: "So" }, meta: { at } };
    expect(await drawn({ messages: [said], events: [...events, word] })).toEqual(["· 3 min"]);
  });

  it("a chart is being drawn only while its reply is written, not once that was stopped", async () => {
    const text = '```chart\n{"type":"bar","ti';
    const messages = [{ ...clicking, parts: [{ type: "text", text, state: "streaming" }] }];
    const words = async (now: object) => {
      const { at } = await open({ view: { active: { turnId: "t" } }, messages, ...now });
      return at.querySelector(".message-body")?.textContent;
    };
    expect(await words({ status: "busy" })).toBe("Drawing a chart");
    expect(await words({ status: "idle" })).toBe('{"type":"bar","ti');
  });

  it("the panel says that the agent works, or waits for the person", async () => {
    const watched = async (now: object) => {
      await open(now, <PanelProbe />);
      expect(panel.chat).toBe("c1");
      return panel.doing;
    };
    expect(await watched({})).toBe("idle");
    expect(await watched({ status: "busy" })).toBe("working");
    const waits = { interactionId: "i1", request: { kind: "approval", prompt: "Send it?" } };
    // Waiting for the person says more than being at work.
    expect(await watched({ status: "busy", view: { prompts: [waits] } })).toBe("waiting");
    const { TurnFailedError } = await import("eve/client");
    const broke = new TurnFailedError("t", { code: "MODEL_ERROR", message: "no" } as never);
    expect(await watched({ error: broke })).toBe("failed");
    // It has not heard all of it, or hears no more: what the hub says of it holds.
    expect(await watched({ status: "resuming", view: { prompts: [waits] } })).toBeUndefined();
    expect(await watched({ error: new TypeError("Failed to fetch") })).toBeUndefined();
  });

  it("what is said round it is read again once it is left with an answer on its way", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const counted = vi.fn();
    frameChanges.addEventListener("change", counted);
    onTestFinished(() => frameChanges.removeEventListener("change", counted));
    const waits = { interactionId: "i1", request: { kind: "approval", prompt: "Send it?" } };
    const asked = await open({ view: { prompts: [waits] } });
    await asked.leave();
    expect(counted).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1000));
    expect(counted).toHaveBeenCalledTimes(1);
    // One that never waited has nothing to say.
    await (await open()).leave();
    await act(async () => vi.advanceTimersByTime(5000));
    expect(counted).toHaveBeenCalledTimes(1);
  });

  it("who works is read again once a reply has begun, is over, and is left before that", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const counted = vi.fn();
    frameChanges.addEventListener("change", counted);
    onTestFinished(() => frameChanges.removeEventListener("change", counted));
    const turnsTo = (status: string) =>
      act(async () => {
        eve.now.status = status;
        eve.redraw();
      });
    const later = () => act(async () => vi.advanceTimersByTime(1000));
    const chat = await open({ status: "idle" });
    await turnsTo("busy");
    await later();
    expect(counted).toHaveBeenCalledTimes(1);
    await later();
    expect(counted).toHaveBeenCalledTimes(1);
    await turnsTo("idle");
    await later();
    expect(counted).toHaveBeenCalledTimes(2);
    // One that is over within the second is never said to have begun.
    await turnsTo("busy");
    await turnsTo("idle");
    await later();
    expect(counted).toHaveBeenCalledTimes(2);
    await turnsTo("busy");
    await chat.leave();
    await later();
    expect(counted).toHaveBeenCalledTimes(3);
  });

  it("the rest of the page looks at once when the hub is lost, and when it is back", async () => {
    const counted = vi.fn();
    frameChanges.addEventListener("change", counted);
    onTestFinished(() => frameChanges.removeEventListener("change", counted));
    await open();
    const change = (error?: unknown) =>
      act(async () => {
        eve.now.error = error;
        eve.redraw();
      });
    await change(new TypeError("Failed to fetch"));
    expect(counted).toHaveBeenCalledTimes(1);
    await change();
    expect(counted).toHaveBeenCalledTimes(2);
  });

  it("a page the agent found is asked about with its whole address", async () => {
    const url = `https://irctc.example/book?from=DEL&said=${"x".repeat(500)}`;
    const prompt = {
      interactionId: "i1",
      request: { kind: "approval", prompt: `Open this page?\n${url}` },
      call: { name: "browser_open", input: { url, ask: true } },
    };
    const { at } = await open({ status: "busy", view: { prompts: [prompt] } });
    expect(at.querySelector(".asking h2")?.textContent).toBe("Open this page?");
    expect(at.querySelector(".asking .result-line")?.textContent).toBe(url);
    expect(at.querySelector(".asking")?.textContent).not.toContain("browser_open");
  });

  it("a page on this Mac is watched in its Browser, and has no picture from the cloud", async () => {
    const asked: string[] = [];
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      asked.push(url);
      return answer(url, init);
    });
    const show = vi.fn(async () => {});
    const mac = {
      check: async () => ({ status: "ready" }),
      browser: { show, watch: () => () => {} },
    } as never;
    window.thisMac = mac;
    onTestFinished(() => void delete window.thisMac);
    const [step] = clicking.parts;
    const seen = {
      ...step,
      state: "completed",
      output: { browser: "mac", url: "https://a.test/" },
    };
    const parts = [seen, { ...step, callId: "c" }];
    const now = { status: "busy", view: { active: { turnId: "t" } } };
    const { at } = await open({ ...now, messages: [{ ...clicking, parts }] }, <PanelProbe />);
    expect(panel.onMac).toBe(true);
    await press("button", "Watch", at);
    expect(panel).toMatchObject({ open: true, view: "browser" });
    expect(show).toHaveBeenCalledWith("agent");
    // The same chat, on another computer.
    delete window.thisMac;
    const other = await open({ ...now, messages: [{ ...clicking, parts }] }, <PanelProbe />);
    expect(named("button", "Watch", other.at)).toBeUndefined();
    expect(asked.filter((url) => url.includes("browser/"))).toEqual([]);
    // It has gone on with the mouse, which is the cloud computer's.
    window.thisMac = mac;
    const hand = { ...step, callId: "d", name: "computer", label: "Clicking", input: {} };
    const cloud = await open(
      { ...now, messages: [{ ...clicking, parts: [seen, hand] }] },
      <PanelProbe />,
    );
    await press("button", "Watch", cloud.at);
    expect(panel).toMatchObject({ open: true, view: "computer" });
  });

  it("hears that the computer was given back only where its agent used it", async () => {
    const [step] = clicking.parts;
    const used = {
      ...step,
      state: "completed",
      output: { browser: "vm_1", url: "https://a.test/" },
    };
    for (const [parts, said] of [
      [[used], 1],
      [[{ ...used, output: { browser: "mac", url: "https://a.test/" } }], 0],
      [[], 0],
    ] as const) {
      const holds = {
        url: "wss://h.example/live/vm_1",
        protocol: "oryxa-live.t",
        control: "person",
      };
      vi.stubGlobal("fetch", async (url: string) =>
        Response.json(url.includes("browser/") ? holds : { ok: true }),
      );
      const send = vi.fn(async () => ({ sessionId: "s1" }));
      const slot = document.body.appendChild(document.createElement("div"));
      const { at } = await open({ messages: [{ ...clicking, parts }], send }, <PanelProbe />);
      await act(async () => panel.setSlot("tool", slot));
      await act(async () => panel.show("computer"));
      await press("button", "Give back", slot);
      expect(send).toHaveBeenCalledTimes(said);
      if (said) expect(send).toHaveBeenCalledWith("The computer is yours again.");
      at.remove();
      slot.remove();
    }
  });

  it("Watch opens the browser there, and goes while it shows or once the turn is over", async () => {
    const now = { messages: [clicking], status: "busy", view: { active: { turnId: "t" } } };
    const { at } = await open(now, <PanelProbe />);
    await press("button", "Watch", at);
    expect(panel).toMatchObject({ open: true, view: "computer" });
    expect(named("button", "Watch", at)).toBeUndefined();
    await act(async () => panel.setPip("computer"));
    expect(named("button", "Watch", at)).toBeUndefined();
    await act(async () => panel.setPip(false));
    expect(named("button", "Watch", at)).toBeDefined();
    const over = await open({ messages: [clicking] }, <PanelProbe />);
    expect(named("button", "Watch", over.at)).toBeUndefined();
  });
});

describe("telling the person", () => {
  const prompt = (id: string, kind = "approval") => ({
    interactionId: id,
    request: { kind, prompt: "Change your profile? Name: Shubham." },
  });
  const change = (now: object) =>
    act(async () => {
      Object.assign(eve.now, now);
      eve.redraw();
    });

  it("has the frame count again a moment after what waits has changed, and not before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const counted = vi.fn();
    frameChanges.addEventListener("change", counted);
    onTestFinished(() => frameChanges.removeEventListener("change", counted));
    await open();
    await act(async () => vi.advanceTimersByTime(5000));
    expect(counted).not.toHaveBeenCalled();
    for (const [prompts, times] of [
      [[prompt("new")], 1],
      [[], 2],
    ] as const) {
      await change({ view: { prompts } });
      await change({ view: { prompts } });
      await act(async () => vi.advanceTimersByTime(5000));
      expect(counted).toHaveBeenCalledTimes(times);
    }
  });

  it("says that a turn is done, not that one failed or was stopped", async () => {
    await open();
    const messages = [{ id: "m", role: "user", parts: [{ type: "text", text: "Compare\nthem" }] }];
    const finish = (outcome: string) =>
      eve.options.onFinish?.({ view: { turns: [{ turnId: "t", outcome }] }, messages });
    finish("failed");
    finish("cancelled");
    expect(notify).not.toHaveBeenCalled();
    finish("completed");
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      kind: "finished",
      title: "Atlas is done",
      path: "/chat/c1",
      id: "c1 t",
      // Whose stamp is on it.
      agent: "a1",
    });
  });
});

it("a turn that ends in front of them is seen, however it ends, and not one behind", async () => {
  const noted = vi.mocked(sawChat).mockImplementation(noop);
  onTestFinished(() => void noted.mockReset());
  const looks = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => looks.mockRestore());
  await open();
  const finish = (outcome: string, endedAt: string) =>
    eve.options.onFinish?.({ view: { turns: [{ turnId: "t", outcome, endedAt }] }, messages: [] });
  finish("completed", "2026-12-28T10:00:00.000Z");
  finish("failed", "2026-12-28T10:01:00.000Z");
  looks.mockReturnValue(false);
  finish("completed", "2026-12-28T10:02:00.000Z");
  expect(noted.mock.calls).toEqual([
    ["c1", "2026-12-28T10:00:00.000Z"],
    ["c1", "2026-12-28T10:01:00.000Z"],
  ]);
});

describe("a question with choices", () => {
  const ask = async (more: object = {}) => {
    const onAnswer = vi.fn();
    const at = await draw(
      <Choice
        title="Who is it for?"
        options={[
          { id: "1", label: "Customers", description: "Short." },
          { id: "2", label: "Investors" },
        ]}
        freeform
        onAnswer={onAnswer}
        {...more}
      />,
    );
    const radio = (n: number) => at.querySelectorAll<HTMLElement>("[role=radio]")[n] as HTMLElement;
    return { at, onAnswer, radio, own: at.querySelector("input:not([type])") as HTMLInputElement };
  };

  it("answers with the one choice picked, and not before", async () => {
    const { at, onAnswer, radio } = await ask();
    await press("button", "Answer", at);
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => radio(0).click());
    await act(async () => radio(1).click());
    expect(radio(0).getAttribute("aria-checked")).toBe("false");
    await press("button", "Answer", at);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ optionId: "2" });
  });

  it("takes the person's own words in place of a choice, and the other way round", async () => {
    const { at, onAnswer, radio, own } = await ask();
    await act(async () => radio(0).click());
    await type(own, " My mother ");
    expect(radio(0).getAttribute("aria-checked")).toBe("false");
    await press("button", "Answer", at);
    expect(onAnswer).toHaveBeenLastCalledWith({ text: "My mother" });
    await act(async () => radio(0).click());
    expect(own.value).toBe("");
  });

  it("can be left to the agent, unless only a choice will do", async () => {
    const { at, onAnswer } = await ask();
    await press("button", "You decide", at);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ text: "You decide." });
    const strict = await ask({ freeform: false });
    expect(named("button", "You decide", strict.at)).toBeUndefined();
    expect(strict.own).toBeNull();
  });

  it("says when the answer is on its way or did not go through, and keeps what was picked", async () => {
    const sending = await ask({ initial: "1", state: "sending" });
    expect(sending.at.textContent).toContain("Sending your answer");
    await press("button", "Answer", sending.at);
    expect(sending.onAnswer).not.toHaveBeenCalled();
    const failed = await ask({ initial: "1", state: "failed" });
    expect(failed.at.textContent).toContain("Could not send your answer. Try again.");
    await press("button", "Answer", failed.at);
    expect(failed.onAnswer).toHaveBeenCalledWith({ optionId: "1" });
  });
});

describe("what their own Claude or Codex asks", () => {
  const WHO = {
    question: "Who is it <b>for</b>?",
    options: [
      { label: "Customers", description: "Short." },
      { label: "Investors", description: "" },
    ],
    many: false,
  };
  const WHAT = {
    question: "What should it mention?",
    options: [
      { label: "The price", description: "" },
      { label: "The date", description: "" },
    ],
    many: true,
  };
  const YEAR = { question: "Which year?", options: [], many: false };
  const said = (text: string) => ({ type: "text", text });
  const user = (text: string, status?: string) => ({
    ...{ id: `u ${text}`, role: "user", parts: [said(text)] },
    ...(status && { metadata: { status } }),
  });
  const ask = (callId: string, text: string, questions: object[]) => ({
    ...{ type: "tool", callId, name: "mac_ask", label: "mac_ask", state: "completed" },
    ...{ input: { text, questions }, output: "done" },
  });
  const WORDS = "In words";
  const reply = (...parts: object[]) => ({ id: "a1", role: "assistant", parts });
  const asking = (...questions: object[]) =>
    reply(said("I looked."), ask("q1", WORDS, questions), said(WORDS));
  const card = (at: ParentNode) => at.querySelector("form.choose") as HTMLElement | null;
  const mark = (at: ParentNode, label: string) =>
    [...at.querySelectorAll("label")]
      .find((row) => row.textContent?.startsWith(label))
      ?.querySelector<HTMLElement>("[role=radio], [role=checkbox]") as HTMLElement;
  const ANSWER =
    "Who is it <b>for</b>?\nInvestors\n\nWhat should it mention?\nThe price, The date, Me";

  it("asks all of it on one card, and sends the answers once, in words", async () => {
    const slow = slowly();
    const { at } = await open({ messages: [user("Write it"), asking(WHO, WHAT)], ...slow });
    expect(at.textContent).toContain("I looked.");
    expect(at.textContent).not.toContain(WORDS);
    // Text from the model is only ever text.
    expect(at.querySelector("h2")?.textContent).toBe(WHO.question);
    const groups = [...at.querySelectorAll("fieldset")].map((group) =>
      group
        .getAttribute("aria-labelledby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(", "),
    );
    expect(groups).toEqual([WHO.question, "What should it mention?, Pick any"]);

    await act(async () => mark(at, "Investors").closest("label")?.click());
    await press("button", "Answer", at);
    expect(slow.sent, "one has no answer yet").toEqual([]);
    await act(async () => mark(at, "The date").closest("label")?.click());
    await act(async () => mark(at, "The price").closest("label")?.click());
    expect(mark(at, "The date").getAttribute("aria-checked")).toBe("true");
    await type(at.querySelectorAll<HTMLInputElement>(".pick-own")[1], " Me ");
    expect(mark(at, "The date").getAttribute("aria-checked"), "beside the picks").toBe("true");
    await press("button", "Answer", at);
    await press("button", "Answer", at);
    await vi.waitFor(() => expect(slow.sent).toEqual([ANSWER]));
  });

  it("puts an answer that did not go through in the box, and asks again", async () => {
    const { at } = await open({
      messages: [asking(YEAR)],
      send: vi.fn(async () => {
        throw new TypeError("offline");
      }),
    });
    await type(at.querySelector(".pick-own") as HTMLInputElement, "2026");
    await press("button", "Answer", at);
    await vi.waitFor(() => expect(at.querySelector("textarea")?.value).toBe("Which year?\n2026"));
    expect(card(at)?.getAttribute("aria-busy")).toBe("false");
  });

  it("is a row once answered, here or in another window", async () => {
    const before = [user("Write it"), asking(WHO, WHAT)];
    const { at } = await open({ messages: before });
    expect(card(at)).not.toBeNull();
    const change = (messages: object[]) =>
      act(async () => {
        eve.now = { ...eve.now, messages };
        eve.redraw();
      });
    await change([...before, user(ANSWER, "failed")]);
    expect(card(at), "one that was not sent answers nothing").not.toBeNull();
    await change([...before, user(ANSWER)]);
    expect(card(at)).toBeNull();
    expect(at.querySelectorAll(".message-mine")).toHaveLength(1);
    expect(at.textContent).not.toContain(WORDS);
    await act(async () => at.querySelector<HTMLElement>("button.tool-row")?.click());
    expect(at.textContent).toContain("The price, The date, Me");

    await change([...before, user("You decide.")]);
    expect(at.textContent).toContain("You left it to your agent");
    // Answered from the box: what was asked stays, in words.
    await change([...before, user("Neither")]);
    expect(card(at)).toBeNull();
    expect(at.textContent).toContain(WORDS);
    expect(at.querySelectorAll(".message-mine")[1]?.textContent).toBe("Neither");
  });

  it("asks once what was asked twice, and keeps the card while the reply goes on", async () => {
    const first = [ask("q1", WORDS, [WHO]), said(`${WORDS}\n\nGoing on.`)];
    const messages = [reply(...first, ask("q2", "Again", [YEAR, WHO]), said("Again"))];
    const { at } = await open({ messages, status: "busy" });
    expect([...at.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
      WHO.question,
      YEAR.question,
    ]);
    expect(at.textContent).toContain("Going on.");
    expect(at.textContent).not.toContain("Again");
  });

  it("keeps a later question open when the answer was to the one before", async () => {
    const slow = slowly();
    const both = reply(
      ...[ask("q1", WORDS, [WHO]), said(WORDS)],
      ...[ask("q2", "Later", [YEAR]), said("Later")],
    );
    const { at } = await open({ messages: [both, user(`${WHO.question}\nInvestors`)], ...slow });
    expect(at.textContent).toContain("You answered 1 question");
    expect([...at.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([YEAR.question]);
    await press("button", "You decide", at);
    // It says of which, for one that is asked meanwhile.
    await vi.waitFor(() => expect(slow.sent).toEqual(["Which year?\nYou decide."]));
    const messages = [both, user(`${WHO.question}\nInvestors`), user("Which year?\nYou decide.")];
    await act(async () => {
      eve.now = { ...eve.now, messages };
      eve.redraw();
    });
    expect(card(at)).toBeNull();
    expect(at.textContent).toContain("You left it to your agent");
    await act(async () => {
      eve.now = { ...eve.now, messages: [...messages.slice(0, 2), user("Hm")] };
      eve.redraw();
    });
    expect(at.textContent).toContain("Later");
    expect(at.textContent).not.toContain(WORDS);
  });

  it("asks the same words again with other choices, and shows a choice with no name", async () => {
    const other = { ...WHO, options: [{ label: " ", description: "" }] };
    const words = `  ${WORDS}`;
    const slow = slowly();
    const messages = [reply(ask("q1", words, [WHO, other]), said(words))];
    const { at } = await open({ messages, ...slow });
    expect(at.querySelectorAll("fieldset")).toHaveLength(2);
    expect(at.textContent).not.toContain(WORDS);
    await act(async () => mark(at, "Customers").closest("label")?.click());
    await act(async () => mark(at, "Choice 1").closest("label")?.click());
    await press("button", "Answer", at);
    const q = WHO.question;
    await vi.waitFor(() => expect(slow.sent).toEqual([`${q}\nCustomers\n\n${q}\nChoice 1`]));
  });

  it("waits here with the answer while the agent is off", async () => {
    hub.state = "paused";
    const { at } = await open({ messages: [asking(YEAR)] });
    await press("button", "You decide", at);
    expect(card(at)).toBeNull();
    expect(at.textContent).toContain("You left it to your agent");
    expect(eve.now.send).not.toHaveBeenCalled();
  });

  it("counts as waiting once its reply is over, and is not called done", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const counted = vi.fn();
    frameChanges.addEventListener("change", counted);
    onTestFinished(() => frameChanges.removeEventListener("change", counted));
    const messages = [user("Write it"), asking(YEAR)];
    await open({ messages: [], status: "busy" }, <PanelProbe />);
    const change = (now: object) =>
      act(async () => {
        Object.assign(eve.now, now);
        eve.redraw();
      });
    await change({ messages });
    expect(panel.doing).toBe("waiting");
    await act(async () => vi.advanceTimersByTime(5000));
    // The hub has no note of it yet.
    expect(counted).not.toHaveBeenCalled();
    await change({ status: "idle" });
    eve.options.onFinish?.({ view: { turns: [{ turnId: "t", outcome: "completed" }] }, messages });
    await act(async () => vi.advanceTimersByTime(5000));
    expect(counted).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("the hub's sign-in answers", () => {
  const hub = async (status: number, code: string) => {
    const { ClientError } = await import("eve/client");
    // The body exactly as the hub sends it (seen from agent/lib/auth.ts under eve dev).
    const body = JSON.stringify({ code, error: "message", ok: false });
    return new ClientError(status, body, { "content-type": "application/json" });
  };

  it("classifies each answer", async () => {
    expect(classify(await hub(401, "invalid_token"))).toBe("expired");
    expect(classify(await hub(403, "organization_required"))).toBe("no-organization");
    expect(classify(await hub(403, "person_removed"))).toBe("removed");
    expect(classify(await hub(503, "auth_unavailable"))).toBe("unreachable");
    expect(classify(await hub(401, "unauthorized"))).toBe("signed-out");
    expect(classify(await hub(403, "cross_site_request"))).toBe("unreachable");
    expect(classify(await hub(409, "mac_not_connected"))).toBe("no-mac");
    expect(classify(await hub(409, "app_not_offered"))).toBe("not-offered");
    expect(classify(await hub(409, "agent_paused"))).toBe("off");
  });

  it("401 invalid_token: refreshes once and retries", async () => {
    const expired = await hub(401, "invalid_token");
    const calls: string[] = [];
    let first = true;
    const result = await retryOnExpired(
      async () => {
        calls.push("run");
        if (first) {
          first = false;
          throw expired;
        }
        return "ok";
      },
      async () => {
        calls.push("refresh");
        return true;
      },
      () => calls.push("sign-in"),
    );
    expect(result).toBe("ok");
    expect(calls).toEqual(["run", "refresh", "run"]);
  });

  it("401 unauthorized (no session at all): straight to sign in, no refresh", async () => {
    const none = await hub(401, "unauthorized");
    const calls: string[] = [];
    await expect(
      retryOnExpired(
        async () => {
          calls.push("run");
          throw none;
        },
        async () => {
          calls.push("refresh");
          return true;
        },
        () => calls.push("sign-in"),
      ),
    ).rejects.toBe(none);
    expect(calls).toEqual(["run", "sign-in"]);
  });

  it("401 invalid_token and a refused refresh: sends the person to sign in, no retry", async () => {
    const expired = await hub(401, "invalid_token");
    const calls: string[] = [];
    await expect(
      retryOnExpired(
        async () => {
          calls.push("run");
          throw expired;
        },
        async () => {
          calls.push("refresh");
          return false;
        },
        () => calls.push("sign-in"),
      ),
    ).rejects.toBe(expired);
    expect(calls).toEqual(["run", "refresh", "sign-in"]);
  });

  it("401 invalid_token twice: sends the person to sign in", async () => {
    const expired = await hub(401, "invalid_token");
    const calls: string[] = [];
    await expect(
      retryOnExpired(
        async () => {
          calls.push("run");
          throw expired;
        },
        async () => {
          calls.push("refresh");
          return true;
        },
        () => calls.push("sign-in"),
      ),
    ).rejects.toBe(expired);
    expect(calls).toEqual(["run", "refresh", "run", "sign-in"]);
  });

  it("403 and 503 are never retried and never sign the person out", async () => {
    for (const [status, code] of [
      [403, "organization_required"],
      [403, "person_removed"],
      [503, "auth_unavailable"],
    ] as const) {
      const error = await hub(status, code);
      const calls: string[] = [];
      await expect(
        retryOnExpired(
          async () => {
            calls.push("run");
            throw error;
          },
          async () => {
            calls.push("refresh");
            return true;
          },
          () => calls.push("sign-in"),
        ),
      ).rejects.toBe(error);
      expect(calls, code).toEqual(["run"]);
    }
  });
});

describe("in-chat connect_app flow", () => {
  const connectReply = {
    id: "m-connect",
    role: "assistant",
    parts: [
      {
        type: "tool",
        callId: "conn-1",
        stepIndex: 0,
        kind: "tool",
        name: "connect_app",
        label: "connect_app",
        state: "completed",
        input: { app: "gmail" },
        output: { app: "gmail", name: "Gmail", status: "not_connected" },
      },
    ],
  };

  it("opens OAuth on Connect, refreshes on focus, and sends '<Name> is connected.' on Carry on", async () => {
    let appState: "not_connected" | "connected" = "not_connected";
    const opened: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "hub/connections" && (!init?.method || init.method === "GET")) {
        return Response.json({
          apps: [{ app: "gmail", name: "Gmail", description: "Email", state: appState }],
        });
      }
      if (path === "hub/connections/gmail" && init?.method === "PUT") {
        return Response.json({ url: "https://oauth.example/gmail" });
      }
      const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
      const me = { person: "p1", organization: { name: "Acme" }, role: "member" };
      return Response.json({ ...me, agent, agents: [agent], ok: true });
    });

    const session = {
      person: { id: "p1" },
      reload: vi.fn(),
      refresh: async () => true,
      expire: noop,
      signOut: noop,
    } as unknown as Session;
    const send = vi.fn(async () => ({ sessionId: "s1" }));
    eve.now = {
      messages: [connectReply],
      status: "idle",
      view: {},
      send,
      cancel: vi.fn(async () => {}),
    };
    const at = await draw(
      <SessionProvider value={session}>
        <AgentsProvider>
          <PanelProvider>
            <Conversation id="c1" saved={{}} reopen={noop} openUrl={(url) => opened.push(url)} />
          </PanelProvider>
        </AgentsProvider>
      </SessionProvider>,
    );

    expect(at.textContent).toContain("Connect Gmail to do this");
    await press("button", "Connect", at);
    expect(opened).toEqual(["https://oauth.example/gmail"]);
    expect(sessionStorage.getItem("oryxa.connectReturn:p1")).toBe("/chat/c1");
    expect(at.textContent).toContain("Opening Gmail…");

    // User finishes OAuth and returns focus to this tab.
    appState = "connected";
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(at.textContent).toContain("Gmail is connected"));

    await press("button", "Carry on", at);
    expect(send).toHaveBeenCalledExactlyOnceWith("Gmail is connected.");
    expect(at.textContent).not.toContain("Carry on");
  });

  it("dismisses the connect card on Not now and reports startConnection errors", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "hub/connections" && (!init?.method || init.method === "GET")) {
        return Response.json({
          apps: [{ app: "gmail", name: "Gmail", description: "Email", state: "not_connected" }],
        });
      }
      if (path === "hub/connections/gmail" && init?.method === "PUT") {
        return Response.json({ ok: false, code: "apps_unavailable" }, { status: 502 });
      }
      const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
      const me = { person: "p1", organization: { name: "Acme" }, role: "member" };
      return Response.json({ ...me, agent, agents: [agent], ok: true });
    });

    const { at } = await open({ messages: [connectReply] });
    await press("button", "Connect", at);
    await vi.waitFor(() => expect(at.textContent).toContain("Cannot reach your apps."));
    await press("button", "Not now", at);
    expect(at.textContent).not.toContain("Connect Gmail to do this");
  });
});

describe("in-chat PageHeld browser recovery", () => {
  const heldReply = {
    id: "m-held",
    role: "assistant",
    parts: [
      {
        type: "tool",
        callId: "br-held-1",
        stepIndex: 0,
        kind: "tool",
        name: "browser_open",
        label: "Opening example.com",
        state: "failed",
        input: { url: "https://example.com" },
        error: { name: "PageHeld", message: "The person has the page now." },
      },
      {
        type: "text",
        id: "t-held",
        text: "You currently have control of the browser. Give it back when you are ready.",
      },
    ],
  };

  it("offers Give back and Open the computer in a chat with PageHeld even without a prior browser step", async () => {
    const handCalls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "hub/browser/current" && (!init?.method || init.method === "GET")) {
        return Response.json({
          url: "wss://hub.example/live/vm_0123456789abcdef0123456789abcdef",
          protocol: "oryxa-live.ticket",
          control: "person",
        });
      }
      if (path === "hub/browser/current" && init?.method === "PUT") {
        handCalls.push(String(init.body ?? ""));
        return Response.json({ ok: true });
      }
      const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
      const me = { person: "p1", organization: { name: "Acme" }, role: "member" };
      return Response.json({ ...me, agent, agents: [agent], ok: true });
    });

    const send = vi.fn(async () => ({ sessionId: "s1" }));
    const { at } = await open({ messages: [heldReply], send }, <PanelProbe />);

    expect(at.textContent).toContain("You have the computer right now");
    expect(named("button", "Give back", at)).toBeTruthy();
    expect(named("button", "Open the computer", at)).toBeTruthy();

    // Open the computer switches the panel straight to the browser view via browser/current.
    await press("button", "Open the computer", at);
    expect(panel.view).toBe("computer");
    expect(panel.open).toBe(true);

    // Give back hands control to the agent via PUT hub/browser/current and tells the agent to carry on.
    await press("button", "Give back", at);
    await vi.waitFor(() => expect(handCalls).toEqual(['{"control":"agent"}']));
    expect(send).toHaveBeenCalledExactlyOnceWith("The computer is yours again.");
    expect(at.textContent).not.toContain("You have the computer right now");
  });

  it("hides PageHeld recovery once a later user message is sent or a later browser step succeeds", async () => {
    const laterUser = { id: "m-u2", role: "user", parts: [{ type: "text", text: "Continue" }] };
    const { at } = await open({ messages: [heldReply, laterUser] });
    expect(at.textContent).not.toContain("You have the computer right now");
  });

  it("works cleanly beside SeatPicker and FailureNotice, preserving focus and Mac seat fallback", async () => {
    const { ClientError } = await import("eve/client");
    const noMac = new ClientError(
      409,
      JSON.stringify({ ok: false, code: "mac_not_connected", error: "not connected" }),
    );
    window.thisMac = {
      check: vi.fn(async (app: string) => ({
        status: app === "claude" ? ("ready" as const) : ("signed_out" as const),
      })),
    } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);

    const handCalls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "hub/browser/current" && (!init?.method || init.method === "GET")) {
        return Response.json({
          url: "wss://hub.example/live/vm_0123456789abcdef0123456789abcdef",
          protocol: "oryxa-live.ticket",
          control: "person",
        });
      }
      if (path === "hub/browser/current" && init?.method === "PUT") {
        handCalls.push(String(init.body ?? ""));
        return Response.json({ ok: true });
      }
      const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
      const me = { person: "p1", organization: { name: "Acme" }, role: "member" };
      return Response.json({ ...me, agent, agents: [agent], ok: true });
    });

    const send = vi
      .fn(async (..._: unknown[]) => ({ sessionId: "s1" }))
      .mockImplementationOnce(async () => {
        eve.now.error = noMac;
        throw noMac;
      });
    const { at } = await open({ messages: [heldReply], send }, <PanelProbe />);

    // Pick Claude on the Mac alongside the PageHeldCard.
    await pickSeat(at, "Our cloud", "Claude");
    expect(at.querySelector(".composer-seat")?.textContent).toBe("Claude");
    expect(at.querySelectorAll("section.needs-you")).toHaveLength(1);

    // Give back hands control back, sends to Claude, and on 409 shows FailureNotice with fallback.
    const giveBackBtn = named("button", "Give back", at) as HTMLElement;
    await act(async () => giveBackBtn.focus());
    await press("button", "Give back", at);
    await vi.waitFor(() => expect(handCalls).toEqual(['{"control":"agent"}']));
    expect(send).toHaveBeenCalledWith("The computer is yours again.", {
      headers: { "x-oryxa-seat": "claude" },
    });
    expect(at.textContent).not.toContain("You have the computer right now");
    expect(at.textContent).toContain("This Mac is not connected to the hub right now.");
    expect(at.querySelector("textarea")?.value).toBe("The computer is yours again.");
    // Focus safely returns to the composer when PageHeldCard unmounts.
    expect(document.activeElement).toBe(at.querySelector("textarea"));

    // Carrying on in our cloud clears the notice and sends without x-oryxa-seat.
    eve.now.error = undefined;
    await press("button", "Carry on in our cloud", at);
    expect(send).toHaveBeenLastCalledWith("The computer is yours again.");
    expect(at.querySelector(".composer-seat")?.textContent).toBe("Our cloud");
    expect(at.textContent).not.toContain("is not connected");
  });
});
